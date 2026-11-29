import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const openapiSource = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const apiIndexSource = readFileSync(new URL('../../docs/api.md', import.meta.url), 'utf8');
const openapi = parseDocument(openapiSource, { uniqueKeys: true, strict: true }).toJS();

test('free-delivery response documents the nullable personal code', () => {
  const operation = openapi.paths?.['/api/me/free-delivery']?.get;
  assert.ok(operation, 'GET /api/me/free-delivery must be documented');

  const response = operation.responses?.['200'];
  const schema = response?.content?.['application/json']?.schema;
  assert.ok(schema, 'the 200 response must define application/json schema');
  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.required, ['code']);

  const code = schema.properties?.code;
  assert.ok(code, 'response must include code');
  assert.equal(code.type, 'string');
  assert.equal(code.nullable, true, 'code is null when no active personal benefit exists');

  const indexRow = apiIndexSource.split('\n')
    .find(line => line.startsWith('| `GET /api/me/free-delivery` |'));
  assert.ok(indexRow, 'docs/api.md must keep the route in the API index');
  assert.match(indexRow, /\{\s*code:\s*string\s*\|\s*null\s*\}/,
    'API index must document the nullable code response');
});
