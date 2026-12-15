import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getOrderReminderState, getOrderCookingThresholdMs, shouldRepeatOrderSiren, ORDER_REMINDER_SIREN_REPEAT_MS, ORDER_REMINDER_THRESHOLDS_MS } from '../../public/app/core/order-reminder-policy.js';

const NOW = new Date('2026-11-29T12:00:00.000Z');

function order(overrides = {}) {
  return {
    id: 'order-1', status: 'new', created: '2026-11-29T11:56:00.000Z',
    updated: '2026-11-29T11:56:00.000Z', is_preorder: 0, slot: 'asap',
    ...overrides,
  };
}

test('reminder timer is based on the current status timestamp, not order creation', () => {
  const result = getOrderReminderState(order({
    created: '2026-11-29T10:00:00.000Z',
    updated: '2026-11-29T11:58:00.000Z',
  }), NOW);
  assert.equal(result.elapsedMs, 2 * 60_000);
  assert.equal(result.level, 'normal');
});

test('status-specific thresholds escalate gradually without changing the order', () => {
  const warning = getOrderReminderState(order({ updated: '2026-11-29T11:56:00.000Z' }), NOW);
  const overdue = getOrderReminderState(order({ updated: '2026-11-29T11:55:00.000Z' }), NOW);
  const critical = getOrderReminderState(order({ updated: '2026-11-29T11:45:00.000Z' }), NOW);
  assert.equal(warning.level, 'soon');
  assert.equal(overdue.level, 'overdue');
  assert.equal(critical.level, 'critical');
  assert.equal(ORDER_REMINDER_THRESHOLDS_MS.new, 5 * 60_000);
});

test('delay changes do not reset status age when the explicit status timestamp is available', () => {
  const stageStartedAt = '2026-11-29T11:20:00.000Z';
  const result = getOrderReminderState(order({
    status: 'cook',
    status_changed_at: stageStartedAt,
    updated: '2026-11-29T11:59:00.000Z',
  }), NOW);

  assert.equal(result.elapsedMs, 40 * 60_000);
  assert.equal(result.level, 'overdue');
  assert.equal(result.startsAt, Date.parse(stageStartedAt));
});

test('each operational stage has its own threshold', () => {
  assert.equal(getOrderReminderState(order({ status: 'accept', updated: '2026-11-29T11:54:00.000Z' }), NOW).level, 'overdue');
  assert.equal(getOrderReminderState(order({ status: 'cook', updated: '2026-11-29T11:35:00.000Z' }), NOW).level, 'soon');
  assert.equal(getOrderReminderState(order({ status: 'way', updated: '2026-11-29T11:24:00.000Z' }), NOW).level, 'soon');
});


test('new order must be accepted within five minutes', () => {
  const beforeDeadline = getOrderReminderState(order({
    created: '2026-11-29T11:55:01.000Z',
    updated: '2026-11-29T11:55:01.000Z',
  }), NOW);
  const atDeadline = getOrderReminderState(order({
    created: '2026-11-29T11:55:00.000Z',
    updated: '2026-11-29T11:55:00.000Z',
  }), NOW);

  assert.equal(ORDER_REMINDER_THRESHOLDS_MS.new, 5 * 60_000);
  assert.equal(beforeDeadline.level, 'soon');
  assert.equal(beforeDeadline.remainingMs, 1_000);
  assert.equal(atDeadline.level, 'overdue');
  assert.equal(atDeadline.remainingMs, 0);
});

test('cooking time scales from thirty minutes to two hours by order workload', () => {
  const cases = [
    { items: [{ qty: 1, modifiers: [] }], minutes: 30 },
    { items: [{ qty: 4, modifiers: [] }], minutes: 45 },
    { items: [{ qty: 5, modifiers: [] }], minutes: 60 },
    { items: [{ qty: 8, modifiers: [] }], minutes: 90 },
    { items: [{ qty: 10, modifiers: [] }], minutes: 120 },
  ];

  for (const sample of cases) {
    assert.equal(getOrderCookingThresholdMs({ items: sample.items }), sample.minutes * 60_000);
  }
});

test('different item lines and modifiers count towards preparation workload', () => {
  const orderWithManyLines = {
    items: [
      { qty: 1, modifiers: [] },
      { qty: 1, modifiers: [] },
      { qty: 1, modifiers: [] },
    ],
  };
  const orderWithModifiers = {
    items: [{ qty: 2, modifiers: [{}, {}, {}, {}] }],
  };

  assert.equal(getOrderCookingThresholdMs(orderWithManyLines), 45 * 60_000);
  assert.equal(getOrderCookingThresholdMs(orderWithModifiers), 45 * 60_000);
});

test('cooking reminder uses the calculated order workload deadline', () => {
  const largeOrder = order({
    status: 'cook',
    created: '2026-11-29T09:00:00.000Z',
    updated: '2026-11-29T10:00:00.000Z',
    status_changed_at: '2026-11-29T10:00:00.000Z',
    items: [{ qty: 10, modifiers: [] }],
  });

  const beforeDeadline = getOrderReminderState(largeOrder, new Date('2026-11-29T11:59:59.000Z'));
  const atDeadline = getOrderReminderState(largeOrder, new Date('2026-11-29T12:00:00.000Z'));

  assert.equal(beforeDeadline.thresholdMs, 120 * 60_000);
  assert.equal(beforeDeadline.level, 'soon');
  assert.equal(atDeadline.level, 'overdue');
});


test('overdue dispatcher siren repeats once per minute until the stage changes', () => {
  const startedAt = 10_000;

  assert.equal(ORDER_REMINDER_SIREN_REPEAT_MS, 60_000);
  assert.equal(shouldRepeatOrderSiren(null, startedAt), true);
  assert.equal(shouldRepeatOrderSiren(startedAt, startedAt + 59_999), false);
  assert.equal(shouldRepeatOrderSiren(startedAt, startedAt + 60_000), true);
});

test('accepted future preorders do not become overdue before the start of their slot', () => {
  const result = getOrderReminderState(order({
    status: 'accept',
    created: '2026-11-29T09:00:00.000Z',
    updated: '2026-11-29T09:00:00.000Z',
    is_preorder: 1,
    slot: '29.11 | 15:00–15:30',
  }), NOW);
  assert.equal(result.level, 'scheduled');
  assert.equal(result.elapsedMs, 0);
  assert.ok(result.startsAt > NOW.getTime());
});

test('terminal and unknown statuses never produce reminders', () => {
  assert.equal(getOrderReminderState(order({ status: 'done' }), NOW), null);
  assert.equal(getOrderReminderState(order({ status: 'cancel' }), NOW), null);
  assert.equal(getOrderReminderState(order({ status: 'unknown' }), NOW), null);
});

test('December preorder remains overdue after the Kaliningrad year changes', () => {
  const sample = order({
    status: 'accept',
    created: '2026-12-30T12:00:00.000Z',
    updated: '2026-12-30T12:00:00.000Z',
    is_preorder: 1, slot: '31.12 | 20:00–20:30',
  });
  const result = getOrderReminderState(sample, new Date('2027-01-01T10:00:00.000Z'));
  assert.equal(result.slotStart, Date.parse('2026-12-31T18:00:00.000Z'));
  assert.equal(result.level, 'critical');
});

test('January preorder created in December retains the same deadline across New Year', () => {
  const sample = order({
    status: 'accept',
    created: '2026-12-31T12:00:00.000Z',
    updated: '2026-12-31T12:00:00.000Z',
    is_preorder: 1, slot: '01.01 | 12:00–12:30',
  });
  const before = getOrderReminderState(sample, new Date('2026-12-31T16:00:00.000Z'));
  const after = getOrderReminderState(sample, new Date('2027-01-01T10:05:00.000Z'));
  assert.equal(before.slotStart, Date.parse('2027-01-01T10:00:00.000Z'));
  assert.equal(before.level, 'scheduled');
  assert.equal(after.slotStart, before.slotStart);
  assert.equal(after.level, 'overdue');
});

test('unconfirmed future preorder is overdue after five minutes, regardless of slot', () => {
  const sample = order({ status:'new', is_preorder:1, slot:'29.11 | 20:00–20:30',
    created:'2026-11-29T11:55:00.000Z', status_changed_at:'2026-11-29T11:55:00.000Z',
    updated:'2026-11-29T11:59:59.000Z' });
  assert.equal(getOrderReminderState(sample, new Date('2026-11-29T11:59:59.000Z')).level, 'soon');
  const result = getOrderReminderState(sample, NOW);
  assert.equal(result.level, 'overdue');
  assert.equal(result.dueAt, NOW.getTime());
});
