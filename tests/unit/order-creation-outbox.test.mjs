import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initOrderCreationOutboxSchema } from '../../server/db/order-creation-outbox-schema.js';
import { enqueueOrderCreation, processOrderCreationOutboxOnce, readCreationDeliveryOrder } from '../../server/services/order-creation-outbox.js';

const NOW = 1_800_000_000_000;

function fixture(t) {
  const database = new Database(':memory:');
  t.after(() => database.close());
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE customers(id TEXT PRIMARY KEY,tg TEXT,role TEXT);
    CREATE TABLE orders(id TEXT PRIMARY KEY,cid TEXT,status TEXT);
    INSERT INTO customers VALUES('buyer','chat-1','guest'),('staff-a','chat-2','dispatch'),
      ('staff-b','chat-2','cashier'),('staff-c','chat-1','admin'),
      ('staff-web',NULL,'cashier'),('other',NULL,'guest');
    INSERT INTO orders VALUES('order-1','buyer','new');
  `);
  initOrderCreationOutboxSchema(database);
  const enqueue = () => database.transaction(() => {
    enqueueOrderCreation(database, database.prepare('SELECT * FROM orders').get(), NOW);
  })();
  const rows = () => database.prepare('SELECT customer_id,kind,state,attempts FROM order_creation_outbox ORDER BY id').all();
  const render = (order, kind) => ({ notification: { text: kind + ':' + order.status }, keyboard: null });
  return { database, enqueue, rows, render };
}

test('creation queues one event per intended recipient with legacy Telegram deduplication', t => {
  const { enqueue, rows } = fixture(t);
  enqueue();
  assert.deepEqual(rows().map(({ customer_id, kind }) => [customer_id, kind]), [
    ['staff-a', 'staff'], ['staff-web', 'staff'], ['buyer', 'customer'],
  ]);
});

test('retry of one recipient does not replay successful recipients', async t => {
  const { database, enqueue, rows, render } = fixture(t);
  enqueue();
  const calls = [];
  const send = async (cid, notification, keyboard, guard) => {
    calls.push(cid);
    assert.equal(guard.recipientId, cid);
    assert.equal(guard.buyerId, 'buyer');
    return cid === 'staff-a' && calls.length === 1
      ? { status: 'failed', errors: [{ retryable: true }] }
      : { status: 'accepted' };
  };
  const process = now => processOrderCreationOutboxOnce({ database, render, send, clock: () => now });
  for (let i=0; i<3; i++) assert.equal(await process(NOW), true);
  assert.deepEqual(rows().map(row => row.state), ['retry','accepted','accepted']);
  assert.equal(await process(NOW + 29_999), false);
  assert.equal(await process(NOW + 30_000), true);
  assert.equal(await process(NOW + 30_000), false);
  assert.deepEqual(calls, ['staff-a','staff-web','buyer','staff-a']);
  assert.deepEqual(rows().map(row => row.state), ['accepted','accepted','accepted']);
});

test('revoked staff role and changed Telegram identity are rechecked before delivery', async t => {
  const { database, enqueue, rows, render } = fixture(t);
  enqueue();
  database.exec("UPDATE customers SET role='guest' WHERE id='staff-a'");
  database.exec("UPDATE customers SET tg='chat-1' WHERE id='staff-web'");
  const calls = [];
  const send = async cid => { calls.push(cid); return { status: 'accepted' }; };
  for (let i=0; i<3; i++) await processOrderCreationOutboxOnce({ database, render, send, clock: () => NOW });
  assert.deepEqual(calls, ['buyer']);
  assert.deepEqual(rows().map(row => row.state), ['skipped','skipped','accepted']);
});

test('terminal order or changed buyer prevents pending creation notices', async t => {
  const { database, enqueue, rows, render } = fixture(t);
  enqueue();
  database.exec("UPDATE orders SET status='cancel'");
  const guard = { orderId:'order-1', buyerId:'buyer', recipientId:'staff-a', kind:'staff' };
  assert.equal(readCreationDeliveryOrder(database, guard), null);
  database.exec("UPDATE orders SET status='new',cid='other'");
  assert.equal(readCreationDeliveryOrder(database, guard), null);
  let calls = 0;
  for (let i=0; i<3; i++) await processOrderCreationOutboxOnce({
    database, render, send: async () => { calls++; }, clock: () => NOW,
  });
  assert.equal(calls, 0);
  assert.deepEqual(rows().map(row => row.state), ['skipped','skipped','skipped']);
});

test('deleting the buyer removes all creation events including kitchen recipients', t => {
  const { database, enqueue, rows } = fixture(t);
  enqueue();
  database.exec("DELETE FROM customers WHERE id='buyer'");
  assert.deepEqual(rows(), []);
});
