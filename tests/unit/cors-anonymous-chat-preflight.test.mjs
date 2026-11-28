import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corsMiddleware } from '../../server/middleware/cors.js';

function createResponse() {
  const headers = new Map();
  return {
    headers,
    statusCode: null,
    setHeader(name, value) {
      headers.set(name.toLowerCase(), String(value));
    },
    sendStatus(status) {
      this.statusCode = status;
      return this;
    },
  };
}

test('CORS preflight allows the anonymous chat capability header', () => {
  const req = {
    method: 'OPTIONS',
    headers: {
      origin: 'http://localhost:5500',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type, x-chat-access-token',
    },
  };
  const res = createResponse();
  let nextCalled = false;

  corsMiddleware(req, res, () => { nextCalled = true; });

  assert.equal(res.statusCode, 204);
  assert.equal(nextCalled, false);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');

  const allowedHeaders = (res.headers.get('access-control-allow-headers') || '')
    .split(',')
    .map(header => header.trim().toLowerCase());
  assert.ok(
    allowedHeaders.includes('x-chat-access-token'),
    'preflight must allow X-Chat-Access-Token for anonymous chat requests',
  );
  assert.ok(allowedHeaders.includes('content-type'));
});
