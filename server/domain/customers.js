import crypto from 'crypto';
import { db } from '../db/connection.js';
import { addHist, cust } from './helpers.js';
import { uid, nowISO } from '../utils/id-time.js';
import { fmtPhone, ph10 } from '../utils/phone.js';
import { hashPin } from '../utils/security.js';

export function createCustomer(name, phone, pin, createdBy = 'Приложение') {
  const p = fmtPhone(phone);
  const phoneDigits = ph10(p);
  if (String(name).trim().length < 2) return { err: 'Введите имя', code: 400 };
  if (phoneDigits.length !== 10) return { err: 'Введите номер полностью', code: 400 };
  if (pin !== undefined && pin !== '' && !/^\d{4}$/.test(String(pin))) {
    return { err: 'PIN — ровно 4 цифры', code: 400 };
  }

  return db.transaction(() => {
    // New and migrated rows use the indexed canonical digits. Rows written by
    // external/legacy SQLite clients may still have NULL phone10; keep the
    // canonical fallback so those records continue to block duplicate accounts.
    const indexedDuplicate = db.prepare(
      'SELECT 1 FROM customers WHERE phone10=? LIMIT 1'
    ).get(phoneDigits);
    const legacyDuplicate = !indexedDuplicate && db.prepare(
      'SELECT phone FROM customers WHERE phone10 IS NULL'
    ).all().some(row => ph10(row.phone) === phoneDigits);
    if (indexedDuplicate || legacyDuplicate) return { err: 'exists', code: 409 };

    const id = uid('u');
    const qr = 'Z-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    db.prepare('INSERT INTO customers (id,name,phone,phone10,stamps,free,cups,qr,created_at,role,pin) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, name.trim(), p, phoneDigits, 0, 0, 0, qr, nowISO(), 'guest', pin ? hashPin(pin) : '');
    if (createdBy) addHist(id, 'Профиль создан', createdBy);
    return { customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(id)) };
  }).immediate();
}

/** First verified ownership must not inherit credentials created before proof. */
export function verifyPendingGuestOwnership(database, customerId) {
  return database.transaction(() => {
    const changed = database.prepare("UPDATE customers SET verified=1,actcode=NULL,pin='' WHERE id=? AND verified=0 AND role='guest'").run(customerId).changes;
    if (changed) {
      database.prepare("DELETE FROM tokens WHERE ref=? AND kind='user'").run(customerId);
      database.prepare('DELETE FROM subs WHERE cid=?').run(customerId);
      database.prepare('DELETE FROM fcm WHERE cid=?').run(customerId);
    }
    return changed;
  }).immediate();
}
