import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { findCustomerPhoneMatches } from '../../server/domain/customer-phone-lookup.js';

function createDatabase() {
  const database = new Database(':memory:');
  database.exec(`
    CREATE TABLE customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      phone10 TEXT,
      pin TEXT NOT NULL DEFAULT '',
      verified INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_customers_phone10 ON customers(phone10);
  `);
  return database;
}

test('phone lookup returns indexed and legacy canonical matches together in row order', () => {
  const database = createDatabase();
  try {
    const insert = database.prepare(
      'INSERT INTO customers (id,name,phone,phone10,pin,verified) VALUES (?,?,?,?,?,?)',
    );
    insert.run('indexed-first', 'Indexed first', '+7 900 123-45-67', '9001234567', 'hash-first', 1);
    insert.run('legacy-second', 'Legacy second', '8 (900) 123-45-67', null, '', 0);
    insert.run('unrelated', 'Unrelated', '+7 900 765-43-21', '9007654321', '', 1);
    insert.run('indexed-third', 'Indexed third', '7 9001234567', '9001234567', 'hash-third', 1);

    const matches = findCustomerPhoneMatches(database, '9001234567');

    assert.deepEqual(matches.map(customer => customer.id), [
      'indexed-first',
      'legacy-second',
      'indexed-third',
    ]);
    assert.equal(matches[0].pin, 'hash-first');
    assert.equal(matches[1].verified, 0);
    assert.equal(matches[2].pin, 'hash-third');
    assert.ok(matches.every(customer => !Object.hasOwn(customer, '__rowid')));
  } finally {
    database.close();
  }
});

test('phone lookup does not discard legacy matches when an indexed match also exists', () => {
  const database = createDatabase();
  try {
    database.prepare(
      'INSERT INTO customers (id,name,phone,phone10) VALUES (?,?,?,?)',
    ).run('indexed', 'Indexed', '+7 900 123-45-67', '9001234567');
    database.prepare(
      'INSERT INTO customers (id,name,phone,phone10) VALUES (?,?,?,?)',
    ).run('legacy', 'Legacy', '8 900 123-45-67', null);

    assert.equal(findCustomerPhoneMatches(database, '9001234567').length, 2);
  } finally {
    database.close();
  }
});

test('phone lookup returns no matches for a different canonical phone', () => {
  const database = createDatabase();
  try {
    database.prepare(
      'INSERT INTO customers (id,name,phone,phone10) VALUES (?,?,?,?)',
    ).run('other', 'Other', '+7 900 765-43-21', '9007654321');

    assert.deepEqual(findCustomerPhoneMatches(database, '9001234567'), []);
  } finally {
    database.close();
  }
});
