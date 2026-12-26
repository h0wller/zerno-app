// RESEARCH ONLY: standard client/provider integration in a disposable local process.
// No real credentials, claims, endpoints or Zerno database/session. The library's
// dev interaction UI is intentionally confined to an ephemeral loopback test port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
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

async function runFixture(t, { cancelConsent = false, phoneMode = 'verified' } = {}) {
  let callback;
  let jwksPath;
  let jwksRequests = 0;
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
    findAccount: async (_ctx, sub) => sub === SUBJECT ? {
      accountId: SUBJECT,
      claims: async () => phoneMode === 'absent' ? { sub: SUBJECT } : ({ sub: SUBJECT, phone_number: FICTIONAL_PHONE, phone_number_verified: phoneMode === 'verified' }),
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

  assert.equal(await beginTelegramOidc({ configuration: config, redirectUri: redirect },
    { brand: 'coffee', privacyConsent: false, sharePhoneConsent: true }), undefined);
  const attempt = await beginTelegramOidc({ configuration: config, redirectUri: redirect },
    { brand: 'coffee', privacyConsent: true, sharePhoneConsent: true });
  assert.equal(attempt.brand,'coffee');
  const url = new URL(attempt.authorizationUrl);
  assert.equal(url.searchParams.get('scope'),'openid phone');
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.ok(url.searchParams.get('state'));
  assert.ok(url.searchParams.get('nonce'));
  const executablePath = process.env.ZERNO_FIXTURE_CHROMIUM_PATH;
  const browser = await chromium.launch(executablePath ? { executablePath, args: ['--no-sandbox'] } : {});
  t.after(() => browser.close());
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.route('**/*', route => new URL(route.request().url()).origin === issuer.origin ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(url.href);
  // Standard provider development interaction, explicitly performed using
  // fictional account labels. Never enter real account credentials here.
  await page.getByPlaceholder('Enter any login').fill(SUBJECT);
  await page.getByPlaceholder('and password').fill('fixture-only-password');
  await page.getByRole('button', { name: 'Sign-in' }).click();
  await page.getByRole('button', { name: 'Continue' }).waitFor();
  if (cancelConsent) await page.getByRole('link', { name: '[ Cancel ]' }).click();
  else await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(url => url.origin === issuer.origin && url.pathname === '/fixture-callback');
  const current = new URL(page.url());
  const before = jwksRequests;
  const result = await attempt.complete(current);
  if (cancelConsent) {
    assert.equal(current.searchParams.has('code'), false);
    assert.deepEqual(result, { status: 'fallback' });
  } else {
    assert.ok(jwksRequests > before, 'Signature verification fetched the fixture provider JWKS');
  }
  assert.deepEqual(await attempt.complete(current), { status: 'restart-required' });
  return result;

}

test('actual integration helper verifies standard local ID-token; new guest is review only', { timeout: 45_000 }, async t => {
  assert.deepEqual(await runFixture(t), { status: 'ownership-review-required' });
});
test('actual helper returns fallback when consent does not yield phone claims', { timeout: 45_000 }, async t => {
  assert.deepEqual(await runFixture(t, { phoneMode: 'absent' }), { status: 'fallback' });
});
test('actual helper returns fallback when provider does not assert verified phone', { timeout: 45_000 }, async t => {
  assert.deepEqual(await runFixture(t, { phoneMode: 'unverified' }), { status: 'fallback' });
});
test('actual user cancellation returns fallback with no code', { timeout: 45_000 }, async t => {
  assert.deepEqual(await runFixture(t, { cancelConsent: true }), { status: 'fallback' });
});
