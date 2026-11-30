import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getOrderReminderState, ORDER_REMINDER_THRESHOLDS_MS } from '../../public/app/core/order-reminder-policy.js';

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
  const warning = getOrderReminderState(order({ updated: '2026-11-29T11:57:30.000Z' }), NOW);
  const overdue = getOrderReminderState(order({ updated: '2026-11-29T11:56:59.000Z' }), NOW);
  const critical = getOrderReminderState(order({ updated: '2026-11-29T11:52:00.000Z' }), NOW);
  assert.equal(warning.level, 'soon');
  assert.equal(overdue.level, 'overdue');
  assert.equal(critical.level, 'critical');
  assert.equal(ORDER_REMINDER_THRESHOLDS_MS.new, 3 * 60_000);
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
  assert.equal(getOrderReminderState(order({ status: 'cook', updated: '2026-11-29T11:40:00.000Z' }), NOW).level, 'soon');
  assert.equal(getOrderReminderState(order({ status: 'way', updated: '2026-11-29T11:24:00.000Z' }), NOW).level, 'soon');
});

test('future preorders do not become overdue before the start of their slot', () => {
  const result = getOrderReminderState(order({
    status: 'new',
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
