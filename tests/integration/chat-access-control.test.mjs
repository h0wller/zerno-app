import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';

async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}

const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
const root = path.resolve(import.meta.dirname, '../..');
const dbPath = path.join(os.tmpdir(), `zerno-chat-security-${randomUUID()}.db`);
let server;
let output = '';

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Test server exited (code=${server.exitCode}, signal=${server.signalCode ?? 'none'}):\\n${output}`);
    }
    try {
      const response = await fetch(`${base}/api/ready`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for test server:\\n${output}`);
}

async function api(method, route, { body, token, chatToken, ip } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(chatToken ? { 'x-chat-access-token': chatToken } : {}),
      ...(ip ? { 'x-forwarded-for': ip } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json = {};
  try { json = await response.json(); } catch {}
  return { status: response.status, json, headers: Object.fromEntries(response.headers.entries()) };
}

async function register(label, suffix) {
  const phone = `+7 900 000-03-${String(suffix).padStart(2, '0')}`;
  const result = await api('POST', '/api/auth/register', {
    body: { name: label, phone, pin: '2468', consent: true }
  });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.ok(result.json.token);
  return result.json;
}

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      TRUST_PROXY: '1',
      PORT: String(port),
      DB_PATH: dbPath,
      TELEGRAM_BOT_TOKEN: '',
      PUBLIC_URL: '',
      TG_WEBHOOK_SECRET: '',
      SMS_AUTH_ENABLED: 'false',
      ADMIN_CODE: 'integration-chat-admin-secret-2026',
      CASHIER_CODE: 'integration-chat-cashier-secret-2026',
      DISPATCH_CODE: 'integration-chat-dispatch-secret-2026'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', chunk => { output += chunk.toString(); });
  server.stderr.on('data', chunk => { output += chunk.toString(); });
  server.on('error', error => { output += `\\nSpawn error: ${error.stack || error.message}`; });
  await waitForServer();
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 4000))]);
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch {}
  }
});

test('a customer can only read and write their own brand-scoped conversation', async () => {
  const owner = await register('Chat Owner', 31);
  const other = await register('Other Customer', 32);
  const key = owner.customer.id + ':c';

  const sent = await api('POST', '/api/chat/send', {
    token: owner.token,
    body: { key, text: 'Private coffee conversation', human: 0, ctx: 'coffee' }
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.json));

  const ownHistory = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), {
    token: owner.token
  });
  assert.equal(ownHistory.status, 200);
  assert.ok(ownHistory.json.msgs.some(message => message.text === 'Private coffee conversation'));

  const anonymousRead = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key));
  assert.equal(anonymousRead.status, 401);

  const foreignRead = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), {
    token: other.token
  });
  assert.equal(foreignRead.status, 403);

  const foreignWrite = await api('POST', '/api/chat/send', {
    token: other.token,
    body: { key, text: 'Forged message', human: 0, ctx: 'coffee' }
  });
  assert.equal(foreignWrite.status, 403);

  const foreignBotLog = await api('POST', '/api/chat/botlog', {
    token: other.token,
    body: { key, text: 'Forged bot reply' }
  });
  assert.equal(foreignBotLog.status, 403);
});

test('anonymous conversation requires a high-entropy capability and does not permit staff-call spoofing', async () => {
  const key = 'anon-' + randomBytes(32).toString('hex') + ':d';
  const chatToken = randomBytes(32).toString('hex');

  const missingCapability = await api('POST', '/api/chat/send', {
    body: { key, text: 'No capability', human: 0, ctx: 'delivery' }
  });
  assert.equal(missingCapability.status, 401);

  const sent = await api('POST', '/api/chat/send', {
    chatToken,
    body: { key, text: 'Anonymous delivery question', human: 0, ctx: 'delivery' }
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.json));

  const noTokenRead = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key));
  assert.equal(noTokenRead.status, 401);

  const unknownKey = 'anon-' + randomBytes(32).toString('hex') + ':d';
  const unknownThreadRead = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(unknownKey));
  assert.equal(unknownThreadRead.status, 401, 'Unauthenticated callers must not distinguish existing and unknown thread keys');

  const wrongCapability = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), {
    chatToken: randomBytes(32).toString('hex')
  });
  assert.equal(wrongCapability.status, 403);

  const history = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), { chatToken });
  assert.equal(history.status, 200);
  assert.ok(history.json.msgs.some(message => message.text === 'Anonymous delivery question'));

  const forgedHumanCall = await api('POST', '/api/chat/send', {
    chatToken,
    body: { key, text: 'Notify staff without a profile', human: 1, ctx: 'delivery' }
  });
  assert.equal(forgedHumanCall.status, 403);

  const forgedBotLog = await api('POST', '/api/chat/botlog', {
    chatToken: randomBytes(32).toString('hex'),
    body: { key, text: 'Forged bot message' }
  });
  assert.equal(forgedBotLog.status, 403);

  const legacyWeakKey = await api('GET', '/api/chat/thread?key=' + encodeURIComponent('anon-12345678:d'), {
    chatToken
  });
  assert.equal(legacyWeakKey.status, 400);
});

test('authorized owner polling a not-yet-created thread gets an empty history, not 404', async () => {
  const anonKey = 'anon-' + randomBytes(32).toString('hex') + ':d';
  const chatToken = randomBytes(32).toString('hex');
  const route = '/api/chat/thread?key=' + encodeURIComponent(anonKey) + '&after=0';

  const empty = await api('GET', route, { chatToken });
  assert.equal(empty.status, 200, JSON.stringify(empty.json));
  assert.deepEqual(empty.json, { msgs: [] });

  // Empty reads never bind a key or create permanent storage. The first valid write
  // claims the key exclusively; after that a different token is rejected.
  const inspect = new Database(dbPath);
  try {
    assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(anonKey).n,0);
    assert.equal((await api('GET', route)).status, 401);
    const otherToken = randomBytes(32).toString('hex');
    assert.deepEqual((await api('GET', route, { chatToken: otherToken })).json,{msgs:[]});
    const badCursor = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(anonKey) + '&after=-1', { chatToken });
    assert.equal(badCursor.status, 400);
    const badWrite = await api('POST','/api/chat/send',{chatToken,body:{key:anonKey,text:'',ctx:'delivery'}});
    assert.equal(badWrite.status,400);
    assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(anonKey).n,0);
    assert.equal((await api('POST','/api/chat/send',{chatToken,body:{key:anonKey,text:'Claim',ctx:'delivery'}})).status,200);
    assert.equal((await api('GET', route, { chatToken: otherToken })).status,403);
  } finally { inspect.close(); }

  const owner = await register('Chat Empty Thread', 35);
  const customerKey = owner.customer.id + ':c';
  const ownEmpty = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(customerKey), { token: owner.token });
  assert.equal(ownEmpty.status, 200, JSON.stringify(ownEmpty.json));
  assert.deepEqual(ownEmpty.json, { msgs: [] });
  assert.equal((await api('GET', '/api/chat/thread?key=' + encodeURIComponent(customerKey))).status, 401);
});

test('chat request validation rejects oversized messages and invalid poll cursors', async () => {
  const owner = await register('Chat Validation', 33);
  const key = owner.customer.id + ':c';

  const oversized = await api('POST', '/api/chat/send', {
    token: owner.token,
    body: { key, text: 'x'.repeat(2001), human: 0, ctx: 'coffee' }
  });
  assert.equal(oversized.status, 400);

  const created = await api('POST', '/api/chat/send', {
    token: owner.token,
    body: { key, text: 'Valid thread seed', human: 0, ctx: 'coffee' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.json));

  const invalidCursor = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key) + '&after=-1', {
    token: owner.token
  });
  assert.equal(invalidCursor.status, 400);
});

test('deleting a customer removes both brand-specific chat histories', async () => {
  const owner = await register('Chat Delete', 34);
  const coffeeKey = owner.customer.id + ':c';
  const deliveryKey = owner.customer.id + ':d';

  for (const [key, ctx] of [[coffeeKey, 'coffee'], [deliveryKey, 'delivery']]) {
    const sent = await api('POST', '/api/chat/send', {
      token: owner.token,
      body: { key, text: 'Conversation to erase', human: 0, ctx }
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
  }

  const deleted = await api('DELETE', '/api/me', { token: owner.token });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.json));

  const db = new Database(dbPath, { readonly: true });
  try {
    const messages = db.prepare('SELECT COUNT(*) AS count FROM chat WHERE key IN (?, ?)').get(coffeeKey, deliveryKey);
    const metadata = db.prepare('SELECT COUNT(*) AS count FROM chat_meta WHERE key IN (?, ?)').get(coffeeKey, deliveryKey);
    assert.equal(messages.count, 0);
    assert.equal(metadata.count, 0);
  } finally {
    db.close();
  }
});

test('anonymous capability claims are exclusive under concurrent first use', async () => {
  const key = 'anon-' + randomBytes(32).toString('hex') + ':c';
  const firstToken = randomBytes(32).toString('hex');
  const secondToken = randomBytes(32).toString('hex');

  const results = await Promise.all([
    api('POST', '/api/chat/send', {
      chatToken: firstToken,
      body: { key, text: 'First claimant', human: 0, ctx: 'coffee' }
    }),
    api('POST', '/api/chat/send', {
      chatToken: secondToken,
      body: { key, text: 'Second claimant', human: 0, ctx: 'coffee' }
    })
  ]);

  assert.deepEqual(results.map(result => result.status).sort(), [200, 403]);
  const winner = results[0].status === 200 ? firstToken : secondToken;
  const loser = winner === firstToken ? secondToken : firstToken;
  const history = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), { chatToken: winner });
  assert.equal(history.status, 200);
  const rejected = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), { chatToken: loser });
  assert.equal(rejected.status, 403);
});

test('chat polling enforces per-thread limits and returns Retry-After', async () => {
  const key = 'anon-' + randomBytes(32).toString('hex') + ':c';
  const chatToken = randomBytes(32).toString('hex');
  const seeded = await api('POST', '/api/chat/send', {
    chatToken,
    body: { key, text: 'Seed rate-limit thread', human: 0, ctx: 'coffee' }
  });
  assert.equal(seeded.status, 200);

  let limited = null;
  for (let i = 0; i < 61; i++) {
    const response = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), { chatToken });
    if (response.status === 429) {
      limited = response;
      break;
    }
  }
  assert.ok(limited, 'polling beyond the per-thread limit must be rate limited');
  assert.ok(Number(limited.headers['retry-after']) > 0);
});
test('guest authorization must complete before per-thread rate-limit state is created', async () => {
  const owner = await register('Rate Limit Owner', 41);
  const other = await register('Rate Limit Other', 42);
  const ownerKey = owner.customer.id + ':c';
  const foreignKey = other.customer.id + ':c';
  const db = new Database(dbPath);

  try {
    db.prepare('DELETE FROM chat_rate_limits').run();
    const threadRows = () => db.prepare(
      "SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key LIKE 'thread:%'"
    ).get().count;
    const ipRows = () => db.prepare(
      "SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key LIKE 'ip:%'"
    ).get().count;

    const missingBearer = await api('POST', '/api/chat/send', {
      body: { key: ownerKey, text: 'No owner session', human: 0, ctx: 'coffee' }
    });
    assert.equal(missingBearer.status, 401);
    assert.equal(threadRows(), 0);
    assert.equal(ipRows(), 1, 'the IP guard remains active before authorization');

    const foreignOwner = await api('POST', '/api/chat/send', {
      token: owner.token,
      body: { key: foreignKey, text: 'Foreign owner', human: 0, ctx: 'coffee' }
    });
    assert.equal(foreignOwner.status, 403);
    assert.equal(threadRows(), 0);

    const unknownAnonymous = 'anon-' + randomBytes(32).toString('hex') + ':c';
    const missingCapability = await api('POST', '/api/chat/send', {
      body: { key: unknownAnonymous, text: 'Missing capability', human: 0, ctx: 'coffee' }
    });
    assert.equal(missingCapability.status, 401);
    assert.equal(threadRows(), 0);

    const validKey = 'anon-' + randomBytes(32).toString('hex') + ':c';
    const validToken = randomBytes(32).toString('hex');
    const valid = await api('POST', '/api/chat/send', {
      chatToken: validToken,
      body: { key: validKey, text: 'Valid anonymous claim', human: 0, ctx: 'coffee' }
    });
    assert.equal(valid.status, 200);
    assert.equal(threadRows(), 1, 'authorized anonymous claim receives its own thread counter');

    const wrongCapability = await api('POST', '/api/chat/send', {
      chatToken: randomBytes(32).toString('hex'),
      body: { key: validKey, text: 'Wrong capability', human: 0, ctx: 'coffee' }
    });
    assert.equal(wrongCapability.status, 403);
    assert.equal(threadRows(), 1, 'rejected capability cannot allocate another thread counter');
  } finally {
    db.close();
  }
});

test('IP rate limiting remains an early barrier while forged thread keys are rotated', async () => {
  const db = new Database(dbPath);
  try {
    db.prepare('DELETE FROM chat_rate_limits').run();
    let response;
    for (let i = 0; i < 31; i++) {
      const key = 'u' + randomBytes(5).toString('hex') + ':c';
      response = await api('POST', '/api/chat/send', {
        body: { key, text: 'Forged key', human: 0, ctx: 'coffee' }
      });
      if (i < 30) assert.equal(response.status, 401);
    }
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers['retry-after']) > 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key LIKE 'ip:%'").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key LIKE 'thread:%'").get().count, 0);
  } finally {
    db.close();
  }
});

test('chat rate-limit retention prunes expired rows and storage cardinality has a hard cap', async () => {
  const MAX_ROWS = 20000;
  const owner = await register('Rate Limit Retention', 43);
  const key = owner.customer.id + ':c';
  const db = new Database(dbPath);
  try {
    db.prepare('DELETE FROM chat_rate_limits').run();
    db.prepare('INSERT INTO chat_rate_limits(key, requests, window_started_at) VALUES(?, 1, ?)')
      .run('stale-rate-limit-fixture', Date.now() - 8 * 24 * 60 * 60 * 1000);

    const allowed = await api('POST', '/api/chat/send', {
      token: owner.token,
      body: { key, text: 'Prune stale rate-limit row', human: 0, ctx: 'coffee' }
    });
    assert.equal(allowed.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key=?')
      .get('stale-rate-limit-fixture').count, 0);

    db.prepare('DELETE FROM chat_rate_limits').run();
    const insert = db.prepare(
      'INSERT INTO chat_rate_limits(key, requests, window_started_at) VALUES(?, 1, ?)'
    );
    const now = Date.now();
    db.transaction(() => {
      for (let i = 0; i < MAX_ROWS; i++) insert.run('capacity-fixture-' + i, now);
    })();

    const full = await api('POST', '/api/chat/send', {
      token: owner.token,
      body: { key, text: 'Fail closed when storage is full', human: 0, ctx: 'coffee' }
    });
    assert.equal(full.status, 503);
    assert.equal(full.json.code, 'CHAT_RATE_LIMIT_STORAGE_FULL');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM chat_rate_limits').get().count, MAX_ROWS);
    db.prepare('UPDATE customers SET verified=1 WHERE id=?').run(owner.customer.id);
    const verified = await api('POST','/api/chat/send',{token:owner.token,body:{key,text:'Verified customer still has support',ctx:'coffee'}});
    assert.equal(verified.status,200,JSON.stringify(verified.json));
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM chat_rate_limits WHERE key LIKE 'verified:%'").get().count,2);
    // Seed an existing anonymous capability directly; the untrusted pool remains full.
    const anonKey='anon-'+randomBytes(32).toString('hex')+':c',cap=randomBytes(32).toString('hex');
    const ts=new Date().toISOString();
    db.prepare('INSERT INTO chat_access(key,token_hash,created_at,last_activity_at) VALUES(?,?,?,?)')
      .run(anonKey,createHash('sha256').update(cap).digest('hex'),ts,ts);
    try {
      const anon=await api('POST','/api/chat/send',{chatToken:cap,body:{key:anonKey,text:'Existing anonymous conversation',ctx:'coffee'}});
      assert.equal(anon.status,200,JSON.stringify(anon.json));
      const history=await api('GET','/api/chat/thread?key='+encodeURIComponent(anonKey),{chatToken:cap,ip:'192.0.2.99'});
      assert.equal(history.status,200);
      assert.equal(history.json.msgs[0].text,'Existing anonymous conversation');
      assert.equal(db.prepare("SELECT COUNT(*) n FROM chat_rate_limits WHERE key LIKE 'capability:%'").get().n,2);
      assert.equal((await api('GET','/api/chat/thread?key='+encodeURIComponent(anonKey),{chatToken:randomBytes(32).toString('hex')})).status,503);
    } finally {
      for (const table of ['chat','chat_meta','chat_access']) db.prepare('DELETE FROM '+table+' WHERE key=?').run(anonKey);
    }
  } finally {
    db.close();
  }
});


test('authorized anonymous botlog can seed an empty thread before the guest first message', async () => {
  // The preceding storage-cap test intentionally fills this table; isolate this scenario.
  const db = new Database(dbPath);
  try {
    db.prepare('DELETE FROM chat_rate_limits').run();
  } finally {
    db.close();
  }

  const key = 'anon-' + randomBytes(32).toString('hex') + ':c';
  const chatToken = randomBytes(32).toString('hex');

  const firstBotLog = await api('POST', '/api/chat/botlog', {
    chatToken,
    body: { key, text: 'Initial bot greeting' }
  });
  assert.equal(firstBotLog.status, 200, JSON.stringify(firstBotLog.json));

  const beforeGuestMessage = await api(
    'GET',
    '/api/chat/thread?key=' + encodeURIComponent(key),
    { chatToken }
  );
  assert.equal(beforeGuestMessage.status, 200, JSON.stringify(beforeGuestMessage.json));
  assert.deepEqual(
    beforeGuestMessage.json.msgs.map(({ who, text }) => ({ who, text })),
    [{ who: 'guest_bot', text: 'Initial bot greeting' }]
  );

  const guestMessage = await api('POST', '/api/chat/send', {
    chatToken,
    body: { key, text: 'First guest question', human: 0, ctx: 'coffee' }
  });
  assert.equal(guestMessage.status, 200, JSON.stringify(guestMessage.json));

  const history = await api(
    'GET',
    '/api/chat/thread?key=' + encodeURIComponent(key),
    { chatToken }
  );
  assert.equal(history.status, 200);
  assert.deepEqual(
    history.json.msgs.map(({ who, text }) => ({ who, text })),
    [
      { who: 'guest_bot', text: 'Initial bot greeting' },
      { who: 'guest', text: 'First guest question' }
    ]
  );
});

test('human support lifecycle is authoritative, archive reads are inert and close is idempotent', async () => {
  const owner = await register('Lifecycle Guest', 81);
  const staff = await register('Lifecycle Dispatcher', 82);
  // Only an activated customer may enter the human queue.
  const ownerDb = new Database(dbPath);
  try { ownerDb.prepare('UPDATE customers SET verified=1 WHERE id=?').run(owner.customer.id); }
  finally { ownerDb.close(); }
  const activation = await api('POST', '/api/auth/activate', {
    token: staff.token, body: { code: 'integration-chat-dispatch-secret-2026' }
  });
  assert.equal(activation.status, 200);
  const key = owner.customer.id + ':d';
  const send = (text, human = 0) => api('POST', '/api/chat/send', {
    token: owner.token, body: { key, text, human, ctx: 'delivery' }
  });
  const thread = () => api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), { token: owner.token });
  const dialog = (observe = false) => api('GET', '/api/chat/dialog?key=' + encodeURIComponent(key) + (observe ? '&observe=1' : ''), { token: staff.token });
  const action = (name, body = {}) => api('POST', '/api/chat/' + name, { token: staff.token, body: { key, ...body } });
  const botlog = () => api('POST', '/api/chat/botlog', { token: owner.token, body: { key, text: 'Bot response' } });

  assert.equal((await send('First question')).json.state, 'bot');
  assert.equal((await send('Call staff', 1)).json.state, 'waiting');
  assert.equal((await thread()).json.state, 'waiting');
  assert.equal((await botlog()).status, 409);
  assert.equal((await dialog(true)).json.state, 'waiting', 'background refresh must not connect a staff member');
  assert.equal((await dialog()).json.state, 'human');
  assert.equal((await dialog()).json.msgs.filter(m => m.who === 'system' && m.text.includes('подключился')).length, 1);
  assert.equal((await send('Follow-up question')).json.state, 'human');
  assert.equal((await botlog()).status, 409);
  assert.equal((await action('reply', { text: 'Human response' })).status, 200);
  assert.equal((await action('close')).status, 200);
  assert.equal((await action('close')).status, 200);
  const closed = await dialog();
  assert.equal(closed.json.state, 'closed');
  assert.equal(closed.json.msgs.filter(m => m.who === 'system' && m.text.includes('Чат закрыт')).length, 1);
  assert.equal(closed.json.msgs.filter(m => m.who === 'system' && m.text.includes('подключился')).length, 1);
  assert.equal((await action('reply', { text: 'Invalid closed reply' })).status, 409);
  assert.equal((await thread()).json.state, 'closed');
  assert.equal((await botlog()).status,409);
  assert.equal((await action('open')).status, 200);
  assert.equal((await action('open')).status, 200);
  const reopened = await thread();
  assert.equal(reopened.json.state, 'human');
  assert.equal(reopened.json.msgs.filter(m => m.who === 'system' && m.text.includes('подключился')).length, 2);
  assert.equal((await action('close')).status, 200);
  assert.equal((await send('Another bot question')).json.state, 'bot');
  assert.equal((await dialog(true)).json.state, 'bot', 'an old staff poll must not reopen a new bot-only conversation');
  assert.equal((await botlog()).status, 200);
});

test('guest and bot acknowledgements identify the exact persisted messages', async () => {
  const owner = await register('History Guest', 83);
  const key = owner.customer.id + ':c';
  const sent = await api('POST', '/api/chat/send', {
    token: owner.token, body: { key, text: 'History question', ctx: 'coffee', human: 0 }
  });
  assert.equal(sent.status, 200);
  assert.ok(Number.isSafeInteger(sent.json.messageId) && sent.json.messageId > 0);
  const bot = await api('POST', '/api/chat/botlog', {
    token: owner.token, body: { key, text: 'Persisted answer' }
  });
  assert.equal(bot.status, 200);
  assert.ok(Number.isSafeInteger(bot.json.messageId) && bot.json.messageId > sent.json.messageId);
  const history = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), { token: owner.token });
  assert.equal(history.status, 200);
  assert.deepEqual(history.json.msgs.map(m => [m.id, m.who, m.text]), [
    [sent.json.messageId, 'guest', 'History question'], [bot.json.messageId, 'guest_bot', 'Persisted answer']
  ]);
});


test('staff queues cannot lose waiting conversations to other brands, bot traffic or newer active threads', async () => {
  const dispatcher = await register('Queue Dispatch', 71);
  const cashier = await register('Queue Cashier', 72);
  const admin = await register('Queue Admin', 73);
  for (const [user, role] of [[dispatcher, 'dispatch'], [cashier, 'cashier'], [admin, 'admin']]) {
    const activated = await api('POST', '/api/auth/activate', {
      token: user.token, body: { code: 'integration-chat-' + role + '-secret-2026' }
    });
    assert.equal(activated.status, 200, JSON.stringify(activated.json));
  }

  const db = new Database(dbPath);
  const deliveryKeys = [], coffeeKeys = [], archiveKeys = [];
  const stamp = '2026-11-01T10:00:00.000Z';
  const seed = (index, ctx, human, closed = 0, connected = 0) => {
    const key = 'u' + (0xff00000000 + index).toString(16) + (ctx === 'delivery' ? ':d' : ':c');
    db.prepare('INSERT INTO chat_meta(key,closed,staff_in,ctx) VALUES(?,?,?,?)').run(key, closed, connected, ctx);
    db.prepare("INSERT INTO chat(key,who,text,ts,human,read_s) VALUES(?,'guest','queue test',?,?,0)").run(key, stamp, human);
    return key;
  };
  try {
    db.transaction(() => {
      for (let i = 0; i < 55; i++) deliveryKeys.push(seed(i, 'delivery', 1));
      deliveryKeys.push(seed(56, 'delivery', 0, 0, 1));
      coffeeKeys.push(seed(100, 'coffee', 1));
      archiveKeys.push(seed(101, 'delivery', 0, 1));
      for (let i = 0; i < 60; i++) seed(200 + i, 'coffee', 0);
      for (let i = 0; i < 60; i++) seed(300 + i, 'coffee', 0, 1);
    })();
    const delivery = await api('GET', '/api/chat/list', { token: dispatcher.token });
    assert.equal(delivery.status, 200);
    assert.equal(delivery.json.threads.length, 50);
    assert.ok(Number.isSafeInteger(delivery.json.nextBeforeMid));
    async function collect(token, first, prefix = '/api/chat/list?') {
      const threads = [...first.json.threads];
      let cursor = first.json.nextBeforeMid;
      while (cursor != null) {
        const page = await api('GET', prefix + 'beforeMid=' + cursor, { token });
        assert.equal(page.status, 200);
        assert.ok(page.json.threads.length <= 50);
        threads.push(...page.json.threads);
        assert.ok(page.json.nextBeforeMid === null || page.json.nextBeforeMid < cursor);
        cursor = page.json.nextBeforeMid;
      }
      assert.equal(new Set(threads.map(t => t.key)).size, threads.length);
      return threads;
    }
    const listed = new Set((await collect(dispatcher.token, delivery)).map(t => t.key));
    assert.ok(deliveryKeys.every(key => listed.has(key)));
    assert.ok(delivery.json.threads.every(t => t.ctx === 'delivery'));
    assert.ok(!listed.has(archiveKeys[0]));

    // Read one guest message and receive a different one between badge snapshots.
    const key = deliveryKeys.at(-1);
    const before = delivery.json.threads.find(t => t.key === key);
    assert.equal(before.unread, 1);
    assert.ok(Number.isSafeInteger(before.latestGuestMessageId));
    const dialog = await api('GET', '/api/chat/dialog?key=' + encodeURIComponent(key), { token: dispatcher.token });
    assert.equal(dialog.status, 200);
    const insert = db.prepare('INSERT INTO chat(key,who,text,ts,human,read_s) VALUES(?,?,?,?,0,?)');
    const nextGuestId = Number(insert.run(key, 'guest', 'A different message', stamp, 0).lastInsertRowid);
    insert.run(key, 'staff', 'Staff reply', stamp, 1);
    const after = await api('GET', '/api/chat/list', { token: dispatcher.token });
    assert.equal(after.status, 200);
    const updated = after.json.threads.find(t => t.key === key);
    assert.equal(updated.unread, before.unread);
    assert.ok(nextGuestId > before.latestGuestMessageId);
    assert.equal(updated.latestGuestMessageId, nextGuestId);

    const coffee = await api('GET', '/api/chat/list', { token: cashier.token });
    assert.equal(coffee.status, 200);
    assert.ok(coffee.json.threads.some(t => t.key === coffeeKeys[0]));
    assert.ok(coffee.json.threads.every(t => t.ctx === 'coffee'));

    const all = await api('GET', '/api/chat/list', { token: admin.token });
    assert.equal(all.status, 200);
    const allThreads = await collect(admin.token, all);
    assert.ok([...deliveryKeys, ...coffeeKeys].every(key => allThreads.some(t => t.key === key)));

    const archive = await api('GET', '/api/chat/list?closed=1', { token: dispatcher.token });
    assert.equal(archive.status, 200);
    assert.ok(archive.json.threads.some(t => t.key === archiveKeys[0]));
    assert.ok(archive.json.threads.every(t => t.ctx === 'delivery'));
    const coffeeArchive = await api('GET', '/api/chat/list?closed=1', { token: cashier.token });
    assert.equal(coffeeArchive.status, 200);
    assert.equal(coffeeArchive.json.threads.length, 50);
    assert.ok((await collect(cashier.token, coffeeArchive, '/api/chat/list?closed=1&')).length >= 60);
    assert.equal((await api('GET', '/api/chat/list?beforeMid=0', { token: cashier.token })).status, 400);
  } finally {
    db.close();
  }
});

test('unverified account cannot enter staff queue, while its bot chat remains available', async () => {
  const guest = await register('Unverified Chat Guest', 84);
  assert.equal(guest.customer.verified, 0);
  const key = guest.customer.id + ':c';
  const send = human => api('POST', '/api/chat/send', {
    token: guest.token, body: { key, text: 'Question', human, ctx: 'coffee' }
  });
  const denied = await send(1);
  assert.equal(denied.status, 403);
  assert.equal(denied.json.code, 'CHAT_VERIFICATION_REQUIRED');
  assert.equal((await send(0)).json.state, 'bot');
  const history = await api('GET', '/api/chat/thread?key=' + encodeURIComponent(key), { token: guest.token });
  assert.equal(history.json.msgs.length, 1);
});

test('brand support admission is bounded, existing threads continue and closure frees capacity', async () => {
  const guest = await register('Queue Admission Guest', 85);
  const staff = await register('Queue Admission Cashier', 86);
  const other = await register('Queue Admission Other', 87);
  assert.equal((await api('POST', '/api/auth/activate', {
    token: staff.token, body: { code: 'integration-chat-cashier-secret-2026' }
  })).status, 200);
  const db = new Database(dbPath);
  const key = guest.customer.id + ':c';
  const seedPrefix = 'uac00000';
  const send = (human, ctx = 'coffee') => api('POST', '/api/chat/send', {
    token: guest.token, body: { key: guest.customer.id + (ctx === 'coffee' ? ':c' : ':d'), text: 'Question', human, ctx }
  });
  try {
    db.prepare('UPDATE customers SET verified=1 WHERE id IN (?,?)').run(guest.customer.id, other.customer.id);
    assert.equal((await send(1)).json.state, 'waiting');
    const before = db.prepare('SELECT last_staff_notify_at FROM chat_meta WHERE key=?').get(key).last_staff_notify_at;
    assert.ok(before > 0);
    assert.equal((await send(0)).json.state, 'waiting');
    assert.equal(db.prepare('SELECT last_staff_notify_at FROM chat_meta WHERE key=?').get(key).last_staff_notify_at, before);
    // Fill the brand exactly to the admission limit, including its existing threads.
    const extra = db.prepare('INSERT INTO chat_meta(key,closed,staff_in,ctx) VALUES(?,0,1,?)');
    const msg = db.prepare("INSERT INTO chat(key,who,text,ts,human) VALUES(?,'guest','Fixture',?,1)");
    const existing = db.prepare("SELECT COUNT(*) n FROM chat_meta m WHERE m.ctx='coffee' AND m.closed=0 AND (m.staff_in=1 OR EXISTS(SELECT 1 FROM chat c WHERE c.key=m.key AND c.who='guest' AND c.human=1))").get().n;
    db.transaction(() => {
      for (let i=0; i<200-existing; i++) {
        const fixture = seedPrefix + i.toString(16).padStart(3,'0') + ':c';
        extra.run(fixture, 'coffee');
        msg.run(fixture, new Date().toISOString());
      }
    })();
    assert.equal((await send(0)).json.state, 'waiting');
    const otherKey = other.customer.id + ':c';
    const otherSend = () => api('POST', '/api/chat/send', {
      token: other.token, body: {key:otherKey,text:'Other question',human:1,ctx:'coffee'}
    });
    const rejected = await otherSend();
    assert.equal(rejected.status, 503);
    assert.equal(rejected.json.code, 'CHAT_QUEUE_FULL');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM chat WHERE key=?').get(otherKey).n,0);
    assert.equal((await send(1,'delivery')).json.state, 'waiting');
    assert.equal((await api('POST', '/api/chat/close', { token: staff.token, body: { key } })).status, 200);
    assert.equal((await otherSend()).json.state, 'waiting');
  } finally {
    db.prepare("DELETE FROM chat WHERE key LIKE ?").run(seedPrefix + '%');
    db.prepare("DELETE FROM chat_meta WHERE key LIKE ?").run(seedPrefix + '%');
    db.close();
  }
});

test('staff sees local botlog and legacy bot rows as customer-authored untrusted text', async () => {
  const guest=await register('Provenance Guest',88);
  const staff=await register('Provenance Staff',89);
  assert.equal((await api('POST','/api/auth/activate',{token:staff.token,body:{code:'integration-chat-cashier-secret-2026'}})).status,200);
  const key=guest.customer.id+':c';
  const inspect=new Database(dbPath);
  try {
    inspect.prepare('UPDATE customers SET verified=1 WHERE id=?').run(guest.customer.id);
    assert.equal((await api('POST','/api/chat/send',{token:guest.token,body:{key,text:'A question',ctx:'coffee'}})).status,200);
    const local=await api('POST','/api/chat/botlog',{token:guest.token,body:{key,text:'Untrusted customer text'}});
    assert.equal(local.status,200);
    assert.equal(inspect.prepare('SELECT who FROM chat WHERE id=?').get(local.json.messageId).who,'guest_bot');
    inspect.prepare("INSERT INTO chat(key,who,text,ts) VALUES(?,'bot','Legacy local text',?)").run(key,new Date().toISOString());
    assert.equal((await api('POST','/api/chat/send',{token:guest.token,body:{key,text:'Call employee',ctx:'coffee',human:1}})).status,200);
    const dialog=await api('GET','/api/chat/dialog?key='+encodeURIComponent(key),{token:staff.token});
    assert.equal(dialog.status,200);
    for(const text of ['Untrusted customer text','Legacy local text']) {
      assert.equal(dialog.json.msgs.find(m=>m.text===text)?.who,'guest_bot');
    }
    assert.ok(dialog.json.msgs.some(m=>m.who==='system'));
    assert.equal((await api('POST','/api/chat/botlog',{token:guest.token,body:{key,text:'Too late'}})).status,409);
  } finally { inspect.close(); }
});

test('anonymous admissions are paced, globally bounded, and expire only bot-only idle histories', async () => {
  const inspect=new Database(dbPath);
  const token=randomBytes(32).toString('hex');
  const prefix='anon-'+'e'.repeat(60);
  const keyFor=i=>prefix+i.toString(16).padStart(4,'0')+':c';
  const now=new Date().toISOString();
  const old=new Date(Date.now()-31*86400000).toISOString();
  const send=key=>api('POST','/api/chat/send',{chatToken:token,body:{key,text:'Question',ctx:'coffee'}});
  try {
    inspect.prepare('DELETE FROM chat_rate_limits').run();
    const claim=inspect.prepare('INSERT INTO chat_access(key,token_hash,created_at,last_activity_at) VALUES(?,?,?,?)');
    const meta=inspect.prepare('INSERT INTO chat_meta(key,closed,staff_in,ctx,staff_ever) VALUES(?,0,?,?,?)');
    const msg=inspect.prepare('INSERT INTO chat(key,who,text,ts,human) VALUES(?,?,?,?,?)');
    for (const [i,connected,ever,human,who] of [[1,0,0,0,'guest_bot'],[2,1,1,0,'guest'],[3,0,0,1,'guest'],[4,0,1,0,'guest']]) {
      claim.run(keyFor(i),'0'.repeat(64),old,old);
      meta.run(keyFor(i),connected,'coffee',ever);
      msg.run(keyFor(i),who,'Old message',old,human);
    }
    claim.run(keyFor(5),'0'.repeat(64),old,old); // abandoned empty claim
    const first=await send(keyFor(10));
    assert.equal(first.status,200,JSON.stringify(first.json));
    for (const i of [1,5]) {
      for (const table of ['chat_access','chat_meta','chat']) {
        assert.equal(inspect.prepare('SELECT COUNT(*) n FROM '+table+' WHERE key=?').get(keyFor(i)).n,0);
      }
    }
    for (const i of [2,3,4]) assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(keyFor(i)).n,1);
    // New claims across both write endpoints share one IP bucket.
    for(let i=11;i<20;i++) {
      const result=i%2===0 ? await send(keyFor(i)) : await api('POST','/api/chat/botlog',{chatToken:token,body:{key:keyFor(i),text:'Local answer'}});
      assert.equal(result.status,200,JSON.stringify(result.json));
    }
    const limited=await send(keyFor(20));
    assert.equal(limited.status,429);
    assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(keyFor(20)).n,0);
    inspect.prepare('DELETE FROM chat_rate_limits').run();
    const count=inspect.prepare("SELECT COUNT(*) n FROM chat_access WHERE key LIKE 'anon-%'").get().n;
    inspect.transaction(()=>{
      for(let i=0;i<1000-count;i++) claim.run(keyFor(100+i),'0'.repeat(64),now,now);
    })();
    const full=await send(keyFor(1500));
    assert.equal(full.status,202,JSON.stringify(full.json));
    assert.equal(full.json.code,'CHAT_ANONYMOUS_CAPACITY_FULL');
    assert.equal(full.json.localOnly,true);
    assert.equal(full.json.persisted,false);
    assert.equal(full.json.ok,undefined);
    assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(keyFor(1500)).n,0);
    assert.equal(inspect.prepare("SELECT COUNT(*) n FROM chat_access WHERE key LIKE 'anon-%'").get().n,1000);
    assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(keyFor(10)).n,1);
    assert.ok(inspect.prepare('SELECT COUNT(*) n FROM chat WHERE key=?').get(keyFor(10)).n > 0);
    // Only an expired, unstaffed claim may free a slot.
    inspect.prepare('UPDATE chat_access SET last_activity_at=? WHERE key=?').run(old,keyFor(100));
    const admitted=await send(keyFor(1500));
    assert.equal(admitted.status,200,JSON.stringify(admitted.json));
    assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(keyFor(100)).n,0);
    assert.equal(inspect.prepare("SELECT COUNT(*) n FROM chat_access WHERE key LIKE 'anon-%'").get().n,1000);
    for (const i of [2,3,4]) assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat_access WHERE key=?').get(keyFor(i)).n,1);
    // Existing owners retain access and per-thread history remains bounded.
    inspect.transaction(()=>{
      for(let i=0;i<105;i++) msg.run(keyFor(1500),'guest','Fixture',now,0);
    })();
    assert.equal((await send(keyFor(1500))).status,200);
    assert.equal(inspect.prepare('SELECT COUNT(*) n FROM chat WHERE key=?').get(keyFor(1500)).n,100);
  } finally {
    for(const table of ['chat','chat_meta','chat_access']) inspect.prepare('DELETE FROM '+table+' WHERE key LIKE ?').run(prefix+'%');
    inspect.prepare('DELETE FROM chat_rate_limits').run();
    inspect.close();
  }
});

test('expired anonymous history is not disclosed to a new claimant or its previous owner', async () => {
  const key='anon-'+randomBytes(32).toString('hex')+':d';
  const first=randomBytes(32).toString('hex'), second=randomBytes(32).toString('hex');
  const route='/api/chat/thread?key='+encodeURIComponent(key);
  const send=(chatToken,text)=>api('POST','/api/chat/send',{chatToken,body:{key,text,ctx:'delivery'}});
  const inspect=new Database(dbPath);
  try {
    assert.equal((await send(first,'Old private history')).status,200);
    inspect.prepare('UPDATE chat_access SET last_activity_at=? WHERE key=?')
      .run(new Date(Date.now()-31*86400000).toISOString(),key);
    assert.deepEqual((await api('GET',route,{chatToken:first})).json,{msgs:[]});
    assert.equal((await send(second,'New private history')).status,200);
    assert.equal((await api('GET',route,{chatToken:first})).status,403);
    const history=await api('GET',route,{chatToken:second});
    assert.equal(history.status,200);
    assert.deepEqual(history.json.msgs.map(m=>m.text),['New private history']);
  } finally {
    for(const table of ['chat','chat_meta','chat_access']) inspect.prepare('DELETE FROM '+table+' WHERE key=?').run(key);
    inspect.close();
  }
});

test('one client cannot exhaust anonymous claims or limiter storage belonging to another client', async () => {
  const db = new Database(dbPath);
  const ipA = '192.0.2.10', ipB = '192.0.2.11';
  const clientHash = createHash('sha256').update('chat-client:v1:'+ipA).digest('hex');
  const prefix = 'anon-'+'a'.repeat(60);
  const keyFor = i => prefix+i.toString(16).padStart(4,'0')+':d';
  const now = new Date().toISOString();
  const token = randomBytes(32).toString('hex');
  const send = (ip,key) => api('POST','/api/chat/send',{ip,chatToken:token,body:{key,text:'Question',ctx:'delivery'}});
  try {
    db.prepare('DELETE FROM chat_rate_limits').run();
    const claim=db.prepare('INSERT INTO chat_access(key,token_hash,created_at,last_activity_at,client_hash) VALUES(?,?,?,?,?)');
    db.transaction(()=>{for(let i=0;i<50;i++) claim.run(keyFor(i),'0'.repeat(64),now,now,clientHash);})();
    const denied=await send(ipA,keyFor(100));
    assert.equal(denied.status,202);
    assert.equal(denied.json.code,'CHAT_CLIENT_CAPACITY');
    assert.equal(denied.json.persisted,false);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM chat_rate_limits WHERE key LIKE 'thread:%'").get().n,0);
    assert.equal((await send(ipB,keyFor(101))).status,200);
    db.prepare('UPDATE chat_access SET created_at=? WHERE client_hash=?').run(new Date(Date.now()-11*60000).toISOString(),clientHash);
    assert.equal((await send(ipA,keyFor(102))).status,200);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM chat_access WHERE client_hash=?').get(clientHash).n,51);
    db.prepare('DELETE FROM chat_rate_limits').run();
    const insert=db.prepare('INSERT INTO chat_rate_limits(key,requests,window_started_at,client_hash) VALUES(?,1,?,?)');
    db.transaction(()=>{for(let i=0;i<256;i++) insert.run('thread:fixture-'+i,Date.now(),clientHash);})();
    const owner=await register('Limiter isolated account',90);
    const sendOwner=ip=>api('POST','/api/chat/send',{ip,token:owner.token,body:{key:owner.customer.id+':d',text:'Question',ctx:'delivery'}});
    assert.equal((await sendOwner(ipA)).status,429);
    assert.equal((await sendOwner(ipB)).status,200);
    db.prepare('UPDATE chat_rate_limits SET window_started_at=? WHERE client_hash=?').run(Date.now()-61000,clientHash);
    assert.equal((await sendOwner(ipA)).status,200);
  } finally {
    for(const table of ['chat','chat_meta','chat_access']) db.prepare('DELETE FROM '+table+' WHERE key LIKE ?').run(prefix+'%');
    db.prepare('DELETE FROM chat_rate_limits').run();
    db.close();
  }
});

test('message IDs deduplicate concurrent guest submissions, reject conflicts and do not bypass authorization', async () => {
  const owner = await register('Retry Chat Owner', 93);
  const other = await register('Retry Chat Other', 94);
  const key = owner.customer.id + ':c';
  const client_message_id = randomBytes(16).toString('hex');
  const body = {key, text:'Retry synthetic message', ctx:'coffee', client_message_id};
  const send = (payload, token = owner.token) => api('POST','/api/chat/send',{token,body:payload});
  const [a,b] = await Promise.all([send(body),send(body)]);
  assert.equal(a.status,200,JSON.stringify(a.json));
  assert.equal(b.status,200,JSON.stringify(b.json));
  assert.equal(a.json.messageId,b.json.messageId);
  assert.equal([a,b].filter(result => result.json.replayed === true).length,1);
  assert.equal((await send({...body,text:'Different text'})).status,409);
  assert.equal((await send(body,other.token)).status,403);
  const history=await api('GET','/api/chat/thread?key='+encodeURIComponent(key),{token:owner.token});
  assert.equal(history.json.msgs.filter(message=>message.text===body.text).length,1);
  assert.equal((await send({...body,client_message_id:'bad'})).status,400);
});

test('staff reply replay after closure does not reconnect or append another message', async () => {
  const guest=await register('Retry Reply Guest',95);
  const staff=await register('Retry Reply Staff',96);
  assert.equal((await api('POST','/api/auth/activate',{token:staff.token,body:{code:'integration-chat-cashier-secret-2026'}})).status,200);
  const key=guest.customer.id+':c';
  assert.equal((await api('POST','/api/chat/send',{token:guest.token,body:{key,text:'Initial question',ctx:'coffee'}})).status,200);
  const body={key,text:'Synthetic reply',client_message_id:randomBytes(16).toString('hex')};
  const reply=payload=>api('POST','/api/chat/reply',{token:staff.token,body:payload});
  const first=await reply(body);
  assert.equal(first.status,200,JSON.stringify(first.json));
  assert.equal(typeof first.json.messageId,'number');
  assert.equal((await api('POST','/api/chat/close',{token:staff.token,body:{key}})).status,200);
  const retry=await reply(body);
  assert.equal(retry.status,200);
  assert.equal(retry.json.replayed,true);
  assert.equal(retry.json.messageId,first.json.messageId);
  assert.equal((await reply({...body,text:'Different reply'})).status,409);
  const history=await api('GET','/api/chat/thread?key='+encodeURIComponent(key),{token:guest.token});
  assert.equal(history.json.state,'closed');
  assert.equal(history.json.msgs.filter(message=>message.text===body.text).length,1);
});

test('retry of an acknowledged guest turn can persist one local bot answer without duplicate botlog', async () => {
  const guest=await register('Retry Bot Guest',97);
  const key=guest.customer.id+':c';
  const client_message_id=randomBytes(16).toString('hex');
  const body={key,text:'Synthetic question',ctx:'coffee',client_message_id};
  const post=(route,payload)=>api('POST',route,{token:guest.token,body:payload});
  assert.equal((await post('/api/chat/send',body)).status,200);
  const retry=await post('/api/chat/send',body);
  assert.equal(retry.json.replayed,true);
  const answer={key,text:'Synthetic answer',client_message_id};
  const first=await post('/api/chat/botlog',answer);
  const second=await post('/api/chat/botlog',answer);
  assert.equal(first.status,200);
  assert.equal(second.json.replayed,true);
  assert.equal(first.json.messageId,second.json.messageId);
  assert.equal((await post('/api/chat/botlog',{...answer,text:'Changed answer'})).status,409);
  const history=await api('GET','/api/chat/thread?key='+encodeURIComponent(key),{token:guest.token});
  assert.equal(history.json.msgs.filter(message=>message.text===answer.text).length,1);
});

test('a previously saved bot answer is acknowledged after closure without changing the thread', async () => {
  const guest=await register('Closed Bot Retry Guest',98);
  const staff=await register('Closed Bot Retry Staff',99);
  assert.equal((await api('POST','/api/auth/activate',{token:staff.token,body:{code:'integration-chat-cashier-secret-2026'}})).status,200);
  const key=guest.customer.id+':c';
  const payload={key,text:'Synthetic answer before closure',client_message_id:randomBytes(16).toString('hex')};
  const send=body=>api('POST','/api/chat/botlog',{token:guest.token,body});
  const first=await send(payload);
  assert.equal(first.status,200,JSON.stringify(first.json));
  assert.equal((await api('POST','/api/chat/close',{token:staff.token,body:{key}})).status,200);
  const replay=await send(payload);
  assert.equal(replay.status,200,JSON.stringify(replay.json));
  assert.equal(replay.json.replayed,true);
  assert.equal(replay.json.messageId,first.json.messageId);
  assert.equal((await send({...payload,client_message_id:randomBytes(16).toString('hex')})).status,409);
  const history=await api('GET','/api/chat/thread?key='+encodeURIComponent(key),{token:guest.token});
  assert.equal(history.json.state,'closed');
  assert.equal(history.json.msgs.filter(message=>message.text===payload.text).length,1);
});
