import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  ORDER_HISTORY_PAGE_SIZE,
  parseOrderHistoryQuery,
  selectOrderHistory,
} from '../../server/domain/order-history.js';

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE orders(
      id TEXT,no INTEGER,cid TEXT,name TEXT,phone TEXT,method TEXT,place TEXT,addr TEXT,
      slot TEXT,pay TEXT,comment TEXT,items TEXT,total INTEGER,discount INTEGER,discount_label TEXT,
      fee INTEGER,gifts TEXT,is_preorder INTEGER,preorder_date TEXT,status TEXT,created TEXT,
      updated TEXT,status_changed_at TEXT,client_order_id TEXT,request_hash TEXT,promo TEXT,
      promodiscount INTEGER,eta TEXT,by_staff INTEGER
    );
    CREATE INDEX idx_orders_history_created ON orders(created, no DESC)
      WHERE status IN ('done', 'cancel');
    CREATE INDEX idx_orders_history_no ON orders(no DESC)
      WHERE status IN ('done', 'cancel');
  `);
  return db;
}

test('history requires exactly one valid search key', () => {
  assert.equal(parseOrderHistoryQuery({}).ok, false);
  assert.equal(parseOrderHistoryQuery({ no: '64', date: '2026-11-29' }).ok, false);
  assert.equal(parseOrderHistoryQuery({ no: '0' }).ok, false);
  assert.equal(parseOrderHistoryQuery({ no: '64.5' }).ok, false);
  assert.equal(parseOrderHistoryQuery({ no: '9007199254740992' }).ok, false);
  assert.equal(parseOrderHistoryQuery({ no: ['64'] }).ok, false);
  assert.equal(parseOrderHistoryQuery({ date: '2026-02-29' }).ok, false);
  assert.equal(parseOrderHistoryQuery({ date: '2026-13-01' }).ok, false);
  assert.equal(parseOrderHistoryQuery({ date: '29.11.2026' }).ok, false);
});

test('date search uses Kaliningrad day boundaries and validates the cursor', () => {
  assert.deepEqual(parseOrderHistoryQuery({ date: '2026-11-29', beforeNo: '64' }), {
    ok: true, type: 'date',
    startIso: '2026-11-28T22:00:00.000Z',
    endIso: '2026-11-29T22:00:00.000Z',
    beforeNo: 64,
  });
  assert.equal(parseOrderHistoryQuery({ date: '2026-11-29', beforeNo: '0' }).ok, false);
  assert.equal(parseOrderHistoryQuery({ no: '64', beforeNo: '10' }).ok, false);
});

test('number search returns only exact completed or cancelled orders', () => {
  const db = createDb();
  db.prepare('INSERT INTO orders(id,no,status,created) VALUES(?,?,?,?)').run('done-64', 64, 'done', '2026-11-28T22:00:00.000Z');
  db.prepare('INSERT INTO orders(id,no,status,created) VALUES(?,?,?,?)').run('cancel-65', 65, 'cancel', '2026-11-28T22:00:00.000Z');
  db.prepare('INSERT INTO orders(id,no,status,created) VALUES(?,?,?,?)').run('active-66', 66, 'cook', '2026-11-28T22:00:00.000Z');
  const done = selectOrderHistory(db, parseOrderHistoryQuery({ no: '64' }));
  const active = selectOrderHistory(db, parseOrderHistoryQuery({ no: '66' }));
  assert.deepEqual(done.orders.map(order => order.id), ['done-64']);
  assert.deepEqual(active.orders, []);
  assert.equal(done.hasMore, false);
  db.close();
});

test('date search excludes active and next-day rows and returns bounded cursor pages', () => {
  const db = createDb();
  const insert = db.prepare('INSERT INTO orders(id,no,status,created) VALUES(?,?,?,?)');
  for (let no = 1; no <= 52; no += 1) {
    insert.run('terminal-' + no, no, no % 4 === 0 ? 'cancel' : 'done',
      new Date(Date.parse('2026-11-28T22:00:00.000Z') + no * 60000).toISOString());
  }
  insert.run('active-100', 100, 'cook', '2026-11-29T10:00:00.000Z');
  insert.run('next-day-101', 101, 'done', '2026-11-29T22:00:00.000Z');

  const first = selectOrderHistory(db, parseOrderHistoryQuery({ date: '2026-11-29' }));
  assert.equal(first.orders.length, ORDER_HISTORY_PAGE_SIZE);
  assert.equal(first.hasMore, true);
  assert.equal(first.orders[0].no, 52);
  assert.equal(first.orders.at(-1).no, 3);
  assert.ok(first.orders.every(order => ['done', 'cancel'].includes(order.status)));

  const second = selectOrderHistory(db, parseOrderHistoryQuery({ date: '2026-11-29', beforeNo: '3' }));
  assert.deepEqual(second.orders.map(order => order.no), [2, 1]);
  assert.equal(second.hasMore, false);
  db.close();
});

test('history projects oversized legacy addresses in SQL without rewriting stored values', () => {
  const db = createDb();
  const address = 'а'.repeat(10000);
  db.prepare('INSERT INTO orders(id,no,status,created,addr) VALUES(?,?,?,?,?)').run(
    'legacy-address', 7, 'done', '2026-11-29T10:00:00.000Z', address
  );
  const result = selectOrderHistory(db, parseOrderHistoryQuery({no:'7'}));
  assert.equal(result.orders[0].addr.length,500);
  assert.equal(result.orders[0].address_truncated,1);
  assert.equal(db.prepare('SELECT addr FROM orders WHERE id=?').get('legacy-address').addr,address);
  db.close();
});
