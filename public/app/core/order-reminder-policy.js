export const ORDER_REMINDER_SIREN_REPEAT_MS = 60 * 1_000;

export function shouldRepeatOrderSiren(lastSirenAt, nowValue = Date.now()) {
  const now = Number(nowValue);
  const last = Number(lastSirenAt);
  return lastSirenAt === null || lastSirenAt === undefined || !Number.isFinite(now) || !Number.isFinite(last)
    || now - last >= ORDER_REMINDER_SIREN_REPEAT_MS;
}

export const ORDER_REMINDER_THRESHOLDS_MS = Object.freeze({
  new: 5 * 60_000,
  accept: 5 * 60_000,
  cook: 30 * 60_000,
  way: 45 * 60_000,
});

const COOKING_WORKLOAD_THRESHOLDS = Object.freeze([
  { max: 2, minutes: 30 },
  { max: 4, minutes: 45 },
  { max: 6, minutes: 60 },
  { max: 9, minutes: 90 },
]);
const KALININGRAD_OFFSET_MS = 2 * 60 * 60_000;
const SLOT_PATTERN = /^(\d{2})\.(\d{2})\s*\|\s*(\d{2}):(\d{2})/;

function parseTime(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? time : null;
}

/**
 * Estimates kitchen workload from quantity, distinct item lines and modifiers.
 * The result is deliberately capped at two hours and never below thirty minutes.
 */
export function getOrderCookingThresholdMs(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  let totalQuantity = 0;
  let modifierCount = 0;

  for (const item of items) {
    const quantity = Number(item?.qty);
    totalQuantity += Number.isFinite(quantity) && quantity > 0
      ? Math.min(50, Math.ceil(quantity))
      : 1;
    if (Array.isArray(item?.modifiers)) modifierCount += Math.min(20, item.modifiers.length);
  }

  const workload = Math.max(totalQuantity, items.length, 1) + Math.ceil(modifierCount / 2);
  const match = COOKING_WORKLOAD_THRESHOLDS.find(step => workload <= step.max);
  const minutes = match?.minutes ?? 120;
  return minutes * 60_000;
}

export function getOrderStageThresholdMs(order) {
  if (order?.status === 'cook') return getOrderCookingThresholdMs(order);
  return ORDER_REMINDER_THRESHOLDS_MS[order?.status] ?? null;
}

function localYear(now) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Kaliningrad', year: 'numeric',
  }).formatToParts(now);
  return Number(parts.find(part => part.type === 'year')?.value) || now.getUTCFullYear();
}

function preorderStart(order, now) {
  if (Number(order?.is_preorder) !== 1) return null;
  const match = SLOT_PATTERN.exec(String(order?.slot || ''));
  if (!match) return null;
  const [, dayText, monthText, hourText, minuteText] = match;
  const day = Number(dayText), month = Number(monthText);
  const hour = Number(hourText), minute = Number(minuteText);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  // The server stores DD.MM without a year and permits only today/tomorrow.
  // Infer the year from the immutable creation time, not the current clock.
  const created = parseTime(order.created);
  const anchor = created ?? parseTime(order.status_changed_at) ?? parseTime(order.updated) ?? now.getTime();
  const anchorYear = localYear(new Date(anchor));
  const candidates = [anchorYear - 1, anchorYear, anchorYear + 1].map(year => {
    const localValue = Date.UTC(year, month - 1, day, hour, minute);
    const date = new Date(localValue);
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? localValue - KALININGRAD_OFFSET_MS : null;
  }).filter(value => value !== null);
  if (!candidates.length) return null;
  return candidates.sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor))[0];
}

export function getOrderReminderState(order, nowValue = Date.now(), intensity = 2) {
  const now = nowValue instanceof Date ? nowValue : new Date(nowValue);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs) || !order || ['done', 'cancel'].includes(order.status)) return null;
  const thresholdMs = getOrderStageThresholdMs(order);
  if (!thresholdMs) return null;
  const statusAt = parseTime(order.status_changed_at) ?? parseTime(order.updated) ?? parseTime(order.created);
  if (statusAt === null) return null;

  const slotStart = preorderStart(order, now);
  // A new preorder still needs prompt confirmation; only later stages wait for the slot.
  const stageSlotStart = order.status === 'new' ? null : slotStart;
  if (stageSlotStart !== null && nowMs < stageSlotStart) {
    const startsAt = Math.max(statusAt, slotStart);
    return {
      level: 'scheduled', elapsedMs: 0, thresholdMs, startsAt,
      dueAt: startsAt + thresholdMs, remainingMs: slotStart - nowMs, slotStart,
    };
  }

  const startsAt = Math.max(statusAt, stageSlotStart ?? statusAt);
  const elapsedMs = Math.max(0, nowMs - startsAt);
  const intensityValue = Math.max(1, Math.min(3, Number(intensity) || 2));
  const soonRatio = intensityValue === 1 ? 0.95 : intensityValue === 3 ? 0.65 : 0.8;
  const criticalRatio = intensityValue === 1 ? 2.5 : intensityValue === 3 ? 1.5 : 2;
  const ratio = elapsedMs / thresholdMs;
  let level = 'normal';
  if (ratio >= criticalRatio) level = 'critical';
  else if (ratio >= 1) level = 'overdue';
  else if (ratio >= soonRatio) level = 'soon';
  return {
    level, elapsedMs, thresholdMs, startsAt,
    dueAt: startsAt + thresholdMs,
    remainingMs: Math.max(0, thresholdMs - elapsedMs),
    slotStart,
  };
}
