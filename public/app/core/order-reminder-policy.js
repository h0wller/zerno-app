export const ORDER_REMINDER_THRESHOLDS_MS = Object.freeze({
  new: 3 * 60_000,
  accept: 5 * 60_000,
  cook: 25 * 60_000,
  way: 45 * 60_000,
});
const KALININGRAD_OFFSET_MS = 2 * 60 * 60_000;
const SLOT_PATTERN = /^(\d{2})\.(\d{2})\s*\|\s*(\d{2}):(\d{2})/;

function parseTime(value) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? time : null;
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
  const currentYear = localYear(now);
  const candidates = [currentYear, currentYear + 1].map(year => {
    const value = Date.UTC(year, month - 1, day, hour, minute) - KALININGRAD_OFFSET_MS;
    const date = new Date(value);
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? value : null;
  }).filter(value => value !== null);
  if (!candidates.length) return null;
  const created = parseTime(order.created);
  return candidates.sort((a, b) => created === null ? a - b : Math.abs(a - created) - Math.abs(b - created))[0];
}

export function getOrderReminderState(order, nowValue = Date.now(), intensity = 2) {
  const now = nowValue instanceof Date ? nowValue : new Date(nowValue);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs) || !order || ['done', 'cancel'].includes(order.status)) return null;
  const thresholdMs = ORDER_REMINDER_THRESHOLDS_MS[order.status];
  if (!thresholdMs) return null;
  const statusAt = parseTime(order.status_changed_at) ?? parseTime(order.updated) ?? parseTime(order.created);
  if (statusAt === null) return null;

  const slotStart = preorderStart(order, now);
  if (slotStart !== null && nowMs < slotStart) {
    return { level: 'scheduled', elapsedMs: 0, thresholdMs, startsAt: Math.max(statusAt, slotStart),
      remainingMs: slotStart - nowMs, slotStart };
  }

  const startsAt = Math.max(statusAt, slotStart ?? statusAt);
  const elapsedMs = Math.max(0, nowMs - startsAt);
  const intensityValue = Math.max(1, Math.min(3, Number(intensity) || 2));
  const soonRatio = intensityValue === 1 ? 0.95 : intensityValue === 3 ? 0.65 : 0.8;
  const criticalRatio = intensityValue === 1 ? 2.5 : intensityValue === 3 ? 1.5 : 2;
  const ratio = elapsedMs / thresholdMs;
  let level = 'normal';
  if (ratio >= criticalRatio) level = 'critical';
  else if (ratio >= 1) level = 'overdue';
  else if (ratio >= soonRatio) level = 'soon';
  return { level, elapsedMs, thresholdMs, startsAt, remainingMs: Math.max(0, thresholdMs - elapsedMs), slotStart };
}
