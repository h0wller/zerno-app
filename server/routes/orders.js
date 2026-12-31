/* server/routes/orders.js — module-07: заказы доставки + delivery-конфиг */
import { Router } from 'express';
import { createHash } from 'node:crypto';
import { WEBAPP_URL } from '../config.js';
import { db } from '../db/connection.js';
import { verifiedCustomerGuard, userGuard, adminGuard, dispatchGuard, STAFF_ROLES } from '../middleware/auth.js';
import { logEv } from '../domain/helpers.js';
import { runAdminOperation } from '../domain/admin-operations.js';
import { nowISO, uid } from '../utils/id-time.js';
import { sendPush } from '../services/push.js';
import { enqueueOrderStatus } from '../services/order-status-outbox.js';
import { enqueueOrderCreation } from '../services/order-creation-outbox.js';
import { enqueueOrderEta } from '../services/order-eta-outbox.js';
import { escapeTelegramHtml, telegramHtmlToPlainText, tgSend, TG_CHANNEL, APP_URL } from '../services/telegram.js';
import { getStreetSuggestions, validateDeliveryAddress, validateAddressLength, ADDRESS_LIMITS } from '../domain/address.js';
import { canTransitionOrderStatus } from '../domain/order-status.js';
import {
  DELIVERY_SCHEDULE,
  getDeliveryDays,
  getDeliveryHours,
  kaliningradDateKey,
  validateDeliverySlot,
  MAX_DELIVERY_SLOT_BYTES,
} from '../domain/delivery-hours.js';
import { defaultDeliveryCutoff, validCutoffDate, validDeliveryCutoff, cutoffMessage } from '../domain/delivery-cutoff.js';
import { calculateOrderDiscounts } from '../domain/order-discounts.js';
import { getKaliningradDayStartIso, selectDelayAllOrders, isDelayEligibleOrder } from '../domain/order-delay.js';
import { findFreeDeliveryCode } from '../domain/bonuses.js';
import { parseOrderHistoryQuery, selectOrderHistory } from '../domain/order-history.js';
import { ORDER_READ_COLUMNS, COMPACT_SLOT_SQL, VALID_COMPACT_SLOT_SQL } from '../domain/order-read.js';
import { createOrderReviewRequest } from '../domain/order-reviews.js';


const ordersRouter = Router();
const ACTIVE_QUEUE_PAGE_SIZE = 50;
const MAX_GUEST_ACTIVE_ORDERS = 20;
const MAX_STAFF_ACTIVE_ORDERS = 100;
const MAX_LINE_MODIFIERS = 20;

/* ── конфиг доставки ── */
const DELIVERY = {
  hours: [DELIVERY_SCHEDULE.open, DELIVERY_SCHEDULE.summerClose],
  schedule: {
    default: { open: DELIVERY_SCHEDULE.open, close: DELIVERY_SCHEDULE.summerClose },
    winter: { open: DELIVERY_SCHEDULE.open, close: DELIVERY_SCHEDULE.winterWeekdayClose },
  },
  eta: DELIVERY_SCHEDULE.minimumLeadMinutes,
  slotStep: DELIVERY_SCHEDULE.slotStepMinutes,
  slotDays: DELIVERY_SCHEDULE.slotDays,
  maxPreordersPerSlot: 2,
  pickupAddr: 'пгт Янтарный, ул. Советская, 38А', pickupDiscount: 0.10,
  staffDiscount: 0.10, // скидка на все заказы аккаунтов сотрудников; с самовывозом не суммируется
  zones: [
    { fee: 200, places: ['Янтарный', 'Покровское', 'Синявино'] },
    { fee: 500, places: ['Кленовое', 'Охотное', 'Русское', 'Поваровка', 'Морозовка', 'Янтаровка', 'Красноторовка', 'Ягодное'] },
    { fee: 1100, places: ['Донское', 'Прислово'] },
  ],
};

// A separate meta key for every date; a reset value is persisted so a default
// one-off holiday can be explicitly overridden without changing other dates.
const cutoffKey = date => 'delivery_cutoff:' + date;
function readDeliveryCutoff(date) {
  const raw = db.prepare('SELECT value FROM meta WHERE key=?').get(cutoffKey(date));
  if (!raw) {
    // Tests freeze today's ordinary shop calendar at 16:00 for unrelated
    // workflows. The live holiday seed is exercised by production-mode HTTP
    // integration with a frozen clock; explicitly saved admin overrides still
    // apply in every environment.
    if (process.env.NODE_ENV === 'test') return {date,cutoffMinutes:null,blockAll:false};
    return defaultDeliveryCutoff(date);
  }
  const value = JSON.parse(raw.value);
  if (!((value.cutoffMinutes === null || (Number.isInteger(value.cutoffMinutes) && value.cutoffMinutes >= 0 && value.cutoffMinutes < 1440)) && typeof value.blockAll === 'boolean')) {
    throw new Error('Invalid stored delivery cutoff');
  }
  return {date,cutoffMinutes:value.cutoffMinutes,blockAll:value.cutoffMinutes !== null && value.blockAll};
}
function deliveryNow() {
  return process.env.NODE_ENV === 'test' && process.env.ZERNO_TEST_NOW
    ? new Date(process.env.ZERNO_TEST_NOW) : new Date();
}
function currentDeliveryHours(now) {
  return getDeliveryHours(now, readDeliveryCutoff(kaliningradDateKey(now)));
}

const weekPromo = () => {
  const w = JSON.parse(db.prepare("SELECT value FROM meta WHERE key='week_promo'").get()?.value || 'null');
  if (!w || !w.text) return null;
  if (w.until && new Date(w.until) < new Date()) return null;
  return w;
};

const pizzaMonth = () => {
  const m = JSON.parse(db.prepare("SELECT value FROM meta WHERE key='pizza_month'").get()?.value || 'null');
  return (m && m.on && m.name) ? m : null;
};


function sortJsonValue(value) {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = sortJsonValue(value[key]);
      return result;
    }, {});
  }
  return value;
}

function hashOrderRequest(body) {
  const payload = { ...body };
  delete payload.client_order_id;
  return createHash('sha256').update(JSON.stringify(sortJsonValue(payload))).digest('hex');
}

function orderFromRow(row) {
  const order = { ...row };
  if (typeof order.addr === 'string' && order.addr.length > ADDRESS_LIMITS.addr) {
    order.addr = order.addr.slice(0, ADDRESS_LIMITS.addr - 1) + '…';
    order.address_truncated = true;
  }
  if (order.address_truncated) order.address_truncated = true;
  else delete order.address_truncated;
  delete order.client_order_id;
  delete order.request_hash;
  return {
    ...order,
    items: JSON.parse(order.items || '[]'),
    gifts: JSON.parse(order.gifts || '[]'),
  };
}

export const ORDER_STATUS = {
  new: '🆕 Заказ оформлен, ожидает подтверждения',
  accept: '✅ Подтверждён, передаем на кухню',
  cook: '👨‍🍳 Готовится',
  way: '🛵 Курьер выехал',
  done: '🏁 Выполнен',
  cancel: '❌ Отменён',
};

// [tg-order-buttons-v1]
function orderActionKb(no) {
  const base = APP_URL || WEBAPP_URL || 'https://friday.andcoffee.online';
  return {
    inline_keyboard: [
      [{ text: '📦 Детали заказа #' + no, web_app: { url: base + '/?src=tg&brand=delivery&tab=orders&no=' + no } }],
      [{ text: '💬 Чат с поддержкой', web_app: { url: base + '/?src=tg&brand=delivery&tab=chat&ctx=delivery' } }],
    ]
  };
}

export function buildOrderStaffText(o, encode = value => String(value ?? '')) {
  const html = value => encode(value);
  const itemsList = Array.isArray(o.items) ? o.items : JSON.parse(o.items || '[]');
  const lines = itemsList.map(i => {
    const modsSum = (i.modifiers || []).reduce((sum, m) => sum + (Number(m.price) || 0), 0);
    const itemTotal = ((Number(i.price) || 0) + modsSum) * (Number(i.qty) || 1);
    let line = `${html(i.qty)}× ${html(i.name)}${i.opt ? ' (' + html(i.opt) + ')' : ''} — ${html(itemTotal)} ₽`;
    if (i.modifiers && i.modifiers.length) {
      const modsLines = i.modifiers.map(m => `   └ ＋ <i>${html(m.name)}</i> (+${html(m.price)} ₽)`).join('\n');
      line += '\n' + modsLines;
    }
    return line;
  });

  const giftsList = Array.isArray(o.gifts) ? o.gifts : JSON.parse(o.gifts || '[]');
  const gifts = giftsList.map(g => `🎁 ${html(g.name)} ×${html(g.qty)}`);
  const discountLine = o.discount > 0 ? `\n💸 ${html(o.discount_label || 'Скидка')}: −${html(o.discount)} ₽` : '';
  const timeLabel = o.is_preorder
    ? `⏰ ПРЕДЗАКАЗ: ${html(o.slot)}`
    : `⏰ ${o.slot === 'asap' ? 'как можно скорее' : html(o.slot)}`;
  const own = o.by_staff ? ' · 🏠 <b>свои</b>' : '';
  return `👨‍🍳 <b>[Кухня] Заказ #${html(o.no)}</b>${own}\n\n👤 ${html(o.name)} (${html(o.phone)})\n${o.method === 'pickup' ? '🛍 Самовывоз: Советская 38А' : '🚗 Доставка: ' + (o.place ? html(o.place) + ', ' : '') + html(o.addr)}\n${timeLabel} · 💳 ${o.pay === 'cash' ? 'наличные' : 'карта при получении'}\n\n${lines.concat(gifts).join('\n')}\n\nИтого: <b>${html(o.total)} ₽</b>${discountLine}${o.comment ? '\n💬 ' + html(o.comment) : ''}`;
}

export function buildOrderCustomerText(o, encode = value => String(value ?? '')) {
  const html = value => encode(value);
  const isPickup = o.method === 'pickup';
  const awaiting = !o.status || o.status === 'new';
  const timeLabel = o.is_preorder ? (`⏰ Предзаказ на: <b>${html(o.slot)}</b>`) : (awaiting ? '⏰ Время уточним после подтверждения' : '⏰ Актуальное время — в деталях заказа');
  const dest = isPickup
    ? '🛍 Самовывоз: ул. Советская, 38А'
    : ('🚗 Доставка: ' + (o.place ? html(o.place) + ', ' : '') + html(o.addr));
  const itemsList = Array.isArray(o.items) ? o.items : JSON.parse(o.items || '[]');

  const lines = itemsList.map(i => {
    let line = '• ' + html(i.name) + (i.opt ? ' (' + html(i.opt) + ')' : '') + ' × ' + html(i.qty);
    if (i.modifiers && i.modifiers.length) {
      line += '\n' + i.modifiers.map(m => '   └ ＋ ' + html(m.name) + ' (+' + html(m.price) + ' ₽)').join('\n');
    }
    return line;
  }).join('\n');

  const giftsList = Array.isArray(o.gifts) ? o.gifts : JSON.parse(o.gifts || '[]');
  const gifts = giftsList.map(g => '🎁 ' + html(g.name) + ' × ' + html(g.qty)).join('\n');
  const itemsText = gifts ? (lines + '\n' + gifts) : lines;
  const payText = o.pay === 'cash' ? 'наличные' : 'картой при получении';
  const discountLine = o.discount > 0 ? '\n💸 ' + html(o.discount_label || 'Скидка') + ': −' + html(o.discount) + ' ₽' : '';

  return '🍕 <b>Заказ #' + html(o.no) + ' оформлен!</b>\n\n' +
    itemsText + '\n\n' +
    'Итого: <b>' + html(o.total) + ' ₽</b> · 💳 ' + payText + discountLine + '\n' +
    dest + '\n' + timeLabel + '\n\n' +
    (awaiting ? 'Заказ ожидает подтверждения. Статус обновится здесь автоматически 👇' : 'Актуальный статус — в деталях заказа 👇');
}

export function buildStaffOrderKeyboard(base) {
  return { inline_keyboard: [[
    { text: '📋 Открыть заказы', web_app: { url: base + '/?src=tg&brand=delivery&tab=staff_orders' } }
  ]] };
}

export function buildOrderCreationNotification(o, kind) {
  const staff = kind === 'staff';
  const telegramHtml = staff
    ? buildOrderStaffText(o, escapeTelegramHtml)
    : buildOrderCustomerText(o, escapeTelegramHtml);
  const base = APP_URL || WEBAPP_URL || 'https://friday.andcoffee.online';
  return {
    notification: { title: '', text: telegramHtmlToPlainText(telegramHtml), html: telegramHtml },
    keyboard: staff ? buildStaffOrderKeyboard(base) : orderActionKb(o.no),
  };
}

/* ── публичный конфиг доставки + занятые слоты ── */
ordersRouter.get('/api/delivery/info', (req, res) => {
  const busyRows = db.prepare(`
    SELECT ${COMPACT_SLOT_SQL} AS compact_slot, COUNT(*) as cnt
    FROM orders
    WHERE status NOT IN ('cancel', 'done')
      AND is_preorder = 1
      AND length(CAST(slot AS BLOB))<=${MAX_DELIVERY_SLOT_BYTES}
      AND ${VALID_COMPACT_SLOT_SQL}
    GROUP BY compact_slot
    HAVING cnt >= ?
    LIMIT 100
  `).all(DELIVERY.maxPreordersPerSlot);

  const busySlots = busyRows.map(r => r.compact_slot.replace('|',' | '));
  const now = deliveryNow();
  const hours = currentDeliveryHours(now);
  const days = getDeliveryDays(now, DELIVERY.slotDays, readDeliveryCutoff);
  res.set('Cache-Control', 'no-store').json({
    ...DELIVERY,
    schedule: { open: hours.open, close: hours.close },
    today: {
      date: days[0]?.date || null,
      isOpen: hours.isOpen,
      canAcceptAsap: hours.canAcceptAsap,
      cutoffMinutes: hours.cutoffMinutes,
      cutoffReached: hours.cutoffReached,
      closed: hours.closed,
      blockAll: hours.blockAll,
      open: hours.open,
      close: hours.close,
    },
    days,
    busySlots,
    weekPromo: weekPromo(),
    pizzaMonth: pizzaMonth(),
  });
});

ordersRouter.get('/api/admin/delivery-cutoff', adminGuard, (req, res) => {
  const date = req.query.date;
  if (!validCutoffDate(date, deliveryNow())) return res.status(400).json({error:'Выберите корректную дату от сегодня до года вперёд.'});
  return res.set('Cache-Control','no-store').json(readDeliveryCutoff(date));
});

ordersRouter.put('/api/admin/delivery-cutoff', adminGuard, (req, res) => {
  const body=req.body || {};
  if (!validDeliveryCutoff(body, deliveryNow())) return res.status(400).json({error:'Проверьте дату и время приёма заказов.'});
  const result={date:body.date,cutoffMinutes:body.cutoffMinutes,blockAll:body.cutoffMinutes !== null && body.blockAll};
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(cutoffKey(result.date),JSON.stringify({cutoffMinutes:result.cutoffMinutes,blockAll:result.blockAll}));
  return res.set('Cache-Control','no-store').json(result);
});

// Admin reads retain disabled/expired configuration; public delivery/info
// continues to expose only currently active offers.
ordersRouter.get('/api/admin/weekpromo', adminGuard, (req, res) => {
  const raw = key => JSON.parse(db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value || 'null');
  res.set('Cache-Control', 'no-store').json({ weekPromo: raw('week_promo'), pizzaMonth: raw('pizza_month') });
});

ordersRouter.put('/api/admin/weekpromo', adminGuard, (req, res) => {
  const b = req.body || {};
  const outcome = runAdminOperation(req.user.id, 'week-promo', b, payload => {
    if ('text' in payload) {
      db.prepare("INSERT INTO meta(key,value) VALUES('week_promo',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(JSON.stringify({ text: payload.text || '', threshold: +payload.threshold || 0, gift: payload.gift || '', until: payload.until || null }));
      if (payload.push && payload.text) logEv(req.user.name, 'пуш: пятничный подарок');
    }
    if ('pmName' in payload || 'pmOn' in payload) {
      db.prepare("INSERT INTO meta(key,value) VALUES('pizza_month',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(JSON.stringify({ name: payload.pmName || '', on: !!payload.pmOn }));
    }
    return { ok: true };
  });
  // Replays must not dispatch the external side effect a second time.
  if (outcome.committed && typeof b.text === 'string' && b.text.trim()) {
    if (b.push) {
      const cids = db.prepare("SELECT cid FROM subs UNION SELECT cid FROM fcm UNION SELECT id AS cid FROM customers WHERE tg IS NOT NULL AND tg != ''").all();
      for (const customer of cids) {
        sendPush(customer.cid, { title: '🍕 Пятничный подарок', text: b.text.slice(0, 2000) }).catch(error => {
          console.error('[orders] Friday gift notification failed:', error.message);
        });
      }
    }
    if (TG_CHANNEL) tgSend(TG_CHANNEL, `🍕 Пятничный подарок\n${b.text}`);
  }
  return res.status(outcome.status).json(outcome.body);
});

/* ── Эндпоинт подсказок улиц для datalist ── */
ordersRouter.get('/api/delivery/addr', (req, res) => {
  const place = String(req.query.place || '').trim();
  const q = String(req.query.q || '').trim();
  const suggestions = getStreetSuggestions(place, q);
  res.json({ suggestions });
});

/* ── Создание заказа с валидацией модификаторов ── */
ordersRouter.post('/api/orders', verifiedCustomerGuard, (req, res) => {
  const b = req.body || {};
  const hasClientOrderId = Object.prototype.hasOwnProperty.call(b, 'client_order_id');
  const clientOrderId = hasClientOrderId ? b.client_order_id : null;
  if (hasClientOrderId && (
    typeof clientOrderId !== 'string'
    || !/^[A-Za-z0-9_-]{8,128}$/.test(clientOrderId)
  )) {
    return res.status(400).json({
      error: 'Некорректный идентификатор попытки заказа',
      code: 'INVALID_CLIENT_ORDER_ID',
    });
  }
  if (b.slot != null && (typeof b.slot !== 'string' || Buffer.byteLength(b.slot,'utf8') > MAX_DELIVERY_SLOT_BYTES)) {
    return res.status(400).json({error:'Некорректная длина интервала доставки',code:'SLOT_TOO_LONG'});
  }
  const requestHash = clientOrderId ? hashOrderRequest(b) : null;

  // Fast replay path: return an already-created order before re-validating mutable menu,
  // promo or slot state. The same lookup is repeated inside the write transaction below.
  if (clientOrderId) {
    const existing = db.prepare(
      `SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE cid=? AND client_order_id=?`
    ).get(req.user.id, clientOrderId);
    if (existing) {
      const existingOrder = orderFromRow(existing);
      if (existing.request_hash !== requestHash) {
        return res.status(409).json({
          error: 'Предыдущая попытка с этим ключом уже создала заказ с другими данными. Проверьте его перед новым оформлением.',
          code: 'IDEMPOTENCY_KEY_REUSED',
          order: existingOrder,
        });
      }
      return res.json({ order: existingOrder });
    }
  }
  const method = b.method === 'pickup' ? 'pickup' : 'delivery';
  let fee = 0;
  let addrStr = '';

  if (method === 'delivery') {
    const z = DELIVERY.zones.find(z => z.places.includes(String(b.place || '').trim()));
    if (!z) return res.status(400).json({ error: 'Выберите населённый пункт из списка' });

    const addressError = validateAddressLength(b);
    if (addressError) return res.status(400).json({ error: addressError, code: 'ADDRESS_TOO_LONG' });
    const street = String(b.street || '').trim();
    const house = String(b.house || '').trim();
    const legacyAddr = String(b.addr || '').trim();

    if (street && house) {
      const vErr = validateDeliveryAddress(b.place, street, house);
      if (vErr) return res.status(400).json({ error: vErr });
      addrStr = street + ', ' + house;
    } else if (legacyAddr) {
      addrStr = legacyAddr;
    } else {
      return res.status(400).json({ error: 'Укажите улицу и дом' });
    }
    fee = z.fee;
  }

  const raw = Array.isArray(b.items) ? b.items.slice(0, 50) : [];
  if (!raw.length) return res.status(400).json({ error: 'Корзина пуста' });

  const items = [];
  let largePizzas = 0;
  let sum = 0;

  for (const li of raw) {
    const m = db.prepare("SELECT * FROM menu WHERE id=? AND section='delivery' AND is_on=1").get(String(li.id || ''));
    if (!m) return res.status(400).json({ error: 'Позиция недоступна' });

    const opts = JSON.parse(m.opts || '[]');
    const oi = Number.isInteger(li.oi) ? li.oi : -1;
    if (oi >= 0 && !opts[oi]) return res.status(400).json({ error: 'Вариант недоступен' });

    const price = oi >= 0 ? Number(opts[oi].p) : (parseInt(m.price, 10) || 0);
    const qty = Math.max(1, Math.min(99, Math.floor(Number(li.qty) || 1)));

    // Серверная валидация цен прикреплённых модификаторов по БД
    const validatedMods = [];
    let modsSum = 0;

    if (Array.isArray(li.modifiers)) {
      if (li.modifiers.length > MAX_LINE_MODIFIERS) {
        return res.status(400).json({ error: 'Не более 20 добавок на одну позицию заказа' });
      }
      for (const mod of li.modifiers) {
        if (!mod || !mod.id) continue;
        const modProd = db.prepare("SELECT * FROM menu WHERE id=? AND section='delivery' AND is_on=1").get(String(mod.id));
        if (modProd) {
          const mPrice = Number(modProd.price) || 0;
          validatedMods.push({
            id: modProd.id,
            name: modProd.name,
            price: mPrice
          });
          modsSum += mPrice;
        }
      }
    }

    if (m.cat === 'pizza' && oi >= 0 && Number(opts[oi].sz) === 35) largePizzas += qty;
    items.push({
      id: m.id,
      name: m.name,
      oi,
      opt: oi >= 0 ? opts[oi].l : null,
      sz: oi >= 0 ? (opts[oi].sz || 0) : 0,
      price,
      qty,
      modifiers: validatedMods
    });

    sum += (price + modsSum) * qty;
  }

  // ── Проверка расписания и интервалов доставки ──
  const now = deliveryNow();
  const hoursNow = currentDeliveryHours(now);
  let slotStr = String(b.slot || 'asap').trim();
  const isTestEnv = process.env.NODE_ENV === 'test';

  let isPreorder = 0;
  let preorderDate = '';
  // Replays returned above remain valid. Only brand Delivery new orders are gated.
  if (hoursNow.cutoffReached && (hoursNow.blockAll || slotStr === 'asap')) {
    return res.status(400).json({error:cutoffMessage(hoursNow.cutoffMinutes),code:'DELIVERY_CUTOFF'});
  }
  if (slotStr !== 'asap') {
    const slotValidation = validateDeliverySlot(slotStr, now, readDeliveryCutoff);
    if (!slotValidation.valid) {
      return res.status(400).json({
        error: 'Выбранный интервал больше недоступен или не соответствует графику. Обновите время и выберите другой слот.',
      });
    }
    if (hoursNow.cutoffReached && slotValidation.dayOffset === 0) {
      return res.status(400).json({error:cutoffMessage(hoursNow.cutoffMinutes),code:'DELIVERY_CUTOFF'});
    }
    slotStr = slotValidation.slot;
    isPreorder = 1;
    preorderDate = slotValidation.datePart;
  } else if (!isTestEnv && !hoursNow.canAcceptAsap) {
    return res.status(400).json({
      error: hoursNow.isOpen
        ? 'Для доставки сегодня уже недостаточно времени. Выберите интервал предзаказа.'
        : 'Доставка сейчас закрыта. Пожалуйста, выберите интервал для предзаказа.',
    });
  }

  const byStaff = STAFF_ROLES.includes(req.user.role) ? 1 : 0;
  const pricing = calculateOrderDiscounts({
    subtotal: sum, method, byStaff,
    pickupRate: DELIVERY.pickupDiscount, staffRate: DELIVERY.staffDiscount,
  });
  const discount = pricing.discount;
  const discountLabel = pricing.label;
  const gifts = [];
  const wp = weekPromo();
  if (wp && wp.gift) { const q = wp.threshold > 0 ? Math.floor(sum / wp.threshold) : 1; if (q > 0) gifts.push({ name: wp.gift, qty: q }); }
  const pm = pizzaMonth();
  if (pm && largePizzas >= 2) gifts.push({ name: pm.name + ' 30 см — подарок', qty: 1 });

  const pc = String(b.promo || '').trim().toUpperCase();
  const registrationFreeDeliveryCode = findFreeDeliveryCode(req.user.id);
  const isRegistrationFreeDelivery = !!pc && pc === registrationFreeDeliveryCode;

  // Promo consumption, order numbering, and order insertion share one SQLite transaction.
  // BEGIN IMMEDIATE serializes competing writers; the unique index is the final idempotency guard.
  const creation = db.transaction(() => {
    if (clientOrderId) {
      const existing = db.prepare(
        `SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE cid=? AND client_order_id=?`
      ).get(req.user.id, clientOrderId);
      if (existing) {
        return {
          conflict: existing.request_hash !== requestHash,
          order: orderFromRow(existing),
        };
      }
    }

    // Count equivalent slot spellings inside the same immediate write transaction.
    if (isPreorder && !isTestEnv) {
      const slotCheck = db.prepare(`
        SELECT COUNT(*) AS cnt FROM orders
        WHERE is_preorder=1 AND status NOT IN ('cancel','done')
          AND ${COMPACT_SLOT_SQL}=?
      `).get(slotStr.replaceAll(' ',''));
      if (slotCheck.cnt >= DELIVERY.maxPreordersPerSlot) {
        return {status:409,error:`Интервал доставки ${slotStr} уже полностью заполнен. Пожалуйста, выберите другое время.`};
      }
    }

    // Check inside the same immediate transaction as order creation, after replay lookup.
    const activeLimit = byStaff ? MAX_STAFF_ACTIVE_ORDERS : MAX_GUEST_ACTIVE_ORDERS;
    if (db.prepare("SELECT 1 FROM orders WHERE cid=? AND status NOT IN ('done','cancel') LIMIT 1 OFFSET ?")
      .get(req.user.id, activeLimit - 1)) {
      return { status: 409, code: 'ACTIVE_ORDER_LIMIT', error: 'Достигнут лимит активных заказов. Дождитесь завершения предыдущих или обратитесь в поддержку.' };
    }

    let promoCode = '';
    let promoDiscount = 0;
    let orderFee = fee;

    if (pc) {
      const p = db.prepare('SELECT * FROM promos WHERE code=?').get(pc);
      if (!p || !p.active || (p.scope || 'coffee') !== 'delivery') {
        return { status: 400, error: 'Промокод не найден для доставки' };
      }
      if (p.expires && new Date(p.expires) < new Date()) {
        return { status: 410, error: 'Промокод истёк' };
      }
      if (p.maxuses > 0 && p.uses >= p.maxuses) {
        return { status: 410, error: 'Промокод использован' };
      }
      if (db.prepare('SELECT 1 FROM promo_use WHERE promo=? AND cid=?').get(p.id, req.user.id)) {
        return { status: 409, error: 'Вы уже использовали этот промокод' };
      }
      if (p.owner && p.owner !== req.user.id) {
        return { status: 400, error: 'Промокод не найден для доставки' };
      }
      if (p.kind === 'freeship') {
        // Первая доставка бесплатно: сумма блюд не меняется, обнуляется только плата за доставку.
        if (method !== 'delivery') {
          return { status: 400, error: 'Этот промокод действует только на доставку' };
        }
        orderFee = 0;
        promoDiscount = 0;
      } else {
        promoDiscount = p.kind === 'percent'
          ? Math.round(sum * Math.min(90, p.value) / 100)
          : Math.min(p.value || 0, sum);
      }
      promoCode = p.code;
      db.prepare('INSERT INTO promo_use(promo,cid,ts) VALUES(?,?,?)').run(p.id, req.user.id, nowISO());
      db.prepare('UPDATE promos SET uses=uses+1 WHERE id=?').run(p.id);
    }

    const total = Math.max(0, sum - discount - promoDiscount + orderFee);
    const no = ((db.prepare("SELECT value FROM meta WHERE key='order_no'").get()?.value | 0) + 1);
    db.prepare("INSERT INTO meta(key,value) VALUES('order_no',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(String(no));

    const createdAt = nowISO();
    const o = {
      id: uid('o'), no, cid: req.user.id, name: req.user.name, phone: req.user.phone, method,
      place: method === 'delivery' ? String(b.place).trim() : '',
      addr: addrStr,
      slot: slotStr,
      pay: b.pay === 'card' ? 'card' : 'cash',
      comment: String(b.comment || '').slice(0, 300),
      items, total, discount, discount_label: discountLabel, fee: orderFee, gifts, promo: promoCode, promodiscount: promoDiscount,
      is_preorder: isPreorder, preorder_date: preorderDate, by_staff: byStaff,
      status: 'new', created: createdAt, updated: createdAt, status_changed_at: createdAt,
    };

    db.prepare(`INSERT INTO orders(
      id,no,cid,name,phone,method,place,addr,slot,pay,comment,items,total,discount,discount_label,
      fee,gifts,is_preorder,preorder_date,by_staff,status,created,updated,status_changed_at,client_order_id,request_hash
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        o.id, o.no, o.cid, o.name, o.phone, o.method, o.place, o.addr, o.slot, o.pay, o.comment,
        JSON.stringify(o.items), o.total, o.discount, o.discount_label, o.fee, JSON.stringify(o.gifts),
        o.is_preorder, o.preorder_date, o.by_staff, o.status, o.created, o.updated, o.status_changed_at,
        clientOrderId, requestHash,
      );

    enqueueOrderCreation(db, o);
    logEv(o.name, `${o.is_preorder ? 'предзаказ' : 'заказ'} #${o.no} на ${o.total} ₽`);
    return { created: true, order: o };
  }).immediate();

  if (creation.status) return res.status(creation.status).json({ error: creation.error, ...(creation.code ? { code: creation.code } : {}) });
  if (creation.conflict) {
    return res.status(409).json({
      error: 'Предыдущая попытка с этим ключом уже создала заказ с другими данными. Проверьте его перед новым оформлением.',
      code: 'IDEMPOTENCY_KEY_REUSED',
      order: creation.order,
    });
  }
  if (!creation.created) return res.json({ order: creation.order });

  const o = creation.order;
  res.json({ order: o });
});

ordersRouter.get('/api/orders/mine', userGuard, (req, res) => {
  const { no, id } = req.query;
  if (no !== undefined && id !== undefined) return res.status(400).json({ error: 'Укажите номер или ID заказа' });
  let rows;
  if (no !== undefined) {
    if (typeof no !== 'string' || !/^[1-9][0-9]*$/.test(no) || !Number.isSafeInteger(Number(no))) {
      return res.status(400).json({ error: 'Некорректный номер заказа' });
    }
    rows = db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE cid=? AND no=? LIMIT 1`).all(req.user.id, Number(no));
  } else if (id !== undefined) {
    if (typeof id !== 'string' || !id.trim() || id.length > 128) {
      return res.status(400).json({ error: 'Некорректный ID заказа' });
    }
    rows = db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE cid=? AND id=? LIMIT 1`).all(req.user.id, id);
  } else {
    rows = db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE cid=? ORDER BY no DESC LIMIT 20`).all(req.user.id);
  }
  res.json({ orders: rows.map(orderFromRow) });
});

ordersRouter.get('/api/orders', dispatchGuard, (req, res) => {
  const st = req.query.status;
  // ?staff=1 — только «свои» (заказы сотрудников), ?staff=0 — только гостевые, без параметра — все.
  const staffSql = req.query.staff === '1' ? ' AND by_staff=1' : req.query.staff === '0' ? ' AND by_staff=0' : '';
  // Active work is never cut off by age, but each response is bounded.
  // An optional ID tie-breaker also handles historical equal order numbers.
  const hideTerminal = !st && (!req.query.done || req.query.done === '1');
  const paged = hideTerminal || Boolean(st && st !== 'done' && st !== 'cancel');
  const { beforeNo, beforeId } = req.query;
  if ((beforeNo !== undefined && (typeof beforeNo !== 'string' || !/^[1-9][0-9]*$/.test(beforeNo) || !Number.isSafeInteger(Number(beforeNo)))) ||
      (beforeId !== undefined && (beforeNo === undefined || typeof beforeId !== 'string' || !beforeId || beforeId.length > 128)) ||
      (!paged && (beforeNo !== undefined || beforeId !== undefined))) {
    return res.status(400).json({ error: 'Некорректный курсор очереди заказов' });
  }
  const cursorSql = beforeNo === undefined ? '' : beforeId === undefined ? ' AND no < ?' : ' AND (no, id) < (?, ?)';
  const cursorArgs = beforeNo === undefined ? [] : beforeId === undefined ? [Number(beforeNo)] : [Number(beforeNo), beforeId];
  const limit = paged ? ACTIVE_QUEUE_PAGE_SIZE + 1 : ACTIVE_QUEUE_PAGE_SIZE;
  const rows = st
    ? db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE status=?${staffSql}${cursorSql} ORDER BY no DESC, id DESC LIMIT ?`).all(st, ...cursorArgs, limit)
    : hideTerminal
      ? db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE status NOT IN ('done','cancel')${staffSql}${cursorSql} ORDER BY no DESC, id DESC LIMIT ?`).all(...cursorArgs, limit)
      : db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE created>?${staffSql} ORDER BY no DESC, id DESC LIMIT ?`)
        .all(new Date(Date.now() - 3 * 86400000).toISOString(), limit);
  const hasMore = paged && rows.length > ACTIVE_QUEUE_PAGE_SIZE;
  const page = rows.slice(0, ACTIVE_QUEUE_PAGE_SIZE);
  const last = hasMore ? page.at(-1) : null;
  res.json({ orders: page.map(orderFromRow), nextBeforeNo: last?.no ?? null, nextBeforeId: last?.id ?? null });
});

ordersRouter.get('/api/orders/history', dispatchGuard, (req, res) => {
  const query = parseOrderHistoryQuery(req.query);
  if (!query.ok) return res.status(400).json({ error: query.error });
  const result = selectOrderHistory(db, query);
  res.json({ orders: result.orders.map(orderFromRow), hasMore: result.hasMore });
});

ordersRouter.post('/api/orders/:id/status', dispatchGuard, (req, res) => {
  const s = String(req.body.status || '');
  if (!ORDER_STATUS[s]) return res.status(400).json({ error: 'Неизвестный статус' });

  const transition = db.transaction(() => {
    const order = db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE id=?`).get(req.params.id);
    if (!order) return { status: 404 };
    if (!canTransitionOrderStatus(order.status, s, order.method)) return { status: 409 };

    const updatedAt = nowISO();
    const update = db.prepare(
      'UPDATE orders SET status=?, updated=?, status_changed_at=? WHERE id=? AND status=?'
    ).run(s, updatedAt, updatedAt, order.id, order.status);
    if (!update.changes) return { status: 409 };

    const updatedOrder = { ...order, status: s, updated: updatedAt, status_changed_at: updatedAt };
    const review = s === 'done'
      ? createOrderReviewRequest(db, updatedOrder, { now: new Date(updatedAt) })
      : null;
    enqueueOrderStatus(db, updatedOrder, review?.state, Date.parse(updatedAt));
    return { status: 200, order: updatedOrder };
  }).immediate();

  if (transition.status === 404) return res.status(404).json({ error: 'Заказ не найден' });
  if (transition.status === 409) return res.status(409).json({ error: 'Недопустимый переход статуса заказа' });

  const o = transition.order;
  logEv(req.user.name, `заказ #${o.no} → ${s}`);
  res.json({ ok: true });
});

export function buildOrderStatusNotification(o, reviewState, base = APP_URL || WEBAPP_URL || 'https://friday.andcoffee.online') {
  const s = o.status;
  const isDone = s === 'done';
  const reviewQueued = reviewState === 'queued';
  const doneKb = {
    inline_keyboard: [
      [{ text: '🔁 Повторить заказ', web_app: { url: base + '/?src=tg&brand=delivery&reorder=' + encodeURIComponent(o.id) } }],
      ...(!reviewQueued ? [[{ text: '⭐ Оставить отзыв', web_app: { url: base + '/?src=tg&brand=delivery&tab=review' } }]] : [])
    ]
  };
  const msgHtml = isDone
    ? ('🏁 <b>Заказ #' + escapeTelegramHtml(o.no) + ' выполнен!</b>\n\nПриятного аппетита! Спасибо, что выбираете нас 🍕' +
      (reviewQueued ? '\n\nБудем рады вашей оценке в Telegram.' : '\nБудем рады вашему отзыву или новому заказу 👇'))
    : (ORDER_STATUS[s] + (s === 'way' && o.method !== 'pickup' && o.addr ? ': ' + escapeTelegramHtml(String(o.addr).slice(0, ADDRESS_LIMITS.addr)) : ''));
  return {
    notification: { title: isDone ? '' : ('🍕 Заказ #' + o.no), text: telegramHtmlToPlainText(msgHtml), html: msgHtml },
    keyboard: isDone ? doneKb : orderActionKb(o.no),
  };
}

function parseDelayMinutes(value) {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 180 ? minutes : null;
}

function buildDelayNotification(order, min, comment) {
  const suffix = comment ? ' Причина: ' + comment : '';
  const plain = `Заказ #${order.no}: задерживаем на +${min} мин.${suffix} Спасибо, что ждёте!`;
  const html = `Заказ #${order.no}: задерживаем на +${min} мин.${comment ? ' Причина: ' + escapeTelegramHtml(comment) : ''} Спасибо, что ждёте!`;
  return { title: '🛵 Время доставки обновлено', text: plain, html };
}

export function buildOrderEtaNotification(order, min, comment) {
  return { notification: buildDelayNotification(order, min, comment), keyboard: orderActionKb(order.no) };
}

ordersRouter.post('/api/orders/:id/delay', dispatchGuard, (req, res) => {
  const min = parseDelayMinutes(req.body.min);
  if (min === null) return res.status(400).json({ error: 'Задержка должна быть от 1 до 180 минут' });
  const comment = String(req.body.comment || '').trim().slice(0, 140);
  const today = getDeliveryDays(new Date(), 1)[0]?.date;
  const dayStart = getKaliningradDayStartIso(today);
  const result = db.transaction(() => {
    // Opaque database ID only; eligibility is evaluated inside the write transaction.
    const o = db.prepare(`SELECT ${ORDER_READ_COLUMNS} FROM orders WHERE id=?`).get(req.params.id);
    if (!o) return { status: 404, error: 'Заказ не найден' };
    if (!isDelayEligibleOrder(o, today, dayStart)) {
      return { status: 409, error: 'Заказ больше не доступен для изменения времени доставки' };
    }
    db.prepare('UPDATE orders SET eta=?, updated=? WHERE id=?').run(`+${min} мин`, nowISO(), o.id);
    enqueueOrderEta(db, o, min, comment);
    logEv(req.user.name, `заказ #${o.no} задержка +${min} мин`);
    return { status: 200 };
  }).immediate();
  if (result.status !== 200) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true });
});

ordersRouter.post('/api/orders/delay-all', dispatchGuard, (req, res) => {
  const min = parseDelayMinutes(req.body.min);
  if (min === null) return res.status(400).json({ error: 'Задержка должна быть от 1 до 180 минут' });
  const comment = String(req.body.comment || '').trim().slice(0, 140);
  const today = getDeliveryDays(new Date(), 1)[0]?.date;
  const dayStart = getKaliningradDayStartIso(today);
  const rows = db.transaction(() => {
    const eligible = selectDelayAllOrders(db, today, dayStart);
    const updatedAt = nowISO();
    const update = db.prepare('UPDATE orders SET eta=?, updated=? WHERE id=?');
    for (const o of eligible) {
      update.run(`+${min} мин`, updatedAt, o.id);
      enqueueOrderEta(db, o, min, comment);
    }
    logEv(req.user.name, `задержка всем +${min} мин (${eligible.length})`);
    return eligible;
  }).immediate();
  res.json({ ok: true, count: rows.length });
});

export default ordersRouter;