import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const openapiSource = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const apiIndexSource = readFileSync(new URL('../../docs/api.md', import.meta.url), 'utf8');
const openapi = parseDocument(openapiSource, { uniqueKeys: true, strict: true }).toJS();

test('GET /api/promos documents the complete raw promo list response', () => {
  const operation = openapi.paths?.['/api/promos']?.get;
  assert.ok(operation, 'GET /api/promos must exist');

  const response = operation.responses?.['200'];
  const schema = response?.content?.['application/json']?.schema;
  assert.ok(schema, 'the 200 response must define application/json schema');
  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.required, ['promos']);
  assert.equal(schema.properties?.promos?.type, 'array');
  assert.deepEqual(schema.properties?.promos?.items, { $ref: '#/components/schemas/Promo' });

  const promo = openapi.components?.schemas?.Promo;
  assert.ok(promo, 'Promo row schema must be defined');
  assert.equal(promo.type, 'object');
  assert.deepEqual(promo.required, [
    'id', 'code', 'kind', 'value', 'active', 'expires',
    'maxuses', 'uses', 'created', 'scope', 'owner'
  ]);
  for (const field of ['id', 'code', 'kind', 'scope']) {
    assert.equal(promo.properties?.[field]?.type, 'string', `Promo.${field} must be a string`);
  }
  assert.equal(promo.properties?.value?.type, 'number');
  assert.equal(promo.properties?.active?.type, 'integer');
  assert.deepEqual(promo.properties?.active?.enum, [0, 1]);
  assert.equal(promo.properties?.expires?.type, 'string');
  assert.equal(promo.properties?.expires?.nullable, true);
  assert.equal(promo.properties?.maxuses?.type, 'number');
  assert.equal(promo.properties?.uses?.type, 'number');
  assert.equal(promo.properties?.created?.type, 'string');
  assert.equal(promo.properties?.created?.format, 'date-time');
  assert.equal(promo.properties?.owner?.type, 'string');
  assert.equal(promo.properties?.owner?.nullable, true);

  const indexRow = apiIndexSource.split('\n')
    .find(line => line.startsWith('| `GET /api/promos` |'));
  assert.ok(indexRow, 'docs/api.md must retain GET /api/promos');
  assert.match(indexRow, /\{\s*promos:\s*Promo\[\]\s*\}/,
    'API index must describe the promos array payload');
});
