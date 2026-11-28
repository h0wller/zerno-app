import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { apiErrorHandler } from '../../server/middleware/api-error-handler.js';

test('Express async API exceptions return generic JSON without exposing the thrown error', async () => {
  const app = express();
  app.get('/api/__test/unhandled-error', async () => {
    throw new Error('secret integration error details');
  });
  app.use(apiErrorHandler);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const originalError = console.error;
  console.error = () => {};

  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/__test/unhandled-error');
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.ok((response.headers.get('content-type') || '').includes('application/json'));
    assert.deepEqual(body, { error: 'Внутренняя ошибка сервера' });
    assert.doesNotMatch(JSON.stringify(body), /secret|integration error|stack/i);
  } finally {
    console.error = originalError;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
