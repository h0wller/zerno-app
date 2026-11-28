import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });
const openapi = document.toJS();

test('POST /api/exit documents its optional device-scoped cleanup body', () => {
  const operation = openapi.paths?.['/api/exit']?.post;
  assert.ok(operation, 'POST /api/exit must be documented');

  const requestBody = operation.requestBody;
  assert.ok(requestBody, 'logout must document endpoint/token cleanup inputs');
  assert.notEqual(requestBody.required, true, 'logout body must remain optional');

  const schema = requestBody.content?.['application/json']?.schema;
  assert.equal(schema?.type, 'object');
  assert.equal(schema?.properties?.endpoint?.type, 'string');
  assert.equal(schema?.properties?.token?.type, 'string');
  assert.ok(!schema.required?.includes('endpoint'), 'endpoint must remain optional');
  assert.ok(!schema.required?.includes('token'), 'token must remain optional');
});
