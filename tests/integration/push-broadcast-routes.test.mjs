import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Database from 'better-sqlite3';
import { once } from 'node:events';
import { createPushRouter } from '../../server/routes/push.js';

let database;
let server;
let base;
const calls = [];
const payloads = [];

function senderResult(cid) {
  calls.push(cid);
  if (cid === 'recipient-a') throw new Error('PRIVATE_PROVIDER_FAILURE');
  if (cid === 'recipient-b') {
    return {
      ok: true,
      status: 'partial',
      telegram: { ok: false },
      web: { sent: 1 },
      fcm: { sent: 0 },
      errors: [{ channel: 'web', code: 'WEB_PUSH_TRANSIENT_ERROR' }],
    };
  }
  return {
    ok: true,
    status: 'accepted',
    telegram: { ok: true },
    web: { sent: 1 },
    fcm: { sent: 2 },
    errors: [],
  };
}

before(async () => {
  database = new Database(':memory:');
  database.exec(`
    CREATE TABLE customers(
      id TEXT PRIMARY KEY, name TEXT, phone TEXT, role TEXT, tg TEXT, created_at TEXT
    );
    CREATE TABLE subs(cid TEXT NOT NULL, sub TEXT NOT NULL UNIQUE, created TEXT, dev TEXT);
    CREATE TABLE fcm(cid TEXT NOT NULL, token TEXT NOT NULL UNIQUE, created TEXT);
    INSERT INTO customers(id,name,role,tg) VALUES
      ('recipient-a','A','guest','70001'),
      ('recipient-b','B','guest','70002'),
      ('recipient-c','C','guest','70003');
    INSERT INTO subs(cid,sub) VALUES
      ('recipient-a','sub-a'),
      ('recipient-b','sub-b'),
      ('recipient-c','sub-c');
  `);

  const app = express();
  app.use(express.json());
  app.use(createPushRouter({
    database,
    sendPush: async (cid, notification) => { payloads.push(notification); return senderResult(cid); },
    userGuard: (req, res, next) => { req.user = { id: 'recipient-a' }; next(); },
    adminGuard: (req, res, next) => { req.user = { id: 'admin', name: 'Test Admin' }; next(); },
    logEvent: () => {},
  }));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (database?.open) database.close();
});

async function post(path, body) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

test('admin broadcasts isolate one recipient exception and count partial channel acceptance', async () => {
  calls.length = 0;
  const broadcast = await post('/api/push/send', { body: 'Test broadcast' });
  assert.equal(broadcast.status, 200);
  assert.deepEqual(calls, ['recipient-a', 'recipient-b', 'recipient-c']);
  assert.equal(payloads[0].title,'…и кофе 🌊');
  assert.deepEqual(broadcast.json, {
    ok: false,
    sent: 3,
    recipients: 3,
    delivered: 5,
    failed: 1,
    partiallyDelivered: 1,
    errors: ['push:PUSH_SEND_FAILED', 'web:WEB_PUSH_TRANSIENT_ERROR'],
  });
  assert.doesNotMatch(JSON.stringify(broadcast.json), /PRIVATE_PROVIDER_FAILURE/);

  calls.length = 0;
  const hours = await post('/api/push/send-hours-update', {});
  assert.equal(hours.status, 200);
  assert.deepEqual(calls, ['recipient-a', 'recipient-b', 'recipient-c']);
  assert.deepEqual(hours.json, {
    ok: false,
    attempted: 3,
    recipients: 2,
    telegramSent: 1,
    pushSent: 4,
    failed: 1,
    partiallyDelivered: 1,
    errors: ['push:PUSH_SEND_FAILED', 'web:WEB_PUSH_TRANSIENT_ERROR'],
  });
  assert.doesNotMatch(JSON.stringify(hours.json), /PRIVATE_PROVIDER_FAILURE/);
});

test('broadcast keeps the full edited title and multiline Unicode body, rejects overlong payload before any recipient', async () => {
  const title = '🎄 С наступающим Новым годом!';
  const body = 'Спасибо, что были с нами! ❤️ Сегодня заказы принимаем до 15:00, 1–2 января отдыхаем. Предзаказы на 3 января открыты.\n«…и кофе»: сегодня до 17:00.\nПервого встречаемся с 11:00.\nСчастья и вкусного Нового года! 🍕';
  calls.length = 0; payloads.length = 0;
  assert.equal((await post('/api/push/send', {title,body})).status,200);
  assert.deepEqual(payloads,Array(3).fill({title,text:body.trim()}));
  calls.length = 0;
  const rejected = await post('/api/push/send',{title,body:'😀'.repeat(5000)});
  assert.equal(rejected.status,400);
  assert.equal((await post('/api/push/send',{title:'🎄'.repeat(60)+'я',body})).status,400);
  assert.equal((await post('/api/push/send',{title,body:'я'.repeat(501)})).status,400);
  assert.deepEqual(calls,[]);
  assert.equal((await post('/api/push/send',{title:'🎄'.repeat(60),body:'я'.repeat(500)})).status,200);
  assert.equal(calls.length,3);
});
