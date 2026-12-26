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

const ACCOUNT_ROLES = new Set(['guest','cashier','dispatch','admin']);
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
export function createOidcGuestLifecycle({ enabled = false, configuration, source, intent = 'register', name, onExistingLink } = {}) {
  const kind = source === QR_SOURCE ? QR_SOURCE : 'signup';
  return capability => {
    const identity = consumeVerifiedTelegramOidcIdentity(configuration, capability);
    const registrationName = readOidcGuestName(name);
    if (!identity || enabled !== true) return unavailable();
    try {
      return db.transaction(() => {
        const { issuer, clientId, subject, phone } = identity;
        const linked = db.prepare(
          'SELECT customer_id,role_at_link FROM telegram_oidc_identities WHERE issuer=? AND client_id=? AND subject=?'
        ).get(issuer, clientId, subject);
        const phoneIds = matchingPhoneIds(phone);
        const customer = phoneIds.length === 1 ? db.prepare('SELECT * FROM customers WHERE id=?').get(phoneIds[0]) : undefined;
        const eligible = customer && ACCOUNT_ROLES.has(customer.role) && Number(customer.verified) === 1 && fmtPhone(phone) === customer.phone;
        if (linked && eligible && linked.customer_id === customer.id && linked.role_at_link === customer.role) {
          addHist(customer.id, 'Вход через Telegram OIDC', 'Приложение');
          return { status: 'signed-in', token: issueToken(customer.id, customer.role), customer: cust(customer), needPin: !customer.pin };
        }
        if (linked && (!eligible || linked.customer_id !== customer.id)) return fallback();

        // The OIDC proof cannot authenticate a legacy profile by phone alone.
        // If this account has no conflicting subject, retain a server-only,
        // one-use continuation for an explicit link after its normal PIN/OTP.
        if (phoneIds.length) {
          if (phoneIds.length !== 1) return fallback();
          const response = { ...fallback(), loginPhone: phone };
          if (!eligible || typeof onExistingLink !== 'function') return response;
          const previous = db.prepare('SELECT issuer,client_id,subject FROM telegram_oidc_identities WHERE customer_id=?').get(customer.id);
          if (previous && (previous.issuer !== issuer || previous.client_id !== clientId || previous.subject !== subject)) return response;
          const expiresAt = Date.now() + 5 * 60_000;
          let used = false;
          const confirm = authenticatedId => {
            if (used || Date.now() >= expiresAt) return false;
            used = true;
            // Called only after the existing login route has checked a current
            // credential. Check the original account and proof again atomically.
            if (authenticatedId !== customer.id) return false;
            try {
              return db.transaction(() => {
                const current = db.prepare('SELECT * FROM customers WHERE id=?').get(customer.id);
                const matches = matchingPhoneIds(phone);
                if (!current || current.role !== customer.role || !ACCOUNT_ROLES.has(current.role) ||
                    current.phone !== customer.phone || Number(current.verified) !== 1 ||
                    current.oidc_auth_revision !== customer.oidc_auth_revision || current.pin !== customer.pin || current.tg !== customer.tg || matches.length !== 1 || matches[0] !== current.id) return false;
                const owner = db.prepare('SELECT customer_id FROM telegram_oidc_identities WHERE issuer=? AND client_id=? AND subject=?').get(issuer,clientId,subject);
                const existing = db.prepare('SELECT issuer,client_id,subject FROM telegram_oidc_identities WHERE customer_id=?').get(current.id);
                if ((owner && owner.customer_id !== current.id) || (existing && (existing.issuer !== issuer || existing.client_id !== clientId || existing.subject !== subject))) return false;
                if (existing) db.prepare('UPDATE telegram_oidc_identities SET role_at_link=? WHERE customer_id=?').run(current.role,current.id);
                else db.prepare('INSERT INTO telegram_oidc_identities(issuer,client_id,subject,customer_id,created_at,role_at_link) VALUES(?,?,?,?,?,?)').run(issuer,clientId,subject,current.id,nowISO(),current.role);
                addHist(current.id, 'Подключён вход через Telegram', 'Приложение');
                return true;
              }).immediate();
            } catch { return false; }
          };
          return onExistingLink(confirm) === true ? { ...response, canLink: true } : response;
        }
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
        const created = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
        if (!created || created.role !== 'guest' || Number(created.verified) !== 1 || created.tg) {
          throw new Error('New guest invariant violated');
        }
        // Standard local session, only after complete new guest transition.
        return { status: 'registered', token: issueToken(id, 'guest'), customer: cust(created), needPin: true };
      }).immediate();
    } catch {
      // Transaction rolls back all account, mapping, history, bonus and token
      // changes on failure. No provider data or exception details are returned.
      return unavailable();
    }
  };
}
