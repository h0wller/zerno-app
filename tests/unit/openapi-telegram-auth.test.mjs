import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';

const source = readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
const document = parseDocument(source, { uniqueKeys: true });

test('OpenAPI YAML has no syntax errors or duplicate mapping keys', () => {
  assert.deepEqual(document.errors, []);
  assert.deepEqual(document.warnings, []);
});

test('OpenAPI documents Telegram registration and pending-profile activation contracts', () => {
  const openapi = document.toJS();
  const registration = openapi.paths['/api/auth/request-reg-otp'].post;
  const registrationSchema = registration.requestBody.content['application/json'].schema;
  const registrationProperties = registrationSchema.properties;

  assert.ok(registrationProperties.pin);
  assert.ok(registrationProperties.consent);
  assert.ok(registrationProperties.returnTo);
  assert.deepEqual(registrationProperties.consent.oneOf, [
    { type: 'boolean', enum: [true] },
    { type: 'integer', enum: [1] },
  ]);
  const responseSchema = registration.responses['200'].content['application/json'].schema;
  const telegramVariant = responseSchema.oneOf.find((variant) => variant.required.includes('expiresAt'));
  const smsVariant = responseSchema.oneOf.find((variant) => variant.required.includes('via'));
  assert.ok(telegramVariant?.properties.expiresAt);
  assert.ok(telegramVariant?.properties.pollToken);
  assert.deepEqual(smsVariant?.properties.via.enum, ['sms']);
  for (const status of ['400', '409', '429', '503']) {
    assert.ok(registration.responses[status], 'request-reg-otp must document HTTP ' + status);
  }

  const activation = openapi.paths['/api/auth/tg-link/request'].post;
  assert.deepEqual(activation.security, [{ BearerAuth: [] }]);
  assert.ok(activation.requestBody.content['application/json'].schema.properties.returnTo);
  for (const status of ['200', '400', '401', '403', '409', '503']) {
    assert.ok(activation.responses[status], 'tg-link/request must document HTTP ' + status);
  }
});


test('OpenAPI documents conditional consent for Telegram phone linking', () => {
  const openapi = document.toJS();
  const operation = openapi.paths['/api/auth/tg-link'].post;
  const consent = operation.requestBody.content['application/json'].schema.properties.consent;

  assert.ok(consent, 'tg-link must document consent when phone is supplied');
  assert.match(consent.description || '', /when phone is supplied/i);
  assert.deepEqual(consent.oneOf, [
    { type: 'boolean', enum: [true] },
    { type: 'integer', enum: [1] },
  ]);
  assert.ok(
    operation.requestBody.content['application/json'].schema.oneOf.some(
      branch => branch.not?.required?.includes('phone')
    ),
    'consent must remain optional when no phone is supplied',
  );
  assert.ok(
    operation.requestBody.content['application/json'].schema.oneOf.some(
      branch => branch.required?.includes('phone') && branch.required?.includes('consent')
    ),
    'consent must be required whenever phone is supplied',
  );
  assert.ok(operation.responses['409'], 'Telegram link conflicts must remain documented');
});


test('Telegram phone-link conditional branches declare their own required properties', () => {
  const openapi = document.toJS();
  const schema = openapi.paths['/api/auth/tg-link'].post.requestBody.content['application/json'].schema;
  const withoutPhone = schema.oneOf.find(branch => branch.not?.required?.includes('phone'));
  const withPhone = schema.oneOf.find(
    branch => branch.required?.includes('phone') && branch.required?.includes('consent')
  );

  assert.ok(withoutPhone?.not?.properties?.phone, 'the no-phone branch must define phone inside its negated schema');
  assert.equal(withoutPhone.not.properties.phone.type, 'string');
  assert.equal(withPhone?.properties?.phone?.type, 'string', 'the phone branch must define its required phone property');
  assert.deepEqual(
    withPhone?.properties?.consent?.oneOf,
    schema.properties.consent.oneOf,
    'the phone branch must enforce the same accepted consent values',
  );
});
