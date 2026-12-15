import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initOrderEtaOutboxSchema } from '../../server/db/order-eta-outbox-schema.js';
import { enqueueOrderEta, processOrderEtaOutboxOnce, readEtaDeliveryOrder } from '../../server/services/order-eta-outbox.js';

const NOW = 1_800_000_000_000;

function fixture(t) {
  const database = new Database(':memory:');
  t.after(() => database.close());
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE customers(id TEXT PRIMARY KEY);
    CREATE TABLE orders(id TEXT PRIMARY KEY,no INTEGER,cid TEXT,status TEXT,eta TEXT);
    INSERT INTO customers VALUES('buyer'),('other');
    INSERT INTO orders VALUES('order-1',901,'buyer','cook','');
  `);
  initOrderEtaOutboxSchema(database);
  const enqueue = (minutes, comment = '') => database.transaction(() => {
    database.prepare('UPDATE orders SET eta=? WHERE id=?').run('+' + minutes + ' мин','order-1');
    enqueueOrderEta(database, database.prepare('SELECT * FROM orders').get(), minutes, comment, NOW);
  })();
  const rows = () => database.prepare('SELECT id,state,minutes,comment FROM order_eta_outbox ORDER BY id').all();
  const render = (order, minutes, comment) => ({ notification: { text: minutes + ':' + comment }, keyboard: null });
  const process = (send, now = NOW) => processOrderEtaOutboxOnce({ database, send, render, clock: () => now });
  return { database, enqueue, rows, process };
}

test('latest ETA revision wins even when minutes are unchanged', async t => {
  const { enqueue, rows, process } = fixture(t);
  enqueue(35, 'old');
  enqueue(35, 'new');
  const calls = [];
  const send = async (cid, notification, keyboard, guard) => {
    calls.push(notification.text);
    assert.equal(cid, 'buyer');
    assert.equal(guard.kind, 'eta');
    assert.equal(guard.eventId, rows()[1].id);
    return { status: 'accepted' };
  };
  assert.equal(await process(send), true);
  assert.equal(await process(send), true);
  assert.equal(await process(send), false);
  assert.deepEqual(calls, ['35:new']);
  assert.deepEqual(rows().map(row => row.state), ['skipped','accepted']);
});

test('a later ETA supersedes a pending retry without repeating its old notification', async t => {
  const { enqueue, rows, process } = fixture(t);
  enqueue(20);
  assert.equal(await process(async () => ({ status: 'failed', errors: [{ retryable: true }] })), true);
  assert.equal(rows()[0].state, 'retry');
  enqueue(50);
  const calls = [];
  const send = async (cid, notification) => { calls.push(notification.text); return { status: 'accepted' }; };
  assert.equal(await process(send), true);
  assert.equal(await process(send, NOW + 30_000), true);
  assert.deepEqual(calls, ['50:']);
  assert.deepEqual(rows().map(row => row.state), ['skipped','accepted']);
});

test('ETA retry without newer revision remains deliverable', async t => {
  const { enqueue, rows, process } = fixture(t);
  enqueue(20);
  await process(async () => ({ status: 'failed', errors: [{ retryable: true }] }));
  assert.equal(await process(async () => { throw Error('too early'); }, NOW + 29_999), false);
  assert.equal(await process(async () => ({ status: 'accepted' }), NOW + 30_000), true);
  assert.equal(rows()[0].state, 'accepted');
});

test('terminal order or changed owner denies ETA delivery', async t => {
  const { database, enqueue, rows, process } = fixture(t);
  enqueue(20);
  const guard = { kind: 'eta', orderId: 'order-1', recipientId: 'buyer', eventId: rows()[0].id };
  assert.ok(readEtaDeliveryOrder(database, guard));
  database.exec("UPDATE orders SET status='done'");
  assert.equal(readEtaDeliveryOrder(database, guard), null);
  database.exec("UPDATE orders SET status='cook',cid='other'");
  assert.equal(readEtaDeliveryOrder(database, guard), null);
  let calls = 0;
  await process(async () => { calls++; });
  assert.equal(calls, 0);
  assert.equal(rows()[0].state, 'skipped');
});

test('deleting the original recipient cascades queued ETA revisions', t => {
  const { database, enqueue, rows } = fixture(t);
  enqueue(20);
  database.exec("DELETE FROM customers WHERE id='buyer'");
  assert.deepEqual(rows(), []);
});
