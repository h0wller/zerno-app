import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { getDeliveryDays } from '../../server/domain/delivery-hours.js';

test('delay-all selection excludes historical regular orders and future preorders', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE orders(
    id TEXT, no INTEGER, status TEXT, is_preorder INTEGER,
    preorder_date TEXT, created TEXT, eta TEXT DEFAULT ''
  )`);
  const today = getDeliveryDays(new Date(), 2)[0].date;
  const tomorrow = getDeliveryDays(new Date(), 2)[1].date;
  const start = new Date(Date.UTC(
    Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)),
  ) - 2 * 60 * 60 * 1000).toISOString();
  const insert = db.prepare('INSERT INTO orders(id,no,status,is_preorder,preorder_date,created) VALUES(?,?,?,?,?,?)');
  insert.run('old', 10, 'new', 0, '', '2026-09-12T15:25:16.744Z');
  insert.run('regular', 63, 'cook', 0, '', new Date(Date.now() - 60_000).toISOString());
  insert.run('today-preorder', 64, 'new', 1, today, '2026-11-27T12:00:00.000Z');
  insert.run('future-preorder', 65, 'new', 1, tomorrow, '2026-11-27T12:00:00.000Z');

  const rows = db.prepare(`
    SELECT id FROM orders
    WHERE status IN ('new','accept','cook','way')
      AND (
        (is_preorder=0 AND created>=?)
        OR (is_preorder=1 AND preorder_date=?)
      )
    ORDER BY no
  `).all(start, today);

  assert.deepEqual(rows.map(row => row.id), ['regular', 'today-preorder']);
  db.close();
});
