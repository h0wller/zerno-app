import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });
const openapi = document.toJS();

const paths = [
  '/api/auth/tg-link/request',
  '/api/auth/request-reg-otp',
];

test('Telegram returnTo contracts describe the server safe-relative-path restrictions', () => {
  for (const path of paths) {
    const schema = openapi.paths?.[path]?.post?.requestBody?.content?.['application/json']?.schema?.properties?.returnTo;
    assert.ok(schema, `${path} must document returnTo`);
    assert.equal(schema.type, 'string');
    assert.equal(schema.minLength, 2);
    assert.equal(schema.maxLength, 2048);

    const description = schema.description || openapi.paths[path].post.description || '';
    assert.match(description, /trim/i, `${path} must document server-side trimming`);
    assert.match(description, /protocol-relative|starts with \/\/|leading double slash/i,
      `${path} must document rejection of protocol-relative URLs`);
    assert.match(description, /backslash/i, `${path} must document backslash rejection`);
    assert.match(description, /control characters/i, `${path} must document control-character rejection`);
  }
});
