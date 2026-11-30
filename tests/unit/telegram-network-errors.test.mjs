import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.TEST_TOKEN = 'zerno-unit-token';

const { tgSend } = await import('../../server/services/telegram.js');

test('tgSend preserves safe nested network causes without logging the Bot API URL or token', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const logs = [];
  const cause = Object.assign(new Error('request failed for a URL containing zerno-unit-token'), {
    code: 'ECONNRESET',
    syscall: 'read',
    hostname: 'api.telegram.org',
  });
  globalThis.fetch = async () => { throw new TypeError('fetch failed', { cause }); };
  console.error = (...args) => logs.push(args);

  let result;
  try {
    result = await tgSend('chat-id-not-for-logging', 'test notification');
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }

  assert.deepEqual(result, {
    ok: false,
    reason: 'network_error',
    code: 'ECONNRESET',
    error: 'Telegram network request failed',
  });
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], '[tg] tgSend NETWORK ERR');
  const diagnostics = JSON.parse(logs[0][1]);
  assert.equal(diagnostics.name, 'TypeError');
  assert.deepEqual(diagnostics.codes, ['ECONNRESET']);
  assert.deepEqual(diagnostics.syscalls, ['read']);
  assert.deepEqual(diagnostics.hostnames, ['api.telegram.org']);
  assert.equal(JSON.stringify(logs).includes('zerno-unit-token'), false);
  assert.equal(JSON.stringify(logs).includes('chat-id-not-for-logging'), false);
});

test('tgSend classifies an AbortSignal timeout without exposing the exception message', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const logs = [];
  const timeoutError = Object.assign(new Error('timeout details must not be logged'), {
    name: 'TimeoutError',
  });
  globalThis.fetch = async () => { throw new TypeError('fetch failed', { cause: timeoutError }); };
  console.error = (...args) => logs.push(args);

  let result;
  try {
    result = await tgSend('chat-id-not-for-logging', 'test notification');
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }

  assert.equal(result.reason, 'network_error');
  assert.equal(result.code, 'ETIMEDOUT');
  assert.equal(result.error, 'Telegram network request failed');
  assert.equal(JSON.parse(logs[0][1]).timedOut, true);
  assert.equal(JSON.stringify(logs).includes('timeout details'), false);
});
