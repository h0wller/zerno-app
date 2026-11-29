import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const openapiSource = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const apiIndexSource = readFileSync(new URL('../../docs/api.md', import.meta.url), 'utf8');
const openapi = parseDocument(openapiSource, { uniqueKeys: true, strict: true }).toJS();

const operations = [
  ['post', '/api/promos', '| `POST /api/promos` |'],
  ['post', '/api/promos/{id}/toggle', '| `POST /api/promos/:id/toggle` |'],
  ['delete', '/api/promos/{id}', '| `DELETE /api/promos/:id` |'],
];

test('promo mutation success responses share the explicit { ok: true } contract', () => {
  const resultSchema = openapi.components?.schemas?.PromoMutationResult;
  assert.ok(resultSchema, 'PromoMutationResult must be defined in OpenAPI');
  assert.equal(resultSchema.type, 'object');
  assert.deepEqual(resultSchema.required, ['ok']);
  assert.equal(resultSchema.properties?.ok?.type, 'boolean');
  assert.deepEqual(resultSchema.properties?.ok?.enum, [true]);

  for (const [method, path, indexPrefix] of operations) {
    const operation = openapi.paths?.[path]?.[method];
    assert.ok(operation, `${method.toUpperCase()} ${path} must exist`);

    const response = operation.responses?.['200'];
    const schema = response?.content?.['application/json']?.schema;
    assert.deepEqual(schema, { $ref: '#/components/schemas/PromoMutationResult' },
      `${method.toUpperCase()} ${path} must reference PromoMutationResult`);

    const indexRow = apiIndexSource.split('\n').find(line => line.startsWith(indexPrefix));
    assert.ok(indexRow, `docs/api.md must retain ${method.toUpperCase()} ${path}`);
    assert.match(indexRow, /\{\s*ok:\s*true\s*\}/,
      `${method.toUpperCase()} ${path} index row must document its success payload`);
  }
});
