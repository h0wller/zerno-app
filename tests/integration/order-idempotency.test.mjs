import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';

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
const dbPath = path.join(os.tmpdir(), 'zerno-order-idempotency-' + randomUUID() + '.db');
const root = path.resolve(import.meta.dirname, '../..');
let child;
let db;
let serverOutput = '';

async function request(route, options = {}) {
  const response = await fetch(base + '/api' + route, {
    method: options.method || 'GET',
    headers: {
      'content-type': 'application/json',
      ...(options.token ? { authorization: 'Bearer ' + options.token } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let json = {};
  try { json = await response.json(); } catch {}
  return { status: response.status, json };
}

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error('Test server exited (' + child.exitCode + '):\\n' + serverOutput);
    }
    try {
      const health = await fetch(base + '/api/ready');
      if (health.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Timed out waiting for test server:\\n' + serverOutput);
}

async function register(name, phone) {
  return registerVerified(name, phone);
}

async function registerPending(name, phone) {
  const result = await request('/auth/register', {
    method: 'POST',
    body: { name, phone, pin: '1234', consent: true },
  });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal(result.json.customer?.verified, 0);
  return result.json.token;
}

async function seedOtp(key, code = '2468') {
  const response = await fetch(base + '/__test/otp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, code, expiresInMs: 300000 }),
  });
  let json = {};
  try { json = await response.json(); } catch {}
  assert.equal(response.status, 200, JSON.stringify(json));
}

async function registerVerified(name, phone) {
  await seedOtp('reg:' + phone);
  const result = await request('/auth/register', {
    method: 'POST',
    body: { name, phone, pin: '1234', code: '2468', consent: true },
  });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal(result.json.customer?.verified, 1);
  return result.json.token;
}

async function activateStaff(token, code) {
  const result = await request('/auth/activate', {
    method: 'POST',
    token,
    body: { code },
  });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  return result.json.customer;
}

function customerIdForToken(token) {
  return db.prepare("SELECT ref FROM tokens WHERE token=? AND kind='user'").get(token)?.ref;
}

function orderBody(clientOrderId, qty = 1, promo) {
  return {
    client_order_id: clientOrderId,
    method: 'delivery',
    place: 'Янтарный',
    addr: 'Советская 1',
    slot: 'asap',
    pay: 'cash',
    comment: 'Проверка идемпотентности',
    items: [{ id: 'idempotency-pizza', oi: 1, qty }],
    ...(promo ? { promo } : {}),
  };
}

before(async () => {
  child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ZERNO_TEST_NOW: '2026-11-02T14:00:00.000Z',
      DB_PATH: dbPath,
      PORT: String(port),
      TELEGRAM_BOT_TOKEN: '',
      TG_WEBHOOK_SECRET: '',
      SMS_AUTH_ENABLED: 'true',
      ADMIN_CODE: 'integration-order-verification-admin-2026',
      CASHIER_CODE: 'integration-order-verification-cashier-2026',
      DISPATCH_CODE: 'integration-order-verification-dispatch-2026',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => { serverOutput += chunk.toString(); });
  child.stderr.on('data', chunk => { serverOutput += chunk.toString(); });
  await waitForServer();

  db = new Database(dbPath);
  db.prepare(`INSERT INTO menu(
    id,cat,e,name,descr,comp,vol,price,tag,coffee,is_on,img,section,opts,sort_order
  ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'idempotency-pizza', 'pizza', '🍕', 'Тестовая пицца', '', '[]', '', '800/1000', '',
    0, 1, null, 'delivery',
    JSON.stringify([{ l: '30 см', p: 800, sz: 30 }, { l: '35 см', p: 1000, sz: 35 }]),
    1,
  );
  db.prepare("INSERT INTO meta(key,value) VALUES('order_no','40')").run();
  db.prepare(`INSERT INTO promos(id,code,kind,value,active,expires,maxuses,uses,created,scope)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    'idempotency-promo', 'RETRY10', 'percent', 10, 1, null, 1, 0,
    new Date().toISOString(), 'delivery',
  );
});

beforeEach(() => {
  db.exec(`
    DELETE FROM orders;
    DELETE FROM promo_use;
    DELETE FROM events;
    DROP TRIGGER IF EXISTS fail_order_insert;
    UPDATE promos SET uses=0;
    UPDATE meta SET value='40' WHERE key='order_no';
  `);
});

after(async () => {
  if (db) db.close();
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([
      once(child, 'exit'),
      new Promise(resolve => setTimeout(resolve, 4000)),
    ]);
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch {}
  }
});

test('delivery order totals use the published tariff for every supported settlement', async () => {
  const token = await register('Delivery Tariff Guest', '+7 900 200-00-11');
  const tariffs = [
    ['Янтарный', 200], ['Покровское', 200], ['Синявино', 200],
    ['Кленовое', 500], ['Охотное', 500], ['Русское', 500], ['Поваровка', 500],
    ['Морозовка', 500], ['Янтаровка', 500], ['Красноторовка', 500], ['Ягодное', 500],
    ['Донское', 1100], ['Прислово', 1100]
  ];

  const info = await request('/delivery/info');
  assert.equal(info.status, 200, JSON.stringify(info.json));
  for (let index = 0; index < tariffs.length; index++) {
    const [place, fee] = tariffs[index];
    const zone = info.json.zones.find(entry => entry.places.includes(place));
    assert.equal(zone && zone.fee, fee, place + ' delivery zone');
    const body = orderBody('tariff_' + String(index + 1).padStart(2, '0'), 1);
    body.place = place;
    const result = await request('/orders', { method: 'POST', token, body });
    assert.equal(result.status, 200, place + ': ' + JSON.stringify(result.json));
    assert.equal(result.json.order.total, 1000 + fee, place + ' persisted order total');
  }
});

test('same client_order_id replays one order and consumes a promo only once', async () => {
  const token = await register('Idempotency Guest', '+7 900 200-00-01');
  const body = orderBody('ord_retry_same_001', 1, 'RETRY10');

  const first = await request('/orders', { method: 'POST', token, body });
  const retryBody = {
    items: body.items,
    comment: body.comment,
    client_order_id: body.client_order_id,
    method: body.method,
    place: body.place,
    addr: body.addr,
    slot: body.slot,
    pay: body.pay,
    promo: body.promo,
  };
  const retry = await request('/orders', { method: 'POST', token, body: retryBody });

  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(retry.status, 200, JSON.stringify(retry.json));
  assert.equal(retry.json.order.id, first.json.order.id);
  assert.equal(retry.json.order.no, first.json.order.no);
  assert.equal(first.json.order.items[0].oi, 1, 'persist the selected option index for reorder');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '41');
  assert.equal(db.prepare("SELECT uses FROM promos WHERE code='RETRY10'").get().uses, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM promo_use WHERE promo='idempotency-promo'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE a LIKE '%заказ #41%'").get().n, 1);
});

test('same key with a different payload returns a conflict and creates no second order', async () => {
  const token = await register('Payload Guest', '+7 900 200-00-02');
  const first = await request('/orders', {
    method: 'POST', token, body: orderBody('ord_payload_same_002', 1),
  });
  const changed = await request('/orders', {
    method: 'POST', token, body: orderBody('ord_payload_same_002', 2),
  });

  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(changed.status, 409, JSON.stringify(changed.json));
  assert.equal(changed.json.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(changed.json.order.id, first.json.order.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '41');
});

test('concurrent requests with the same key resolve to the same order', async () => {
  const token = await register('Concurrent Guest', '+7 900 200-00-03');
  const body = orderBody('ord_concurrent_same_003', 1);

  const results = await Promise.all([
    request('/orders', { method: 'POST', token, body }),
    request('/orders', { method: 'POST', token, body }),
  ]);

  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.equal(results[0].json.order.id, results[1].json.order.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '41');
});

test('different keys and legacy requests without a key remain separate orders', async () => {
  const token = await register('Legacy Guest', '+7 900 200-00-04');
  const first = await request('/orders', {
    method: 'POST', token, body: orderBody('ord_distinct_004a', 1),
  });
  const second = await request('/orders', {
    method: 'POST', token, body: orderBody('ord_distinct_004b', 1),
  });
  const legacyBody = orderBody('ord_legacy_ignored', 1);
  delete legacyBody.client_order_id;
  const legacy = await request('/orders', { method: 'POST', token, body: legacyBody });

  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(second.status, 200, JSON.stringify(second.json));
  assert.notEqual(first.json.order.id, second.json.order.id);
  assert.equal(legacy.status, 200, JSON.stringify(legacy.json));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 3);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '43');
});

test('the same key can be used by different customers independently', async () => {
  const firstToken = await register('Scoped Guest One', '+7 900 200-00-07');
  const secondToken = await register('Scoped Guest Two', '+7 900 200-00-08');
  const body = orderBody('ord_customer_scope_007', 1);

  const first = await request('/orders', { method: 'POST', token: firstToken, body });
  const second = await request('/orders', { method: 'POST', token: secondToken, body });

  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(second.status, 200, JSON.stringify(second.json));
  assert.notEqual(first.json.order.id, second.json.order.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 2);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '42');
});

test('promo use and order number roll back when order insertion fails', async () => {
  const token = await register('Rollback Guest', '+7 900 200-00-06');
  const eventsBefore = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
  db.exec(`
    CREATE TRIGGER fail_order_insert
    BEFORE INSERT ON orders
    BEGIN
      SELECT RAISE(ABORT, 'forced order insert failure');
    END;
  `);

  const result = await request('/orders', {
    method: 'POST',
    token,
    body: orderBody('ord_rollback_006', 1, 'RETRY10'),
  });

  assert.equal(result.status, 500);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal(db.prepare("SELECT uses FROM promos WHERE code='RETRY10'").get().uses, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM promo_use WHERE promo='idempotency-promo'").get().n, 0);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '40');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, eventsBefore);
});

test('malformed client_order_id is rejected before any order side effect', async () => {
  const token = await register('Invalid Key Guest', '+7 900 200-00-05');
  const result = await request('/orders', {
    method: 'POST', token, body: orderBody('contains spaces', 1),
  });

  assert.equal(result.status, 400);
  assert.equal(result.json.code, 'INVALID_CLIENT_ORDER_ID');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '40');
});


test('pending guest cannot create an order before phone verification or staff activation', async () => {
  const phone = '+7 900 200-01-01';
  const registrationToken = await registerPending('Pending Order Guest', phone);
  const customerId = customerIdForToken(registrationToken);
  assert.equal(db.prepare('SELECT verified FROM customers WHERE id=?').get(customerId).verified, 0);

  const pinLogin = await request('/auth/login', {
    method: 'POST',
    body: { phone, pin: '1234' },
  });
  assert.equal(pinLogin.status, 200, JSON.stringify(pinLogin.json));
  assert.equal(pinLogin.json.customer?.verified, 0);

  const orderNumberBefore = db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value;
  const result = await request('/orders', {
    method: 'POST',
    token: pinLogin.json.token,
    body: orderBody('ord_pending_guest_001', 1),
  });

  assert.equal(result.status, 403, JSON.stringify(result.json));
  assert.equal(result.json.code, 'CUSTOMER_NOT_VERIFIED');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, orderNumberBefore);
});

test('pending guest becomes verified only after a valid OTP login and can then order', async () => {
  const phone = '+7 900 200-01-08';
  const registrationToken = await registerPending('OTP Login Guest', phone);
  const customerId = customerIdForToken(registrationToken);
  assert.equal(db.prepare('SELECT verified FROM customers WHERE id=?').get(customerId).verified, 0);

  await seedOtp(phone, '2468');
  const wrongCode = await request('/auth/login', {
    method: 'POST',
    body: { phone, otp: '9999' },
  });
  assert.equal(wrongCode.status, 403);
  assert.equal(db.prepare('SELECT verified FROM customers WHERE id=?').get(customerId).verified, 0);

  const verifiedLogin = await request('/auth/login', {
    method: 'POST',
    body: { phone, otp: '2468' },
  });
  assert.equal(verifiedLogin.status, 200, JSON.stringify(verifiedLogin.json));
  assert.equal(verifiedLogin.json.customer?.verified, 1);
  assert.equal(db.prepare('SELECT verified FROM customers WHERE id=?').get(customerId).verified, 1);

  const order = await request('/orders', {
    method: 'POST',
    token: verifiedLogin.json.token,
    body: orderBody('ord_otp_login_guest_008', 1),
  });
  assert.equal(order.status, 200, JSON.stringify(order.json));
});

test('OTP-verified guest can create an order', async () => {
  const token = await registerVerified('Verified Order Guest', '+7 900 200-01-02');
  const result = await request('/orders', {
    method: 'POST',
    token,
    body: orderBody('ord_verified_guest_002', 1),
  });

  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal(result.json.order.cid, customerIdForToken(token));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
});

test('employee activation verifies a pending guest and unlocks order creation', async () => {
  const adminToken = await registerVerified('Order Verification Admin', '+7 900 200-01-03');
  await activateStaff(adminToken, 'integration-order-verification-admin-2026');

  const guestToken = await registerPending('Activated Order Guest', '+7 900 200-01-04');
  const guestId = customerIdForToken(guestToken);
  assert.equal(db.prepare('SELECT verified FROM customers WHERE id=?').get(guestId).verified, 0);

  const activation = await request('/staff/activate-guest', {
    method: 'POST',
    token: adminToken,
    body: { id: guestId, pin:'7531' },
  });
  assert.equal(activation.status, 200, JSON.stringify(activation.json));
  assert.equal(db.prepare('SELECT verified FROM customers WHERE id=?').get(guestId).verified, 1);

  const rejected = await request('/orders',{method:'POST',token:guestToken,body:orderBody('ord_staff_activated_guest_004',1)});
  assert.equal(rejected.status,401);
  const login = await request('/auth/login',{method:'POST',body:{phone:'+7 900 200-01-04',pin:'7531'}});
  assert.equal(login.status,200,JSON.stringify(login.json));
  const order = await request('/orders', {
    method: 'POST',
    token: login.json.token,
    body: orderBody('ord_staff_activated_guest_004', 1),
  });
  assert.equal(order.status, 200, JSON.stringify(order.json));
  assert.equal(order.json.order.cid, guestId);
});

test('staff-created customer remains verified and can order after proving phone ownership', async () => {
  const adminToken = await registerVerified('Staff Customer Admin', '+7 900 200-01-05');
  await activateStaff(adminToken, 'integration-order-verification-admin-2026');

  const phone = '+7 900 200-01-06';
  const created = await request('/staff/customers', {
    method: 'POST',
    token: adminToken,
    body: { name: 'Staff Created Order Guest', phone, pin: '1357' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  assert.equal(created.json.customer.verified, 1);

  await seedOtp(phone);
  const login = await request('/auth/login', {
    method: 'POST',
    body: { phone, otp: '2468' },
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  assert.equal(login.json.customer.verified, 1);

  const order = await request('/orders', {
    method: 'POST',
    token: login.json.token,
    body: orderBody('ord_staff_created_guest_006', 1),
  });
  assert.equal(order.status, 200, JSON.stringify(order.json));
});

test('staff role can place staff orders even when its own guest phone profile is unverified', async () => {
  const token = await registerPending('Pending Staff Account', '+7 900 200-01-07');
  const staff = await activateStaff(token, 'integration-order-verification-cashier-2026');
  assert.equal(staff.role, 'cashier');
  assert.equal(staff.verified, 0);

  const result = await request('/orders', {
    method: 'POST',
    token,
    body: orderBody('ord_staff_unverified_007', 1),
  });

  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal(result.json.order.by_staff, 1);
});


test('individual delay requires the opaque order id and never falls back to a public order number', async () => {
  const customerToken = await register('Delay Route Guest', '+7 900 200-03-01');
  const created = await request('/orders', {
    method: 'POST', token: customerToken, body: orderBody('delay-route-order-001'),
  });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const order = created.json.order;

  const dispatcherToken = await registerVerified('Delay Route Dispatcher', '+7 900 200-03-02');
  await activateStaff(dispatcherToken, 'integration-order-verification-dispatch-2026');

  const byPublicNumber = await request('/orders/' + order.no + '/delay', {
    method: 'POST', token: dispatcherToken, body: { min: 30 },
  });

  assert.equal(byPublicNumber.status, 404, JSON.stringify(byPublicNumber.json));
  assert.equal(db.prepare('SELECT eta FROM orders WHERE id=?').get(order.id).eta, '');
});


test('individual delay rejects a historical regular order even when addressed by internal id', async () => {
  const customerToken = await register('Historical Delay Guest', '+7 900 200-03-11');
  const created = await request('/orders', {
    method: 'POST', token: customerToken, body: orderBody('historical-delay-order-001'),
  });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const order = created.json.order;
  db.prepare('UPDATE orders SET created=? WHERE id=?').run('2026-09-12T15:25:16.744Z', order.id);

  const dispatcherToken = await registerVerified('Hist Delay Staff', '+7 900 200-03-12');
  await activateStaff(dispatcherToken, 'integration-order-verification-dispatch-2026');

  const response = await request('/orders/' + order.id + '/delay', {
    method: 'POST', token: dispatcherToken, body: { min: 30 },
  });

  assert.equal(response.status, 409, JSON.stringify(response.json));
  assert.equal(db.prepare('SELECT eta FROM orders WHERE id=?').get(order.id).eta, '');
});

test('dispatcher queue retains all unfinished orders regardless of age or backlog', async () => {
  const token = await registerVerified('Queue Dispatcher', '+7 900 200-03-21');
  await activateStaff(token, 'integration-order-verification-dispatch-2026');
  const customerId = customerIdForToken(token);
  const old = '2000-01-01T10:00:00.000Z';
  const recent = new Date().toISOString();
  const insert = db.prepare(`INSERT INTO orders
    (id,no,cid,name,method,items,gifts,status,created,updated,status_changed_at,by_staff)
    VALUES(?,?,?,?,?,'[]','[]',?,?,?,?,?)`);
  const seed = (no, status, date, staff = 0) =>
    insert.run('queue-' + no, no, customerId, 'Queue test', 'delivery', status, date, date, date, staff);
  db.transaction(() => {
    seed(1, 'cook', old);
    for (let no = 2; no <= 57; no++) seed(no, 'new', recent, no % 2);
    seed(58, 'done', recent);
    seed(59, 'cancel', recent);
    seed(60, 'done', old);
  })();

  const active = await request('/orders', { token });
  assert.equal(active.status, 200);
  assert.deepEqual(active.json.orders.map(o => o.no), Array.from({ length: 50 }, (_, i) => 57 - i));
  assert.equal(active.json.nextBeforeNo, 8);
  const next = await request('/orders?beforeNo=' + active.json.nextBeforeNo, { token });
  assert.equal(next.status, 200);
  assert.deepEqual(next.json.orders.map(o => o.no), [7,6,5,4,3,2,1]);
  assert.equal(next.json.orders.find(o => o.no === 1).status, 'cook');
  assert.equal(next.json.nextBeforeNo, null);

  const fresh = await request('/orders?status=new', { token });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.json.orders.length, 50);
  const freshNext = await request('/orders?status=new&beforeNo=' + fresh.json.nextBeforeNo, { token });
  assert.deepEqual(freshNext.json.orders.map(o => o.no), [7,6,5,4,3,2]);
  assert.equal(freshNext.json.nextBeforeNo, null);
  assert.ok(fresh.json.orders.every(o => o.status === 'new'));

  const guests = await request('/orders?staff=0', { token });
  assert.equal(guests.status, 200);
  assert.deepEqual(guests.json.orders.map(o => o.no), [56,54,52,50,48,46,44,42,40,38,36,34,32,30,28,26,24,22,20,18,16,14,12,10,8,6,4,2,1]);
  const staff = await request('/orders?staff=1', { token });
  assert.equal(staff.status, 200);
  assert.equal(staff.json.orders.length, 28);

  // The explicitly requested legacy recent/history view stays bounded.
  const legacy = await request('/orders?done=0', { token });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.json.orders.length, 50);
  assert.ok(legacy.json.orders.some(o => o.status === 'done'));
  assert.ok(legacy.json.orders.every(o => o.no !== 1 && o.no !== 60));
  const history = await request('/orders?status=done', { token });
  assert.equal(history.status, 200);
  assert.deepEqual(history.json.orders.map(o => o.no), [60,58]);
});

test('customer exact order lookup reaches older orders and never returns another owner\'s order', async () => {
  const owner = await registerVerified('Exact Owner', '+7 900 200-03-22');
  const other = await registerVerified('Exact Other', '+7 900 200-03-23');
  const ownerId = customerIdForToken(owner);
  const otherId = customerIdForToken(other);
  const insert = db.prepare(`INSERT INTO orders(id,no,cid,name,method,items,gifts,status,created,updated)
    VALUES(?,?,?,?,?,'[]','[]','done',?,?)`);
  const now = new Date().toISOString();
  for (let no = 1; no <= 22; no++) insert.run('exact-' + no, no, ownerId, 'Test', 'pickup', now, now);
  insert.run('exact-other', 23, otherId, 'Test', 'pickup', now, now);
  const recent = await request('/orders/mine', { token: owner });
  assert.equal(recent.json.orders.length, 20);
  assert.ok(recent.json.orders.every(order => order.no !== 1));
  for (const query of ['no=1', 'id=exact-1']) {
    const found = await request('/orders/mine?' + query, { token: owner });
    assert.equal(found.status, 200);
    assert.deepEqual(found.json.orders.map(o => o.id), ['exact-1']);
    const foreign = await request('/orders/mine?' + query, { token: other });
    assert.equal(foreign.status, 200);
    assert.deepEqual(foreign.json.orders, []);
  }
  for (const query of ['no=0', 'no=1x', 'no=1&no=2', 'no=1&id=exact-1', 'id=']) {
    assert.equal((await request('/orders/mine?' + query, { token: owner })).status, 400, query);
  }
  assert.equal((await request('/orders/mine?no=1')).status, 401);
});

test('active order quota preserves idempotent replay and releases terminal capacity', async () => {
  const token = await registerVerified('Quota Guest', '+7 900 200-03-24');
  const cid = customerIdForToken(token);
  const now = new Date().toISOString();
  const insert = db.prepare(`INSERT INTO orders(id,no,cid,name,method,items,gifts,status,created,updated)
    VALUES(?,?,?,?,?,'[]','[]','new',?,?)`);
  for (let n = 1; n <= 19; n++) insert.run('quota-' + n, n, cid, 'Quota', 'pickup', now, now);
  const body = orderBody('quota-last-001');
  const first = await request('/orders', { method: 'POST', token, body });
  assert.equal(first.status, 200);
  const rejected = await request('/orders', { method: 'POST', token, body: orderBody('quota-next-001') });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.json.code, 'ACTIVE_ORDER_LIMIT');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders WHERE cid=?').get(cid).n, 20);
  const replay = await request('/orders', { method: 'POST', token, body });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.order.id, first.json.order.id);
  db.prepare("UPDATE orders SET status='done' WHERE id='quota-1'").run();
  const after = await request('/orders', { method: 'POST', token, body: orderBody('quota-next-001') });
  assert.equal(after.status, 200);
});

test('modifier limit rejects invalid cart before order insertion', async () => {
  const token = await registerVerified('Modifier Limit', '+7 900 200-03-26');
  const body = orderBody('modifier-limit-001');
  body.items[0].modifiers = Array.from({length: 21}, () => ({ id: 'idempotency-pizza' }));
  const rejected = await request('/orders', { method: 'POST', token, body });
  assert.equal(rejected.status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n, 0);
  body.items[0].modifiers = [];
  const accepted = await request('/orders', { method: 'POST', token, body });
  assert.equal(accepted.status, 200);
});

test('account deletion waits for active fulfillment without losing customer or order', async () => {
  const token = await registerVerified('Deletion Guest', '+7 900 200-03-27');
  const cid = customerIdForToken(token);
  const created = await request('/orders', { method: 'POST', token, body: orderBody('delete-active-001') });
  assert.equal(created.status, 200);
  const order = created.json.order;
  const blocked = await request('/me', { method: 'DELETE', token });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, 'ACTIVE_ORDERS_EXIST');
  assert.equal(db.prepare('SELECT cid FROM orders WHERE id=?').get(order.id).cid, cid);
  assert.equal((await request('/me', { token })).status, 200);
  db.prepare("UPDATE orders SET status='done' WHERE id=?").run(order.id);
  assert.equal((await request('/me', { method: 'DELETE', token })).status, 200);
  assert.equal(db.prepare('SELECT cid FROM orders WHERE id=?').get(order.id).cid, '');
  assert.equal((await request('/me', { token })).status, 401);
});

test('oversized delivery addresses are rejected and historical oversized rows are flagged in list responses', async () => {
  const token = await registerVerified('Address Guest', '+7 900 200-03-28');
  const staff = await registerVerified('Address Dispatcher', '+7 900 200-03-29');
  await activateStaff(staff, 'integration-order-verification-dispatch-2026');
  const body = orderBody('address-limit-001');
  for (const extra of [
    {street:'x'.repeat(121),house:'1'},
    {street:'Советская',house:'1'.repeat(21)},
    {addr:'x'.repeat(501)}
  ]) {
    const rejected = await request('/orders', {method:'POST',token,body:{...body,...extra}});
    assert.equal(rejected.status,400,JSON.stringify(rejected.json));
    assert.equal(rejected.json.code,'ADDRESS_TOO_LONG');
  }
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n,0);
  const created = await request('/orders',{method:'POST',token,body});
  assert.equal(created.status,200);
  const id = created.json.order.id;
  const legacy = 'x'.repeat(501);
  db.prepare('UPDATE orders SET addr=? WHERE id=?').run(legacy,id);
  const queue = await request('/orders',{token:staff});
  const found = queue.json.orders.find(o=>o.id===id);
  assert.ok(found.addr.length<=500);
  assert.equal(found.address_truncated,true);
  const mine = await request('/orders/mine?id='+encodeURIComponent(id),{token});
  assert.equal(mine.json.orders[0].address_truncated,true);
  assert.equal(db.prepare('SELECT addr FROM orders WHERE id=?').get(id).addr,legacy);
});

test('oversized delivery slots are rejected and legacy slot values remain bounded in public and staff reads',async()=>{
  const token=await registerVerified('Slot Guest','+7 900 200-03-30');
  const staff=await registerVerified('Slot Dispatcher','+7 900 200-03-31');
  await activateStaff(staff,'integration-order-verification-dispatch-2026');
  const long='26.10'+' '.repeat(10000)+'|20:30–21:00';
  const rejected=await request('/orders',{method:'POST',token,body:{...orderBody('slot-limit-001'),slot:long}});
  assert.equal(rejected.status,400);
  assert.equal(rejected.json.code,'SLOT_TOO_LONG');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n,0);
  const created=await request('/orders',{method:'POST',token,body:orderBody('slot-limit-002')});
  assert.equal(created.status,200);
  const id=created.json.order.id;
  db.prepare('UPDATE orders SET slot=?,is_preorder=1 WHERE id=?').run(long,id);
  const queue=await request('/orders',{token:staff});
  assert.ok(queue.json.orders.find(o=>o.id===id).slot.length<=64);
  const mine=await request('/orders/mine?id='+id,{token});
  assert.ok(mine.json.orders[0].slot.length<=64);
  const delivery=await request('/delivery/info');
  assert.equal(delivery.status,200);
  assert.ok(delivery.json.busySlots.every(s=>s.length<=64));
  assert.equal(db.prepare('SELECT slot FROM orders WHERE id=?').get(id).slot,long);
});

test('complete delivery and pickup journeys retain ownership, queue, status, history and one review', async () => {
  const guest = await registerVerified('Journey Guest', '+7 900 200-03-32');
  const dispatcher = await registerVerified('Journey Dispatcher', '+7 900 200-03-33');
  await activateStaff(dispatcher, 'integration-order-verification-dispatch-2026');
  const cid = customerIdForToken(guest);
  // Test server has Telegram disabled; verify durable requests, not external sends.
  db.prepare('UPDATE customers SET tg=?,notify_tg=1 WHERE id=?').run('700000123', cid);

  for (const method of ['delivery', 'pickup']) {
    const body = { ...orderBody('journey_' + method + '_001'), method };
    if (method === 'pickup') { body.place = ''; body.addr = ''; }
    const created = await request('/orders', { method: 'POST', token: guest, body });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const order = created.json.order;
    assert.equal(order.status, 'new');
    assert.equal(order.cid, cid);
    assert.ok(order.total > 0);
    const replay = await request('/orders', { method: 'POST', token: guest, body });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.order.id, order.id);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM orders WHERE id=?').get(order.id).n, 1);

    const change = (token, status) => request('/orders/' + encodeURIComponent(order.id) + '/status', {
      method: 'POST', token, body: { status }
    });
    const check = async status => {
      const mine = await request('/orders/mine?id=' + encodeURIComponent(order.id), { token: guest });
      assert.equal(mine.status, 200);
      assert.equal(mine.json.orders.length, 1);
      assert.equal(mine.json.orders[0].status, status);
      assert.equal(mine.json.orders[0].total, order.total);
      const queue = await request('/orders', { token: dispatcher });
      assert.equal(queue.status, 200);
      assert.equal(queue.json.orders.some(o => o.id === order.id), status !== 'done');
      if (status !== 'done') {
        assert.equal(queue.json.orders.find(o => o.id === order.id).status, status);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM order_reviews WHERE order_id=?').get(order.id).n, 0);
      }
    };
    await check('new');
    assert.equal((await change(guest, 'accept')).status, 403);
    assert.equal((await change(dispatcher, 'done')).status, 409);
    await check('new');

    const stages = method === 'delivery' ? ['accept', 'cook', 'way', 'done'] : ['accept', 'cook', 'done'];
    for (const stage of stages) {
      if (method === 'pickup' && stage === 'done') assert.equal((await change(dispatcher, 'way')).status, 409);
      const transition = await change(dispatcher, stage);
      assert.equal(transition.status, 200, JSON.stringify(transition.json));
      await check(stage);
    }
    const history = await request('/orders/history?no=' + order.no, { token: dispatcher });
    assert.equal(history.status, 200);
    assert.deepEqual(history.json.orders.map(o => [o.id, o.status]), [[order.id, 'done']]);
    assert.equal((await change(dispatcher, 'done')).status, 409);
    const reviews = db.prepare('SELECT order_no,customer_id,brand,callback_token FROM order_reviews WHERE order_id=?').all(order.id);
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].order_no, order.no);
    assert.equal(reviews[0].customer_id, cid);
    assert.equal(reviews[0].brand, 'delivery');
    assert.match(reviews[0].callback_token, /^[a-f0-9]{24}$/);
  }
});

test('admin retries create one menu item and schedule one weekly broadcast, not a second mutation', async () => {
  const token = await registerVerified('Admin Retry Fixture', '+7 900 200-04-71');
  await activateStaff(token, 'integration-order-verification-admin-2026');
  const menu = { operation_id: randomUUID(), section: 'coffee', cat: 'coffee', name: 'Retry fixture dish', price: '150', on: 1 };
  const create = body => request('/menu', { method: 'POST', token, body });
  const first = await create(menu);
  const retry = await create(menu);
  assert.equal(first.status, 200);
  assert.equal(retry.status, 200);
  assert.equal(retry.json.id, first.json.id);
  assert.equal(retry.json.replayed, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM menu WHERE name=?').get(menu.name).n, 1);
  assert.equal((await create({ ...menu, price: '200' })).status, 409);
  assert.equal((await create({ ...menu, operation_id: 'invalid' })).status, 400);

  const promo = { operation_id: randomUUID(), text: 'Retry gift', threshold: 1500, gift: 'Test gift', until: null, push: true };
  const save = body => request('/admin/weekpromo', { method: 'PUT', token, body });
  const [a, b] = await Promise.all([save(promo), save(promo)]);
  assert.deepEqual([a.status, b.status], [200,200]);
  assert.equal([a,b].filter(r => r.json.replayed === true).length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM events WHERE a='пуш: пятничный подарок'").get().n, 1);
  assert.equal((await save({ ...promo, text: 'Changed' })).status, 409);
  assert.equal((await save({ ...promo, operation_id: menu.operation_id })).status, 409);
  assert.equal((await save({ pmName: 'Disabled pizza', pmOn: false, operation_id: randomUUID() })).status, 200);
  const config = await request('/admin/weekpromo', { token });
  assert.equal(config.status, 200);
  assert.deepEqual(config.json.pizzaMonth, { name: 'Disabled pizza', on: false });
  assert.equal((await request('/delivery/info')).json.pizzaMonth, null);
  db.prepare("DELETE FROM meta WHERE key IN ('week_promo','pizza_month')").run();
});

test('order creation and recipient outbox commit atomically, including promo and idempotent retry', async () => {
  const token = await register('Outbox Guest', '+7 900 200-00-91');
  const customerId = customerIdForToken(token);
  const body = orderBody('ord_creation_outbox_091', 1, 'RETRY10');
  db.exec(`
    CREATE TRIGGER fail_creation_notification_enqueue
    BEFORE INSERT ON order_creation_outbox
    WHEN NEW.kind='customer'
    BEGIN
      SELECT RAISE(ABORT, 'forced creation notification failure');
    END;
  `);
  try {
    const result = await request('/orders', { method: 'POST', token, body });
    assert.equal(result.status, 500);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_creation_outbox').get().n, 0);
    assert.equal(db.prepare("SELECT uses FROM promos WHERE code='RETRY10'").get().uses, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM promo_use WHERE promo='idempotency-promo'").get().n, 0);
    assert.equal(db.prepare("SELECT value FROM meta WHERE key='order_no'").get().value, '40');
  } finally {
    db.exec('DROP TRIGGER fail_creation_notification_enqueue');
  }
  const created = await request('/orders', { method: 'POST', token, body });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const events = () => db.prepare('SELECT id,customer_id,kind FROM order_creation_outbox WHERE order_id=? ORDER BY id').all(created.json.order.id);
  const before = events();
  assert.equal(before.filter(row => row.kind === 'customer' && row.customer_id === customerId).length, 1);
  const replay = await request('/orders', { method: 'POST', token, body });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.order.id, created.json.order.id);
  assert.deepEqual(events(), before);
  assert.equal(db.prepare("SELECT uses FROM promos WHERE code='RETRY10'").get().uses, 1);
});
