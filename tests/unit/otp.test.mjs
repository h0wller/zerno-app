import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { otpStore, isOtpLive, consumeOtp } from '../../server/utils/otp.js';

beforeEach(() => otpStore.clear());

test('OTP store refuses new entries without evicting live challenges', () => {
  const expires = Date.now() + 60_000;
  for (let i = 0; i < 1500; i++) otpStore.set('entry:' + i, { expires });
  for (let i = 0; i < 1200; i++) otpStore.set('regtg:' + i, { expires });
  for (let i = 0; i < 800; i++) otpStore.set('reg:' + i, { expires });
  for (let i = 0; i < 1500; i++) otpStore.set('tgactivate:' + i, { expires });

  assert.throws(() => otpStore.set('entry:newest', { expires }), RangeError);
  assert.equal(otpStore.trySetMany([['entry:0',{expires,code:'9999'}],['entry:newest',{expires}]]),false);
  assert.equal(otpStore.size, 5000);
  assert.equal(otpStore.get('entry:0').code,undefined);
  assert.equal(Map.prototype.has.call(otpStore, 'entry:newest'), false);
  assert.equal(otpStore.trySetMany([['entry:1',{expires,code:'1234'}]]),true);
  assert.equal(otpStore.get('entry:1').code,'1234');
  otpStore.set('entry:2',{expires:Date.now()-1});
  assert.equal(otpStore.trySetMany([['entry:newest',{expires}]]),true);
  assert.equal(otpStore.size,5000);
  assert.equal(otpStore.has('entry:0'),true);
});

test('OTP is live only before its expiry timestamp', () => {
  const entry = { code: '1234', expires: 5000 };
  assert.equal(isOtpLive(entry, 4999), true);
  assert.equal(isOtpLive(entry, 5000), false);
  assert.equal(isOtpLive(null, 1), false);
  assert.equal(isOtpLive({ code: '1234' }, 1), false);
});

test('consumeOtp does not consume an expired entry or a failed match', () => {
  otpStore.set('reg:+7-test', { code: '1234', expires: 5000 });
  assert.equal(consumeOtp('reg:+7-test', entry => entry.code === '9999', 4000), null);
  assert.equal(Map.prototype.has.call(otpStore, 'reg:+7-test'), true);
  assert.equal(consumeOtp('reg:+7-test', entry => entry.code === '1234', 5000), null);
  assert.equal(Map.prototype.has.call(otpStore, 'reg:+7-test'), true);
});

test('consumeOtp returns and deletes a valid matching OTP exactly once', () => {
  otpStore.set('login:+7-test', { code: '4321', expires: 5000 });
  assert.deepEqual(consumeOtp('login:+7-test', entry => entry.code === '4321', 4999), {
    code: '4321', expires: 5000
  });
  assert.equal(Map.prototype.has.call(otpStore, 'login:+7-test'), false);
  assert.equal(consumeOtp('login:+7-test', entry => entry.code === '4321', 4999), null);
});

test('consumeOtp supports confirmed Telegram contact sessions', () => {
  otpStore.set('reg:+7-test', { confirmed: true, tgChat: '123', expires: 5000 });
  const result = consumeOtp('reg:+7-test', entry => entry.confirmed && entry.tgChat === '123', 4999);
  assert.equal(result.confirmed, true);
  assert.equal(Map.prototype.has.call(otpStore, 'reg:+7-test'), false);
});

 test('OTP rejects oversized entries atomically without replacing live state', () => {
  const expires=Date.now()+60000;
  otpStore.set('keep',{expires,code:'1234'});
  assert.equal(otpStore.trySetMany([['keep',{expires,code:'9999'}],['large',{expires,returnUrl:'x'.repeat(8192)}]]),false);
  assert.equal(otpStore.get('keep').code,'1234');
  assert.equal(otpStore.has('large'),false);
});

test('registration cannot consume activation or login capacity', () => {
  const expires=Date.now()+60000;
  for(let i=0;i<1200;i++) otpStore.set('regtg:'+i,{expires});
  assert.equal(otpStore.trySetMany([['regtg:full',{expires}]]),false);
  assert.equal(otpStore.trySetMany([['tgactivate:legitimate',{expires}],['login:legitimate',{expires}]]),true);
  assert.equal(otpStore.has('regtg:0'),true);
});

test('unverified launch metadata cannot exhaust the Telegram proof or poll reserve',()=>{
  const expires=Date.now()+60000;
  for(let i=0;i<8;i++) assert.equal(otpStore.tryRegistrationLaunch('regtg:network-a-'+i,{expires},'network-a'),true);
  assert.equal(otpStore.tryRegistrationLaunch('regtg:network-a-extra',{expires},'network-a'),false);
  assert.equal(otpStore.tryRegistrationLaunch('regtg:network-b',{expires},'network-b'),true);
  for(let i=0;i<1191;i++) otpStore.set('regtg:other-'+i,{expires});
  assert.equal(otpStore.tryRegistrationLaunch('regtg:full',{expires},'network-c'),false);
  assert.equal(otpStore.trySetMany([['regchat:123',{expires}]]),true);
  otpStore.delete('regchat:123');
  assert.equal(otpStore.trySetMany([['regpoll:secret',{expires}]]),true);
  assert.equal(otpStore.has('regtg:network-a-0'),true);
});
