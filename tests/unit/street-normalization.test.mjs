import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getStreetSuggestions,
  normStreet,
  validateDeliveryAddress,
} from '../../server/domain/address.js';

test('normStreet removes every street-type token in one global pass', () => {
  assert.equal(normStreet('ул. Лесная, пер. Малый'), 'лесная, малый');
  assert.equal(normStreet('улица Советская и проезд Парковый'), 'советская и парковый');
  assert.equal(normStreet('шоссе Победы, тупик Южный'), 'победы, южный');
  assert.equal(normStreet('аллея Парковая, б-р Юбилейный'), 'парковая, юбилейный');
});

test('normStreet remains stable when normalized input is normalized again', () => {
  const normalized = normStreet('ул. Лесная, пер. Малый');
  assert.equal(normStreet(normalized), normalized);
});


test('getStreetSuggestions returns matching streets for a known place', () => {
  assert.deepEqual(getStreetSuggestions('Янтарный', 'лесная'), ['Лесная']);
  assert.ok(getStreetSuggestions('Янтарный', '').includes('Лесная'));
});

test('getStreetSuggestions returns an empty array for unknown and empty places', () => {
  assert.deepEqual(getStreetSuggestions('Неизвестный населённый пункт', ''), []);
  assert.deepEqual(getStreetSuggestions('', ''), []);
  assert.deepEqual(getStreetSuggestions('Неизвестный населённый пункт', 'лес'), []);
});

test('getStreetSuggestions treats inherited object property names as unknown places', () => {
  const inheritedKeys = [
    'constructor', '__proto__', 'toString', 'hasOwnProperty',
    'valueOf', 'isPrototypeOf', 'propertyIsEnumerable', '__defineGetter__',
  ];
  for (const place of inheritedKeys) {
    assert.deepEqual(getStreetSuggestions(place, ''), [], place + ' without a query');
    assert.deepEqual(getStreetSuggestions(place, 'лес'), [], place + ' with a query');
    assert.equal(validateDeliveryAddress(place, 'Лесная', '1'), null, place + ' validation');
  }
});
