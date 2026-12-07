import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const openApiSource = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(openApiSource, { uniqueKeys: true });
const openapi = document.toJS();

const sourceFiles = {
  'server/routes/promos.js': readFileSync(new URL('../../server/routes/promos.js', import.meta.url), 'utf8'),
  'server/routes/stats.js': readFileSync(new URL('../../server/routes/stats.js', import.meta.url), 'utf8'),
  'server/routes/staff.js': readFileSync(new URL('../../server/routes/staff.js', import.meta.url), 'utf8'),
  'server/routes/orders.js': readFileSync(new URL('../../server/routes/orders.js', import.meta.url), 'utf8'),
  'server/routes/chat.js': readFileSync(new URL('../../server/routes/chat.js', import.meta.url), 'utf8'),
};
const authSource = readFileSync(new URL('../../server/middleware/auth.js', import.meta.url), 'utf8');

const chatBrandScope = {
  cashier: ['coffee'],
  dispatch: ['delivery'],
  admin: ['coffee', 'delivery'],
};

const protectedOperations = [
  ['get', '/api/promos', 'adminGuard', 'server/routes/promos.js'],
  ['post', '/api/promos', 'adminGuard', 'server/routes/promos.js'],
  ['post', '/api/promos/{id}/toggle', 'adminGuard', 'server/routes/promos.js'],
  ['delete', '/api/promos/{id}', 'adminGuard', 'server/routes/promos.js'],
  ['get', '/api/stats', 'adminGuard', 'server/routes/stats.js'],
  ['get', '/api/stats/orders', 'adminGuard', 'server/routes/stats.js'],
  ['get', '/api/admin/weekpromo', 'adminGuard', 'server/routes/orders.js'],
  ['put', '/api/admin/weekpromo', 'adminGuard', 'server/routes/orders.js'],
  ['get', '/api/staff/customers', 'staffGuard', 'server/routes/staff.js'],
  ['post', '/api/staff/customers', 'staffGuard', 'server/routes/staff.js'],
  ['post', '/api/staff/stamp', 'staffGuard', 'server/routes/staff.js'],
  ['post', '/api/staff/redeem', 'staffGuard', 'server/routes/staff.js'],
  ['post', '/api/orders/{id}/status', 'dispatchGuard', 'server/routes/orders.js'],
  ['post', '/api/orders/{id}/delay', 'dispatchGuard', 'server/routes/orders.js'],
  ['post', '/api/orders/delay-all', 'dispatchGuard', 'server/routes/orders.js'],
  ['get', '/api/chat/list', 'chatGuard', 'server/routes/chat.js', true],
  ['get', '/api/chat/dialog', 'chatGuard', 'server/routes/chat.js', true],
  ['post', '/api/chat/reply', 'chatGuard', 'server/routes/chat.js', true],
  ['post', '/api/chat/close', 'chatGuard', 'server/routes/chat.js', true],
  ['post', '/api/chat/open', 'chatGuard', 'server/routes/chat.js', true],
];

function rolesForGuard(guard) {
  const line = authSource.split('\n').find(item => item.includes('export const ' + guard + ' ='));
  assert.ok(line, 'server middleware must define ' + guard);
  const match = line.match(/\[([^\]]+)\]/);
  assert.ok(match, guard + ' must expose a literal role list');
  return [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]).sort();
}

test('OpenAPI describes the actual role guards for protected operations', () => {
  for (const [method, path, guard, sourceFile, isChat] of protectedOperations) {
    const operation = openapi.paths?.[path]?.[method];
    assert.ok(operation, method.toUpperCase() + ' ' + path + ' must be documented');
    assert.ok(
      operation.security?.some(requirement => Object.hasOwn(requirement, 'BearerAuth')),
      method.toUpperCase() + ' ' + path + ' must retain BearerAuth',
    );

    const sourcePath = path.replace(/\{([^}]+)\}/g, ':$1');
    const registration = sourceFiles[sourceFile].split('\n')
      .find(line => line.includes('.' + method + "(\'" + sourcePath + "\'"));
    assert.ok(registration, 'runtime route must exist for ' + method.toUpperCase() + ' ' + path);
    assert.match(registration, new RegExp('\\b' + guard + '\\b'));

    const authorization = operation['x-authorization'];
    assert.ok(authorization, method.toUpperCase() + ' ' + path + ' must document its role guard');
    assert.equal(authorization.guard, guard);
    assert.deepEqual(
      [...(authorization.roles || [])].sort(),
      rolesForGuard(guard),
      method.toUpperCase() + ' ' + path + ' role list must match ' + guard,
    );

    if (isChat) {
      assert.deepEqual(authorization.brandScope, chatBrandScope);
    }
  }
});
