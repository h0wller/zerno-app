/* server/routes/push.js — module-09: push-подписки, VAPID, рассылки */
import { Router } from 'express';
import { db } from '../db/connection.js';
import { userGuard, adminGuard } from '../middleware/auth.js';
import { nowISO } from '../utils/id-time.js';
import { logEv } from '../domain/helpers.js';
import { getVapidPublicKey } from '../db/index.js';
import { sendPush } from '../services/push.js';
import { broadcastMessage, DEFAULT_BROADCAST_TITLE } from '../../shared/broadcast-message.js';

async function sendRecipientSafely(sender, cid, notification) {
  try {
    const result = await sender(cid, notification);
    if (result && typeof result === 'object' && !Array.isArray(result)) return result;
    return {
      ok: false,
      status: 'failed',
      errors: [{ channel: 'push', code: 'PUSH_INVALID_RESULT', retryable: false }],
    };
  } catch {
    // A failed recipient must not abort the remaining recipients in a broadcast.
    // Never persist or return the thrown provider/internal error text.
    return {
      ok: false,
      status: 'failed',
      errors: [{ channel: 'push', code: 'PUSH_SEND_FAILED', retryable: false }],
    };
  }
}

export function createPushRouter(options = {}) {
  const database = options.database || db;
  const sender = options.sendPush || sendPush;
  const useUserGuard = options.userGuard || userGuard;
  const useAdminGuard = options.adminGuard || adminGuard;
  const recordEvent = options.logEvent || logEv;
  const getPublicKey = options.getVapidPublicKey || getVapidPublicKey;
  const pushRouter = Router();

  pushRouter.get('/api/vapid', (req, res) => res.json({ publicKey: getPublicKey() }));

  pushRouter.post('/api/push/subscribe', useUserGuard, (req, res) => {
    const sub = req.body.sub;
    if (!sub || !sub.endpoint) return res.status(400).json({ error: 'bad sub' });
    const s = JSON.stringify(sub);
    const dev = String(req.body.dev || '').slice(0, 64);
    // Одно устройство — одна подписка: старые строки того же устройства удаляем.
    if (dev) database.prepare('DELETE FROM subs WHERE cid=? AND dev=? AND sub<>?').run(req.user.id, dev, s);
    database.prepare(`INSERT INTO subs(cid,sub,created,dev) VALUES(?,?,?,?)
      ON CONFLICT(sub) DO UPDATE SET cid=excluded.cid, dev=excluded.dev`).run(req.user.id, s, nowISO(), dev);
    res.json({ ok: true });
  });

  pushRouter.post('/api/push/test', useUserGuard, async (req, res) => {
    if (req.headers['x-smoke-test']) {
      return res.json({ ok: false, skipped: 'smoke-test' });
    }
    const result = await sendRecipientSafely(sender, req.user.id, {
      title: '🔔 Тестовый пуш',
      text: 'Если ты это видишь — пуши на этом устройстве работают'
    });
    const deliveredToDevice = !!(result.web?.ok || result.fcm?.ok);
    res.status(deliveredToDevice ? 200 : 503).json({
      ...result,
      ok: deliveredToDevice,
      reason: deliveredToDevice ? undefined : 'no_device_delivery',
      message: deliveredToDevice
        ? 'Тестовое уведомление передано службе доставки устройства'
        : 'Подписка сохранена, но ни Web Push, ни FCM не подтвердили отправку на устройство',
      error: deliveredToDevice ? undefined : 'Подписка сохранена, но доставка на устройство не подтверждена'
    });
  });

  pushRouter.post('/api/push/fcm', useUserGuard, (req, res) => {
    const token = String(req.body.token || '');
    if (!token) return res.status(400).json({ error: 'bad token' });
    database.prepare(`INSERT INTO fcm(cid,token,created) VALUES(?,?,?)
      ON CONFLICT(token) DO UPDATE SET cid=excluded.cid, created=excluded.created`)
      .run(req.user.id, token, nowISO());
    res.json({ ok: true });
  });

  pushRouter.get('/api/push/subs', useAdminGuard, (req, res) => {
    const subs = database.prepare(`SELECT s.created, s.cid, c.name, c.phone FROM subs s LEFT JOIN customers c ON c.id=s.cid ORDER BY s.id DESC`).all();
    const tg = database.prepare(`SELECT created_at AS created, id AS cid, name, phone FROM customers WHERE tg IS NOT NULL AND tg != '' ORDER BY created_at DESC`).all();
    res.json({ subs, tg });
  });

  pushRouter.post('/api/push/send', useAdminGuard, async (req, res) => {
    const message = broadcastMessage(req.body?.title === undefined ? DEFAULT_BROADCAST_TITLE : req.body.title, req.body?.body);
    if (message.error) return res.status(400).json({ error: message.error });
    const rows = database.prepare(`SELECT id AS cid FROM customers c
      WHERE c.id IN (SELECT cid FROM subs)
         OR c.id IN (SELECT cid FROM fcm)
         OR (c.tg IS NOT NULL AND c.tg != '')`).all();
    let delivered = 0;
    let failed = 0;
    let partiallyDelivered = 0;
    const errors = [];
    for (const customer of rows) {
      const result = await sendRecipientSafely(sender, customer.cid, { title: message.title, text: message.text });
      const count = Number(result.web?.sent || 0) + Number(result.fcm?.sent || 0) + (result.telegram?.ok ? 1 : 0);
      delivered += count;
      if (result.status === 'partial') partiallyDelivered++;
      else if (!result.ok) failed++;

      for (const error of result.errors || []) {
        if (errors.length >= 10) break;
        errors.push(error.channel + ':' + error.code);
      }
    }
    recordEvent(req.user.name, 'пуш всем (' + rows.length + ')');
    res.json({
      ok: failed === 0 && partiallyDelivered === 0,
      sent: rows.length,
      recipients: rows.length,
      delivered,
      failed,
      partiallyDelivered,
      errors: [...new Set(errors)].slice(0, 10),
    });
  });

  pushRouter.post('/api/push/send-hours-update', useAdminGuard, async (req, res) => {
    const body = 'Обновили график доставки: октябрь–апрель — пн–чт 11:00–21:00, пт–вс 11:00–22:00. Предзаказ доступен по расписанию.';
    const title = 'Пятница — новый график';
    const customers = database.prepare(`SELECT id AS cid
      FROM customers
      WHERE role='guest'
      ORDER BY id`).all();

    let attempted = 0, recipients = 0, telegramSent = 0, pushSent = 0, failed = 0, partiallyDelivered = 0;
    const errors = [];
    for (const customer of customers) {
      attempted++;
      const result = await sendRecipientSafely(sender, customer.cid, { title, text: body });
      const telegramAccepted = !!result.telegram?.ok;
      const pushAccepted = Number(result.web?.sent || 0) + Number(result.fcm?.sent || 0);
      if (result.ok) recipients++;
      if (telegramAccepted) telegramSent++;
      pushSent += pushAccepted;

      if (result.status === 'partial') partiallyDelivered++;
      else if (!result.ok) failed++;

      for (const error of result.errors || []) {
        if (errors.length >= 10) break;
        errors.push(error.channel + ':' + error.code);
      }
    }

    recordEvent(req.user.name, 'обновление графика: ' + recipients + ' получателей, Telegram ' + telegramSent + ', push ' + pushSent);
    res.json({
      ok: failed === 0 && partiallyDelivered === 0,
      attempted,
      recipients,
      telegramSent,
      pushSent,
      failed,
      partiallyDelivered,
      errors: [...new Set(errors)].slice(0, 10),
    });
  });

  function removeDevicePushRegistrations(database, cid, device = {}) {
    const endpoint = String(device.endpoint || '');
    const token = String(device.token || '');

    if (endpoint) {
      const rows = database.prepare('SELECT sub FROM subs WHERE cid=?').all(cid);
      for (const row of rows) {
        try {
          if (JSON.parse(row.sub).endpoint === endpoint) {
            database.prepare('DELETE FROM subs WHERE cid=? AND sub=?').run(cid, row.sub);
          }
        } catch (_) {}
      }
    }
    if (token) database.prepare('DELETE FROM fcm WHERE cid=? AND token=?').run(cid, token);

    // Device-scoped only. Account-wide revocation is an explicit admin operation
    // in /api/push/del, never an implicit consequence of a blank device tuple.
  }

  pushRouter.post('/api/push/unsubscribe', useUserGuard, (req, res) => {
    const endpoint = String(req.body?.endpoint || '').trim();
    const token = String(req.body?.token || '').trim();
    if (!endpoint && !token) {
      return res.status(400).json({ error: 'Укажите endpoint или FCM token этого устройства' });
    }
    removeDevicePushRegistrations(database, req.user.id, { endpoint, token });
    res.json({ ok: true });
  });

  pushRouter.post('/api/push/del', useAdminGuard, (req, res) => {
    const cid = String(req.body.cid || '');
    database.prepare('DELETE FROM subs WHERE cid=?').run(cid);
    database.prepare('DELETE FROM fcm WHERE cid=?').run(cid);
    res.json({ ok: true });
  });

  return pushRouter;
}

export default createPushRouter();