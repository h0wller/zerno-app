import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createECDH } from 'node:crypto';
import { createPushSender } from '../../server/services/push.js';

const endpoint = 'https://push.example.invalid/subscription';
const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const p256dh = ecdh.getPublicKey('base64url', 'uncompressed');
const auth = Buffer.alloc(16, 9).toString('base64url');

function validSubscription(overrides = {}) {
  return {
    endpoint,
    keys: { p256dh, auth },
    ...overrides,
  };
}

function setup() {
  const database = new Database(':memory:');
  database.exec(`
    CREATE TABLE customers(
      id TEXT PRIMARY KEY, tg TEXT, notify_tg INTEGER DEFAULT 1,
      notify_web INTEGER DEFAULT 1
    );
    CREATE TABLE subs(cid TEXT NOT NULL, sub TEXT NOT NULL UNIQUE);
    CREATE TABLE fcm(cid TEXT NOT NULL, token TEXT NOT NULL UNIQUE);
    INSERT INTO customers(id,tg,notify_tg,notify_web)
      VALUES('customer-1','70001',1,1);
  `);
  return database;
}

function addSubscription(database, subscription, cid = 'customer-1') {
  database.prepare('INSERT INTO subs(cid,sub) VALUES(?,?)')
    .run(cid, typeof subscription === 'string' ? subscription : JSON.stringify(subscription));
}

function createSender(database, overrides = {}) {
  return createPushSender({
    database,
    sendTelegram: async () => ({ ok: false, reason: 'no_tg' }),
    sendFcm: async () => ({ status: 'unavailable', attempted: 0, sent: 0, failed: 0, errors: [] }),
    sendNotification: async () => {},
    ...overrides,
  });
}

test('all three delivery channels accepted produce an accepted aggregate', async () => {
  const database = setup();
  addSubscription(database, validSubscription());
  const sendPush = createSender(database, {
    sendTelegram: async () => ({ ok: true }),
    sendFcm: async () => ({ status: 'accepted', attempted: 1, sent: 1, failed: 0 }),
    sendNotification: async () => {},
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'accepted');
  assert.equal(result.telegram.status, 'accepted');
  assert.equal(result.fcm.status, 'accepted');
  assert.equal(result.web.status, 'accepted');
  assert.deepEqual(result.channels, {
    attempted: 3, accepted: 3, failed: 0, skipped: 0, unavailable: 0, status: 'accepted',
  });
  database.close();
});

test('Telegram failure with accepted FCM and Web Push is partial, not failed', async () => {
  const database = setup();
  addSubscription(database, validSubscription());
  const sendPush = createSender(database, {
    sendTelegram: async () => ({ ok: false, reason: 'network_error', code: 'ETIMEDOUT' }),
    sendFcm: async () => ({ status: 'accepted', attempted: 1, sent: 1, failed: 0 }),
    sendNotification: async () => {},
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'partial');
  assert.equal(result.telegram.status, 'failed');
  assert.equal(result.fcm.status, 'accepted');
  assert.equal(result.web.status, 'accepted');
  assert.equal(result.channels.accepted, 2);
  assert.equal(result.channels.failed, 1);
  database.close();
});

test('Telegram acceptance with failed FCM and Web Push is partial', async () => {
  const database = setup();
  addSubscription(database, validSubscription());
  const sendPush = createSender(database, {
    sendTelegram: async () => ({ ok: true }),
    sendFcm: async () => ({ status: 'failed', attempted: 1, sent: 0, failed: 1 }),
    sendNotification: async () => {
      const error = new Error('provider unavailable');
      error.statusCode = 503;
      throw error;
    },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'partial');
  assert.equal(result.telegram.status, 'accepted');
  assert.equal(result.fcm.status, 'failed');
  assert.equal(result.web.status, 'failed');
  assert.equal(result.channels.accepted, 1);
  assert.equal(result.channels.failed, 2);
  database.close();
});

test('failure of every enabled channel produces failed aggregate', async () => {
  const database = setup();
  addSubscription(database, validSubscription());
  const sendPush = createSender(database, {
    sendTelegram: async () => ({ ok: false, reason: 'network_error', code: 'ECONNRESET' }),
    sendFcm: async () => ({ status: 'failed', attempted: 1, sent: 0, failed: 1 }),
    sendNotification: async () => {
      const error = new Error('provider unavailable');
      error.statusCode = 503;
      throw error;
    },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(result.channels.accepted, 0);
  assert.equal(result.channels.failed, 3);
  database.close();
});

test('structurally invalid Web Push subscriptions are removed before provider invocation', async () => {
  const database = setup();
  const invalid = [
    { endpoint },
    { endpoint, keys: {} },
    { endpoint, keys: { p256dh: 42, auth } },
    { endpoint, keys: { p256dh: 'not*base64url', auth } },
    { endpoint, keys: { p256dh: Buffer.from([4, ...Array(64).fill(7)]).toString('base64url'), auth } },
    { endpoint, keys: { p256dh, auth: 'short' } },
    { endpoint: 'http://push.example.invalid/subscription', keys: { p256dh, auth } },
    { endpoint, keys: [p256dh, auth] },
  ];
  for (const subscription of invalid) addSubscription(database, subscription);

  let providerCalls = 0;
  const sendPush = createSender(database, {
    sendNotification: async () => { providerCalls += 1; },
  });
  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });

  assert.equal(providerCalls, 0);
  assert.equal(result.web.failed, invalid.length);
  assert.equal(result.web.errors.length, 5, 'returned diagnostics remain bounded');
  assert.ok(result.web.errors.every(error => (
    error.code === 'WEB_PUSH_INVALID_SUBSCRIPTION' && error.retryable === false
  )));
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subs').get().count, 0);
  database.close();
});

test('valid Web Push keys reach the provider and the subscription remains stored', async () => {
  const database = setup();
  addSubscription(database, validSubscription());
  let received;
  const sendPush = createSender(database, {
    sendNotification: async subscription => { received = subscription; },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.deepEqual(received, validSubscription());
  assert.equal(result.web.status, 'accepted');
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subs').get().count, 1);
  database.close();
});

test('Web Push 429 and timeout are retryable and retain subscriptions', async () => {
  const database = setup();
  addSubscription(database, validSubscription({ endpoint: 'https://push.example.invalid/rate-limited' }));
  addSubscription(database, validSubscription({ endpoint: 'https://push.example.invalid/timed-out' }));
  let calls = 0;
  const sendPush = createSender(database, {
    sendNotification: async () => {
      calls += 1;
      const error = new Error(
        calls === 1 ? 'provider rate limited' : 'Socket timeout: PRIVATE_PROVIDER_TIMEOUT'
      );
      if (calls === 1) error.statusCode = 429;
      throw error;
    },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.web.failed, 2);
  assert.equal(result.web.errors[0].code, 'WEB_PUSH_TRANSIENT_ERROR');
  assert.equal(result.web.errors[0].retryable, true);
  assert.equal(result.web.errors[1].code, 'WEB_PUSH_TRANSPORT_ERROR');
  assert.equal(result.web.errors[1].retryable, true);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subs').get().count, 2);
  assert.doesNotMatch(JSON.stringify(result), /provider rate limited|Socket timeout|PRIVATE_PROVIDER_TIMEOUT/);
  database.close();
});

test('FCM status and counters are normalized from counts instead of trusting a contradictory status', async () => {
  const database = setup();
  const sendPush = createSender(database, {
    sendFcm: async () => ({
      status: 'accepted',
      attempted: 0,
      sent: 0,
      failed: 1,
      errors: [],
    }),
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.fcm.ok, false);
  assert.equal(result.fcm.status, 'failed');
  assert.equal(result.fcm.attempted, 1);
  assert.equal(result.fcm.failed, 1);
  database.close();
});

test('fire-and-forget sendPush contains unexpected orchestration rejection', async () => {
  const database = setup();
  const sendPush = createSender(database);
  const logs = [];
  const originalError = console.error;
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  const hostileNotification = new Proxy({}, {
    get() { throw new Error('PRIVATE_NOTIFICATION_GETTER'); },
  });
  console.error = (...args) => logs.push(args);
  process.on('unhandledRejection', onUnhandled);

  try {
    sendPush('customer-1', hostileNotification);
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    process.off('unhandledRejection', onUnhandled);
    console.error = originalError;
  }

  assert.deepEqual(unhandled, []);
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0], ['[push] delivery orchestration failed']);
  const awaited = await sendPush('customer-1', hostileNotification);
  assert.equal(awaited.ok, false);
  assert.equal(awaited.status, 'failed');
  assert.equal(awaited.errors[0].code, 'PUSH_SEND_FAILED');
  assert.doesNotMatch(JSON.stringify(awaited), /PRIVATE_NOTIFICATION_GETTER/);
  database.close();
});

test('guarded fan-out stops later channels when authorization is revoked during Telegram delivery', async t => {
  const database = setup();
  t.after(() => database.close());
  addSubscription(database, validSubscription());
  let permitted = true;
  const calls = [];
  const sendPush = createSender(database, {
    authorizeDelivery: () => permitted,
    sendTelegram: async () => { calls.push('telegram'); permitted = false; return { ok: true }; },
    sendFcm: async () => { calls.push('fcm'); return { status: 'accepted', sent: 1 }; },
    sendNotification: async () => { calls.push('web'); },
  });
  const result = await sendPush('customer-1', { title: 'Test', text: 'Kitchen details' });
  assert.deepEqual(calls, ['telegram']);
  assert.equal(result.channels.accepted, 1);
  assert.equal(result.channels.attempted, 1);
});

test('guarded Web Push fan-out rechecks authorization before each subscription', async t => {
  const database = setup();
  t.after(() => database.close());
  addSubscription(database, validSubscription());
  addSubscription(database, validSubscription({ endpoint: endpoint + '/second' }));
  let permitted = true;
  let calls = 0;
  const sendPush = createSender(database, {
    authorizeDelivery: () => permitted,
    sendNotification: async () => { calls++; permitted = false; },
  });
  const result = await sendPush('customer-1', { title: 'Test', text: 'Kitchen details' });
  assert.equal(calls, 1);
  assert.equal(result.web.attempted, 1);
  assert.equal(result.web.sent, 1);
});


test('Web Push skips a subscription rebound to another account during fan-out and still delivers to the remaining owner', async t => {
  const database = setup();
  t.after(() => database.close());
  database.exec("INSERT INTO customers(id,tg) VALUES('customer-2','70002')");
  const subscriptions = ['a', 'b', 'c'].map(suffix => validSubscription({ endpoint: endpoint + '/' + suffix }));
  for (const subscription of subscriptions) addSubscription(database, subscription);
  const calls = [];
  let rebound;
  const sendPush = createSender(database, {
    authorizeDelivery: () => true,
    sendNotification: async subscription => {
      calls.push(subscription.endpoint);
      if (calls.length === 1) {
        rebound = subscriptions.find(value => value.endpoint !== subscription.endpoint);
        // Same ownership change as POST /api/push/subscribe.
        database.prepare("INSERT INTO subs(cid,sub) VALUES(?,?) ON CONFLICT(sub) DO UPDATE SET cid=excluded.cid")
          .run('customer-2', JSON.stringify(rebound));
      }
    },
  });
  const result = await sendPush('customer-1', { title: 'Test', text: 'Synthetic kitchen details' });
  assert.equal(calls.length, 2);
  assert.deepEqual(new Set(calls), new Set(subscriptions.filter(value => value !== rebound).map(value => value.endpoint)));
  assert.equal(result.status, 'accepted');
  assert.equal(result.web.attempted, 2);
  assert.equal(result.web.sent, 2);
  assert.equal(result.web.failed, 0);
  assert.equal(database.prepare('SELECT cid FROM subs WHERE sub=?').get(JSON.stringify(rebound)).cid, 'customer-2');
  assert.doesNotMatch(JSON.stringify(result), /push\.example\.invalid/);
});


test('Web Push fails closed when the next subscription ownership cannot be checked', async t => {
  const database = setup();
  t.after(() => database.close());
  addSubscription(database, validSubscription());
  addSubscription(database, validSubscription({ endpoint: endpoint + '/second' }));
  let calls = 0;
  const sendPush = createSender(database, {
    sendNotification: async () => { calls++; database.exec('DROP TABLE subs'); },
  });
  const result = await sendPush('customer-1', { title: 'Test', text: 'Synthetic details' });
  assert.equal(calls, 1);
  assert.equal(result.status, 'partial');
  assert.equal(result.web.sent, 1);
  assert.equal(result.web.failed, 1);
  assert.equal(result.web.errors[0].code, 'WEB_PUSH_LOOKUP_FAILED');
});
