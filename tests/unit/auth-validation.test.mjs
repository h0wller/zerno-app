import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SetupPinSchema, LoginSchema, ActivateCodeSchema } from '../../server/middleware/validate.js';

test('PIN setup accepts exactly four decimal digits', () => {
  assert.equal(SetupPinSchema.safeParse({ phone: '+7 900 000-00-01', pin: '1234' }).success, true);
  for (const pin of ['123', '12345', '12a4', '１２３４', '', ' 1234 ']) {
    assert.equal(SetupPinSchema.safeParse({ phone: '+7 900 000-00-01', pin }).success, false, pin);
  }
});

test('login rejects malformed PINs before reaching the route', () => {
  assert.equal(LoginSchema.safeParse({ phone: '+7 900 000-00-01', pin: '1234' }).success, true);
  assert.equal(LoginSchema.safeParse({ phone: '+7 900 000-00-01', pin: '12x4' }).success, false);
});


test('staff activation codes accept only 16–64 ASCII letters, digits, underscores or hyphens after trim', () => {
  for (const length of [16, 64]) {
    const code = 'A'.repeat(length);
    assert.equal(ActivateCodeSchema.safeParse({ code }).success, true, String(length));
  }

  for (const length of [15, 65]) {
    const code = 'A'.repeat(length);
    assert.equal(ActivateCodeSchema.safeParse({ code }).success, false, String(length));
  }

  for (const code of ['A'.repeat(15) + '!', 'А'.repeat(16), 'A'.repeat(16) + ' ']) {
    assert.equal(ActivateCodeSchema.safeParse({ code }).success, false, code);
  }

  assert.equal(ActivateCodeSchema.safeParse({ code: ' ' + 'A'.repeat(16) + ' ' }).success, true);
});
