import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  maintainWebVitalsStorage,
  startWebVitalsMaintenance,
} from '../../server/services/web-vitals-maintenance.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function createDatabase() {
  const database = new Database(':memory:');
  database.exec(`
    CREATE TABLE web_vitals(
      metric_id TEXT NOT NULL,
      name TEXT NOT NULL,
      value REAL NOT NULL,
      rating TEXT NOT NULL,
      brand TEXT NOT NULL,
      device TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY(metric_id, name)
    );
    CREATE INDEX idx_web_vitals_created_at ON web_vitals(created_at);
  `);
  return database;
}

function insert(database, id, createdAt) {
  database.prepare(`
    INSERT INTO web_vitals(metric_id, name, value, rating, brand, device, created_at)
    VALUES(?, 'LCP', 1200, 'good', 'coffee', 'mobile', ?)
  `).run(id, createdAt);
}

test('scheduled retention prunes expired rows without waiting for another visitor request', () => {
  const database = createDatabase();
  const now = Date.parse('2026-11-30T10:00:00.000Z');
  insert(database, 'expired-before-start', now - 29 * DAY_MS);
  insert(database, 'fresh', now - 27 * DAY_MS);

  let scheduledCallback;
  let cleared = false;
  let unrefCalled = false;
  const timer = { unref() { unrefCalled = true; } };
  const stop = startWebVitalsMaintenance(database, {
    intervalMs: 60_000,
    clock: () => now,
    setIntervalFn(callback, delay) {
      assert.equal(delay, 60_000);
      scheduledCallback = callback;
      return timer;
    },
    clearIntervalFn(handle) {
      assert.equal(handle, timer);
      cleared = true;
    },
  });

  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('expired-before-start').count, 0);

  // Simulate a record becoming overdue while the process remains alive and receives no requests.
  insert(database, 'expired-while-idle', now - 29 * DAY_MS);
  scheduledCallback();

  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('expired-while-idle').count, 0);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('fresh').count, 1);
  assert.equal(unrefCalled, true);

  stop();
  assert.equal(cleared, true);
  database.close();
});

test('retention enforces the hard 50,000-row storage ceiling', () => {
  const database = createDatabase();
  const now = Date.parse('2026-11-30T10:00:00.000Z');
  const insertMany = database.transaction(() => {
    for (let index = 0; index < 50_005; index += 1) {
      insert(database, 'sample-' + index, now - 50_005 + index);
    }
  });
  insertMany();

  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM web_vitals').get().count, 50_005);
  maintainWebVitalsStorage(database, now);

  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM web_vitals').get().count, 50_000);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('sample-0').count, 0);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('sample-5').count, 1);
  database.close();
});
