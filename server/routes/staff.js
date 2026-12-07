import express from 'express';
import { db } from '../db/connection.js';
import { cust, custMany, addHist, logEv } from '../domain/helpers.js';
import { createCustomer, verifyPendingGuestOwnership } from '../domain/customers.js';
import { findCustomerPhoneMatches } from '../domain/customer-phone-lookup.js';
import { grant, redeem } from '../domain/loyalty.js';
import { grantBonus, QR_SOURCE } from '../domain/bonuses.js';
import { fmtPhone, ph10 } from '../utils/phone.js';
import { hashPin } from '../utils/security.js';
import { nowISO } from '../utils/id-time.js';

import { staffGuard } from '../middleware/auth.js';

export const staffRouter = express.Router();

const CUSTOMER_SEARCH_COLUMNS = [
  'id', 'name', 'phone', 'stamps', 'free', 'cups', 'qr',
  'role', 'verified', 'welcome', 'tg', 'notify_tg', 'notify_web'
].join(',');


/* ── ПОИСК ГОСТЯ ──
   Берём ВСЕХ гостей, фильтруем по имени / 10 последним цифрам телефона.
   Раньше стояло LIMIT 50 до фильтра — свежесозданные неактивированные
   гости за пределами топ-50 не находились. */
staffRouter.get('/api/staff/customers', staffGuard, (req, res) => {
  const raw = String(req.query.search || '').trim();
  const digits = String(raw).replace(/\D/g, '');
  const d10 = digits.slice(-10);
  const t = raw.toLowerCase();

  // A complete phone query is an identity lookup: use the indexed canonical
  // digits first, then inspect only NULL phone10 rows written by legacy or
  // external SQLite clients. Keep all canonical duplicates and original row order.
  const normalizedPhone = ph10(raw);
  if (normalizedPhone.length === 10) {
    const indexed = db.prepare(
      `SELECT rowid AS __rowid, ${CUSTOMER_SEARCH_COLUMNS} FROM customers WHERE phone10=?`
    ).all(normalizedPhone);
    const legacy = db.prepare(
      `SELECT rowid AS __rowid, ${CUSTOMER_SEARCH_COLUMNS} FROM customers WHERE phone10 IS NULL`
    ).all().filter(customer => ph10(customer.phone) === normalizedPhone);
    const exactPhones = indexed.concat(legacy).sort((a, b) => a.__rowid - b.__rowid);
    if (exactPhones.length) {
      return res.json({ customers: custMany(exactPhones) });
    }
  }

  // Generic name/partial phone search intentionally keeps the existing
  // all-customer semantics and five-result cap.
  const all = db.prepare(`SELECT ${CUSTOMER_SEARCH_COLUMNS} FROM customers`).all();
  const matches = all.filter(c => {
    if (t && c.name && String(c.name).toLowerCase().includes(t)) return true;
    if (d10.length >= 3) {
      const cd = String(c.phone || '').replace(/\D/g, '');
      if (cd && (cd.slice(-10) === d10 || cd.includes(d10) || cd.includes(digits))) return true;
    }
    return false;
  }).slice(0, 5);

  res.json({ customers: custMany(matches) });
});

// Карточка кассира перечитывает конкретный профиль по ID, а не использует
// устаревший результат поиска или неоднозначное совпадение имени.
staffRouter.get('/api/staff/customers/:id', staffGuard, (req, res) => {
  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(String(req.params.id || ''));
  return customer
    ? res.json({ customer: cust(customer) })
    : res.status(404).json({ error: 'Гость не найден' });
});

/* ── СОЗДАНИЕ / ПОВТОРНОЕ ИСПОЛЬЗОВАНИЕ ГОСТЯ ──
   Телефон сравнивается по каноническим десяти цифрам, а не по строковому
   форматированию. При неоднозначных legacy-дубликатах не выбираем профиль наугад. */
staffRouter.post('/api/staff/customers', staffGuard, (req, res) => {
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const pin = String(req.body.pin || '').trim();
  const normalizedPhone = fmtPhone(phone);
  const phoneDigits = ph10(normalizedPhone);

  if (name.length < 2) return res.status(400).json({ error: 'Введите имя' });
  if (phoneDigits.length !== 10) return res.status(400).json({ error: 'Введите номер полностью' });
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'PIN — ровно 4 цифры' });

  let outcome;
  try {
    outcome = db.transaction(() => {
      const matches = findCustomerPhoneMatches(db, phoneDigits);

      if (matches.length > 1) {
        return { conflict: true };
      }

      if (matches.length === 1) {
        const existing = matches[0];
        if (existing.role !== 'guest') {
          return {error:'Учётные данные сотрудника нельзя менять через кассу',code:403};
        }
        const wasUnverified = !existing.verified;
        const ownershipVerified = verifyPendingGuestOwnership(db,existing.id);
        const pinAlreadySet = !ownershipVerified && !!existing.pin;
        db.prepare(`
          UPDATE customers
          SET verified=1,
              pin=CASE WHEN COALESCE(pin, '')='' THEN ? ELSE pin END
          WHERE id=?
        `).run(pinAlreadySet ? existing.pin : hashPin(pin), existing.id);
        if (wasUnverified) {
          addHist(existing.id, 'Профиль проверен кассиром', 'Кассир');
          logEv(existing.name, 'Проверка профиля кассиром');
        } else if (!pinAlreadySet) {
          addHist(existing.id, 'PIN задан кассиром', 'Кассир');
          logEv(existing.name, 'PIN задан кассиром');
        }
        return {
          customer: db.prepare('SELECT * FROM customers WHERE id=?').get(existing.id),
          reused: true,
          created: false,
          wasUnverified,
          pinSet: !pinAlreadySet,
          pinPreserved: pinAlreadySet
        };
      }

      const created = createCustomer(name, normalizedPhone, pin, 'Кассир');
      if (created?.err) return { error: created.err, code: created.code || 400 };
      db.prepare('UPDATE customers SET verified=1 WHERE id=?').run(created.customer.id);
      logEv(created.customer.name, 'Создан профиль кассиром');
      return {
        customer: db.prepare('SELECT * FROM customers WHERE id=?').get(created.customer.id),
        reused: false,
        created: true,
        wasUnverified: false,
        pinSet: true,
        pinPreserved: false
      };
    }).immediate();
  } catch (error) {
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'Профиль с этим номером уже создаётся. Найдите гостя и повторите попытку.' });
    }
    throw error;
  }

  if (outcome.conflict) {
    return res.status(409).json({
      error: 'Найдено несколько профилей с этим номером. Нужна проверка администратором; списание и создание остановлены.'
    });
  }
  if (outcome.error) return res.status(outcome.code).json({ error: outcome.error });

  if (outcome.created || outcome.wasUnverified) {
    grantBonus(outcome.customer.id, outcome.customer.src === QR_SOURCE ? 'qr' : 'signup');
  }
  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(outcome.customer.id);
  return res.json({
    customer: cust(customer),
    created: outcome.created,
    reused: outcome.reused,
    pinSet: outcome.pinSet,
    pinPreserved: outcome.pinPreserved
  });
});

function staffLoyaltyOperation(req, res, kind) {
  const { id, operation_id: key } = req.body || {};
  const item = kind === 'redeem' ? String(req.body?.item || '').slice(0, 40) : '';
  if (typeof id !== 'string' || !id || id.length > 128 ||
      (key !== undefined && (typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key)))) {
    return res.status(400).json({ error: 'Некорректный идентификатор операции или гостя' });
  }
  const actor = req.user.id;
  const notifications = [];
  const outcome = db.transaction(() => {
    if (key !== undefined) {
      const previous = db.prepare('SELECT * FROM staff_loyalty_operations WHERE operation_id=?').get(key);
      if (previous) {
        if (previous.actor_id !== actor || previous.cid !== id || previous.kind !== kind || previous.item !== item) {
          return { status: 409, body: { error: 'Ключ уже использован для другой операции', code: 'LOYALTY_OPERATION_CONFLICT' } };
        }
        const current = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
        if (!current) return { status: 404, body: { error: 'Гость не найден' } };
        return { status: 200, body: {
          customer: cust(current), ...(kind === 'stamp' ? { ten: !!previous.ten, msg: previous.msg } : {}),
          replayed: true
        } };
      }
    }
    const defer = action => notifications.push(action);
    const result = kind === 'stamp' ? grant(id, 'Кассир', defer) : redeem(id, 'Кассир', item, defer);
    if (!result) return kind === 'stamp'
      ? { status: 404, body: { error: 'Гость не найден' } }
      : { status: 400, body: { error: 'Нет доступных подарков' } };
    if (key !== undefined) {
      db.prepare(`INSERT INTO staff_loyalty_operations(operation_id,actor_id,cid,kind,item,ten,msg,created_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(key, actor, id, kind, item, result.ten ? 1 : 0, result.msg || '', nowISO());
    }
    return { status: 200, body: result };
  }).immediate();
  // External delivery is intentionally after commit and never repeated on replay.
  for (const action of notifications) action();
  return res.status(outcome.status).json(outcome.body);
}

staffRouter.post('/api/staff/stamp', staffGuard, (req, res) => {
  return staffLoyaltyOperation(req, res, 'stamp');
});

staffRouter.post('/api/staff/redeem', staffGuard, (req, res) => {
  return staffLoyaltyOperation(req, res, 'redeem');
});

staffRouter.post('/api/staff/scan', staffGuard, (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE qr=?').get(String(req.body.code || '').trim());
  c ? res.json({ customer: cust(c) }) : res.status(404).json({ error: 'QR не найден' });
});


staffRouter.get('/api/staff/log', staffGuard, (req, res) => {
  const scope = String(req.query.scope || '').toLowerCase();
  let rows = db.prepare('SELECT t,w,a FROM events ORDER BY id DESC LIMIT 200').all();
  if (scope === 'coffee') {
    const DELIV = /заказ|доставк|курьер|пицц|корзин|отмен|выполнен|адрес/i;
    const COFF  = /штамп|профиль|подарок|бесплатн|списан|списа|кофе|верифи|актив|10-й/i;
    rows = rows.filter(l => {
      const t = String(l.a || '') + ' ' + String(l.w || '');
      if (DELIV.test(t)) return false;
      return COFF.test(t);
    });
  }
  res.json({ log: rows.slice(0, 20) });
});