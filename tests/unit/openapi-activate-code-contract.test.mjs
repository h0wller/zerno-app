import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });
const openapi = document.toJS();

test('OpenAPI documents staff activation code format and authentication/lockout responses', () => {
  const operation = openapi.paths?.['/api/auth/activate']?.post;
  assert.ok(operation, 'POST /api/auth/activate must be documented');

  const code = operation.requestBody?.content?.['application/json']?.schema?.properties?.code;
  assert.ok(code, 'activation code property must be documented');
  assert.equal(code.minLength, 16);
  assert.equal(code.pattern, '^\\s*[A-Za-z0-9_-]{16,64}\\s*
  assert.match(code.description || '', /trim/i);

  for (const status of ['401', '429']) {
    assert.ok(operation.responses?.[status], 'activation must document HTTP ' + status);
  }
});
);
  assert.match(code.description || '', /trim/i);

  for (const status of ['401', '429']) {
    assert.ok(operation.responses?.[status], 'activation must document HTTP ' + status);
  }
});
