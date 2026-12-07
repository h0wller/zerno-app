import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });
const openapi = document.toJS();

function responseCodes(method, path) {
  const operation = openapi.paths?.[path]?.[method];
  assert.ok(operation, `OpenAPI operation ${method.toUpperCase()} ${path} must exist`);
  return Object.keys(operation.responses || {});
}

test('OpenAPI documents runtime error responses for auth, promo, push and staff operations', () => {
  const expected = [
    ['post', '/api/auth/register', ['400', '403', '409', '429']],
    ['post', '/api/auth/tg-link', ['400', '401', '409']],
    ['post', '/api/auth/login', ['400', '403', '404', '409', '429', '503']],
    ['post', '/api/auth/activate', ['200', '400', '401', '403', '409', '429']],
    ['post', '/api/promo/redeem', ['200', '400', '401', '403', '404', '409', '410']],
    ['post', '/api/push/send', ['200', '400', '401', '403']],
    ['get', '/api/staff/customers', ['200', '401', '403']],
    ['post', '/api/staff/customers', ['200', '400', '401', '403', '409']],
  ];

  for (const [method, path, requiredCodes] of expected) {
    const actual = responseCodes(method, path);
    for (const code of requiredCodes) {
      assert.ok(actual.includes(code), `${method.toUpperCase()} ${path} must document HTTP ${code}`);
    }
  }
});

test('OpenAPI documents remaining authentication and role-guard error responses', () => {
  const expected = [
    ['post', '/api/staff/activate-guest', ['401']],
    ['get', '/api/staff/pending', ['401']],
    ['get', '/api/admin/bonuses', ['401']],
    ['put', '/api/admin/bonuses', ['401']],
    ['post', '/api/auth/deactivate', ['401']],
    ['post', '/api/exit', ['401']],
    ['put', '/api/me/notify', ['401']],
    ['get', '/api/chat/list', ['401']],
    ['get', '/api/chat/dialog', ['401']],
    ['post', '/api/chat/reply', ['401']],
    ['post', '/api/chat/close', ['401']],
    ['post', '/api/chat/open', ['401']],
    ['put', '/api/admin/weekpromo', ['401', '403']],
    ['post', '/api/orders/{id}/status', ['401']],
    ['post', '/api/orders/{id}/delay', ['401']],
    ['post', '/api/orders/delay-all', ['401']],
    ['get', '/api/me/free-delivery', ['401']],
    ['get', '/api/promos', ['401', '403']],
    ['post', '/api/promos/{id}/toggle', ['401', '403']],
    ['delete', '/api/promos/{id}', ['401', '403']],
    ['post', '/api/push/test', ['401']],
    ['post', '/api/push/fcm', ['401']],
    ['post', '/api/staff/stamp', ['401', '403']],
    ['post', '/api/staff/redeem', ['401', '403']],
    ['get', '/api/staff/log', ['401', '403']],
    ['get', '/api/stats', ['401', '403']],
    ['get', '/api/stats/orders', ['401', '403']],
  ];

  for (const [method, path, requiredCodes] of expected) {
    const actual = responseCodes(method, path);
    for (const code of requiredCodes) {
      assert.ok(actual.includes(code), `${method.toUpperCase()} ${path} must document HTTP ${code}`);
    }
  }
});

test('OpenAPI documents missing bearer authentication responses for menu guard operations', () => {
  const expected = [
    ['get', '/api/menu/all'],
    ['post', '/api/menu'],
    ['put', '/api/menu/reorder'],
    ['put', '/api/menu/{id}'],
    ['delete', '/api/menu/{id}'],
  ];

  for (const [method, path] of expected) {
    const actual = responseCodes(method, path);
    assert.ok(actual.includes('401'), `${method.toUpperCase()} ${path} must document HTTP 401`);
  }
});

test('OpenAPI documents staff chat helper errors and the complete supported thread-key length', () => {
  const expected = [
    ['get', '/api/chat/dialog', ['400', '401', '403', '404']],
    ['post', '/api/chat/reply', ['400', '401', '403', '404']],
    ['post', '/api/chat/close', ['400', '401', '403', '404']],
    ['post', '/api/chat/open', ['400', '401', '403', '404']],
  ];

  for (const [method, path, requiredCodes] of expected) {
    const actual = responseCodes(method, path);
    for (const code of requiredCodes) {
      assert.ok(actual.includes(code), `${method.toUpperCase()} ${path} must document HTTP ${code}`);
    }

    const operation = openapi.paths[path][method];
    const keySchema = method === 'get'
      ? operation.parameters.find(parameter => parameter.in === 'query' && parameter.name === 'key')?.schema
      : operation.requestBody?.content?.['application/json']?.schema?.properties?.key;

    assert.equal(keySchema?.minLength, 1, `${method.toUpperCase()} ${path} key must not be empty`);
    assert.equal(keySchema?.maxLength, 80, `${method.toUpperCase()} ${path} key must allow the runtime's 80-character limit`);
  }
});


test('OpenAPI documents global JSON parser errors on every JSON request operation', () => {
  const jsonOperations = [];

  for (const [path, pathItem] of Object.entries(openapi.paths || {})) {
    if (!path.startsWith('/api/')) continue;
    for (const [method, operation] of Object.entries(pathItem || {})) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      if (!operation?.requestBody?.content?.['application/json']) continue;
      jsonOperations.push({ method, path, responses: operation.responses || {} });
    }
  }

  assert.ok(jsonOperations.length > 0, 'the API must expose JSON request operations');
  for (const operation of jsonOperations) {
    for (const status of ['400', '413']) {
      const response = operation.responses[status];
      assert.ok(
        response,
        `${operation.method.toUpperCase()} ${operation.path} must document global JSON parser HTTP ${status}`,
      );
      const schema = response.$ref === '#/components/responses/InvalidJson'
        ? openapi.components.responses.InvalidJson.content?.['application/json']?.schema
        : response.$ref === '#/components/responses/PayloadTooLarge'
          ? openapi.components.responses.PayloadTooLarge.content?.['application/json']?.schema
          : response.content?.['application/json']?.schema;
      const describesSharedError = schema?.$ref === '#/components/schemas/Error'
        || schema?.oneOf?.some(variant => variant.$ref === '#/components/schemas/Error');
      assert.equal(
        describesSharedError,
        true,
        `${operation.method.toUpperCase()} ${operation.path} HTTP ${status} must describe the shared JSON error envelope`,
      );
    }
  }

  assert.ok(openapi.components?.responses?.InvalidJson, 'OpenAPI must define the shared InvalidJson response');
  assert.ok(openapi.components?.responses?.PayloadTooLarge, 'OpenAPI must define the shared PayloadTooLarge response');
});

test('OpenAPI activate-guest code and lockout response match the runtime contract', () => {
  const operation = openapi.paths['/api/auth/activate-guest'].post;
  const code = operation.requestBody.content['application/json'].schema.properties.code;
  assert.equal(code.type, 'string');
  assert.equal(code.minLength, 8);
  assert.equal(code.maxLength, 8);
  assert.equal(code.pattern, '^[0-9]{8}$');
  assert.doesNotMatch(
    operation.responses['429'].description || '',
    /Retry-After/i,
    'activate-guest lockout does not set a Retry-After response header'
  );
});

test('OpenAPI documents the device-scoped push unsubscribe validation response', () => {
  const operation = openapi.paths['/api/push/unsubscribe'].post;
  const schema = operation.requestBody.content['application/json'].schema;
  assert.equal(schema.properties.endpoint.type, 'string');
  assert.equal(schema.properties.token.type, 'string');
  assert.ok(operation.responses['400'], 'unsubscribe must document HTTP 400 when both identifiers are empty');
  assert.ok(
    operation.responses['400'].description?.includes('endpoint')
      && operation.responses['400'].description?.includes('FCM token'),
    'unsubscribe HTTP 400 must explain that one device identifier is required'
  );
});
