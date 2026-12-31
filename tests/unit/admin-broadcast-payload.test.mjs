import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { broadcastMessage, DEFAULT_BROADCAST_TITLE } from '../../shared/broadcast-message.js';

process.env.NODE_ENV = 'test';
process.env.TEST_TOKEN = 'synthetic-broadcast-token';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.DB_PATH = ':memory:';
const { db } = await import('../../server/db/connection.js');
const { createPushSender } = await import('../../server/services/push.js');

const title = '🎄 С наступающим Новым годом!';
const body = 'Спасибо, что были с нами! ❤️ Сегодня заказы принимаем до 15:00, 1–2 января отдыхаем. Предзаказы на 3 января открыты.\n«…и кофе»: сегодня до 17:00.\nПервого встречаемся с 11:00.\nСчастья и вкусного Нового года! 🍕';

test('preview budget is Unicode-aware, rejects escaped HTML expansion and lone surrogate', () => {
  const m = broadcastMessage(title,body);
  assert.equal(m.error,''); assert.equal(m.telegram,title+'\n'+body);
  assert.ok(m.bytes > m.telegram.length);
  assert.equal(broadcastMessage('🎄'.repeat(60),'я'.repeat(500)).error,'');
  assert.ok(broadcastMessage('🎄'.repeat(60)+'я','текст').error);
  assert.ok(broadcastMessage(title,'я'.repeat(501)).error);
  assert.equal(broadcastMessage(title,'😀'.repeat(250)).error,'');
  assert.ok(broadcastMessage(title,'😀'.repeat(250)+'я').error);
  assert.ok(broadcastMessage(title,'😀'.repeat(1000)).error);
  assert.ok(broadcastMessage(title,'<'.repeat(1200)).error);
  assert.ok(broadcastMessage(title,'\ud800').error);
  assert.ok(broadcastMessage('',body).error);
  assert.equal(broadcastMessage(DEFAULT_BROADCAST_TITLE,'текст').error,'');
});

test('actual Telegram sendMessage payload and Web Push/FCM preserve the full approved message', async () => {
  db.exec(`CREATE TABLE customers(id TEXT PRIMARY KEY,tg TEXT,notify_tg INTEGER,notify_web INTEGER);
    CREATE TABLE subs(cid TEXT,sub TEXT); INSERT INTO customers VALUES('synthetic','test-chat',1,1);`);
  const ecdh=createECDH('prime256v1'); ecdh.generateKeys();
  db.prepare('INSERT INTO subs VALUES(?,?)').run('synthetic',JSON.stringify({endpoint:'https://example.invalid/push',keys:{p256dh:ecdh.getPublicKey('base64url','uncompressed'),auth:Buffer.alloc(16,1).toString('base64url')}}));
  let telegram,web,fcm;
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async (url,options)=>{
    assert.ok(String(url).endsWith('/sendMessage'));
    telegram=JSON.parse(options.body);
    return new globalThis.Response(JSON.stringify({ok:true,result:{message_id:1}}),{status:200});
  };
  try {
    const send=createPushSender({database:db,sendFcm:async (_cid,t,b)=>{fcm={title:t,body:b};return {sent:1,attempted:1};},sendNotification:async (_sub,payload)=>{web=JSON.parse(payload);}});
    for (const originalBody of [body, body+'\n<кофе> & "чай"']) {
    const m=broadcastMessage(title,originalBody);
    const result=await send('synthetic',{title:m.title,text:m.text});
    assert.equal(result.ok,true);
    assert.equal(telegram.parse_mode,'HTML');
    assert.equal(telegram.text,m.telegram.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'));
    assert.equal(telegram.text.length,m.telegramHtmlLength);
    assert.deepEqual(web,{title,body:originalBody});assert.deepEqual(fcm,{title,body:originalBody});
    }
  } finally {globalThis.fetch=oldFetch;db.close();}
});
