/* server/routes/chat.js — module-08: чат гость ↔ стафф */
import crypto from 'node:crypto';
import { clientNetwork } from '../utils/client-network.js';
import { Router } from 'express';
import { db } from '../db/connection.js';
import { authUser, chatGuard } from '../middleware/auth.js';
import { nowISO } from '../utils/id-time.js';
import { sendPush } from '../services/push.js';
import { validChatOperationId, beginChatMessageOperation, commitChatMessageOperation } from '../domain/chat-message-operations.js';
import {
  shouldNotifyStaffForGuestMessage,
  staffRolesForChatContext,
  formatStaffChatNotification,
} from '../domain/chat-notification-policy.js';

const chatRouter = Router();
const MAX_KEY_LENGTH = 80;
const MAX_MESSAGE_LENGTH = 2000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_RETENTION_MS = RATE_WINDOW_MS;
const MAX_CLIENT_RATE_LIMIT_RECORDS = 256;
const MAX_CLIENT_ANONYMOUS_THREADS = 50;
const CLIENT_CLAIM_WINDOW_MS = 10 * 60 * 1000;
const MAX_CHAT_RATE_LIMIT_RECORDS = 20_000;
const MAX_VERIFIED_RATE_LIMIT_RECORDS = 2_000;
const MAX_CAPABILITY_RATE_LIMIT_RECORDS = 3_000;
const MAX_ACTIVE_SUPPORT_THREADS_PER_BRAND = 200;
const STAFF_PUSH_COOLDOWN_MS = 30_000;
const MAX_ANONYMOUS_THREADS = 1_000;
const MAX_ANONYMOUS_MESSAGES = 100;
const ANONYMOUS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function safeHashEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== 64 || right.length !== 64) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function parseGuestKey(value) {
  if (typeof value !== 'string' || value.length > MAX_KEY_LENGTH) return null;
  const customer = value.match(/^(u[a-f0-9]{10}):([cd])$/);
  if (customer) return { key: value, kind: 'customer', ownerId: customer[1], ctx: customer[2] === 'd' ? 'delivery' : 'coffee' };
  const anonymous = value.match(/^(anon-[a-f0-9]{64}):([cd])$/);
  if (anonymous) return { key: value, kind: 'anonymous', ctx: anonymous[2] === 'd' ? 'delivery' : 'coffee' };
  return null;
}

function chatClientHash(req) {
  return digest('chat-client:v1:' + clientNetwork(req));
}

function consumeChatLimit(req, bucket, scope, identity, maxRequests, res) {
  const verified = bucket === 'verified';
  const capability = bucket === 'capability';
  const clientHash = verified ? digest('chat-account:v1:' + req.user.id)
    : capability ? digest('chat-capability:v1:' + identity) : chatClientHash(req);
  // Keep the key opaque: the bucket prefix separates bounded IP and thread cardinality
  // without persisting either the client address or the guest thread key.
  const key = bucket + ':' + digest('chat-rate:v3:' + scope + ':' + clientHash + ':' + String(identity || '-'));
  const now = Date.now();

  // Serialize cleanup, capacity checks, and counter changes. Concurrent requests must
  // never observe spare capacity simultaneously and exceed the global row ceiling.
  const result = db.transaction(() => {
    db.prepare('DELETE FROM chat_rate_limits WHERE window_started_at < ?')
      .run(now - RATE_LIMIT_RETENTION_MS);

    const previous = db.prepare(
      'SELECT requests, window_started_at FROM chat_rate_limits WHERE key=?'
    ).get(key);

    if (previous && now - previous.window_started_at < RATE_WINDOW_MS) {
      if (previous.requests >= maxRequests) {
        const retryAfter = Math.max(1, Math.ceil(
          (previous.window_started_at + RATE_WINDOW_MS - now) / 1000
        ));
        return { kind: 'limited', retryAfter };
      }

      db.prepare('UPDATE chat_rate_limits SET requests=requests+1 WHERE key=?').run(key);
      return { kind: 'allowed' };
    }

    if (!previous) {
      // Only thread rows consume a client's cardinality quota. Keep its early IP
      // barrier available even when it cannot allocate another thread counter.
      if (bucket === 'thread' && db.prepare(
        "SELECT 1 FROM chat_rate_limits WHERE client_hash=? AND key LIKE 'thread:%' LIMIT 1 OFFSET ?"
      ).get(clientHash, MAX_CLIENT_RATE_LIMIT_RECORDS - 1)) {
        return { kind: 'limited', retryAfter: 60 };
      }
      const { count } = db.prepare(verified
        ? "SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key LIKE 'verified:%'"
        : capability
          ? "SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key LIKE 'capability:%'"
          : "SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key NOT LIKE 'verified:%' AND key NOT LIKE 'capability:%'").get();
      if (count >= (verified ? MAX_VERIFIED_RATE_LIMIT_RECORDS
        : capability ? MAX_CAPABILITY_RATE_LIMIT_RECORDS : MAX_CHAT_RATE_LIMIT_RECORDS)) return { kind: 'full' };
    }

    db.prepare(`
      INSERT INTO chat_rate_limits(key, requests, window_started_at, client_hash) VALUES(?, 1, ?, ?)
      ON CONFLICT(key) DO UPDATE SET requests=1, window_started_at=excluded.window_started_at
    `).run(key, now, clientHash);
    return { kind: 'allowed' };
  }).immediate();

  if (result.kind === 'limited') {
    res.set('Retry-After', String(result.retryAfter));
    res.status(429).json({ error: 'Слишком много запросов к чату. Попробуйте позже.', code:'CHAT_RATE_LIMIT' });
    return false;
  }

  if (result.kind === 'full') {
    res.set('Retry-After', String(Math.ceil(RATE_WINDOW_MS / 1000)));
    res.status(503).json({
      error: 'Временное ограничение: хранилище лимитов чата заполнено. Попробуйте позже.',
      code: 'CHAT_RATE_LIMIT_STORAGE_FULL'
    });
    return false;
  }

  return true;
}

function applyGuestIpRateLimit(req, res, scope, ipMax) {
  return consumeChatLimit(req, 'ip', scope + ':ip', '-', ipMax, res);
}

function isVerifiedChatOwner(user, key) {
  return Boolean(user && key.startsWith(user.id + ':') &&
    (Number(user.verified) === 1 || ['cashier','dispatch','admin'].includes(user.role)));
}

// Verified profiles and existing authenticated anonymous capabilities use
// independent counters. A new/forged capability still faces the network barrier.
function hasExistingCapability(req,key) {
  const token=String(req.get('x-chat-access-token')||'');
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const row=db.prepare('SELECT token_hash FROM chat_access WHERE key=?').get(key);
  return Boolean(row && safeHashEqual(row.token_hash,digest(token)));
}
function applyGuestRequestRateLimit(req,res,scope,key,ipMax) {
  if (key.startsWith('u')) {
    const user = authUser(req);
    if (isVerifiedChatOwner(user,key)) {
      req.user = user;
      return consumeChatLimit(req,'verified',scope+':request','-',ipMax,res);
    }
  }
  if (key.startsWith('anon-') && hasExistingCapability(req,key)) {
    // authorizeGuestThread rechecks the credential and expiry before any write.
    return true;
  }
  return applyGuestIpRateLimit(req,res,scope,ipMax);
}

function applyGuestThreadRateLimit(req, res, scope, key, threadMax) {
  const bucket = isVerifiedChatOwner(req.user,key) ? 'verified'
    : req.chatCapabilityKey===key ? 'capability' : 'thread';
  return consumeChatLimit(req, bucket, scope + ':thread', key, threadMax, res);
}

function hasStaffInvolvement(key) {
  return Boolean(db.prepare(
    'SELECT 1 FROM chat_meta WHERE key=? AND (staff_ever=1 OR staff_in=1 OR closed=1)'
  ).get(key) || db.prepare(
    "SELECT 1 FROM chat WHERE key=? AND (human=1 OR who IN ('staff','system')) LIMIT 1"
  ).get(key));
}

// Called only inside an immediate transaction. Never expire a thread with staff
// involvement, including an archived human dialogue that resumed bot mode.
function pruneExpiredAnonymous(key = null) {
  const cutoff = new Date(Date.now() - ANONYMOUS_RETENTION_MS).toISOString();
  const keySql = key === null ? '' : ' AND a.key=?';
  const args = key === null ? [cutoff] : [cutoff, key];
  const expired = db.prepare(`
    SELECT a.key FROM chat_access a
    WHERE a.key LIKE 'anon-%' AND a.last_activity_at < ?${keySql}
      AND NOT EXISTS (SELECT 1 FROM chat_meta m WHERE m.key=a.key
        AND (m.staff_ever=1 OR m.staff_in=1 OR m.closed=1))
      AND NOT EXISTS (SELECT 1 FROM chat c WHERE c.key=a.key
        AND (c.human=1 OR c.who IN ('staff','system')))
    ORDER BY a.last_activity_at, a.key LIMIT 50
  `).all(...args);
  for (const row of expired) {
    db.prepare('DELETE FROM chat WHERE key=?').run(row.key);
    db.prepare('DELETE FROM chat_meta WHERE key=?').run(row.key);
    db.prepare('DELETE FROM chat_access WHERE key=?').run(row.key);
  }
  return expired.length;
}

function hasChatRows(key) {
  return Boolean(db.prepare('SELECT 1 FROM chat_meta WHERE key=?').get(key) ||
    db.prepare('SELECT 1 FROM chat WHERE key=? LIMIT 1').get(key));
}

/**
 * Authorize an existing capability without allocating storage. For a fresh
 * anonymous key, only a valid, rate-limited write may claim it atomically.
 */
function authorizeGuestThread(req, res, key) {
  const parsed = parseGuestKey(key);
  if (!parsed) {
    res.status(400).json({ error: 'Некорректный ключ чата. Откройте чат заново.' });
    return null;
  }
  if (parsed.kind === 'customer') {
    const user = authUser(req);
    if (!user) {
      res.status(401).json({ error: 'Нужен вход для доступа к этому чату' });
      return null;
    }
    if (user.id !== parsed.ownerId) {
      res.status(403).json({ error: 'Нет доступа к этому чату' });
      return null;
    }
    req.user = user;
    return parsed;
  }
  const accessToken = String(req.get('x-chat-access-token') || '');
  if (!/^[a-f0-9]{64}$/.test(accessToken)) {
    res.status(401).json({ error: 'Не найден ключ доступа к анонимному чату. Откройте чат заново.' });
    return null;
  }
  const tokenHash = digest(accessToken);
  let stored = db.prepare('SELECT token_hash,last_activity_at FROM chat_access WHERE key=?').get(key);
  if (stored && !safeHashEqual(stored.token_hash, tokenHash)) {
    res.status(403).json({ error: 'Нет доступа к этому чату' });
    return null;
  }
  if (stored && stored.last_activity_at < new Date(Date.now() - ANONYMOUS_RETENTION_MS).toISOString()) {
    if (db.transaction(() => pruneExpiredAnonymous(key)).immediate()) stored = null;
  }
  // Old rows without a capability must never be claimed by an arbitrary caller.
  if (!stored && hasChatRows(key)) {
    res.status(403).json({ error: 'Нет доступа к этому чату' });
    return null;
  }
  if (stored) req.chatCapabilityKey=key;
  return { ...parsed, tokenHash, needsClaim: !stored };
}

function applyGuestWriteLimits(req, res, scope, authorized, max) {
  if (authorized.needsClaim) return applyGuestIpRateLimit(req, res, 'claim', 10);
  return applyGuestThreadRateLimit(req, res, scope, authorized.key, max);
}

// The claim and the first stored message are committed together.
function admitAnonymousWrite(authorized, req, res, scope, max) {
  if (authorized.kind !== 'anonymous') return null;
  const { key, tokenHash } = authorized;
  const stored = db.prepare('SELECT token_hash FROM chat_access WHERE key=?').get(key);
  if (stored) {
    if (!safeHashEqual(stored.token_hash, tokenHash)) return { status: 403, error: 'Нет доступа к этому чату' };
    if (authorized.needsClaim && !applyGuestThreadRateLimit(req,res,scope,key,max)) return { responseSent:true };
    return null;
  }
  if (hasChatRows(key)) return { status: 403, error: 'Нет доступа к этому чату' };
  pruneExpiredAnonymous();
  const clientHash = chatClientHash(req);
  const recent = new Date(Date.now() - CLIENT_CLAIM_WINDOW_MS).toISOString();
  if (db.prepare("SELECT 1 FROM chat_access WHERE client_hash=? AND key LIKE 'anon-%' AND created_at>=? LIMIT 1 OFFSET ?")
    .get(clientHash,recent,MAX_CLIENT_ANONYMOUS_THREADS - 1)) {
    return { status:202, code:'CHAT_CLIENT_CAPACITY', localOnly:true,persisted:false,state:'bot',
      error:'История нового анонимного чата временно не сохраняется. Ника доступна в этом окне.' };
  }
  const full = () => db.prepare("SELECT 1 FROM chat_access WHERE key LIKE 'anon-%' LIMIT 1 OFFSET ?")
    .get(MAX_ANONYMOUS_THREADS - 1);
  // Capacity pressure never shortens the retention period or deletes staff history.
  if (full()) {
    return { status:202, code:'CHAT_ANONYMOUS_CAPACITY_FULL', localOnly:true,persisted:false,state:'bot',
      error:'История нового анонимного чата временно не сохраняется. Ника доступна в этом окне.' };
  }
  // Only an admitted fresh key receives a thread limiter row. If rejected,
  // there is no new capability or message to retain.
  if (authorized.needsClaim && !applyGuestThreadRateLimit(req,res,scope,key,max)) return { responseSent:true };
  const now = nowISO();
  db.prepare('INSERT INTO chat_access(key,token_hash,created_at,last_activity_at,client_hash) VALUES(?,?,?,?,?)')
    .run(key, tokenHash, now, now, clientHash);
  return null;
}

function touchAnonymousWrite(authorized) {
  if (authorized.kind === 'anonymous') {
    db.prepare('UPDATE chat_access SET last_activity_at=? WHERE key=?').run(nowISO(), authorized.key);
  }
}

function respondWriteFailure(res, result) {
  const { status, ...body } = result;
  return res.status(status).json(body);
}

function parseMessage(body) {
  if (!body || typeof body.text !== 'string') return null;
  const text = body.text.trim();
  if (!text || text.length > MAX_MESSAGE_LENGTH) return null;
  return text;
}

function getStaffThread(req, res, rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key || key.length > MAX_KEY_LENGTH) {
    res.status(400).json({ error: 'Некорректный ключ чата' });
    return null;
  }

  const meta = db.prepare('SELECT ctx FROM chat_meta WHERE key=?').get(key);
  if (!meta) {
    res.status(404).json({ error: 'Чат не найден' });
    return null;
  }
  const ctx = meta.ctx === 'delivery' ? 'delivery' : 'coffee';
  if ((req.user.role === 'dispatch' && ctx !== 'delivery') || (req.user.role === 'cashier' && ctx !== 'coffee')) {
    res.status(403).json({ error: 'Этот чат ведёт другое заведение' });
    return null;
  }
  return { key, ctx };
}

function supportState(key) {
  const meta = db.prepare('SELECT closed,staff_in FROM chat_meta WHERE key=?').get(key);
  if (!meta) return null;
  if (meta.closed) return 'closed';
  if (meta.staff_in) return 'human';
  return db.prepare("SELECT 1 FROM chat WHERE key=? AND who='guest' AND human=1 LIMIT 1").get(key)
    ? 'waiting' : 'bot';
}

function connectStaff(key) {
  db.prepare('UPDATE chat_meta SET closed=0,staff_in=1,staff_ever=1 WHERE key=?').run(key);
  db.prepare('INSERT INTO chat(key,who,text,ts,read_g) VALUES(?,?,?,?,0)')
    .run(key, 'system', '👋 Сотрудник подключился к чату — бот Ника отдыхает', nowISO());
  pruneThread(key);
}

function pruneThread(key) {
  const limit = key.startsWith('anon-') && !hasStaffInvolvement(key) ? MAX_ANONYMOUS_MESSAGES : 500;
  db.prepare(`
    DELETE FROM chat
    WHERE key=?
      AND id NOT IN (SELECT id FROM chat WHERE key=? ORDER BY id DESC LIMIT ?)
  `).run(key, key, limit);
}

chatRouter.post('/api/chat/send', (req, res) => {
  const key = typeof req.body?.key === 'string' ? req.body.key : '';
  const parsed = parseGuestKey(key);
  if (!parsed) return res.status(400).json({ error: 'Некорректный ключ чата. Откройте чат заново.' });
  if (!applyGuestRequestRateLimit(req,res,'send',key,30)) return;

  const authorized = authorizeGuestThread(req, res, key);
  if (!authorized) return;
  const text = parseMessage(req.body);
  if (!text) return res.status(400).json({ error: 'Сообщение должно содержать от 1 до 2000 символов' });

  if (req.body.ctx !== undefined && req.body.ctx !== authorized.ctx) {
    return res.status(400).json({ error: 'Контекст чата не совпадает с ключом' });
  }
  if (req.body.human !== undefined && ![true, false, 0, 1].includes(req.body.human)) {
    return res.status(400).json({ error: 'Некорректный флаг вызова сотрудника' });
  }
  const human = req.body.human === true || req.body.human === 1;
  if (human && authorized.kind !== 'customer') {
    return res.status(403).json({ error: 'Чтобы позвать сотрудника, войдите в профиль' });
  }
  if (human && Number(req.user?.verified) !== 1 && !['cashier','dispatch','admin'].includes(req.user?.role)) {
    return res.status(403).json({
      error: 'Чтобы позвать сотрудника, подтвердите профиль через Telegram или сотрудника.',
      code: 'CHAT_VERIFICATION_REQUIRED'
    });
  }

  const operationId = req.body.client_message_id;
  if (!validChatOperationId(operationId)) return res.status(400).json({ error: 'Некорректный ключ сообщения' });
  if (!applyGuestWriteLimits(req, res, 'send', authorized, 10)) return;
  const accepted = db.transaction(() => {
    const actor = authorized.kind === 'anonymous' ? ['anonymous', authorized.tokenHash] : ['guest', authorized.ownerId];
    const operation = beginChatMessageOperation(db, key, actor, operationId, [text, human, authorized.ctx]);
    if (operation?.status) return operation;
    if (operation?.replayed) {
      const admission = admitAnonymousWrite(authorized,req,res,'send',10);
      if (admission) return admission;
      return { ...operation, state: supportState(key), notify: false };
    }
    const before = supportState(key);
    if (human && before !== 'waiting' && before !== 'human') {
      // Only new guest admissions consume capacity. Existing conversations are never
      // closed or truncated to make room, and trusted staff may still reopen an archive.
      const full = db.prepare(`
        SELECT 1 FROM chat_meta m WHERE m.ctx=? AND m.closed=0
          AND (m.staff_in=1 OR EXISTS (
            SELECT 1 FROM chat c WHERE c.key=m.key AND c.who='guest' AND c.human=1
          ))
        LIMIT 1 OFFSET ?
      `).get(authorized.ctx, MAX_ACTIVE_SUPPORT_THREADS_PER_BRAND - 1);
      if (full) return null;
    }
    const admission = admitAnonymousWrite(authorized,req,res,'send',10);
    if (admission) return admission;
    let messageText = text;
    if (human && before !== 'waiting' && before !== 'human') {
      const last = db.prepare(
        "SELECT text FROM chat WHERE key=? AND who='guest' AND human=0 ORDER BY id DESC LIMIT 1"
      ).get(key);
      if (last?.text) messageText = (last.text + String.fromCharCode(10) + '💬 ' + text).slice(0, MAX_MESSAGE_LENGTH);
    }

    const inserted = db.prepare('INSERT INTO chat(key,who,text,ts,human,read_s) VALUES(?,?,?,?,?,0)')
      .run(key, 'guest', messageText, nowISO(), human ? 1 : 0);
    db.prepare(`
      INSERT INTO chat_meta(key,closed,ctx) VALUES(?,0,?)
      ON CONFLICT(key) DO UPDATE SET closed=0, ctx=excluded.ctx
    `).run(key, authorized.ctx);
    // A waiting request must survive history retention until a member joins or closes it.
    if (before === 'waiting' && !human) {
      const marker = db.prepare("SELECT MAX(id) id FROM chat WHERE key=? AND who='guest' AND human=1").get(key)?.id;
      const cutoff = db.prepare('SELECT id FROM chat WHERE key=? ORDER BY id DESC LIMIT 1 OFFSET 499').get(key)?.id;
      if (marker && cutoff && marker < cutoff) {
        db.prepare("UPDATE chat SET human=1 WHERE id=(SELECT MAX(id) FROM chat WHERE key=? AND who='guest')").run(key);
      }
    }
    pruneThread(key);
    touchAnonymousWrite(authorized);

    const state = supportState(key);
    const wantsNotify = shouldNotifyStaffForGuestMessage({
      humanRequested: human,
      activeHumanRequest: state === 'waiting',
      staffConnected: state === 'human',
    });
    let notify = false;
    if (wantsNotify) {
      const now = Date.now();
      notify = db.prepare(`
        UPDATE chat_meta SET last_staff_notify_at=?
        WHERE key=? AND (last_staff_notify_at=0 OR last_staff_notify_at<=?)
      `).run(now, key, now - STAFF_PUSH_COOLDOWN_MS).changes === 1;
    }
    const messageId = Number(inserted.lastInsertRowid);
    commitChatMessageOperation(db, operation, messageId);
    return { messageText, state, messageId, notify };
  }).immediate();
  if (!accepted) {
    return res.status(503).json({
      error: 'Сейчас все сотрудники заняты. Попробуйте вызвать сотрудника позже.',
      code: 'CHAT_QUEUE_FULL'
    });
  }
  if (accepted.responseSent) return;
  if (accepted.status) return respondWriteFailure(res, accepted);
  if (accepted.notify) {
    const roles = staffRolesForChatContext(authorized.ctx);
    const staff = roles.length
      ? db.prepare('SELECT id, role FROM customers WHERE role IN (?,?)').all(...roles)
      : [];
    const base = process.env.APP_URL || 'https://friday.andcoffee.online';
    const kb = {
      inline_keyboard: [[{
        text: '💬 Открыть обращение',
        web_app: { url: base + '/?src=tg&brand=' + authorized.ctx + '&staffChat=' + encodeURIComponent(key) }
      }]]
    };
    for (const person of staff) {
      const notification = formatStaffChatNotification(authorized.ctx, accepted.messageText, {
        urgent: person.role === 'dispatch',
      });
      Promise.resolve(sendPush(person.id, notification, kb)).catch(() => {});
    }
  }
  res.json({ ok: true, state: accepted.state, messageId: accepted.messageId, ...(accepted.replayed ? { replayed: true } : {}) });
});

chatRouter.post('/api/chat/botlog', (req, res) => {
  const key = typeof req.body?.key === 'string' ? req.body.key : '';
  if (!parseGuestKey(key)) return res.status(400).json({ error: 'Некорректный ключ чата' });
  if (!applyGuestRequestRateLimit(req,res,'botlog',key,60)) return;

  const authorized = authorizeGuestThread(req, res, key);
  if (!authorized) return;
  const text = parseMessage(req.body);
  if (!text) return res.status(400).json({ error: 'Сообщение должно содержать от 1 до 2000 символов' });
  const operationId = req.body.client_message_id;
  if (!validChatOperationId(operationId)) return res.status(400).json({ error: 'Некорректный ключ сообщения' });
  if (!applyGuestWriteLimits(req, res, 'botlog', authorized, 20)) return;

  const accepted = db.transaction(() => {
    const actor = authorized.kind === 'anonymous' ? ['anonymous-botlog', authorized.tokenHash] : ['guest-botlog', authorized.ownerId];
    const operation = beginChatMessageOperation(db, key, actor, operationId, [text, authorized.ctx]);
    if (operation?.status) return operation;
    if (operation?.replayed) {
      const admission = admitAnonymousWrite(authorized,req,res,'botlog',20);
      if (admission) return admission;
      return { ok: true, messageId: operation.messageId, replayed: true };
    }
    const state = supportState(key);
    if (state === 'waiting' || state === 'human' || state === 'closed') {
      return { status: 409, error: state === 'closed' ? 'Чат закрыт' : 'Чат ведёт сотрудник', state };
    }
    const admission = admitAnonymousWrite(authorized,req,res,'botlog',20);
    if (admission) return admission;
    // The local knowledge base runs in the browser. Its submitted text is
    // customer-authored evidence, never a trusted server/assistant identity.
    db.prepare(`
      INSERT INTO chat_meta(key,closed,ctx) VALUES(?,0,?)
      ON CONFLICT(key) DO UPDATE SET ctx=excluded.ctx
    `).run(key, authorized.ctx);
    const inserted = db.prepare('INSERT INTO chat(key,who,text,ts,read_s) VALUES(?,?,?,?,0)')
      .run(key, 'guest_bot', text, nowISO());
    pruneThread(key);
    touchAnonymousWrite(authorized);
    const messageId = Number(inserted.lastInsertRowid);
    commitChatMessageOperation(db, operation, messageId);
    return { ok: true, messageId };
  }).immediate();
  if (accepted.responseSent) return;
  if (accepted.status) return respondWriteFailure(res, accepted);
  res.json(accepted);
});

chatRouter.get('/api/chat/thread', (req, res) => {
  const key = typeof req.query.key === 'string' ? req.query.key : '';
  if (!parseGuestKey(key)) return res.status(400).json({ error: 'Некорректный ключ чата' });
  if (!applyGuestRequestRateLimit(req,res,'thread',key,120)) return;

  const authorized = authorizeGuestThread(req, res, key);
  if (!authorized) return;
  // A thread exists only after the guest's first message. For an authorized owner an empty
  // history is a normal 200: a 404 here makes the browser log an error on every poll.

  const after = req.query.after === undefined ? 0 : Number(req.query.after);
  if (!Number.isSafeInteger(after) || after < 0) {
    return res.status(400).json({ error: 'Некорректный курсор чата' });
  }
  if (authorized.needsClaim) return res.json({ msgs: [] });
  if (!applyGuestThreadRateLimit(req, res, 'thread', key, 60)) return;
  const snapshot = db.transaction(() => {
    // Recheck the capability in the same SQLite snapshot as the transcript.
    // Another process may have expired/reclaimed the anonymous key meanwhile.
    if (authorized.kind === 'anonymous') {
      const current = db.prepare('SELECT token_hash FROM chat_access WHERE key=?').get(key);
      if (!current) return { msgs: [] };
      if (!safeHashEqual(current.token_hash, authorized.tokenHash)) return null;
    }
    const msgs = db.prepare(`
      SELECT id,CASE WHEN who='bot' THEN 'guest_bot' ELSE who END who,text,ts FROM chat
      WHERE key=? AND id>?
      ORDER BY id ASC
      LIMIT 100
    `).all(key, after);
    const state = supportState(key);
    return state ? { msgs, state } : { msgs };
  })();
  if (!snapshot) return res.status(403).json({ error: 'Нет доступа к этому чату' });
  res.json(snapshot);
});

chatRouter.get('/api/chat/list', chatGuard, (req, res) => {
  const showClosed = req.query.closed === '1';
  const role = req.user.role;
  const scope = role === 'dispatch' ? 'delivery' : role === 'cashier' ? 'coffee' : null;
  // Scope and eligibility precede the page cap; message IDs are globally unique.
  const cursor = req.query.beforeMid;
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
    return res.status(400).json({ error: 'Некорректный курсор обращений' });
  }
  const beforeMid = cursor === undefined ? null : Number(cursor);
  // Seek through latest-message candidates using the primary key. Only the
  // selected page is aggregated; do not group the entire chat history each poll.
  const cursorSql = beforeMid === null ? '' : ' AND c.id < ?';
  const cursorArgs = beforeMid === null ? [] : [beforeMid];
  const rows = db.prepare(`
    WITH page AS MATERIALIZED (
      SELECT c.key, c.id mid, IFNULL(m.ctx,'coffee') ctx
      FROM chat c LEFT JOIN chat_meta m ON m.key=c.key
      WHERE (? IS NULL OR IFNULL(m.ctx,'coffee') = ?)
        AND IFNULL(m.closed,0)=?
        AND NOT EXISTS (SELECT 1 FROM chat newer WHERE newer.key=c.key AND newer.id>c.id)
        AND (? = 1 OR IFNULL(m.staff_in,0)=1 OR EXISTS (
          SELECT 1 FROM chat h WHERE h.key=c.key AND h.who='guest' AND h.human=1
        ))${cursorSql}
      ORDER BY c.id DESC LIMIT 51
    ), summary AS (
      SELECT page.key, page.mid, page.ctx,
        SUM(CASE WHEN c.who='guest' AND c.read_s=0 THEN 1 ELSE 0 END) unread,
        MAX(CASE WHEN c.who='guest' THEN c.id END) latestGuestMessageId,
        MAX(CASE WHEN c.who='guest' AND c.human=1 THEN 1 ELSE 0 END) human,
        MAX(CASE WHEN c.who='guest' AND c.human=1 THEN c.id END) callId,
        MAX(c.ts) lastTs
      FROM page JOIN chat c ON c.key=page.key
      GROUP BY page.key, page.mid, page.ctx
    )
    SELECT summary.*, customers.name, call.ts callTs,
      (SELECT p.text FROM chat p WHERE p.key=summary.key AND p.who='guest' AND p.human=0
        AND p.id<summary.callId ORDER BY p.id DESC LIMIT 1) lastGuestText
    FROM summary LEFT JOIN customers ON customers.id=CASE
      WHEN substr(summary.key,-2) IN (':c', ':d') THEN substr(summary.key,1,length(summary.key)-2)
      ELSE summary.key END
    LEFT JOIN chat call ON call.id=summary.callId
    ORDER BY summary.mid DESC
  `).all(scope, scope, Number(showClosed), Number(showClosed), ...cursorArgs);
  const page = rows.slice(0, 50);
  const nextBeforeMid = rows.length > 50 ? page.at(-1).mid : null;
  const threads = page.map(row => ({
    key: row.key,
    name: row.name || 'Гость',
    unread: row.unread,
    latestGuestMessageId: row.latestGuestMessageId,
    human: row.human,
    ctx: row.ctx,
    callTs: row.callTs || '',
    lastGuest: row.lastGuestText ? String(row.lastGuestText).split('\\n💬 ').pop().slice(0,140) : '',
    lastTs: row.lastTs || ''
  }));
  threads.sort((a, b) => {
    if (a.human !== b.human) return b.human - a.human;
    if (a.human) return String(a.callTs).localeCompare(String(b.callTs));
    return String(b.lastTs).localeCompare(String(a.lastTs));
  });
  res.json({ threads, nextBeforeMid });
});

chatRouter.get('/api/chat/dialog', chatGuard, (req, res) => {
  const thread = getStaffThread(req, res, req.query.key);
  if (!thread) return;
  const state = supportState(thread.key);
  // A background refresh must never claim a new or reopened conversation.
  const observe = req.query.observe === '1';
  if (state === 'human' || (!observe && state !== 'closed')) {
    db.prepare("UPDATE chat SET read_s=1 WHERE key=? AND who='guest'").run(thread.key);
    if (state !== 'human') connectStaff(thread.key);
  }
  const msgs = db.prepare(`
    SELECT id,CASE WHEN who='bot' THEN 'guest_bot' ELSE who END who,text,ts FROM (
      SELECT id,who,text,ts FROM chat WHERE key=? ORDER BY id DESC LIMIT 200
    ) ORDER BY id ASC
  `).all(thread.key);
  res.json({ msgs, state: supportState(thread.key) });
});

chatRouter.post('/api/chat/reply', chatGuard, (req, res) => {
  const key = typeof req.body?.key === 'string' ? req.body.key : '';
  const text = parseMessage(req.body);
  if (!text) return res.status(400).json({ error: 'Сообщение должно содержать от 1 до 2000 символов' });
  const thread = getStaffThread(req, res, key);
  if (!thread) return;

  const operationId = req.body.client_message_id;
  if (!validChatOperationId(operationId)) return res.status(400).json({ error: 'Некорректный ключ сообщения' });
  const accepted = db.transaction(() => {
    const operation = beginChatMessageOperation(db, thread.key, ['staff', req.user.id], operationId, [text]);
    if (operation?.status || operation?.replayed) return operation;
    const state = supportState(thread.key);
    if (state === 'closed') return { status: 409, error: 'Сначала переоткройте чат' };
    if (state !== 'human') connectStaff(thread.key);
    const inserted = db.prepare('INSERT INTO chat(key,who,text,ts,read_g) VALUES(?,?,?,?,0)')
      .run(thread.key, 'staff', text, nowISO());
    pruneThread(thread.key);
    const messageId = Number(inserted.lastInsertRowid);
    commitChatMessageOperation(db, operation, messageId);
    return { messageId };
  }).immediate();
  if (accepted.status) return respondWriteFailure(res, accepted);
  if (accepted.replayed) return res.json({ ok: true, messageId: accepted.messageId, replayed: true });

  const customerKey = thread.key.match(/^(u[a-f0-9]{10}):[cd]$/);
  if (customerKey) {
    Promise.resolve(sendPush(
      customerKey[1],
      { title: thread.ctx === 'delivery' ? '💬 Ответ поддержки «Пятница»' : '💬 Вам ответили из «…и кофе»', text: text.slice(0, 80) }
    )).catch(() => {});
  }
  res.json({ ok: true, ...(operationId !== undefined ? { messageId: accepted.messageId } : {}) });
});

chatRouter.post('/api/chat/close', chatGuard, (req, res) => {
  const thread = getStaffThread(req, res, req.body?.key);
  if (!thread) return;

  if (supportState(thread.key) === 'closed') return res.json({ ok: true });
  db.prepare('UPDATE chat_meta SET closed=1, staff_in=0, staff_ever=1 WHERE key=?').run(thread.key);
  db.prepare("UPDATE chat SET human=0, read_s=1 WHERE key=? AND who='guest'").run(thread.key);
  db.prepare('INSERT INTO chat(key,who,text,ts,read_g) VALUES(?,?,?,?,0)')
    .run(thread.key, 'system', '✅ Чат закрыт. Бот Ника снова на связи.', nowISO());
  pruneThread(thread.key);
  res.json({ ok: true });
});

chatRouter.post('/api/chat/open', chatGuard, (req, res) => {
  const thread = getStaffThread(req, res, req.body?.key);
  if (!thread) return;
  if (supportState(thread.key) === 'closed') connectStaff(thread.key);
  res.json({ ok: true });
});

export default chatRouter;
