import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiErrorHandler } from '../../server/middleware/api-error-handler.js';

function createResponse({ headersSent = false } = {}) {
  const state = { status: null, body: null };
  const res = {
    headersSent,
    status(code) {
      state.status = code;
      return this;
    },
    json(body) {
      state.body = body;
      return this;
    }
  };
  return { res, state };
}

test('unhandled API errors return a stable generic JSON 500 without exposing internals', () => {
  const { res, state } = createResponse();
  const error = new Error('secret database path and token');
  let nextError;
  const originalError = console.error;
  console.error = () => {};
  try {
    apiErrorHandler(error, { path: '/api/orders', method: 'GET' }, res, value => { nextError = value; });
  } finally {
    console.error = originalError;
  }

  assert.equal(state.status, 500);
  assert.deepEqual(state.body, { error: 'Внутренняя ошибка сервера' });
  assert.doesNotMatch(JSON.stringify(state.body), /secret|database|token|stack/i);
  assert.equal(nextError, undefined);
});

test('body-parser errors keep their stable 400 and 413 JSON contracts', () => {
  const malformed = createResponse();
  apiErrorHandler(
    { type: 'entity.parse.failed' },
    { path: '/api/orders' },
    malformed.res,
    () => assert.fail('parser errors must be handled here')
  );
  assert.equal(malformed.state.status, 400);
  assert.deepEqual(malformed.state.body, {
    error: 'Некорректный JSON',
    code: 'INVALID_JSON'
  });

  const tooLarge = createResponse();
  apiErrorHandler(
    { type: 'entity.too.large' },
    { path: '/api/orders' },
    tooLarge.res,
    () => assert.fail('oversized JSON errors must be handled here')
  );
  assert.equal(tooLarge.state.status, 413);
  assert.deepEqual(tooLarge.state.body, {
    error: 'Тело запроса слишком большое',
    code: 'PAYLOAD_TOO_LARGE'
  });
});

test('non-API errors and errors after headers are sent are delegated to Express', () => {
  const error = new Error('unhandled');
  const nonApi = createResponse();
  let nonApiNext;
  apiErrorHandler(error, { path: '/menu' }, nonApi.res, value => { nonApiNext = value; });
  assert.equal(nonApiNext, error);
  assert.equal(nonApi.state.status, null);

  const sent = createResponse({ headersSent: true });
  let sentNext;
  apiErrorHandler(error, { path: '/api/orders' }, sent.res, value => { sentNext = value; });
  assert.equal(sentNext, error);
  assert.equal(sent.state.status, null);
});


test('unsupported request content encoding returns a stable 415 without exposing parser details', () => {
  const unsupported = createResponse();
  apiErrorHandler(
    { type: 'encoding.unsupported', encoding: 'x', message: 'unsupported content encoding "x"' },
    { path: '/api/orders' },
    unsupported.res,
    () => assert.fail('unsupported content encoding must be handled here')
  );
  assert.equal(unsupported.state.status, 415);
  assert.deepEqual(unsupported.state.body, {
    error: 'Неподдерживаемое кодирование тела запроса',
    code: 'UNSUPPORTED_CONTENT_ENCODING'
  });
  assert.equal(unsupported.state.body.error.includes('unsupported content encoding'), false);
});
