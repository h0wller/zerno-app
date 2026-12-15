import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const dbPath = path.join(os.tmpdir(), `zerno-order-telegram-html-${randomUUID()}.db`);
process.env.DB_PATH = dbPath;
process.env.NODE_ENV = 'test';
process.env.TELEGRAM_BOT_TOKEN = 'integration-order-html-token';

const { initDatabase } = await import('../../server/db/index.js');
initDatabase();
const { escapeTelegramHtml } = await import('../../server/services/telegram.js');
const { buildOrderStaffText, buildOrderCustomerText, buildOrderStatusNotification, buildStaffOrderKeyboard } = await import('../../server/routes/orders.js');
const { sendPush } = await import('../../server/services/push.js');
const { sendBoundedOrderPush } = await import('../../server/services/bounded-order-push.js');
const { db } = await import('../../server/db/connection.js');

const hostileOrder = {
  no: 73,
  by_staff: 0,
  name: '<b>Guest</b>',
  phone: '+7 900 000-00-01',
  method: 'delivery',
  place: '<b>Янтарный</b>',
  addr: 'Советская <script>alert(1)</script> & "дом"',
  slot: '17:00 <img src=x onerror=alert(1)>',
  pay: 'cash',
  comment: '<script>notify()</script> & "quoted"',
  items: [{
    qty: 1,
    name: '<b>Пицца</b>',
    opt: '<svg onload=alert(1)>',
    price: 900,
    modifiers: [{ name: '<i>Дополнительный сыр</i>', price: 100 }]
  }],
  gifts: [{ name: '<img src=x onerror=alert(1)>', qty: 1 }],
  total: 1000,
  discount: 100,
  discount_label: '<b>Скидка</b>',
  is_preorder: 1
};

after(() => {
  try { db.close(); } catch {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch {}
  }
});

test('Telegram HTML escaping encodes parser control characters without escaping static tags', () => {
  assert.equal(
    escapeTelegramHtml('<b>A & B</b> "quoted"'),
    '&lt;b&gt;A &amp; B&lt;/b&gt; &quot;quoted&quot;'
  );
});

test('staff order Telegram text escapes every user-controlled HTML field', () => {
  const text = buildOrderStaffText(hostileOrder, escapeTelegramHtml);

  assert.ok(text.includes('&lt;b&gt;Guest&lt;/b&gt;'));
  assert.ok(text.includes('&lt;b&gt;Янтарный&lt;/b&gt;'));
  assert.ok(text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(text.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(text.includes('&lt;svg onload=alert(1)&gt;'));
  assert.ok(text.includes('&lt;i&gt;Дополнительный сыр&lt;/i&gt;'));
  assert.ok(text.includes('&amp; &quot;дом&quot;'));
  assert.ok(!text.includes('<script>'));
  assert.ok(!text.includes('<img src=x'));
  assert.ok(!text.includes('<svg onload='));
});

test('customer order receipt Telegram text escapes item, modifier, gift and address fields', () => {
  const text = buildOrderCustomerText(hostileOrder, escapeTelegramHtml);

  assert.ok(text.includes('&lt;b&gt;Пицца&lt;/b&gt;'));
  assert.ok(text.includes('&lt;svg onload=alert(1)&gt;'));
  assert.ok(text.includes('&lt;i&gt;Дополнительный сыр&lt;/i&gt;'));
  assert.ok(!text.includes('notify()'), 'customer receipt must not contain the internal order comment');
  assert.ok(text.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(text.includes('&amp; &quot;дом&quot;'));
  assert.ok(!text.includes('<script>'));
  assert.ok(!text.includes('<img src=x'));
});

test('default order text remains plain/raw for non-Telegram push channels', () => {
  const staffText = buildOrderStaffText(hostileOrder);
  const customerText = buildOrderCustomerText(hostileOrder);

  assert.ok(staffText.includes('<script>alert(1)</script>'));
  assert.ok(!customerText.includes('notify()'), 'customer receipt must not contain the internal order comment');
});

test('sendPush uses the escaped Telegram body while accepting a separate plain push body', async () => {
  const customerId = 'telegram-html-customer';
  db.prepare(`INSERT INTO customers(id,name,phone,created_at,role,tg,notify_tg,notify_web)
    VALUES(?,?,?,?,?,?,1,1)`).run(
    customerId, 'Telegram HTML Test', '+7 900 000-00-02', new Date().toISOString(), 'guest', '777000222'
  );

  const originalFetch = globalThis.fetch;
  let telegramPayload = null;
  globalThis.fetch = async (input, options = {}) => {
    if (String(input).includes('api.telegram.org/bot')) {
      telegramPayload = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 42 } })
      };
    }
    return originalFetch(input, options);
  };

  try {
    const rawPushBody = '<b>Заказ</b> & details';
    const safeTelegramBody = escapeTelegramHtml(rawPushBody);
    const result = await sendPush(customerId, '', rawPushBody, undefined, safeTelegramBody);

    assert.equal(result.telegram?.ok, true);
    assert.equal(telegramPayload?.text, safeTelegramBody);
    assert.equal(telegramPayload?.parse_mode, 'HTML');
  } finally {
    globalThis.fetch = originalFetch;
    db.prepare('DELETE FROM customers WHERE id=?').run(customerId);
  }
});


test('receipt describes an unconfirmed order and does not promise cooking or an invented pickup ETA', () => {
  const receipt = buildOrderCustomerText({ ...hostileOrder, is_preorder: 0, method: 'pickup', slot: 'asap', status: 'new' });
  assert.match(receipt, /Заказ #73 оформлен/);
  assert.match(receipt, /ожидает подтверждения/i);
  assert.doesNotMatch(receipt, /уже передали|Доставка: ~45 мин|Заказ #73 принят/);
  const delivery = buildOrderCustomerText({ ...hostileOrder, is_preorder: 0, slot: 'asap', status: 'new' });
  assert.match(delivery, /ожидает подтверждения/i);
  assert.doesNotMatch(delivery, /~45 мин/);
});

test('completed order retains Telegram receipt and reorder link independently of queued review', () => {
  const order = { ...hostileOrder, id: 'order-73', status: 'done' };
  const queued = buildOrderStatusNotification(order, 'queued', 'https://example.test');
  assert.notEqual(queued.notification.skipTelegram, true);
  assert.match(queued.notification.text, /Заказ #73 выполнен/);
  assert.match(queued.notification.text, /Будем рады вашей оценке в Telegram/);
  assert.doesNotMatch(queued.notification.text, /попросим|позже|затем/);
  assert.equal(queued.keyboard.inline_keyboard.length, 1);
  assert.equal(new URL(queued.keyboard.inline_keyboard[0][0].web_app.url).searchParams.get('reorder'), order.id);
  const skipped = buildOrderStatusNotification(order, 'skipped_unlinked', 'https://example.test');
  assert.notEqual(skipped.notification.skipTelegram, true);
  assert.equal(skipped.keyboard.inline_keyboard.length, 2);
  assert.equal(new URL(skipped.keyboard.inline_keyboard[1][0].web_app.url).searchParams.get('tab'), 'review');
});

test('staff order notification opens a role-aware staff route, not guest history', () => {
  const keyboard = buildStaffOrderKeyboard('https://example.test');
  assert.equal(new URL(keyboard.inline_keyboard[0][0].web_app.url).searchParams.get('tab'), 'staff_orders');
});

test('isolated production sender opens the same DB and honors disabled notification channels', { timeout: 15_000 }, async () => {
  const id = 'bounded-push-disabled-test';
  db.prepare('INSERT INTO customers(id,name,phone,created_at,role,tg,notify_tg,notify_web) VALUES(?,?,?,?,?,?,0,0)')
    .run(id, 'Disabled channels', '+7 900 000-00-03', new Date().toISOString(), 'guest', '777000333');
  try {
    const result = await sendBoundedOrderPush(id, { title: 'Test', text: 'No external send' });
    assert.equal(result.status, 'unavailable');
    assert.equal(result.telegram?.reason, 'disabled');
    assert.equal(result.web?.reason, 'disabled');
    assert.equal(result.fcm?.reason, 'disabled');
  } finally {
    db.prepare('DELETE FROM customers WHERE id=?').run(id);
  }
});

test('a delayed receipt for an already accepted order does not claim that confirmation is pending', () => {
  const receipt = buildOrderCustomerText({ ...hostileOrder, is_preorder: 0, slot: 'asap', status: 'accept' });
  assert.match(receipt, /Заказ #73 оформлен/);
  assert.match(receipt, /Актуальный статус/);
  assert.doesNotMatch(receipt, /ожидает подтверждения|Время уточним после подтверждения/);
});

test('isolated production sender rejects a revoked kitchen recipient before provider delivery', { timeout: 15_000 }, async () => {
  const buyer = 'creation-guard-buyer';
  const staff = 'creation-guard-staff';
  const orderId = 'creation-guard-order';
  const insert = db.prepare('INSERT INTO customers(id,name,phone,created_at,role,notify_tg,notify_web) VALUES(?,?,?,?,?,0,0)');
  insert.run(buyer, 'Buyer', '+7 900 000-00-04', new Date().toISOString(), 'guest');
  insert.run(staff, 'Staff', '+7 900 000-00-05', new Date().toISOString(), 'guest');
  db.prepare("INSERT INTO orders(id,no,cid,status) VALUES(?,?,?,'new')").run(orderId, 999, buyer);
  try {
    const result = await sendBoundedOrderPush(staff, { title: 'Test', text: 'No external send' }, null, {
      orderId, buyerId: buyer, recipientId: staff, kind: 'staff', expectedStatus: 'new',
    });
    assert.equal(result.status, 'unavailable');
    assert.equal(result.reason, 'recipient_or_order_changed');
  } finally {
    db.prepare('DELETE FROM orders WHERE id=?').run(orderId);
    db.prepare('DELETE FROM customers WHERE id IN (?,?)').run(buyer, staff);
  }
});

test('isolated production sender rejects a superseded ETA revision before provider delivery', { timeout: 15_000 }, async () => {
  const buyer = 'eta-guard-buyer';
  const orderId = 'eta-guard-order';
  db.prepare('INSERT INTO customers(id,name,phone,created_at,role,notify_tg,notify_web) VALUES(?,?,?,?,?,0,0)')
    .run(buyer, 'Buyer', '+7 900 000-00-06', new Date().toISOString(), 'guest');
  db.prepare("INSERT INTO orders(id,no,cid,status,eta) VALUES(?,?,?,'cook','+35 мин')").run(orderId, 998, buyer);
  try {
    const insert = db.prepare('INSERT INTO order_eta_outbox(order_id,customer_id,minutes,comment,created_at,next_attempt_at) VALUES(?,?,?,?,?,?)');
    const old = insert.run(orderId,buyer,35,'old',Date.now(),Date.now()).lastInsertRowid;
    const latest = insert.run(orderId,buyer,35,'new',Date.now(),Date.now()).lastInsertRowid;
    const send = eventId => sendBoundedOrderPush(buyer, { title:'Test', text:'No external send' }, null, {
      kind:'eta',orderId,recipientId:buyer,eventId,
    });
    const stale = await send(old);
    assert.equal(stale.status, 'unavailable');
    assert.equal(stale.reason, 'recipient_or_order_changed');
    const current = await send(latest);
    assert.equal(current.status, 'unavailable');
    assert.equal(current.telegram?.reason, 'disabled');
    assert.equal(current.web?.reason, 'disabled');
  } finally {
    db.prepare('DELETE FROM orders WHERE id=?').run(orderId);
    db.prepare('DELETE FROM customers WHERE id=?').run(buyer);
  }
});
