import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createOrderReviewRequest } from '../../server/domain/order-reviews.js';
import { processOrderReviewOutboxOnce } from '../../server/services/order-review-outbox.js';

function setup() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers(id TEXT PRIMARY KEY, tg TEXT, notify_tg INTEGER);
    CREATE TABLE order_reviews(
      id TEXT PRIMARY KEY, order_id TEXT UNIQUE NOT NULL, order_no INTEGER NOT NULL,
      customer_id TEXT NOT NULL, telegram_id TEXT, brand TEXT NOT NULL,
      callback_token TEXT UNIQUE, rating INTEGER, comment TEXT, state TEXT NOT NULL,
      is_valid INTEGER NOT NULL DEFAULT 1, is_counted INTEGER NOT NULL DEFAULT 1,
      expires_at INTEGER NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0, lease_until INTEGER,
      message_id INTEGER, last_error_code TEXT, last_error TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, rating_at TEXT, completed_at TEXT
    );
    CREATE TABLE order_review_attempts(
      id INTEGER PRIMARY KEY AUTOINCREMENT, review_id TEXT NOT NULL,
      attempt_no INTEGER NOT NULL, status TEXT NOT NULL, error_code TEXT,
      error_message TEXT, started_at TEXT NOT NULL, finished_at TEXT,
      UNIQUE(review_id, attempt_no)
    );
    INSERT INTO customers(id,tg,notify_tg) VALUES('customer-1','70001',1);
  `);
  return db;
}

function queueReview(db, id = 'order-1') {
  return createOrderReviewRequest(db, {
    id, no: 41, cid: 'customer-1', status: 'done', by_staff: 0,
    items: '[{"id":"pizza","name":"Пицца","qty":1}]', total: 1000,
  }, { now: new Date('2026-11-29T12:00:00.000Z'), token: 'a'.repeat(24) });
}

test('outbox persists accepted Telegram delivery and attempt result', async () => {
  const db = setup();
  queueReview(db);
  let payload;
  const result = await processOrderReviewOutboxOnce({
    database: db,
    nowMs: Date.parse('2026-11-29T12:01:00.000Z'),
    send: async (chatId, text, markup) => {
      payload = { chatId, text, markup };
      return { ok: true, messageId: 909 };
    },
  });
  assert.deepEqual(result, { processed: true, state: 'sent' });
  assert.equal(payload.chatId, '70001');
  assert.match(payload.text, /заказ №41/i);
  assert.equal(payload.markup.inline_keyboard[0].length, 5);
  assert.equal(db.prepare('SELECT state,message_id,attempt_count FROM order_reviews').get().state, 'sent');
  assert.equal(db.prepare('SELECT message_id FROM order_reviews').get().message_id, 909);
  assert.equal(db.prepare('SELECT status FROM order_review_attempts').get().status, 'accepted');
  db.close();
});

test('uncertain network result is persisted and scheduled for a later retry', async () => {
  const db = setup();
  queueReview(db);
  const nowMs = Date.parse('2026-11-29T12:01:00.000Z');
  const result = await processOrderReviewOutboxOnce({
    database: db, nowMs,
    send: async () => ({ ok: false, reason: 'network_error', error: 'socket closed after request' }),
  });
  const review = db.prepare('SELECT state,next_attempt_at,last_error_code FROM order_reviews').get();
  assert.equal(result.state, 'uncertain');
  assert.equal(review.state, 'uncertain');
  assert.ok(review.next_attempt_at > nowMs);
  assert.equal(review.last_error_code, 'TELEGRAM_NETWORK_ERROR');
  assert.equal(db.prepare('SELECT status FROM order_review_attempts').get().status, 'unknown');
  db.close();
});

test('outbox rechecks Telegram opt-in immediately before external delivery', async () => {
  const db = setup();
  queueReview(db);
  db.prepare('UPDATE customers SET notify_tg=0 WHERE id=?').run('customer-1');
  let sendCount = 0;
  const result = await processOrderReviewOutboxOnce({
    database: db,
    nowMs: Date.parse('2026-11-29T12:01:00.000Z'),
    send: async () => { sendCount += 1; return { ok: true, messageId: 1 }; },
  });
  assert.equal(result.state, 'skipped_disabled');
  assert.equal(sendCount, 0);
  assert.equal(db.prepare('SELECT state FROM order_reviews').get().state, 'skipped_disabled');
  assert.equal(db.prepare('SELECT status FROM order_review_attempts').get().status, 'skipped');
  db.close();
});

test('a rating received during an in-flight send prevents a later retry of that order', async () => {
  const db = setup();
  const token = 'a'.repeat(24);
  queueReview(db);
  const result = await processOrderReviewOutboxOnce({
    database: db,
    nowMs: Date.parse('2026-11-29T12:01:00.000Z'),
    send: async () => {
      const { applyOrderReviewRating } = await import('../../server/domain/order-reviews.js');
      const rating = applyOrderReviewRating(db, token, '70001', 5, new Date('2026-11-29T12:01:01.000Z'));
      assert.equal(rating.status, 'accepted');
      return { ok: true, messageId: 910 };
    },
  });
  assert.equal(result.state, 'sent');
  assert.equal(db.prepare('SELECT state FROM order_reviews').get().state, 'comment_prompt');
  const second = await processOrderReviewOutboxOnce({
    database: db,
    nowMs: Date.parse('2026-11-29T12:05:00.000Z'),
    send: async () => { throw new Error('must not resend after a rating'); },
  });
  assert.equal(second.processed, false);
  db.close();
});


test('outbox persists a safe Telegram transport code for uncertain delivery', async () => {
  const db = setup();
  queueReview(db);
  const nowMs = Date.parse('2026-11-29T12:01:00.000Z');

  const result = await processOrderReviewOutboxOnce({
    database: db,
    nowMs,
    send: async () => ({
      ok: false,
      reason: 'network_error',
      code: 'ECONNRESET',
      error: 'Telegram network request failed',
    }),
  });

  const review = db.prepare('SELECT state,last_error_code,last_error FROM order_reviews').get();
  assert.equal(result.state, 'uncertain');
  assert.equal(review.state, 'uncertain');
  assert.equal(review.last_error_code, 'ECONNRESET');
  assert.equal(review.last_error, 'Telegram network request failed');
  db.close();
});

test('outbox never persists an untrusted Telegram Bot API description', async () => {
  const db = setup();
  queueReview(db);
  const secretDescription = 'PRIVATE_PROVIDER_DESCRIPTION_789';
  const result = await processOrderReviewOutboxOnce({
    database: db,
    nowMs: Date.parse('2026-11-29T12:01:00.000Z'),
    send: async () => ({
      ok: false,
      reason: 'telegram_api_error',
      code: 403,
      error: secretDescription,
    }),
  });

  assert.equal(result.state, 'failed');
  const review = db.prepare(
    'SELECT state,last_error_code,last_error FROM order_reviews'
  ).get();
  assert.equal(review.state, 'failed');
  assert.equal(review.last_error_code, 'TELEGRAM_HTTP_403');
  assert.equal(review.last_error, 'Telegram Bot API request failed');
  const attempt = db.prepare(
    'SELECT error_code,error_message FROM order_review_attempts'
  ).get();
  assert.equal(attempt.error_code, 'TELEGRAM_HTTP_403');
  assert.equal(attempt.error_message, 'Telegram Bot API request failed');
  assert.doesNotMatch(JSON.stringify({ review, attempt }), /PRIVATE_PROVIDER_DESCRIPTION_789/);
  db.close();
});
