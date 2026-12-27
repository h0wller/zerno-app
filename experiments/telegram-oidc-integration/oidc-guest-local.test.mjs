// RESEARCH ONLY: standard client/provider integration in a disposable local process.
// No real credentials, claims, endpoints or production database/session. The library's
// dev interaction UI is intentionally confined to an ephemeral loopback test port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { chromium } from '@playwright/test';
import Provider from 'oidc-provider';
import { createRequire } from 'node:module';
// Same root-pinned module instance as the actual server helper; a second
// package copy creates incompatible Configuration instances.
const client = await import(createRequire(new URL('../../package.json', import.meta.url)).resolve('openid-client'));
import { beginTelegramOidc } from '../../server/domain/telegram-oidc.js';

const CLIENT_ID = 'zerno-local-rnd-only';
const SUBJECT = 'fixture-local-alice';
// Deliberately non-real +7 fixture digits; only syntax is evaluated for review.
const FICTIONAL_PHONE = '+70000000000';

async function setupFixture(t) {
  let callback;
  let jwksPath;
  let jwksRequests = 0;
  const accounts = new Map([[SUBJECT, FICTIONAL_PHONE], ['fixture-other', FICTIONAL_PHONE], ['fixture-legacy', '+70000000001'], ['fixture-failure', '+70000000002']]);
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (path === jwksPath) jwksRequests++;
    if (path === '/fixture-callback') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Fixture authorization returned. No Zerno login.');
    } else {
      callback(req, res);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const issuer = new URL('http://127.0.0.1:' + server.address().port);
  const redirect = new URL('/fixture-callback', issuer).href;
  const secret = randomUUID() + randomUUID(); // generated for this disposable fixture
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const provider = new Provider(issuer.href.slice(0, -1), {
    clients: [{
      client_id: CLIENT_ID, client_secret: secret, redirect_uris: [redirect],
      response_types: ['code'], grant_types: ['authorization_code'],
      token_endpoint_auth_method: 'client_secret_basic', id_token_signed_response_alg: 'RS256',
    }],
    jwks: { keys: [{ ...privateKey.export({ format: 'jwk' }), kid: randomUUID(), use: 'sig', alg: 'RS256' }] },
    cookies: { keys: [randomUUID() + randomUUID()] },
    features: { devInteractions: { enabled: true } },
    pkce: { required: () => true },
    claims: { openid: ['sub'], phone: ['phone_number', 'phone_number_verified'] },
    // Fixture mimics Telegram's documented ID-token claim placement; no UserInfo.
    conformIdTokenClaims: false,
    findAccount: async (_ctx, sub) => accounts.has(sub) ? {
      accountId: sub,
      claims: async () => ({ sub, phone_number: accounts.get(sub), phone_number_verified: true }),
    } : undefined,
  });
  callback = provider.callback();

  const config = await client.discovery(issuer, CLIENT_ID, secret, client.ClientSecretBasic(secret), {
    // Official library option restricted to this ephemeral 127.0.0.1 fixture.
    // The production architecture must use HTTPS and never use this option.
    execute: [client.allowInsecureRequests, client.enableNonRepudiationChecks],
  });
  const metadata = config.serverMetadata();
  for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) {
    assert.equal(new URL(endpoint).origin, issuer.origin);
  }
  assert.equal(metadata.issuer, issuer.href.slice(0, -1));
  jwksPath = new URL(metadata.jwks_uri).pathname;
  assert.ok(metadata.supportsPKCE('S256'));

  async function runAttempt(onVerifiedIdentity, subject = SUBJECT) {
    const attempt = await beginTelegramOidc({ configuration: config, redirectUri: redirect },
      { brand: 'coffee', privacyConsent: true, sharePhoneConsent: true }, onVerifiedIdentity);
    const executablePath = process.env.ZERNO_FIXTURE_CHROMIUM_PATH;
    const browser = await chromium.launch(executablePath ? { executablePath, args: ['--no-sandbox'] } : {});
    try {
      const context = await browser.newContext();
      await context.route('**/*', route => new URL(route.request().url()).origin === issuer.origin ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.goto(attempt.authorizationUrl);
      await page.getByPlaceholder('Enter any login').fill(subject);
      await page.getByPlaceholder('and password').fill('fixture-only-password');
      await page.getByRole('button', { name: 'Sign-in' }).click();
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.waitForURL(url => url.origin === issuer.origin && url.pathname === '/fixture-callback');
      const current = new URL(page.url());
      const result = await attempt.complete(current);
      assert.deepEqual(await attempt.complete(current), { status: 'restart-required' });
      return result;
    } finally { await browser.close(); }
  }
  return { configuration: config, accounts, runAttempt, hasFetchedJwks: () => jwksRequests > 0 };

}

test('feature-off internal guest lifecycle: exact verified OIDC proof, new QR account once, same subject only', { timeout: 90_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(),'zerno-oidc-guest-fixture-'));
  // All storage is disposable; no actual provider or notification credential.
  process.env.DB_PATH = path.join(directory,'fixture.db');
  process.env.TELEGRAM_BOT_TOKEN = '';
  process.env.TEST_TOKEN = '';
  process.env.PUBLIC_URL = '';
  const { db } = await import('../../server/db/connection.js');
  const { initSchema } = await import('../../server/db/schema.js');
  const { createCustomer } = await import('../../server/domain/customers.js');
  const { createOidcGuestLifecycle } = await import('../../server/domain/telegram-oidc-guests.js');
  initSchema();
  t.after(async()=>{ db.close(); await rm(directory,{recursive:true,force:true}); });
  const fixture = await setupFixture(t);
  const lifecycle = enabled => createOidcGuestLifecycle({ enabled, configuration: fixture.configuration, source: 'qr', name: 'Тестовый гость' });
  const snapshot = () => ['customers','telegram_oidc_identities','tokens','bonus_grants','promos','history','events'].map(table =>
    db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
  const empty = snapshot();
  assert.deepEqual(lifecycle(true)({}),{status:'unavailable'});
  assert.deepEqual(await fixture.runAttempt(lifecycle(false)),{status:'unavailable'});
  assert.deepEqual(snapshot(),empty);
  const first = await fixture.runAttempt(lifecycle(true));
  assert.equal(first.status,'registered');
  assert.equal(first.customer.verified,1);
  assert.equal(first.customer.role,'guest');
  assert.equal(first.customer.tg,0);
  assert.equal(first.customer.notify_tg,0);
  assert.equal(first.needPin,true);
  assert.ok(first.customer.qr);
  const id = first.customer.id;
  assert.equal(db.prepare('SELECT ref FROM tokens WHERE token=?').get(first.token)?.ref,id);
  assert.equal(db.prepare('SELECT kind FROM bonus_grants WHERE cid=?').get(id)?.kind,'qr');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM promos WHERE owner=? AND kind=?').get(id,'freeship').n,1);
  assert.equal(db.prepare('SELECT customer_id FROM telegram_oidc_identities WHERE subject=?').get(SUBJECT).customer_id,id);
  const bonusRows = db.prepare('SELECT * FROM bonus_grants WHERE cid=?').all(id);
  const benefits = db.prepare('SELECT stamps,free,cups FROM customers WHERE id=?').get(id);
  const repeat = await fixture.runAttempt(lifecycle(true));
  assert.equal(repeat.status,'signed-in');
  assert.equal(repeat.customer.id,id);
  assert.notEqual(repeat.token,first.token);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n,1);
  assert.deepEqual(db.prepare('SELECT * FROM bonus_grants WHERE cid=?').all(id),bonusRows);
  assert.deepEqual(db.prepare('SELECT stamps,free,cups FROM customers WHERE id=?').get(id),benefits);
  const beforeConflict = snapshot();
  assert.deepEqual(await fixture.runAttempt(lifecycle(true),'fixture-other'),{status:'existing-ownership-flow',loginPhone:FICTIONAL_PHONE});
  assert.deepEqual(snapshot(),beforeConflict);
  const legacy = createCustomer('Legacy fixture','+70000000001','');
  assert.ok(legacy.customer);
  const beforeLegacy = snapshot();
  assert.deepEqual(await fixture.runAttempt(lifecycle(true),'fixture-legacy'),{status:'existing-ownership-flow',loginPhone:'+70000000001'});
  assert.deepEqual(snapshot(),beforeLegacy);
  fixture.accounts.set(SUBJECT,'+70000000003');
  assert.deepEqual(await fixture.runAttempt(lifecycle(true)),{status:'existing-ownership-flow'});
  assert.deepEqual(snapshot(),beforeLegacy);
  fixture.accounts.set(SUBJECT,FICTIONAL_PHONE);
  // A verified guest may become staff through existing role workflow; OIDC
  // cannot reuse the prior guest binding to open staff access.
  db.prepare("UPDATE customers SET role='cashier' WHERE id=?").run(id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(id).n,0);
  const beforeStaff = snapshot();
  assert.deepEqual(await fixture.runAttempt(lifecycle(true)),{status:'existing-ownership-flow',loginPhone:FICTIONAL_PHONE});
  assert.deepEqual(snapshot(),beforeStaff);
  db.prepare("UPDATE customers SET role='guest' WHERE id=?").run(id);
  // Transaction failure injection only on this disposable DB: no new account,
  // identity, benefit or session remains when required welcome grant fails.
  db.exec("CREATE TRIGGER fixture_fail_bonus BEFORE INSERT ON bonus_grants BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  const beforeFailure = snapshot();
  assert.deepEqual(await fixture.runAttempt(lifecycle(true),'fixture-failure'),{status:'unavailable'});
  assert.deepEqual(snapshot(),beforeFailure);
  assert.ok(fixture.hasFetchedJwks());
  db.exec('DROP TRIGGER fixture_fail_bonus');
  // Schema FK removes the OIDC relationship when its owning guest is deleted.
  db.prepare('DELETE FROM customers WHERE id=?').run(id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(id).n,0);
});
