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


test('tgSend drops diagnostic values outside the explicit allowlists', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const logs = [];
  const cause = Object.assign(new Error('private diagnostic text'), {
    code: 'PRIVATE_TOKEN_123',
    syscall: 'SensitiveField42',
    hostname: 'api.telegram.org',
  });
  const fetchError = new TypeError('fetch failed', { cause });
  Object.defineProperty(fetchError, 'name', { value: 'InternalSecretValue' });
  globalThis.fetch = async () => { throw fetchError; };
  console.error = (...args) => logs.push(args);

  let result;
  try {
    result = await tgSend('chat-id-not-for-logging', 'test notification');
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }

  assert.equal(result.reason, 'network_error');
  assert.equal(result.code, 'FETCH_FAILED');
  const serialized = JSON.stringify(logs);
  const diagnostics = JSON.parse(logs[0][1]);
  assert.equal(diagnostics.name, 'Error');
  assert.deepEqual(diagnostics.codes, []);
  assert.deepEqual(diagnostics.syscalls, []);
  assert.deepEqual(diagnostics.hostnames, ['api.telegram.org']);
  assert.equal(serialized.includes('PRIVATE_TOKEN_123'), false);
  assert.equal(serialized.includes('SensitiveField42'), false);
  assert.equal(serialized.includes('InternalSecretValue'), false);
  assert.equal(serialized.includes('private diagnostic text'), false);
});

test('tgSend remains safe when error properties are throwing getters on a Proxy', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const logs = [];
  const hostileCause = new Proxy({}, {
    get(_target, property) {
      if (['name', 'code', 'syscall', 'hostname', 'cause', 'errors'].includes(String(property))) {
        throw new Error('PRIVATE_THROWING_GETTER_VALUE');
      }
      return undefined;
    },
  });
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed', { cause: hostileCause });
  };
  console.error = (...args) => logs.push(args);

  let result;
  try {
    result = await tgSend('chat-id-not-for-logging', 'test notification');
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }

  assert.equal(result.reason, 'network_error');
  assert.equal(result.code, 'FETCH_FAILED');
  assert.equal(result.error, 'Telegram network request failed');
  assert.equal(JSON.stringify(logs).includes('PRIVATE_THROWING_GETTER_VALUE'), false);
});


test('tgSend enforces a total traversal budget across nested AggregateErrors', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const logs = [];
  let inspectedProperties = 0;

  function createAggregate(depth) {
    const children = depth < 4
      ? Array.from({ length: 4 }, () => createAggregate(depth + 1))
      : [];
    const aggregate = new AggregateError(children, 'private aggregate diagnostic');
    Object.defineProperties(aggregate, {
      code: { value: 'ECONNRESET' },
      syscall: { value: 'connect' },
    });
    return new Proxy(aggregate, {
      get(target, property, receiver) {
        if (['name', 'code', 'syscall', 'hostname', 'cause', 'errors'].includes(String(property))) {
          inspectedProperties += 1;
        }
        return Reflect.get(target, property, receiver);
      },
    });
  }

  globalThis.fetch = async () => {
    throw new TypeError('fetch failed', { cause: createAggregate(0) });
  };
  console.error = (...args) => logs.push(args);

  let result;
  try {
    result = await tgSend('chat-id-not-for-logging', 'test notification');
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }

  assert.equal(result.reason, 'network_error');
  assert.equal(result.code, 'ECONNRESET');
  assert.ok(inspectedProperties <= 90, 'diagnostic traversal must inspect no more than 15 nodes × 6 properties');
  const diagnostics = JSON.parse(logs[0][1]);
  assert.deepEqual(diagnostics.codes, ['ECONNRESET']);
  assert.deepEqual(diagnostics.syscalls, ['connect']);
  assert.equal(JSON.stringify(logs).includes('private aggregate diagnostic'), false);
});

test('tgSend does not log or return untrusted Telegram Bot API descriptions', async () => {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const logs = [];
  const secretDescription = 'PRIVATE_PROVIDER_DESCRIPTION_456';
  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    json: async () => ({ ok: false, description: secretDescription }),
  });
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
    reason: 'telegram_api_error',
    code: 403,
    retryAfter: 0,
    error: 'Telegram Bot API request failed',
  });
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0], ['[tg] tgSend API ERR', 'TELEGRAM_HTTP_403']);
  assert.equal(JSON.stringify(logs).includes(secretDescription), false);
  assert.equal(JSON.stringify(result).includes(secretDescription), false);
});
