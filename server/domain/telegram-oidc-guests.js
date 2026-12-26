// Disabled-by-default internal new-guest lifecycle. The only accepted proof
// is the one-use capability issued after
// standard OIDC validation, bound to the exact trusted client configuration.
import { db } from '../db/connection.js';
import { createCustomer } from './customers.js';
import { grantWelcome } from './loyalty.js';
import { grantBonusDetailed, QR_SOURCE } from './bonuses.js';
import { addHist, cust, issueToken } from './helpers.js';
import { ph10, fmtPhone } from '../utils/phone.js';
import { nowISO } from '../utils/id-time.js';
import { consumeVerifiedTelegramOidcIdentity } from './telegram-oidc.js';

const fallback = () => ({ status: 'existing-ownership-flow' });
const unavailable = () => ({ status: 'unavailable' });
export function readOidcGuestName(value) {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name.length >= 2 && name.length <= 24 && !Array.from(name).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ? name : undefined;
}
function matchingPhoneIds(phone) {
  const digits = ph10(phone);
  return [
    ...db.prepare('SELECT id FROM customers WHERE phone10=?').all(digits),
    ...db.prepare('SELECT id,phone FROM customers WHERE phone10 IS NULL').all()
      .filter(row => ph10(row.phone) === digits),
  ].map(row => row.id);
}

/**
 * Internal composition, not a route. The configuration must be the same
 * trusted configuration used by the audited client. Never create it from
 * browser input. QR source is captured by the reviewed registration flow.
 */
export function createOidcGuestLifecycle({ enabled = false, configuration, source, intent = 'register', name } = {}) {
  const kind = source === QR_SOURCE ? QR_SOURCE : 'signup';
  return capability => {
    const identity = consumeVerifiedTelegramOidcIdentity(configuration, capability);
    const registrationName = readOidcGuestName(name);
    if (!identity || enabled !== true) return unavailable();
    try {
      return db.transaction(() => {
        const { issuer, clientId, subject, phone } = identity;
        const linked = db.prepare(
          'SELECT customer_id FROM telegram_oidc_identities WHERE issuer=? AND client_id=? AND subject=?'
        ).get(issuer, clientId, subject);
        const phoneIds = matchingPhoneIds(phone);
        if (linked) {
          const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(linked.customer_id);
          // No phone change, ambiguous identity, pending or staff session.
          if (!customer || customer.role !== 'guest' || Number(customer.verified) !== 1 ||
              fmtPhone(phone) !== customer.phone || phoneIds.length !== 1 || phoneIds[0] !== customer.id) return fallback();
          addHist(customer.id, 'Вход через Telegram OIDC', 'Приложение');
          return { status: 'signed-in', token: issueToken(customer.id), customer: cust(customer), needPin: !customer.pin };
        }

        // Phone matches are never an account-linking or recovery proof.
        if (phoneIds.length) return phoneIds.length === 1
          ? { ...fallback(), loginPhone: phone } // only the user's consented, verified provider number; no session or link
          : fallback();
        if (intent === 'login') return { status: 'registration-required' };
        if (intent !== 'register' || !registrationName) return unavailable();
        const result = createCustomer(registrationName, phone, '');
        if (result.err || !result.customer) return unavailable();
        const id = result.customer.id;
        db.prepare('UPDATE customers SET consent=?,src=?,notify_tg=0 WHERE id=?')
          .run(nowISO() + ' v1', kind === QR_SOURCE ? QR_SOURCE : '', id);
        // Existing first ownership and welcome invariants, not a second bonus implementation.
        if (!grantWelcome(id, 'Telegram OIDC')) throw new Error('Ownership transition incomplete');
        const bonus = grantBonusDetailed(id, kind, { notify: false });
        if (bonus.status !== 'granted' && bonus.status !== 'disabled') throw new Error('Initial benefit transition incomplete');
        db.prepare('INSERT INTO telegram_oidc_identities(issuer,client_id,subject,customer_id,created_at) VALUES(?,?,?,?,?)')
          .run(issuer, clientId, subject, id, nowISO());
        addHist(id, 'Регистрация через Telegram OIDC', 'Приложение');
        const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
        if (!customer || customer.role !== 'guest' || Number(customer.verified) !== 1 || customer.tg) {
          throw new Error('New guest invariant violated');
        }
        // Standard local session, only after complete new guest transition.
        return { status: 'registered', token: issueToken(id), customer: cust(customer), needPin: true };
      }).immediate();
    } catch {
      // Transaction rolls back all account, mapping, history, bonus and token
      // changes on failure. No provider data or exception details are returned.
      return unavailable();
    }
  };
}
