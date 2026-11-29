import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { parseDocument } from 'yaml';
import { fmtPhone } from '../../server/utils/phone.js';
import {
  RegisterSchema,
  LoginSchema,
  SetupPinSchema,
} from '../../server/middleware/validate.js';

const openapi = parseDocument(
  readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8'),
  { uniqueKeys: true, strict: true },
).toJS();

function requestBodySchema(path, method = 'post') {
  return openapi.paths?.[path]?.[method]
    ?.requestBody?.content?.['application/json']?.schema;
}

function assertDocumentedStringConstraints(operationPath, validatorSchema, fields) {
  const generated = z.toJSONSchema(validatorSchema, { target: 'openapi-3.0' });
  const documented = requestBodySchema(operationPath);
  assert.ok(documented, `${operationPath} must document an application/json request body`);

  for (const [field, keywords] of Object.entries(fields)) {
    const sourceField = generated.properties?.[field];
    const contractField = documented.properties?.[field];
    assert.ok(sourceField, `Zod schema must define ${operationPath}.${field}`);
    assert.ok(contractField, `OpenAPI must define ${operationPath}.${field}`);

    for (const keyword of keywords) {
      assert.equal(
        contractField[keyword],
        sourceField[keyword],
        `${operationPath}.${field} must document Zod ${keyword}`,
      );
    }
  }
}

test('registration OpenAPI request preserves Zod string constraints', () => {
  assertDocumentedStringConstraints('/api/auth/register', RegisterSchema, {
    name: ['minLength', 'maxLength'],
    phone: ['minLength'],
    pin: ['pattern'],
  });
});

test('login OpenAPI request preserves Zod string constraints', () => {
  assertDocumentedStringConstraints('/api/auth/login', LoginSchema, {
    phone: ['minLength'],
    pin: ['pattern'],
  });
});

test('first-time PIN setup OpenAPI request preserves the Zod PIN format', () => {
  assertDocumentedStringConstraints('/api/auth/setup-pin', SetupPinSchema, {
    pin: ['pattern'],
  });
});

test('Customer response phone schema accepts the server formatted representation', () => {
  const phone = fmtPhone('89000000001');
  const phoneSchema = openapi.components?.schemas?.Customer?.properties?.phone;
  assert.equal(typeof phoneSchema?.type, 'string');
  if (phoneSchema?.pattern) {
    assert.match(phone, new RegExp(phoneSchema.pattern));
  }
});
