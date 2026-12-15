import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createBoundedPushSender } from '../../server/services/bounded-order-push.js';
import { initOrderStatusOutboxSchema } from '../../server/db/order-status-outbox-schema.js';
import { enqueueOrderStatus, processOrderStatusOutboxOnce, startOrderStatusOutbox, stopOrderStatusOutbox } from '../../server/services/order-status-outbox.js';

const NOW = 1_800_000_000_000;

function fixture(t) {
  const database = new Database(':memory:');
  t.after(() => database.close());
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE customers(id TEXT PRIMARY KEY);
    CREATE TABLE orders(id TEXT PRIMARY KEY,cid TEXT,status TEXT);
    INSERT INTO customers VALUES('customer-1');
    INSERT INTO orders VALUES('order-1','customer-1','accept');
  `);
  initOrderStatusOutboxSchema(database);
  const order = () => database.prepare('SELECT * FROM orders WHERE id=?').get('order-1');
  const enqueue = () => database.transaction(() => enqueueOrderStatus(database, order(), null, NOW))();
  const row = () => database.prepare('SELECT * FROM order_status_outbox').get();
  const render = value => ({ notification: { text: value.status }, keyboard: null });
  return { database, order, enqueue, row, render };
}

test('queued event survives a fresh worker invocation and is accepted only once', async t => {
  const { database, enqueue, row, render } = fixture(t);
  enqueue();
  let calls = 0;
  const send = async (cid, message) => {
    assert.equal(cid, 'customer-1');
    assert.equal(message.text, 'accept');
    calls++;
    return { status: 'accepted' };
  };
  const options = { database, render, send, clock: () => NOW };
  assert.equal(await processOrderStatusOutboxOnce(options), true);
  assert.equal(row().state, 'accepted');
  assert.equal(await processOrderStatusOutboxOnce(options), false);
  assert.equal(calls, 1);
});

test('retry waits until the persisted deadline and survives a worker restart', async t => {
  const { database, enqueue, row, render } = fixture(t);
  enqueue();
  const failed = async () => ({ status: 'failed', errors: [{ retryable: true }] });
  await processOrderStatusOutboxOnce({ database, render, send: failed, clock: () => NOW });
  assert.equal(row().state, 'retry');
  assert.equal(row().attempts, 1);
  assert.equal(row().next_attempt_at, NOW + 30_000);
  const accepted = async () => ({ status: 'accepted' });
  assert.equal(await processOrderStatusOutboxOnce({ database, render, send: accepted, clock: () => NOW + 29_999 }), false);
  assert.equal(await processOrderStatusOutboxOnce({ database, render, send: accepted, clock: () => NOW + 30_000 }), true);
  assert.equal(row().state, 'accepted');
  assert.equal(row().attempts, 2);
});

test('expired lease is recovered, but an active lease is not claimed twice', async t => {
  const { database, enqueue, row, render } = fixture(t);
  enqueue();
  database.prepare("UPDATE order_status_outbox SET state='sending',lease_until=?,attempts=1").run(NOW + 100);
  const send = async () => ({ status: 'accepted' });
  assert.equal(await processOrderStatusOutboxOnce({ database, render, send, clock: () => NOW }), false);
  assert.equal(await processOrderStatusOutboxOnce({ database, render, send, clock: () => NOW + 100 }), true);
  assert.equal(row().state, 'accepted');
  assert.equal(row().attempts, 2);
});

test('superseded statuses are skipped rather than sending outdated order progress', async t => {
  const { database, enqueue, row, render } = fixture(t);
  enqueue();
  database.exec("UPDATE orders SET status='cancel' WHERE id='order-1'");
  let calls = 0;
  await processOrderStatusOutboxOnce({ database, render, clock: () => NOW, send: async () => { calls++; } });
  assert.equal(calls, 0);
  assert.equal(row().state, 'skipped');
  assert.equal(row().outcome, 'superseded_or_missing');
});

test('partial provider acceptance is recorded without resending successful channels', async t => {
  const { database, enqueue, row, render } = fixture(t);
  enqueue();
  const send = async () => ({ status: 'partial', errors: [{ retryable: true }] });
  await processOrderStatusOutboxOnce({ database, render, send, clock: () => NOW });
  assert.equal(row().state, 'partial');
  assert.equal(await processOrderStatusOutboxOnce({ database, render, send, clock: () => NOW + 60_000 }), false);
});

test('removing the customer removes queued events', t => {
  const { database, enqueue, row } = fixture(t);
  enqueue();
  database.exec("DELETE FROM customers WHERE id='customer-1'");
  assert.equal(row(), undefined);
});

test('retry budget prevents endless sends after repeated lease expiry', async t => {
  const { database, enqueue, row, render } = fixture(t);
  enqueue();
  database.prepare("UPDATE order_status_outbox SET state='sending',lease_until=?,attempts=6").run(NOW);
  let calls = 0;
  assert.equal(await processOrderStatusOutboxOnce({ database, render, clock: () => NOW, send: async () => { calls++; } }), false);
  assert.equal(calls, 0);
  assert.equal(row().state, 'failed');
});

test('a persisted retry is recovered after closing and reopening the SQLite database', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'zerno-status-outbox-'));
  const filename = join(dir, 'outbox.sqlite');
  let database = new Database(filename);
  t.after(() => {
    if (database.open) database.close();
    rmSync(dir, { recursive: true, force: true });
  });
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE customers(id TEXT PRIMARY KEY);
    CREATE TABLE orders(id TEXT PRIMARY KEY,cid TEXT,status TEXT);
    INSERT INTO customers VALUES('customer-1');
    INSERT INTO orders VALUES('order-1','customer-1','accept');
  `);
  initOrderStatusOutboxSchema(database);
  const order = database.prepare('SELECT * FROM orders').get();
  database.transaction(() => enqueueOrderStatus(database, order, null, NOW))();
  const render = value => ({ notification: { text: value.status }, keyboard: null });
  await processOrderStatusOutboxOnce({
    database, render, clock: () => NOW,
    send: async () => ({ status: 'failed', errors: [{ retryable: true }] }),
  });

  database.close();
  database = new Database(filename);
  database.pragma('foreign_keys = ON');
  initOrderStatusOutboxSchema(database);
  let calls = 0;
  const send = async () => {
    calls++;
    return { status: 'accepted' };
  };
  assert.equal(await processOrderStatusOutboxOnce({ database, render, send, clock: () => NOW + 29_999 }), false);
  assert.equal(await processOrderStatusOutboxOnce({ database, render, send, clock: () => NOW + 30_000 }), true);
  assert.equal(database.prepare('SELECT state FROM order_status_outbox').get().state, 'accepted');
  assert.equal(calls, 1);
});

test('live worker closes a hung transport and delivers the second order without restarting', { timeout: 15_000 }, async t => {
  const { database, enqueue } = fixture(t);
  const started = Date.now();
  database.exec("INSERT INTO orders VALUES('order-2','customer-1','accept')");
  database.transaction(() => {
    enqueueOrderStatus(database, database.prepare("SELECT * FROM orders WHERE id='order-1'").get(), null, started);
    enqueueOrderStatus(database, database.prepare("SELECT * FROM orders WHERE id='order-2'").get(), null, started);
  })();
  let firstConnected = false;
  let firstClosed = false;
  let secondSawClosed = false;
  const server = createServer((request, response) => {
    if (request.url === '/order-1') {
      firstConnected = true;
      request.socket.once('close', () => { firstClosed = true; });
      // Keep socket open: no headers, body or response end.
    } else {
      secondSawClosed = firstClosed;
      response.end('ok');
    }
  });
  t.after(() => {
    stopOrderStatusOutbox();
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = createBoundedPushSender({
    modulePath: fileURLToPath(new URL('../fixtures/status-outbox-hanging-transport.mjs', import.meta.url)),
    timeoutMs: 1_500,
  });
  startOrderStatusOutbox({
    database, send, intervalMs: 25,
    render: order => ({ notification: { url: origin + '/' + order.id }, keyboard: null }),
  });
  const state = id => database.prepare('SELECT state FROM order_status_outbox WHERE order_id=?').get(id)?.state;
  const deadline = Date.now() + 10_000;
  while (state('order-2') !== 'accepted' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(firstConnected, true, 'first request reached actual transport');
  assert.equal(firstClosed, true, 'hung TCP socket was closed');
  assert.equal(secondSawClosed, true, 'second send started after cancellation of the first');
  assert.equal(state('order-1'), 'retry');
  assert.equal(state('order-2'), 'accepted');
});
