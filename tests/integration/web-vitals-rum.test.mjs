import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const ADMIN_CODE = 'ci-zerno-vitals-admin-2026';
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerno-web-vitals-'));
const dbPath = path.join(tempRoot, 'zerno.db');
const publicDir = path.join(tempRoot, 'public');
const root = path.resolve(import.meta.dirname, '../..');
let port;
let base;
let server;
let output = '';
let adminToken = '';
let testDb;

async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const value = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return value;
}

async function request(method, pathname, body, token) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = 'Bearer ' + token;
  const response = await fetch(base + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = {};
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, headers: response.headers, json };
}

before(async () => {
  port = await reservePort();
  base = 'http://127.0.0.1:' + port;
  server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DB_PATH: dbPath,
      PUBLIC_DIR: publicDir,
      ADMIN_CODE,
      TELEGRAM_BOT_TOKEN: '',
      TG_WEBHOOK_SECRET: '',
      PUBLIC_URL: '',
      TRUST_PROXY: '1',
      HOST: '',
      SMS_AUTH_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { output += chunk.toString(); });
  server.stderr.on('data', chunk => { output += chunk.toString(); });

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error('Test server exited: ' + output);
    try {
      const response = await fetch(base + '/api/ready');
      if (response.ok) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const ready = await fetch(base + '/api/ready');
  assert.equal(ready.status, 200, 'test server should become ready:\n' + output);

  testDb = new Database(dbPath);
  const digits = '9' + String(Date.now()).slice(-9);
  const registration = await request('POST', '/api/auth/register', {
    name: 'Vitals Admin',
    phone: '+7' + digits,
    consent: 1,
  });
  assert.equal(registration.status, 200, JSON.stringify(registration.json));
  adminToken = registration.json.token;
  assert.ok(adminToken);

  const activation = await request('POST', '/api/auth/activate', { code: ADMIN_CODE }, adminToken);
  assert.equal(activation.status, 200, JSON.stringify(activation.json));
});

after(async () => {
  if (testDb) testDb.close();
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await Promise.race([
      once(server, 'exit'),
      new Promise(resolve => setTimeout(resolve, 4000)),
    ]);
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('public RUM intake stores bounded metric values without identity or request metadata', async () => {
  const response = await request('POST', '/api/vitals', {
    v: 1,
    brand: 'coffee',
    device: 'mobile',
    metrics: [
      { id: 'page-a-lcp', name: 'LCP', value: 1800 },
      { id: 'page-a-inp', name: 'INP', value: 120 },
      { id: 'page-a-cls', name: 'CLS', value: 0.04 },
    ],
  });
  assert.equal(response.status, 202, JSON.stringify(response.json));
  assert.equal(response.json.ok, true);

  const rows = testDb.prepare(
    'SELECT metric_id, name, value, rating, brand, device, created_at FROM web_vitals ORDER BY name'
  ).all();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.name), ['CLS', 'INP', 'LCP']);
  assert.ok(rows.every(row => row.brand === 'coffee' && row.device === 'mobile'));
  assert.ok(rows.every(row => Number.isFinite(row.created_at)));
  assert.deepEqual(
    testDb.prepare('PRAGMA table_info(web_vitals)').all().map(column => column.name)
      .filter(name => ['ip', 'user_agent', 'url', 'referrer', 'customer_id', 'session_id'].includes(name)),
    [],
  );
});

test('RUM intake rejects additional identifying fields and malformed measurements', async () => {
  const identifying = await request('POST', '/api/vitals', {
    v: 1,
    brand: 'coffee',
    device: 'mobile',
    customerId: 'not-allowed',
    metrics: [{ id: 'page-b-lcp', name: 'LCP', value: 1000 }],
  });
  assert.equal(identifying.status, 400);

  const invalidMetric = await request('POST', '/api/vitals', {
    v: 1,
    brand: 'delivery',
    device: 'desktop',
    metrics: [{ id: 'page-c-cls', name: 'CLS', value: 11 }],
  });
  assert.equal(invalidMetric.status, 400);

  const oversizedBody = await request('POST', '/api/vitals', {
    v: 1,
    brand: 'delivery',
    device: 'desktop',
    metrics: [{ id: 'page-d-lcp', name: 'LCP', value: 1000 }],
    extra: 'x'.repeat(3000),
  });
  assert.equal(oversizedBody.status, 413);
});

test('admin RUM summary is protected and reports p75 by day, brand and device', async () => {
  const unauthenticated = await request('GET', '/api/admin/vitals?days=7');
  assert.equal(unauthenticated.status, 401);

  for (const [id, value] of [['lcp-b', 1000], ['lcp-c', 2000], ['lcp-d', 3000], ['lcp-e', 5000]]) {
    const response = await request('POST', '/api/vitals', {
      v: 1,
      brand: 'coffee',
      device: 'mobile',
      metrics: [{ id, name: 'LCP', value }],
    });
    assert.equal(response.status, 202);
  }

  const summary = await request('GET', '/api/admin/vitals?days=7', undefined, adminToken);
  assert.equal(summary.status, 200, JSON.stringify(summary.json));
  assert.equal(summary.json.days, 7);
  const group = summary.json.groups.find(row =>
    row.metric === 'LCP' && row.brand === 'coffee' && row.device === 'mobile'
  );
  assert.ok(group, 'expected the coffee mobile LCP aggregate');
  assert.equal(group.samples, 5);
  assert.equal(group.p75, 3000);
  assert.deepEqual(group.ratingCounts, { good: 3, 'needs-improvement': 1, poor: 1 });

  const invalidWindow = await request('GET', '/api/admin/vitals?days=90', undefined, adminToken);
  assert.equal(invalidWindow.status, 400);
});

 
test('RUM intake removes expired records even when traffic is otherwise low', async () => {
  const expiredAt = Date.now() - 29 * 24 * 60 * 60 * 1000;
  testDb.prepare(`
    INSERT INTO web_vitals(metric_id, name, value, rating, brand, device, created_at)
    VALUES('expired-before-ingest', 'LCP', 900, 'good', 'coffee', 'mobile', ?)
  `).run(expiredAt);

  const response = await request('POST', '/api/vitals', {
    v: 1,
    brand: 'coffee',
    device: 'mobile',
    metrics: [{ id: 'fresh-after-expiry', name: 'LCP', value: 1100 }],
  });
  assert.equal(response.status, 202);
  assert.equal(testDb.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('expired-before-ingest').count, 0);
});

test('RUM intake keeps the table at or below 50,000 rows after a committed request', async () => {
  testDb.prepare('DELETE FROM web_vitals').run();
  const seed = testDb.prepare(`
    INSERT INTO web_vitals(metric_id, name, value, rating, brand, device, created_at)
    VALUES(?, 'LCP', 1000, 'good', 'coffee', 'mobile', ?)
  `);
  const seedCapacity = testDb.transaction(() => {
    const now = Date.now() - 50_000;
    for (let index = 0; index < 50_000; index += 1) {
      seed.run('capacity-' + index, now + index);
    }
  });
  seedCapacity();

  const response = await request('POST', '/api/vitals', {
    v: 1,
    brand: 'delivery',
    device: 'desktop',
    metrics: [{ id: 'capacity-newest', name: 'LCP', value: 900 }],
  });
  assert.equal(response.status, 202);
  assert.equal(testDb.prepare('SELECT COUNT(*) AS count FROM web_vitals').get().count, 50_000);
  assert.equal(testDb.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('capacity-0').count, 0);
  assert.equal(testDb.prepare('SELECT COUNT(*) AS count FROM web_vitals WHERE metric_id = ?').get('capacity-newest').count, 1);
});
