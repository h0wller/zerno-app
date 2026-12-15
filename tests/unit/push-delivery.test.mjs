import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createECDH } from 'node:crypto';
import { createPushSender } from '../../server/services/push.js';
import { createFcmSender } from '../../server/services/fcm.js';

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const p256dh = ecdh.getPublicKey('base64url', 'uncompressed');
const auth = Buffer.from('secret-auth-material-12345').toString('base64url');

function storedSubscription(endpoint) {
  return JSON.stringify({ endpoint, keys: { p256dh, auth } });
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

function addSubscription(database, sub, cid = 'customer-1') {
  database.prepare('INSERT INTO subs(cid,sub) VALUES(?,?)').run(cid, sub);
}

test('push sender reports partial delivery without hiding a failed channel', async () => {
  const database = setup();
  const staleSubscription = storedSubscription(
    'https://push.example.invalid/private-endpoint'
  );
  addSubscription(database, staleSubscription);

  const sendPush = createPushSender({
    database,
    sendTelegram: async () => ({
      ok: false, reason: 'network_error', code: 'ETIMEDOUT',
      error: 'must not be exposed',
    }),
    sendFcm: async () => ({
      status: 'accepted', sent: 1, failed: 0, attempted: 1, errors: [],
    }),
    sendNotification: async () => {
      const error = new Error('provider body must not be exposed');
      error.statusCode = 410;
      error.endpoint = 'https://push.example.invalid/private-endpoint';
      error.body = 'private-provider-response';
      throw error;
    },
  });

  const result = await sendPush('customer-1', {
    title: 'Test',
    text: 'Plain text',
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'partial');
  assert.equal(result.telegram.status, 'failed');
  assert.equal(result.telegram.errors[0].code, 'ETIMEDOUT');
  assert.equal(result.fcm.status, 'accepted');
  assert.equal(result.web.status, 'failed');
  assert.equal(result.web.errors[0].code, 'WEB_PUSH_GONE');
  assert.equal(result.web.errors[0].retryable, false);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subs').get().count, 0);

  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /private-endpoint|private-provider-response|must not be exposed/);
  assert.equal(serialized.includes(p256dh), false);
  assert.equal(serialized.includes(auth), false);
  database.close();
});

test('disabled notification channels are reported as skipped, not failed', async () => {
  const database = setup();
  database.prepare('UPDATE customers SET notify_tg=0, notify_web=0 WHERE id=?').run('customer-1');
  const sendPush = createPushSender({
    database,
    sendTelegram: async () => { throw new Error('must not send'); },
    sendFcm: async () => { throw new Error('must not send'); },
    sendNotification: async () => { throw new Error('must not send'); },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.telegram.status, 'skipped');
  assert.equal(result.fcm.status, 'skipped');
  assert.equal(result.web.status, 'skipped');
  assert.equal(result.channels.skipped, 3);
  database.close();
});

test('transient Web Push failures retain the subscription and expose only a safe code', async () => {
  const database = setup();
  const subscription = storedSubscription(
    'https://push.example.invalid/do-not-log'
  );
  addSubscription(database, subscription);

  const sendPush = createPushSender({
    database,
    sendTelegram: async () => ({ ok: false, reason: 'no_tg' }),
    sendFcm: async () => ({ status: 'unavailable', sent: 0, failed: 0, attempted: 0 }),
    sendNotification: async () => {
      const error = new Error('secret provider payload');
      error.statusCode = 503;
      error.body = 'secret provider payload';
      error.endpoint = 'https://push.example.invalid/do-not-log';
      throw error;
    },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.status, 'failed');
  assert.equal(result.web.status, 'failed');
  assert.equal(result.web.errors[0].code, 'WEB_PUSH_TRANSIENT_ERROR');
  assert.equal(result.web.errors[0].retryable, true);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subs').get().count, 1);
  assert.doesNotMatch(JSON.stringify(result), /do-not-log|secret provider payload/);
  assert.equal(JSON.stringify(result).includes(p256dh), false);
  assert.equal(JSON.stringify(result).includes(auth), false);
  database.close();
});

test('Web Push VAPID authorization failures retain the endpoint and are not retried automatically', async () => {
  const database = setup();
  const subscription = storedSubscription(
    'https://push.example.invalid/private-vapid-endpoint'
  );
  addSubscription(database, subscription);

  const sendPush = createPushSender({
    database,
    sendTelegram: async () => ({ ok: false, reason: 'no_tg' }),
    sendFcm: async () => ({ status: 'unavailable', sent: 0, failed: 0, attempted: 0 }),
    sendNotification: async () => {
      const error = new Error('private authorization response');
      error.statusCode = 403;
      error.endpoint = 'https://push.example.invalid/private-vapid-endpoint';
      error.body = 'private authorization response';
      throw error;
    },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.status, 'failed');
  assert.equal(result.web.errors[0].code, 'WEB_PUSH_AUTH_ERROR');
  assert.equal(result.web.errors[0].retryable, false);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subs').get().count, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-vapid-endpoint|private authorization response/);
  assert.equal(JSON.stringify(result).includes(p256dh), false);
  assert.equal(JSON.stringify(result).includes(auth), false);
  database.close();
});

test('malformed stored Web Push subscription is removed as permanent local corruption', async () => {
  const database = setup();
  addSubscription(database, '{not-json');

  let sendCount = 0;
  const sendPush = createPushSender({
    database,
    sendTelegram: async () => ({ ok: false, reason: 'no_tg' }),
    sendFcm: async () => ({ status: 'unavailable', sent: 0, failed: 0, attempted: 0 }),
    sendNotification: async () => { sendCount += 1; },
  });

  const result = await sendPush('customer-1', { title: 'Test', text: 'Body' });
  assert.equal(result.web.status, 'failed');
  assert.equal(result.web.errors[0].code, 'WEB_PUSH_INVALID_SUBSCRIPTION');
  assert.equal(result.web.errors[0].retryable, false);
  assert.equal(sendCount, 0);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM subs').get().count, 0);
  database.close();
});

test('FCM removes only definitively invalid registration tokens', async () => {
  const database = setup();
  database.prepare('INSERT INTO fcm(cid,token) VALUES(?,?)').run('customer-1', 'stale-token');
  database.prepare('INSERT INTO fcm(cid,token) VALUES(?,?)').run('customer-1', 'ambiguous-token');

  const sendFcm = createFcmSender({
    database,
    isReady: () => true,
    getMessagingClient: () => ({
      async send({ token }) {
        const error = new Error('provider error');
        error.code = token === 'stale-token'
          ? 'messaging/registration-token-not-registered'
          : 'messaging/invalid-argument';
        throw error;
      },
    }),
  });

  const result = await sendFcm('customer-1', 'Title', 'Body');
  assert.equal(result.status, 'failed');
  assert.equal(result.attempted, 2);
  assert.equal(result.failed, 2);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM fcm WHERE token=?').get('stale-token').count, 0);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM fcm WHERE token=?').get('ambiguous-token').count, 1);
  assert.equal(result.errors.find(error => error.code === 'messaging/invalid-argument').retryable, false);
  assert.doesNotMatch(JSON.stringify(result), /stale-token|ambiguous-token|provider error/);
  database.close();
});

test('temporary FCM provider errors are classified as retryable and retain the token', async () => {
  const database = setup();
  database.prepare('INSERT INTO fcm(cid,token) VALUES(?,?)').run('customer-1', 'keep-this-token');

  const sendFcm = createFcmSender({
    database,
    isReady: () => true,
    getMessagingClient: () => ({
      async send() {
        const error = new Error('private provider details');
        error.code = 'messaging/server-unavailable';
        throw error;
      },
    }),
  });

  const result = await sendFcm('customer-1', 'Title', 'Body');
  assert.equal(result.status, 'failed');
  assert.equal(result.errors[0].code, 'messaging/server-unavailable');
  assert.equal(result.errors[0].retryable, true);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM fcm').get().count, 1);
  assert.doesNotMatch(JSON.stringify(result), /keep-this-token|private provider details/);
  database.close();
});

test('FCM distinguishes missing configuration from an empty token set', async () => {
  const database = setup();
  const sendFcm = createFcmSender({
    database,
    isReady: () => false,
    getMessagingClient: () => { throw new Error('not configured'); },
  });

  const notConfigured = await sendFcm('customer-1', 'Title', 'Body');
  assert.equal(notConfigured.status, 'unavailable');
  assert.equal(notConfigured.reason, 'not_configured');

  const readySender = createFcmSender({
    database,
    isReady: () => true,
    getMessagingClient: () => ({ send: async () => 'message-id' }),
  });
  const noTokens = await readySender('customer-1', 'Title', 'Body');
  assert.equal(noTokens.status, 'unavailable');
  assert.equal(noTokens.reason, 'no_token');
  database.close();
});

test('guarded FCM delivery stops before the next token after authorization is revoked', async t => {
  const database = new Database(':memory:');
  t.after(() => database.close());
  database.exec("CREATE TABLE fcm(cid TEXT,token TEXT); INSERT INTO fcm VALUES('staff','first'),('staff','second')");
  let permitted = true;
  const calls = [];
  const sendFcm = createFcmSender({
    database, isReady: () => true,
    getMessagingClient: () => ({ send: async message => { calls.push(message.token); permitted = false; } }),
  });
  const result = await sendFcm('staff', 'Test', 'Kitchen details', () => permitted);
  assert.deepEqual(calls, ['first']);
  assert.equal(result.attempted, 1);
  assert.equal(result.sent, 1);
});


test('FCM skips a token rebound to another account during fan-out and still delivers to the remaining owner', async t => {
  const database = setup();
  t.after(() => database.close());
  database.exec("INSERT INTO customers(id,tg) VALUES('customer-2','70002')");
  const tokens = ['device-a', 'device-b', 'device-c'];
  for (const token of tokens) database.prepare('INSERT INTO fcm(cid,token) VALUES(?,?)').run('customer-1', token);
  const calls = [];
  let rebound;
  const sendFcm = createFcmSender({
    database, isReady: () => true,
    getMessagingClient: () => ({
      send: async ({ token }) => {
        calls.push(token);
        if (calls.length === 1) {
          rebound = tokens.find(value => value !== token);
          // Same ownership change as POST /api/push/fcm.
          database.prepare("INSERT INTO fcm(cid,token) VALUES(?,?) ON CONFLICT(token) DO UPDATE SET cid=excluded.cid")
            .run('customer-2', rebound);
        }
      },
    }),
  });
  const result = await sendFcm('customer-1', 'Test', 'Synthetic kitchen details', () => true);
  assert.equal(calls.length, 2);
  assert.deepEqual(new Set(calls), new Set(tokens.filter(token => token !== rebound)));
  assert.equal(result.status, 'accepted');
  assert.equal(result.attempted, 2);
  assert.equal(result.sent, 2);
  assert.equal(result.failed, 0);
  assert.equal(database.prepare('SELECT cid FROM fcm WHERE token=?').get(rebound).cid, 'customer-2');
  assert.doesNotMatch(JSON.stringify(result), /device-[abc]/);
});


test('FCM fails closed when the next token ownership cannot be checked', async t => {
  const database = setup();
  t.after(() => database.close());
  for (const token of ['first', 'second']) database.prepare('INSERT INTO fcm(cid,token) VALUES(?,?)').run('customer-1', token);
  let calls = 0;
  const sendFcm = createFcmSender({
    database, isReady: () => true,
    getMessagingClient: () => ({
      send: async () => { calls++; database.exec('DROP TABLE fcm'); },
    }),
  });
  const result = await sendFcm('customer-1', 'Test', 'Synthetic details');
  assert.equal(calls, 1);
  assert.equal(result.status, 'partial');
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.errors[0].code, 'FCM_TOKEN_LOOKUP_FAILED');
});
