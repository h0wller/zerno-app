import { ph10 } from '../utils/phone.js';

/**
 * Return every customer row whose stored phone canonicalizes to phoneDigits.
 * New and migrated rows use the phone10 index; NULL values are legacy/external
 * writes and remain a bounded fallback cohort. Keep both cohorts together so
 * mixed indexed/legacy duplicates still trigger the cashier ambiguity guard.
 *
 * @param {import('better-sqlite3').Database} database
 * @param {string} phoneDigits
 * @returns {Record<string, unknown>[]}
 */
export function findCustomerPhoneMatches(database, phoneDigits) {
  const digits = String(phoneDigits || '');
  if (!/^\d{10}$/.test(digits)) return [];

  const indexed = database.prepare(
    'SELECT rowid AS __rowid, * FROM customers WHERE phone10=?'
  ).all(digits).filter(customer => ph10(customer.phone) === digits);

  const legacy = database.prepare(
    'SELECT rowid AS __rowid, * FROM customers WHERE phone10 IS NULL'
  ).all().filter(customer => ph10(customer.phone) === digits);

  return indexed.concat(legacy)
    .sort((left, right) => left.__rowid - right.__rowid)
    .map(({ __rowid, ...customer }) => customer);
}
