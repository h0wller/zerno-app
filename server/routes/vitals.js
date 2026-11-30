import express from 'express';
import { z } from 'zod';
import { db } from '../db/connection.js';
import { adminGuard } from '../middleware/auth.js';
import {
  getWebVitalRating,
  summarizeWebVitals,
  webVitalsPayloadSchema,
} from '../domain/web-vitals.js';

const vitalsRouter = express.Router();
const DAY_MS = 24 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_IP = 240;
const MAX_GLOBAL_REQUESTS = 1800;
const MAX_RATE_LIMIT_KEYS = 2000;
const MAX_STORED_SAMPLES = 50_000;
const RETENTION_DAYS = 28;
const MAINTENANCE_INTERVAL = 100;
const ipWindows = new Map();

let globalWindowStartedAt = 0;
let globalRequests = 0;
let acceptedSinceMaintenance = MAINTENANCE_INTERVAL - 1;

const parseJson = express.json({ limit: '2kb', type: 'application/json' });

function parseVitalsJson(req, res, next) {
  parseJson(req, res, error => {
    if (!error) return next();
    const tooLarge = error.status === 413 || error.type === 'entity.too.large';
    return res.status(tooLarge ? 413 : 400).json({
      error: tooLarge ? 'Слишком большой пакет метрик' : 'Некорректный JSON',
    });
  });
}

function setRetryAfter(res, resetAt, now) {
  res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - now) / 1000))));
}

function vitalsRateLimit(req, res, next) {
  const now = Date.now();
  if (globalWindowStartedAt + RATE_WINDOW_MS <= now) {
    globalWindowStartedAt = now;
    globalRequests = 0;
  }
  if (globalRequests >= MAX_GLOBAL_REQUESTS) {
    setRetryAfter(res, globalWindowStartedAt + RATE_WINDOW_MS, now);
    return res.status(429).json({ error: 'Слишком много измерений. Попробуйте позже.' });
  }

  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  let entry = ipWindows.get(ip);
  if (!entry || entry.resetAt <= now) {
    if (!entry && ipWindows.size >= MAX_RATE_LIMIT_KEYS) {
      for (const [key, value] of ipWindows) {
        if (value.resetAt <= now) ipWindows.delete(key);
      }
      if (ipWindows.size >= MAX_RATE_LIMIT_KEYS) {
        let earliestReset = Infinity;
        for (const value of ipWindows.values()) {
          earliestReset = Math.min(earliestReset, value.resetAt);
        }
        setRetryAfter(res, earliestReset, now);
        return res.status(429).json({ error: 'Временно достигнут лимит измерений. Попробуйте позже.' });
      }
    }
    entry = { requests: 0, resetAt: now + RATE_WINDOW_MS };
    ipWindows.set(ip, entry);
  }

  if (entry.requests >= MAX_REQUESTS_PER_IP) {
    setRetryAfter(res, entry.resetAt, now);
    return res.status(429).json({ error: 'Слишком много измерений с этого адреса. Попробуйте позже.' });
  }

  entry.requests += 1;
  globalRequests += 1;
  return next();
}

function maintainVitalsStorage(now) {
  const cutoff = now - RETENTION_DAYS * DAY_MS;
  db.prepare('DELETE FROM web_vitals WHERE created_at < ?').run(cutoff);

  const count = db.prepare('SELECT COUNT(*) AS count FROM web_vitals').get().count;
  if (count > MAX_STORED_SAMPLES) {
    const removeCount = count - MAX_STORED_SAMPLES + 1000;
    db.prepare(`
      DELETE FROM web_vitals
      WHERE rowid IN (
        SELECT rowid FROM web_vitals
        ORDER BY created_at ASC, rowid ASC
        LIMIT ?
      )
    `).run(removeCount);
  }
}

const insertMetrics = db.transaction((payload, now) => {
  // Prepare lazily: server.js evaluates route modules before initDatabase() runs.
  const insertMetric = db.prepare(`
    INSERT INTO web_vitals(metric_id, name, value, rating, brand, device, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(metric_id, name) DO UPDATE SET
      value=excluded.value,
      rating=excluded.rating,
      brand=excluded.brand,
      device=excluded.device
  `);
  for (const metric of payload.metrics) {
    insertMetric.run(
      metric.id,
      metric.name,
      metric.value,
      getWebVitalRating(metric.name, metric.value),
      payload.brand,
      payload.device,
      now,
    );
  }
});

vitalsRouter.post('/api/vitals', vitalsRateLimit, parseVitalsJson, (req, res) => {
  const parsed = webVitalsPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Некорректный формат метрик производительности' });
  }

  const now = Date.now();
  insertMetrics(parsed.data, now);
  acceptedSinceMaintenance += parsed.data.metrics.length;
  if (acceptedSinceMaintenance >= MAINTENANCE_INTERVAL) {
    maintainVitalsStorage(now);
    acceptedSinceMaintenance = 0;
  }
  return res.status(202).json({ ok: true });
});

const daysSchema = z.coerce.number().int().min(1).max(28);

vitalsRouter.get('/api/admin/vitals', adminGuard, (req, res) => {
  const parsedDays = daysSchema.safeParse(req.query.days ?? '28');
  if (!parsedDays.success) {
    return res.status(400).json({ error: 'Период должен быть от 1 до 28 дней' });
  }

  const now = Date.now();
  const from = now - parsedDays.data * DAY_MS;
  const rows = db.prepare(`
    SELECT name, value, rating, brand, device, created_at
    FROM web_vitals
    WHERE created_at >= ?
    ORDER BY created_at ASC
  `).all(from);

  return res.json({
    days: parsedDays.data,
    from: new Date(from).toISOString(),
    to: new Date(now).toISOString(),
    groups: summarizeWebVitals(rows),
  });
});

export default vitalsRouter;
