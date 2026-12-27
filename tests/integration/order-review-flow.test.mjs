import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { getOrderReminderState } from '../../public/app/core/order-reminder-policy.js';
import { getDeliveryDays } from '../../server/domain/delivery-hours.js';
import { getKaliningradDayStartIso } from '../../server/domain/order-delay.js';

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

const port = await reservePort();
const base = 'http://127.0.0.1:' + port;
const dbPath = path.join(os.tmpdir(), 'zerno-order-review-' + randomUUID() + '.db');
const root = path.resolve(import.meta.dirname, '../..');
let child;
let db;
let serverOutput = '';
const webhookSecret = 'order-review-test-webhook-secret';

async function request(route, options = {}) {
  const response = await fetch(base + '/api' + route, {
    method: options.method || 'GET',
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: 'Bearer ' + options.token } : {}),
      ...(options.webhook ? { 'x-telegram-bot-api-secret-token': webhookSecret } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let json = {};
  try { json = await response.json(); } catch {}
  return { status: response.status, json };
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('Timed out: ' + message);
}

function addCustomer({ id, phone, role, tg = null, notify = 1, token }) {
  const ts = new Date().toISOString();
  db.prepare(`
    INSERT INTO customers(id,name,phone,verified,role,tg,notify_tg,notify_web,created_at)
    VALUES(?,?,?,1,?,?,?,1,?)
  `).run(id, id, phone, role, tg, notify, ts);
  db.prepare(`
    INSERT INTO tokens(token,kind,ref,ts,expires_at)
    VALUES(?,'user',?,?,?)
  `).run(token, id, ts, Date.now() + 86400000);
}

function addOrder({ id, no, cid, byStaff = 0, status = 'cook', createdAt, statusChangedAt }) {
  const now = new Date().toISOString();
  const created = createdAt || now;
  const statusAt = statusChangedAt || created;
  db.prepare(`
    INSERT INTO orders(
      id,no,cid,name,phone,method,place,addr,slot,pay,comment,items,total,
      discount,fee,gifts,is_preorder,preorder_date,by_staff,status,created,updated,status_changed_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'',?,?,?,?,?)
  `).run(
    id, no, cid, 'Review Guest', '+7 900 500-00-01', 'pickup', '', '',
    'asap', 'card', '', JSON.stringify([{ id: 'pizza', name: 'Пицца', qty: 1 }]),
    1000, 0, 0, '[]', byStaff, status, created, created, statusAt,
  );
}

async function waitForReview(orderId, state) {
  await waitFor(() => {
    const row = db.prepare('SELECT state FROM order_reviews WHERE order_id=?').get(orderId);
    return row && (Array.isArray(state) ? state.includes(row.state) : row.state === state);
  }, 'review state for ' + orderId);
  return db.prepare('SELECT * FROM order_reviews WHERE order_id=?').get(orderId);
}

async function sendCallback(chatId, callbackData, callbackId, senderId = chatId) {
  return request('/tg/webhook', {
    method: 'POST',
    webhook: true,
    body: {
      update_id: 900000 + callbackId,
      callback_query: {
        id: String(callbackId),
        from: { id: Number(senderId) },
        message: { message_id: 77, chat: { id: Number(chatId), type: 'private' } },
        data: callbackData,
      },
    },
  });
}

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DB_PATH: dbPath,
      PORT: String(port),
      TELEGRAM_BOT_TOKEN: '',
      TG_WEBHOOK_SECRET: webhookSecret,
      SMS_AUTH_ENABLED: 'false',
      ADMIN_CODE: 'integration-order-review-admin-2026',
      DISPATCH_CODE: 'integration-order-review-dispatch-2026',
      CASHIER_CODE: 'integration-order-review-cashier-2026',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => { serverOutput += chunk.toString(); });
  child.stderr.on('data', chunk => { serverOutput += chunk.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Server exited: ' + serverOutput);
    try {
      const ready = await fetch(base + '/api/ready');
      if (ready.ok) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  db = new Database(dbPath);

  addCustomer({ id: 'review-customer', phone: '+7 900 500-00-01', role: 'guest', tg: '70001', token: 'review-customer-session' });
  addCustomer({ id: 'review-unlinked', phone: '+7 900 500-00-02', role: 'guest', token: 'review-unlinked-session' });
  addCustomer({ id: 'review-disabled', phone: '+7 900 500-00-03', role: 'guest', tg: '70003', notify: 0, token: 'review-disabled-session' });
  addCustomer({ id: 'review-dispatcher', phone: '+7 900 500-00-04', role: 'dispatch', token: 'review-dispatcher-session' });
  addCustomer({ id: 'review-admin', phone: '+7 900 500-00-05', role: 'admin', token: 'review-admin-session' });
  addOrder({ id: 'review-order-done', no: 701, cid: 'review-customer' });
  addOrder({ id: 'review-order-cancel', no: 702, cid: 'review-customer' });
  addOrder({ id: 'review-order-staff', no: 703, cid: 'review-dispatcher', byStaff: 1 });
  addOrder({ id: 'review-order-unlinked', no: 704, cid: 'review-unlinked' });
  addOrder({ id: 'review-order-disabled', no: 705, cid: 'review-disabled' });
  addOrder({ id: 'review-order-rollback', no: 706, cid: 'review-customer' });

});

after(async () => {
  if (db) db.close();
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 4000))]);
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch {}
  }
});

// Delay routes intentionally select today's active orders. The old setup
// seeded orders 45/70 minutes ago, so shortly after Kaliningrad midnight
// the row was yesterday's and the bulk route correctly left it unchanged.
function addTodayStageOrder({id,no,status,createdAgeMin,stageAgeMin}) {
  const now=Date.now();
  const today=getDeliveryDays(new Date(now),1)[0].date;
  const dayStart=Date.parse(getKaliningradDayStartIso(today));
  const created=Math.max(dayStart,now-createdAgeMin*60_000);
  const since=Math.max(created,now-stageAgeMin*60_000);
  addOrder({id,no,cid:'review-customer',status,createdAt:new Date(created).toISOString(),statusChangedAt:new Date(since).toISOString()});
}

test('individual ETA delay preserves the active stage timestamp', async () => {
  addTodayStageOrder({id:'stage-delay-individual',no:707,status:'cook',createdAgeMin:45,stageAgeMin:40});
  const before = db.prepare(
    'SELECT status, created, updated, status_changed_at, eta FROM orders WHERE id=?'
  ).get('stage-delay-individual');
  const response = await request('/orders/stage-delay-individual/delay', {
    method: 'POST', token: 'review-dispatcher-session', body: { min: 15 },
  });
  assert.equal(response.status, 200, JSON.stringify(response.json));

  const after = db.prepare(
    'SELECT status, created, updated, status_changed_at, eta FROM orders WHERE id=?'
  ).get('stage-delay-individual');
  assert.equal(after.status, before.status);
  assert.equal(after.status_changed_at, before.status_changed_at);
  assert.notEqual(after.updated, before.updated);
  assert.equal(after.eta,'+15 мин');
  const reminder = getOrderReminderState(after, Date.parse(before.status_changed_at)+40*60_000);
  assert.equal(reminder.elapsedMs,40*60_000);
  assert.equal(reminder.level, 'overdue');
});

test('delay-all preserves each active order stage timestamp', async () => {
  addTodayStageOrder({id:'stage-delay-all',no:708,status:'way',createdAgeMin:70,stageAgeMin:60});
  const before = db.prepare(
    'SELECT status, created, updated, status_changed_at, eta FROM orders WHERE id=?'
  ).get('stage-delay-all');
  const response = await request('/orders/delay-all', {
    method: 'POST', token: 'review-dispatcher-session', body: { min: 30 },
  });
  assert.equal(response.status, 200, JSON.stringify(response.json));
  assert.ok(response.json.count >= 1);

  const after = db.prepare(
    'SELECT status, created, updated, status_changed_at, eta FROM orders WHERE id=?'
  ).get('stage-delay-all');
  assert.equal(after.status, before.status);
  assert.equal(after.status_changed_at, before.status_changed_at);
  assert.notEqual(after.updated, before.updated);
  assert.equal(after.eta,'+30 мин');
  const reminder = getOrderReminderState(after, Date.parse(before.status_changed_at)+60*60_000);
  assert.equal(reminder.elapsedMs,60*60_000);
  assert.equal(reminder.level, 'overdue');
});

test('only a new successful done transition creates one eligible order review request', async () => {
  const dispatcherToken = 'review-dispatcher-session';
  const initialStageAt = db.prepare('SELECT status_changed_at FROM orders WHERE id=?').get('review-order-done').status_changed_at;
  const first = await request('/orders/review-order-done/status', {
    method: 'POST', token: dispatcherToken, body: { status: 'done' },
  });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const completedOrder = db.prepare('SELECT updated, status_changed_at FROM orders WHERE id=?').get('review-order-done');
  assert.notEqual(completedOrder.status_changed_at, initialStageAt);
  assert.equal(completedOrder.status_changed_at, completedOrder.updated);
  const review = await waitForReview('review-order-done', ['queued', 'sending', 'retry', 'uncertain']);
  assert.equal(review.customer_id, 'review-customer');
  assert.equal(review.telegram_id, '70001');
  assert.equal(review.order_no, 701);
  assert.equal(review.brand, 'delivery');

  const replay = await request('/orders/review-order-done/status', {
    method: 'POST', token: dispatcherToken, body: { status: 'done' },
  });
  assert.equal(replay.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_reviews WHERE order_id=?').get('review-order-done').n, 1);

  assert.equal((await request('/orders/review-order-cancel/status', {
    method: 'POST', token: dispatcherToken, body: { status: 'cancel' },
  })).status, 200);
  assert.equal((await request('/orders/review-order-staff/status', {
    method: 'POST', token: dispatcherToken, body: { status: 'done' },
  })).status, 200);
  assert.equal((await request('/orders/review-order-unlinked/status', {
    method: 'POST', token: dispatcherToken, body: { status: 'done' },
  })).status, 200);
  assert.equal((await request('/orders/review-order-disabled/status', {
    method: 'POST', token: dispatcherToken, body: { status: 'done' },
  })).status, 200);

  await waitFor(() => db.prepare('SELECT COUNT(*) AS n FROM order_reviews').get().n === 4, 'all completed order rows persisted');
  assert.equal(db.prepare('SELECT state FROM order_reviews WHERE order_id=?').get('review-order-cancel'), undefined);
  assert.equal(db.prepare('SELECT state FROM order_reviews WHERE order_id=?').get('review-order-staff').state, 'skipped_ineligible');
  assert.equal(db.prepare('SELECT state FROM order_reviews WHERE order_id=?').get('review-order-unlinked').state, 'skipped_unlinked');
  assert.equal(db.prepare('SELECT state FROM order_reviews WHERE order_id=?').get('review-order-disabled').state, 'skipped_disabled');
});

test('review callbacks reject another Telegram user and accept one rating plus optional comment', async () => {
  const review = db.prepare('SELECT * FROM order_reviews WHERE order_id=?').get('review-order-done');
  db.prepare("UPDATE order_reviews SET state='sent' WHERE id=?").run(review.id);

  await sendCallback('99999', 'orv:' + review.callback_token + ':5', 1, '99999');
  await waitFor(() => db.prepare('SELECT rating FROM order_reviews WHERE id=?').get(review.id).rating === null, 'foreign callback rejected');

  await sendCallback('70001', 'orv:' + review.callback_token + ':5', 2);
  await waitFor(() => db.prepare('SELECT rating FROM order_reviews WHERE id=?').get(review.id).rating === 5, 'owner rating persisted');
  await sendCallback('70001', 'orv:' + review.callback_token + ':4', 3);
  await waitFor(() => db.prepare('SELECT rating FROM order_reviews WHERE id=?').get(review.id).rating === 5, 'duplicate rating ignored');

  await sendCallback('70001', 'orc:' + review.callback_token, 4);
  await waitFor(() => db.prepare('SELECT state FROM order_reviews WHERE id=?').get(review.id).state === 'comment_input', 'comment input selected');

  await request('/tg/webhook', {
    method: 'POST',
    webhook: true,
    body: {
      update_id: 900010,
      message: {
        message_id: 88,
        from: { id: 70001 },
        chat: { id: 70001, type: 'private' },
        text: 'Очень вкусно, спасибо!',
      },
    },
  });
  await waitFor(() => db.prepare('SELECT comment FROM order_reviews WHERE id=?').get(review.id).comment === 'Очень вкусно, спасибо!', 'comment persisted');
  assert.equal(db.prepare('SELECT state FROM order_reviews WHERE id=?').get(review.id).state, 'completed');
});

test('review list and order details are admin-only', async () => {
  const reviewRow = db.prepare('SELECT id FROM order_reviews WHERE order_id=?').get('review-order-done');
  db.prepare('UPDATE order_reviews SET rating_at=? WHERE id=?')
    .run('2026-11-28T22:30:00.000Z', reviewRow.id);
  const kaliningradDay = await request('/admin/reviews?from=2026-11-29&to=2026-11-29', {
    token: 'review-admin-session',
  });
  assert.equal(kaliningradDay.status, 200);
  assert.equal(kaliningradDay.json.reviews.length, 1, '00:30 on 29 Nov in Kaliningrad belongs to the selected date');

  const guest = await request('/admin/reviews', { token: 'review-customer-session' });
  const dispatcher = await request('/admin/reviews', { token: 'review-dispatcher-session' });
  const admin = await request('/admin/reviews', { token: 'review-admin-session' });
  assert.equal(guest.status, 403);
  assert.equal(dispatcher.status, 403);
  assert.equal(admin.status, 200, JSON.stringify(admin.json));
  assert.equal(admin.json.reviews.length, 1);
  assert.equal(admin.json.reviews[0].rating, 5);
  assert.equal(admin.json.reviews[0].hasComment, true);
  assert.equal(admin.json.summary.average, 5);

  const detail = await request('/admin/reviews/' + admin.json.reviews[0].id, { token: 'review-admin-session' });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.order.no, 701);
  assert.equal(detail.json.order.items[0].name, 'Пицца');
  assert.equal((await request('/admin/reviews/' + admin.json.reviews[0].id, { token: 'review-dispatcher-session' })).status, 403);
});


test('review enqueue failure rolls back the done status transition', async () => {
  db.exec(`
    CREATE TRIGGER fail_order_review_insert
    BEFORE INSERT ON order_reviews
    BEGIN
      SELECT RAISE(ABORT, 'forced review enqueue failure');
    END;
  `);
  const result = await request('/orders/review-order-rollback/status', {
    method: 'POST', token: 'review-dispatcher-session', body: { status: 'done' },
  });
  db.exec('DROP TRIGGER fail_order_review_insert');
  assert.equal(result.status, 500, JSON.stringify(result.json));
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get('review-order-rollback').status, 'cook');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_reviews WHERE order_id=?').get('review-order-rollback').n, 0);
});

test('delay-all rolls back every ETA when a later eligible order update fails', async () => {
  addOrder({ id: 'atomic-delay-first', no: 901, cid: 'review-customer' });
  addOrder({ id: 'atomic-delay-second', no: 902, cid: 'review-customer' });
  const snapshot = () => db.prepare(
    "SELECT id, eta, updated, status_changed_at FROM orders WHERE id IN ('atomic-delay-first','atomic-delay-second') ORDER BY no"
  ).all();
  const before = snapshot();

  db.exec(`
    CREATE TRIGGER fail_second_delay_update
    BEFORE UPDATE OF eta ON orders
    WHEN OLD.id = 'atomic-delay-second'
    BEGIN
      SELECT RAISE(ABORT, 'forced second ETA update failure');
    END;
  `);
  try {
    const response = await request('/orders/delay-all', {
      method: 'POST', token: 'review-dispatcher-session', body: { min: 45 },
    });
    assert.equal(response.status, 500, JSON.stringify(response.json));
    assert.deepEqual(snapshot(), before, 'a failed batch must not persist any ETA changes');
  } finally {
    db.exec('DROP TRIGGER fail_second_delay_update');
  }

  const response = await request('/orders/delay-all', {
    method: 'POST', token: 'review-dispatcher-session', body: { min: 45 },
  });
  assert.equal(response.status, 200, JSON.stringify(response.json));
  assert.ok(response.json.count >= 2);
  assert.deepEqual(snapshot().map(row => row.eta), ['+45 мин', '+45 мин']);
  assert.deepEqual(snapshot().map(row => row.status_changed_at), before.map(row => row.status_changed_at));
});

test('status changes and durable notification events commit or roll back together', async () => {
  addOrder({ id: 'status-outbox-atomic', no: 903, cid: 'review-customer' });
  db.exec(`
    CREATE TRIGGER fail_status_notification_enqueue
    BEFORE INSERT ON order_status_outbox
    WHEN NEW.order_id = 'status-outbox-atomic'
    BEGIN
      SELECT RAISE(ABORT, 'forced notification enqueue failure');
    END;
  `);
  try {
    const result = await request('/orders/status-outbox-atomic/status', {
      method: 'POST', token: 'review-dispatcher-session', body: { status: 'cancel' },
    });
    assert.equal(result.status, 500);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get('status-outbox-atomic').status, 'cook');
  } finally {
    db.exec('DROP TRIGGER fail_status_notification_enqueue');
  }
  const result = await request('/orders/status-outbox-atomic/status', {
    method: 'POST', token: 'review-dispatcher-session', body: { status: 'cancel' },
  });
  assert.equal(result.status, 200);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get('status-outbox-atomic').status, 'cancel');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_status_outbox WHERE order_id=? AND order_status='cancel'").get('status-outbox-atomic').n, 1);
  const replay = await request('/orders/status-outbox-atomic/status', {
    method: 'POST', token: 'review-dispatcher-session', body: { status: 'cancel' },
  });
  assert.equal(replay.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_status_outbox WHERE order_id=?').get('status-outbox-atomic').n, 1);
});

test('single and bulk ETA changes roll back when durable notification enqueue fails', async () => {
  addOrder({ id: 'eta-outbox-first', no: 904, cid: 'review-customer' });
  addOrder({ id: 'eta-outbox-second', no: 905, cid: 'review-customer' });
  const snapshot = () => db.prepare('SELECT id,eta,updated,status_changed_at FROM orders ORDER BY id').all();
  const events = () => db.prepare('SELECT id,order_id,customer_id,minutes,comment FROM order_eta_outbox ORDER BY id').all();
  const before = snapshot();
  const beforeEvents = events();
  db.exec(`
    CREATE TRIGGER fail_eta_notification_enqueue BEFORE INSERT ON order_eta_outbox
    WHEN NEW.order_id = 'eta-outbox-second'
    BEGIN SELECT RAISE(ABORT, 'forced ETA enqueue failure'); END;
  `);
  try {
    for (const route of ['/orders/eta-outbox-second/delay', '/orders/delay-all']) {
      const result = await request(route, {
        method: 'POST', token: 'review-dispatcher-session', body: { min: 35, comment: 'Synthetic reason' },
      });
      assert.equal(result.status, 500);
      assert.deepEqual(snapshot(), before);
      assert.deepEqual(events(), beforeEvents);
    }
  } finally {
    db.exec('DROP TRIGGER fail_eta_notification_enqueue');
  }
  const single = await request('/orders/eta-outbox-first/delay', {
    method: 'POST', token: 'review-dispatcher-session', body: { min: 35, comment: 'Synthetic reason' },
  });
  assert.equal(single.status, 200);
  assert.deepEqual(events().filter(row => row.order_id === 'eta-outbox-first').map(({ customer_id, minutes, comment }) => ({ customer_id, minutes, comment })), [
    { customer_id: 'review-customer', minutes: 35, comment: 'Synthetic reason' },
  ]);
  assert.equal(db.prepare("SELECT eta FROM orders WHERE id='eta-outbox-first'").get().eta, '+35 мин');
  const batch = await request('/orders/delay-all', {
    method: 'POST', token: 'review-dispatcher-session', body: { min: 50 },
  });
  assert.equal(batch.status, 200);
  const latest = db.prepare("SELECT order_id,minutes FROM order_eta_outbox WHERE order_id IN ('eta-outbox-first','eta-outbox-second') AND minutes=50 ORDER BY order_id").all();
  assert.deepEqual(latest, [{ order_id: 'eta-outbox-first', minutes: 50 }, { order_id: 'eta-outbox-second', minutes: 50 }]);
  assert.deepEqual(snapshot().map(row => row.status_changed_at), before.map(row => row.status_changed_at));
});
