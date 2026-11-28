import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });
const openapi = document.toJS();

test('POST /api/chat/botlog documents authorized first-write thread creation', () => {
  const operation = openapi.paths?.['/api/chat/botlog']?.post;
  assert.ok(operation, 'chat botlog operation must be documented');

  assert.match(operation.description || '', /automatically creates? (the )?metadata|metadata.*creates?/i);
  assert.match(
    operation.responses?.['200']?.description || '',
    /metadata.*created or updated/i,
    'HTTP 200 must describe the first-write metadata upsert',
  );
  assert.equal(
    operation.responses?.['409'],
    undefined,
    'botlog must not promise a 409 when no guest message has created metadata yet',
  );
});
