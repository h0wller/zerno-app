import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerno-staff-phone-reuse-'));
const databasePath = path.join(tempRoot, 'zerno.sqlite');
const root = path.resolve(import.meta.dirname, '../..');
const CASHIER_CODE = 'ci-cashier-phone-reuse-code';
let port;
let base;
let server;
let output = '';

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

async function requestJson(pathname, { method = 'GET', token, body } = {}) {
  const response = await fetch(base + pathname, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try { json = await response.json(); } catch {}
  return { status: response.status, json };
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
      DB_PATH: databasePath,
      ADMIN_CODE: 'ci-admin-phone-reuse-code',
      CASHIER_CODE,
      DISPATCH_CODE: 'ci-dispatch-phone-reuse-code',
      TELEGRAM_BOT_TOKEN: '',
      TG_WEBHOOK_SECRET: '',
      PUBLIC_URL: '',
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
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Timed out waiting for test server:\n' + output);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 4000);
      server.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('cashier guest reuse keeps indexed matches and legacy ambiguity semantics', async () => {
  const staffRegistration = await requestJson('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Phone Reuse Cashier',
      phone: '+7 900 000-00-11',
      pin: '1234',
      consent: 1,
    },
  });
  assert.equal(staffRegistration.status, 200);
  const staffToken = staffRegistration.json.token;
  assert.ok(staffToken);

  const activation = await requestJson('/api/auth/activate', {
    method: 'POST',
    token: staffToken,
    body: { code: CASHIER_CODE },
  });
  assert.equal(activation.status, 200);

  const first = await requestJson('/api/staff/customers', {
    method: 'POST',
    token: staffToken,
    body: { name: 'First Guest', phone: '+7 900 123-45-67', pin: '5678' },
  });
  assert.equal(first.status, 200);
  assert.equal(first.json.created, true);
  assert.equal(first.json.reused, false);
  const customerId = first.json.customer.id;

  const reused = await requestJson('/api/staff/customers', {
    method: 'POST',
    token: staffToken,
    body: { name: 'Second Name', phone: '8 (900) 123-45-67', pin: '9876' },
  });
  assert.equal(reused.status, 200);
  assert.equal(reused.json.customer.id, customerId);
  assert.equal(reused.json.created, false);
  assert.equal(reused.json.reused, true);
  assert.equal(reused.json.pinPreserved, true);

  const database = new Database(databasePath);
  try {
    database.pragma('busy_timeout = 5000');
    database.prepare(`
      INSERT INTO customers (id,name,phone,phone10,qr,created_at,role,pin,verified)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(
      'legacy-phone-duplicate',
      'Legacy Duplicate',
      '7 9001234567',
      null,
      'Z-LEGACY',
      new Date().toISOString(),
      'guest',
      '',
      1,
    );
  } finally {
    database.close();
  }

  const ambiguous = await requestJson('/api/staff/customers', {
    method: 'POST',
    token: staffToken,
    body: { name: 'Third Name', phone: '9001234567', pin: '4321' },
  });
  assert.equal(ambiguous.status, 409);
  assert.match(ambiguous.json.error, /несколько профилей/i);
});

test('loyalty operation key survives response loss without duplicate balance or history changes', async () => {
  const staff = await requestJson('/api/auth/register', {
    method: 'POST', body: { name: 'Loyalty Cashier', phone: '+7 900 000-00-12', pin: '1234', consent: 1 },
  });
  assert.equal(staff.status, 200);
  const token = staff.json.token;
  assert.equal((await requestJson('/api/auth/activate', { method: 'POST', token, body: { code: CASHIER_CODE } })).status, 200);
  const create = async (name, phone) => {
    const r = await requestJson('/api/staff/customers', { method: 'POST', token, body: { name, phone, pin: '5678' } });
    assert.equal(r.status, 200);
    return r.json.customer.id;
  };
  const id = await create('Loyalty Guest', '+7 900 123-45-68');
  const other = await create('Other Guest', '+7 900 123-45-69');
  const database = new Database(databasePath);
  try {
    database.prepare('UPDATE customers SET stamps=8,free=2,cups=0 WHERE id=?').run(id);
    const historyCount = () => database.prepare('SELECT COUNT(*) n FROM history WHERE cid=?').get(id).n;
    const before = historyCount();
    const row = () => database.prepare('SELECT stamps,free,cups FROM customers WHERE id=?').get(id);
    const send = (kind, body) => requestJson('/api/staff/' + kind, { method: 'POST', token, body });
    const body = { id, operation_id: 'a0b10000-0000-4000-8000-000000000001' };
    const [first, retry] = await Promise.all([send('stamp', body), send('stamp', body)]);
    assert.equal(first.status, 200);
    assert.equal(retry.status, 200);
    assert.equal(first.json.ten, true);
    assert.equal(retry.json.ten, true);
    assert.deepEqual(row(), { stamps: 0, free: 3, cups: 1 });
    assert.equal(historyCount(), before + 2);
    assert.equal((await send('stamp', { ...body, id: other })).status, 409);
    assert.equal((await send('redeem', { ...body, item: 'Латте' })).status, 409);
    assert.equal((await send('stamp', { id, operation_id: 'bad' })).status, 400);
    const next = await send('stamp', { id, operation_id: 'a0b10000-0000-4000-8000-000000000002' });
    assert.equal(next.status, 200);
    assert.equal(next.json.customer.stamps, 1);
    const replay = await send('stamp', body);
    assert.equal(replay.status, 200);
    assert.equal(replay.json.replayed, true);
    assert.equal(replay.json.customer.stamps, 1, 'replay returns current balance, not stale snapshot');
    const gift = { id, item: 'Латте', operation_id: 'a0b10000-0000-4000-8000-000000000003' };
    const gifts = await Promise.all([send('redeem', gift), send('redeem', gift)]);
    assert.deepEqual(gifts.map(r => r.status), [200, 200]);
    assert.deepEqual(row(), { stamps: 1, free: 2, cups: 2 });
    assert.equal((await send('redeem', { ...gift, item: 'Капучино' })).status, 409);
    assert.equal(historyCount(), before + 4);
  } finally { database.close(); }
});
