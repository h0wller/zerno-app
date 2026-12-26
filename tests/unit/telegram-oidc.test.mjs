import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  telegramOidcStatus, readTelegramOidcSettings, classifyVerifiedTelegramClaims, oidcProtocolDiagnostic,
  TELEGRAM_OIDC_ISSUER,
} from '../../server/domain/telegram-oidc.js';

const settings = {
  TG_OIDC_ENABLED: '1', TG_OIDC_CLIENT_ID: '123', TG_OIDC_CLIENT_SECRET: 'fictional-test-value',
  WEBAPP_URL: 'https://zerno.invalid', TG_OIDC_REDIRECT_URI: 'https://zerno.invalid/api/auth/telegram-oidc/callback',
};
test('status remains unavailable without inspecting or exposing credentials', () => {
  assert.deepEqual(telegramOidcStatus(), { available: false, fallback: 'telegram-contact-or-otp' });
});
test('settings default off; explicit flag and canonical HTTPS callback required', () => {
  assert.equal(readTelegramOidcSettings({}), undefined);
  assert.equal(readTelegramOidcSettings({ ...settings, TG_OIDC_ENABLED: '0' }), undefined);
  assert.equal(readTelegramOidcSettings({ ...settings, TG_OIDC_CLIENT_SECRET: '' }), undefined);
  assert.equal(readTelegramOidcSettings({ ...settings, WEBAPP_URL: 'http://zerno.invalid' }), undefined);
  assert.equal(readTelegramOidcSettings({ ...settings, TG_OIDC_REDIRECT_URI: 'https://other.invalid/api/auth/telegram-oidc/callback' }), undefined);
  assert.equal(readTelegramOidcSettings(settings).redirectUri, settings.TG_OIDC_REDIRECT_URI);
});
test('validated subject and verified complete +7 phone are review-only, never account access', () => {
  const valid = { iss: TELEGRAM_OIDC_ISSUER, sub: 'synthetic-opaque', phone_number: '70000000000', phone_number_verified: true };
  for (const phone_number of ['70000000000', '+70000000000']) {
    assert.deepEqual(classifyVerifiedTelegramClaims({ ...valid, phone_number }, TELEGRAM_OIDC_ISSUER),
      { status: 'ownership-review-required' });
  }
  for (const patch of [
    { iss: 'https://other.invalid' }, { sub: undefined }, { phone_number_verified: false },
    { phone_number_verified: undefined }, { phone_number_verified: 'true' },
    { phone_number: undefined }, { phone_number: '+12025550123' },
    { phone_number: '700000000000' }, { phone_number: '80000000000' }, { phone_number: 70000000000 },
  ]) assert.deepEqual(classifyVerifiedTelegramClaims({ ...valid, ...patch }, TELEGRAM_OIDC_ISSUER), { status: 'fallback' });
});


test('phone diagnostics differentiate only fixed reasons without relaxing the acceptance predicate', () => {
  const valid = { iss: TELEGRAM_OIDC_ISSUER, sub: 'synthetic-opaque', phone_number: '70000000000', phone_number_verified: true };
  for (const [patch, reason] of [
    [{phone_number_verified:undefined}, 'verified-phone-flag-absent'],
    [{phone_number_verified:false}, 'verified-phone-flag-false'],
    [{phone_number_verified:'true'}, 'verified-phone-flag-invalid'],
    [{phone_number_verified:null}, 'verified-phone-flag-invalid'],
    [{phone_number:undefined}, 'phone-number-absent'],
    [{phone_number:null}, 'phone-number-absent'],
    [{phone_number:70000000000}, 'phone-number-invalid-type'],
    [{phone_number:'+12025550123'}, 'phone-number-unsupported-format'],
    [{sub:undefined}, 'identity-unavailable'],
  ]) {
    const events=[];
    assert.deepEqual(classifyVerifiedTelegramClaims({...valid,...patch}, TELEGRAM_OIDC_ISSUER, event=>events.push(event)), {status:'fallback'});
    assert.deepEqual(events,[reason]);
  }
  const events=[];
  assert.deepEqual(classifyVerifiedTelegramClaims(valid, TELEGRAM_OIDC_ISSUER, event=>events.push(event)), {status:'ownership-review-required'});
  assert.deepEqual(events, []);
  assert.deepEqual(classifyVerifiedTelegramClaims({...valid,phone_number_verified:false}, TELEGRAM_OIDC_ISSUER,()=>{throw new Error('test report failure');}), {status:'fallback'});
});

test('pinned protocol error diagnostics are allowlisted; no raw messages or cause payloads returned', () => {
  const privateFixture = {code:'test-raw-code',message:'test-raw-message',cause:{code:'test-raw-cause',claim:'test-raw-claim'}};
  const cases = [
    ['OAUTH_AUTHORIZATION_RESPONSE_ERROR','provider-authorization-error'],
    ['OAUTH_RESPONSE_BODY_ERROR','token-response-error'],
    ['OAUTH_INVALID_RESPONSE','protocol-invalid-response'],
    ['OAUTH_JWT_TIMESTAMP_CHECK_FAILED','jwt-time-check-failed'],
    ['OAUTH_KEY_SELECTION_FAILED','signature-key-selection-failed'],
    ['OAUTH_RESPONSE_IS_NOT_JSON','provider-response-rejected'],
    ['OAUTH_TIMEOUT','transport-timeout-or-abort'],
  ];
  for(const [code,expected] of cases) assert.equal(oidcProtocolDiagnostic({...privateFixture,code}),expected);
  assert.equal(oidcProtocolDiagnostic({code:'OAUTH_JWT_CLAIM_COMPARISON_FAILED',cause:{cause:{claim:'nonce',claims:privateFixture}}}),'nonce-check-failed');
  assert.equal(oidcProtocolDiagnostic({code:'OAUTH_JWT_CLAIM_COMPARISON_FAILED',cause:{cause:{claim:'aud',claims:privateFixture}}}),'jwt-claim-check-failed');
  assert.equal(oidcProtocolDiagnostic({cause:{code:'ECONNREFUSED'}}),'transport-network-failed');
  assert.equal(oidcProtocolDiagnostic(privateFixture),'protocol-proof-rejected');
  assert.equal(oidcProtocolDiagnostic(undefined),'protocol-proof-rejected');
});

test('ordinary missing browser continuation retains original fallback redirect and no data changes', async t => {
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');const path=await import('node:path');
  const directory=await mkdtemp(path.join(tmpdir(),'zerno-oidc-diagnostic-'));
  const previous=process.env.DB_PATH; process.env.DB_PATH=path.join(directory,'fixture.db');
  const {db}=await import('../../server/db/connection.js');
  const {initSchema}=await import('../../server/db/schema.js');
  const {createTelegramOidcRouter}=await import('../../server/routes/telegram-oidc.js');
  const {default:express}=await import('express');initSchema();
  t.after(async()=>{db.close();if(previous===undefined)delete process.env.DB_PATH;else process.env.DB_PATH=previous;await rm(directory,{recursive:true,force:true});});
  const counts=()=>['customers','tokens','telegram_oidc_identities','bonus_grants'].map(table=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n);
  const before=counts(),events=[],canonical='https://zerno.invalid';let discoverCalls=0;
  const app=express();app.use(express.json());app.use(createTelegramOidcRouter({
    getSettings:()=>({redirectUri:canonical+'/api/auth/telegram-oidc/callback'}),
    discover:()=>{discoverCalls++;throw new Error('fixture must never discover');},
    diagnostic:event=>events.push(event),
  }));
  const listener=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>listener.close(resolve)));
  const base='http://127.0.0.1:'+listener.address().port;
  const response=await fetch(base+'/api/auth/telegram-oidc/callback',{redirect:'manual'});
  assert.equal(response.status,303);assert.equal(response.headers.get('location'),canonical+'/?brand=coffee&oidc=fallback');
  assert.deepEqual(counts(),before);
  const noReady=await fetch(base+'/api/auth/telegram-oidc/complete',{method:'POST',headers:{Origin:canonical,'Content-Type':'application/json'},body:'{}'});
  assert.equal(noReady.status,409);assert.deepEqual(counts(),before);assert.equal(discoverCalls,0);
  assert.deepEqual(events,['callback-no-browser-binding','complete-no-ready-continuation']);
});
