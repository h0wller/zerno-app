import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });
const openapi = document.toJS();

test('all API operations document the generic JSON 500 response', () => {
  const methods = new Set(['get', 'post', 'put', 'patch', 'delete']);
  const missing = [];

  for (const [path, pathItem] of Object.entries(openapi.paths || {})) {
    for (const [method, operation] of Object.entries(pathItem || {})) {
      if (!methods.has(method)) continue;
      if (!operation.responses?.['500']) missing.push(method.toUpperCase() + ' ' + path);
    }
  }

  assert.deepEqual(missing, []);
  const response = openapi.components?.responses?.InternalServerError;
  assert.ok(response, 'InternalServerError response component must exist');
  assert.equal(
    response.content?.['application/json']?.schema?.$ref,
    '#/components/schemas/Error'
  );
});
