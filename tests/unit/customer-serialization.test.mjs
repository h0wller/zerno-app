import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'zerno-customer-serialization-'));
process.env.DB_PATH = path.join(tempDir, 'test.db');

const { db } = await import('../../server/db/connection.js');
const { cust, custMany } = await import('../../server/domain/helpers.js');

before(() => {
  db.exec(`
    CREATE TABLE customers (
      id TEXT PRIMARY KEY, name TEXT, phone TEXT,
      stamps INTEGER DEFAULT 0, free INTEGER DEFAULT 0, cups INTEGER DEFAULT 0,
      qr TEXT, role TEXT DEFAULT 'guest', verified INTEGER DEFAULT 1,
      welcome INTEGER DEFAULT 0, tg TEXT, notify_tg INTEGER DEFAULT 1,
      notify_web INTEGER DEFAULT 1
    );
    CREATE TABLE history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cid TEXT, ts TEXT, a TEXT, "by" TEXT
    );
    CREATE INDEX idx_history_cid ON history(cid);
  `);
  const insertCustomer = db.prepare(
    'INSERT INTO customers(id,name,phone,stamps,free,cups,qr,role,verified,welcome,tg,notify_tg,notify_web) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)'
  );
  insertCustomer.run('customer-a', 'Customer A', '+7 900 000-00-01', 3, 1, 12, 'QR-A', 'guest', 1, 0, null, 1, 1);
  insertCustomer.run('customer-b', 'Customer B', '8 900 000-00-02', 0, 0, 1, 'QR-B', 'cashier', 1, 0, null, 1, 0);

  const insertHistory = db.prepare('INSERT INTO history(cid,ts,a,"by") VALUES(?,?,?,?)');
  for (let index = 0; index < 12; index += 1) {
    insertHistory.run('customer-a', '2026-11-28T10:00:' + String(index).padStart(2, '0') + '.000Z', 'Action ' + index, 'Cashier');
  }
  insertHistory.run('customer-b', '2026-11-27T10:00:00.000Z', 'Created', 'System');
});

after(() => {
  try { db.close(); } finally { rmSync(tempDir, { recursive: true, force: true }); }
});

test('custMany preserves the cust response shape and returns the ten newest history rows per customer', () => {
  const customers = db.prepare('SELECT * FROM customers ORDER BY id').all();
  const expected = customers.map(customer => cust(customer));

  assert.deepEqual(custMany(customers), expected);
  assert.equal(custMany([]).length, 0);
  assert.equal(expected[0].history.length, 10);
  assert.equal(expected[0].history[0].a, 'Action 11');
  assert.equal(expected[0].history[9].a, 'Action 2');
  assert.deepEqual(expected[1].history.map(row => row.a), ['Created']);
});
