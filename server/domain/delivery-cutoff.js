import { kaliningradDateKey } from './delivery-hours.js';

// Owner-authorized exception for these explicit calendar dates. A saved admin value
// (including null / reset) takes precedence. No recurrence; Jan 3 returns to normal.
const HOLIDAY_CUTOFFS = Object.freeze({'2026-12-31':900,'2027-01-01':0,'2027-01-02':0});

export function defaultDeliveryCutoff(date) {
  return {date,cutoffMinutes:HOLIDAY_CUTOFFS[date] ?? null,blockAll:false};
}

export function validCutoffDate(date, now = new Date()) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = Date.parse(date+'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10) !== date) return false;
  const from = Date.parse(kaliningradDateKey(now)+'T00:00:00Z');
  return time >= from && time <= from+366*86400000;
}

export function validDeliveryCutoff(value, now = new Date()) {
  return !!value && validCutoffDate(value.date, now)
    && (value.cutoffMinutes === null || (Number.isInteger(value.cutoffMinutes) && value.cutoffMinutes >= 0 && value.cutoffMinutes < 1440))
    && typeof value.blockAll === 'boolean';
}

export function cutoffMessage(minutes) {
  if(minutes===0) return 'Сегодня не работаем.';
  const hour=String(Math.floor(minutes/60)).padStart(2,'0');
  const minute=String(minutes%60).padStart(2,'0');
  return `Сегодня приём заказов завершён в ${hour}:${minute}.`;
}
