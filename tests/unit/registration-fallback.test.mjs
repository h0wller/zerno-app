import {test} from 'node:test';
import assert from 'node:assert/strict';
import {issueRegistrationFallback,readRegistrationFallback} from '../../server/utils/registration-fallback.js';
import {fmtPhone} from '../../server/utils/phone.js';

test('registration fallback fits Telegram start and preserves proof binding without exposing a poll secret',()=>{
  const now=Date.now();
  const issued=issueRegistrationFallback({phone:'+79001234567',src:'qr',returnUrl:'https://app.example/?brand=delivery&tab=orders',expectedTelegramId:'9000000000001'},now);
  assert.ok(issued);
  assert.ok(('r2_'+issued.token).length<=64);
  assert.match(issued.pollToken,/^[a-f0-9]{64}$/);
  assert.deepEqual(readRegistrationFallback(issued.token,'https://app.example',now),{
    phone:fmtPhone('+79001234567'),src:'qr',expectedTelegramId:'9000000000001',
    returnUrl:'https://app.example/?src=tg&brand=delivery&tab=profile',pollToken:issued.pollToken,expires:issued.expires
  });
  assert.equal(readRegistrationFallback(issued.token,'https://app.example',issued.expires),null);
  const changed=(issued.token[0]==='A'?'B':'A')+issued.token.slice(1);
  assert.equal(readRegistrationFallback(changed,'https://app.example',now),null);
  assert.notEqual(issueRegistrationFallback({phone:'+79001234567'},now).pollToken,issued.pollToken);
});
