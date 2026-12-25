import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateOrderDiscounts } from '../../server/domain/order-discounts.js';

test('скидки самовывоза и для своих не суммируются, других скидок нет', () => {
  const discount = (method, byStaff) => calculateOrderDiscounts({ subtotal: 1000, method, byStaff }).discount;
  assert.equal(discount('pickup', true), 100);
  assert.equal(discount('delivery', true), 100);
  assert.equal(discount('delivery', false), 0);
});
