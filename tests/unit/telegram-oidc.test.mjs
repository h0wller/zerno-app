import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  telegramOidcStatus, readTelegramOidcSettings, classifyVerifiedTelegramClaims,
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
