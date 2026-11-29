import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });
const openapi = document.toJS();

test('Telegram webhook documents the Update fields consumed by the application', () => {
  const operation = openapi.paths?.['/api/tg/webhook']?.post;
  assert.ok(operation, 'Telegram webhook operation must be documented');

  const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
  assert.equal(bodySchema?.$ref, '#/components/schemas/TelegramUpdate');

  const schemas = openapi.components?.schemas || {};
  const update = schemas.TelegramUpdate;
  assert.ok(update, 'TelegramUpdate schema must exist');
  assert.ok(update.properties?.message);
  assert.ok(update.properties?.callback_query);
  assert.equal(update.additionalProperties, true);

  const message = schemas.TelegramMessage;
  assert.ok(message.properties?.chat);
  assert.ok(message.properties?.from);
  assert.ok(message.properties?.text);
  assert.ok(message.properties?.contact);
  assert.equal(message.additionalProperties, true);

  const contact = schemas.TelegramContact;
  assert.equal(contact.properties?.phone_number?.type, 'string');
  assert.equal(contact.properties?.user_id?.type, 'integer');

  const callback = schemas.TelegramCallbackQuery;
  assert.equal(callback.properties?.id?.type, 'string');
  assert.ok(callback.properties?.from);
  assert.ok(callback.properties?.message);
  assert.ok(callback.properties?.data);
});
