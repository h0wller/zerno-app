import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldNotifyStaffForGuestMessage,
  staffRolesForChatContext,
  formatStaffChatNotification,
} from '../../server/domain/chat-notification-policy.js';

test('staff alert starts when the guest explicitly requests a person', () => {
  assert.equal(shouldNotifyStaffForGuestMessage({ humanRequested: true }), true);
});

test('staff alert continues for replies in an active human-supported thread', () => {
  assert.equal(shouldNotifyStaffForGuestMessage({ activeHumanRequest: true }), true);
  assert.equal(shouldNotifyStaffForGuestMessage({ staffConnected: true }), true);
});

test('ordinary bot conversation does not alert the staff', () => {
  assert.equal(shouldNotifyStaffForGuestMessage({}), false);
  assert.equal(shouldNotifyStaffForGuestMessage({ humanRequested: false, activeHumanRequest: false }), false);
});

test('delivery support messages reach dispatcher and admin, while loud cues stay client-side dispatcher-only', () => {
  assert.deepEqual(staffRolesForChatContext('delivery'), ['dispatch', 'admin']);
  assert.deepEqual(staffRolesForChatContext('coffee'), ['cashier', 'admin']);
  assert.deepEqual(staffRolesForChatContext('unknown'), []);
});

test('staff push clearly identifies the matching brand and clips message text', () => {
  const delivery = formatStaffChatNotification('delivery', 'Где мой заказ?', { urgent: true });
  assert.match(delivery.title, /ПЯТНИЦА/);
  assert.match(delivery.title, /НОВОЕ СООБЩЕНИЕ/);
  const adminDelivery = formatStaffChatNotification('delivery', 'Где мой заказ?');
  assert.match(adminDelivery.title, /Гость написал/);
  assert.doesNotMatch(adminDelivery.title, /НОВОЕ СООБЩЕНИЕ/);
  assert.match(delivery.text, /Где мой заказ/);

  const coffee = formatStaffChatNotification('coffee', 'Когда работает кофейня?');
  assert.match(coffee.title, /…и кофе/);
  assert.match(coffee.title, /Гость написал/);
  assert.doesNotMatch(coffee.title, /НОВОЕ СООБЩЕНИЕ/);
  assert.match(coffee.text, /Когда работает кофейня/);
  assert.equal(formatStaffChatNotification('coffee', 'x'.repeat(500)).text.length, 200);
});
