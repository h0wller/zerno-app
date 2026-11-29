import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  createOrderReviewRequest,
  applyOrderReviewRating,
  beginOrderReviewComment,
  skipOrderReviewComment,
  saveOrderReviewComment,
} from '../../server/domain/order-reviews.js';

function setup() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers(id TEXT PRIMARY KEY, tg TEXT, notify_tg INTEGER, role TEXT);
    CREATE TABLE order_reviews(
      id TEXT PRIMARY KEY, order_id TEXT UNIQUE NOT NULL, order_no INTEGER NOT NULL,
      customer_id TEXT NOT NULL, telegram_id TEXT, brand TEXT NOT NULL,
      callback_token TEXT UNIQUE, rating INTEGER, comment TEXT, state TEXT NOT NULL,
      is_valid INTEGER NOT NULL DEFAULT 1, is_counted INTEGER NOT NULL DEFAULT 1,
      expires_at INTEGER NOT NULL, lease_until INTEGER, next_attempt_at INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, rating_at TEXT, completed_at TEXT
    );
  `);
  db.prepare('INSERT INTO customers(id,tg,notify_tg,role) VALUES(?,?,?,?)')
    .run('customer-1', '70001', 1, 'guest');
  return db;
}

const now = new Date('2026-11-29T12:00:00.000Z');

function order(overrides = {}) {
  return {
    id: 'order-1', no: 41, cid: 'customer-1', status: 'done',
    by_staff: 0, items: '[{"id":"pizza","name":"Пицца","qty":1}]', total: 1000,
    ...overrides,
  };
}

test('eligible completed orders create one Telegram review request and snapshot the linked chat', () => {
  const db = setup();
  const first = createOrderReviewRequest(db, order(), { now, token: 'a'.repeat(24) });
  const duplicate = createOrderReviewRequest(db, order(), { now, token: 'b'.repeat(24) });
  assert.equal(first.created, true);
  assert.equal(first.state, 'queued');
  assert.equal(first.telegramId, '70001');
  assert.equal(duplicate.created, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_reviews').get().n, 1);
  db.close();
});

test('staff, malformed and cancelled orders are not invited to review', () => {
  for (const [candidate, state] of [
    [order({ by_staff: 1 }), 'skipped_ineligible'],
    [order({ items: 'not-json' }), 'skipped_ineligible'],
    [order({ items: '[]' }), 'skipped_ineligible'],
    [order({ status: 'cancel' }), 'skipped_ineligible'],
  ]) {
    const db = setup();
    const result = createOrderReviewRequest(db, candidate, { now, token: 'c'.repeat(24) });
    assert.equal(result.state, state);
    db.close();
  }
});

test('missing Telegram link and disabled Telegram consent are persisted as skipped states', () => {
  const db = setup();
  db.prepare('UPDATE customers SET tg=NULL WHERE id=?').run('customer-1');
  assert.equal(createOrderReviewRequest(db, order(), { now, token: 'd'.repeat(24) }).state, 'skipped_unlinked');
  db.prepare('UPDATE customers SET tg=?, notify_tg=0 WHERE id=?').run('70001', 'customer-1');
  assert.equal(createOrderReviewRequest(db, order({ id: 'order-2' }), { now, token: 'e'.repeat(24) }).state, 'skipped_disabled');
  db.close();
});

test('rating is bound to the saved Telegram user, valid for seven days and accepted once', () => {
  const db = setup();
  createOrderReviewRequest(db, order(), { now, token: 'f'.repeat(24) });
  db.prepare("UPDATE order_reviews SET state='sent' WHERE order_id='order-1'").run();

  assert.equal(applyOrderReviewRating(db, 'f'.repeat(24), '99999', 5, now).status, 'forbidden');
  assert.equal(applyOrderReviewRating(db, 'f'.repeat(24), '70001', 6, now).status, 'invalid_rating');
  assert.equal(applyOrderReviewRating(db, 'f'.repeat(24), '70001', 4, now).status, 'accepted');
  assert.equal(applyOrderReviewRating(db, 'f'.repeat(24), '70001', 5, now).status, 'already_rated');
  db.close();
});

test('expired review links cannot be rated', () => {
  const db = setup();
  createOrderReviewRequest(db, order(), { now, token: '1'.repeat(24) });
  db.prepare("UPDATE order_reviews SET state='sent' WHERE order_id='order-1'").run();
  const afterExpiry = new Date(now.getTime() + 8 * 86400_000);
  assert.equal(applyOrderReviewRating(db, '1'.repeat(24), '70001', 5, afterExpiry).status, 'expired');
  db.close();
});

test('comment can only be submitted after explicit opt-in, and can be skipped', () => {
  const db = setup();
  createOrderReviewRequest(db, order(), { now, token: '2'.repeat(24) });
  db.prepare("UPDATE order_reviews SET state='sent' WHERE order_id='order-1'").run();
  assert.equal(applyOrderReviewRating(db, '2'.repeat(24), '70001', 5, now).status, 'accepted');

  assert.equal(beginOrderReviewComment(db, '2'.repeat(24), '70001', now).status, 'accepted');
  assert.equal(saveOrderReviewComment(db, '70001', 'Отлично!', now).status, 'saved');
  assert.equal(db.prepare('SELECT comment,state FROM order_reviews WHERE order_id=?').get('order-1').comment, 'Отлично!');

  createOrderReviewRequest(db, order({ id: 'order-2', no: 42 }), { now, token: '3'.repeat(24) });
  db.prepare("UPDATE order_reviews SET state='sent' WHERE order_id='order-2'").run();
  assert.equal(applyOrderReviewRating(db, '3'.repeat(24), '70001', 4, now).status, 'accepted');
  assert.equal(beginOrderReviewComment(db, '3'.repeat(24), '70001', now).status, 'accepted');
  assert.equal(skipOrderReviewComment(db, '3'.repeat(24), '70001', now).status, 'skipped');
  db.close();
});

test('a customer can rate a message delivered before the server recorded an uncertain response', () => {
  const db = setup();
  createOrderReviewRequest(db, order(), { now, token: '4'.repeat(24) });
  db.prepare("UPDATE order_reviews SET state='uncertain' WHERE order_id='order-1'").run();
  assert.equal(applyOrderReviewRating(db, '4'.repeat(24), '70001', 5, now).status, 'accepted');
  assert.equal(db.prepare('SELECT rating,state FROM order_reviews WHERE order_id=?').get('order-1').state, 'comment_prompt');
  db.close();
});
