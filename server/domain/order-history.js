import { ORDER_READ_COLUMNS } from './order-read.js';

export const ORDER_HISTORY_PAGE_SIZE = 50;

function kaliningradDayBounds(date) {
  const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (calendarDate.getUTCFullYear() !== year
    || calendarDate.getUTCMonth() !== month - 1
    || calendarDate.getUTCDate() !== day) return null;
  // Current Europe/Kaliningrad offset is UTC+02:00; consistent with dispatcher day selectors.
  const startMs = Date.parse(date + 'T00:00:00+02:00');
  if (!Number.isFinite(startMs)) return null;
  return { startIso: new Date(startMs).toISOString(), endIso: new Date(startMs + 86400000).toISOString() };
}

export function parseOrderHistoryQuery(query = {}) {
  const rawNo = query.no;
  const rawDate = query.date;
  if ((rawNo != null && typeof rawNo !== 'string')
    || (rawDate != null && typeof rawDate !== 'string')) {
    return { ok: false, error: 'Параметры поиска должны быть строками.' };
  }
  const noText = String(rawNo ?? '').trim();
  const dateText = String(rawDate ?? '').trim();
  const hasNo = noText.length > 0;
  const hasDate = dateText.length > 0;
  if (hasNo === hasDate) {
    return { ok: false, error: 'Укажите ровно один параметр: номер заказа или дату оформления.' };
  }
  const rawBeforeNo = query.beforeNo;
  if (rawBeforeNo != null && typeof rawBeforeNo !== 'string') {
    return { ok: false, error: 'Некорректный курсор истории заказов.' };
  }
  const beforeText = String(rawBeforeNo ?? '').trim();

  if (hasNo) {
    if (beforeText) return { ok: false, error: 'Курсор используется только при поиске по дате.' };
    if (!/^[1-9]\d*$/.test(noText)) return { ok: false, error: 'Номер заказа должен быть положительным целым числом.' };
    const no = Number(noText);
    if (!Number.isSafeInteger(no)) return { ok: false, error: 'Номер заказа выходит за допустимый диапазон.' };
    return { ok: true, type: 'number', no };
  }

  const bounds = kaliningradDayBounds(dateText);
  if (!bounds) return { ok: false, error: 'Укажите корректную дату в формате ГГГГ-ММ-ДД.' };
  let beforeNo = null;
  if (beforeText) {
    if (!/^[1-9]\d*$/.test(beforeText)) return { ok: false, error: 'Некорректный курсор истории заказов.' };
    beforeNo = Number(beforeText);
    if (!Number.isSafeInteger(beforeNo)) return { ok: false, error: 'Некорректный курсор истории заказов.' };
  }
  return { ok: true, type: 'date', ...bounds, beforeNo };
}

export function selectOrderHistory(db, query) {
  if (query.type === 'number') {
    const orders = db.prepare(`
      SELECT ${ORDER_READ_COLUMNS} FROM orders
      WHERE no = ? AND status IN ('done', 'cancel')
      ORDER BY no DESC LIMIT 1
    `).all(query.no);
    return { orders, hasMore: false };
  }
  const cursorSql = query.beforeNo === null ? '' : 'AND no < ?';
  const params = [query.startIso, query.endIso];
  if (query.beforeNo !== null) params.push(query.beforeNo);
  params.push(ORDER_HISTORY_PAGE_SIZE + 1);
  const rows = db.prepare(`
    SELECT ${ORDER_READ_COLUMNS} FROM orders
    WHERE status IN ('done', 'cancel') AND created >= ? AND created < ?
      ${cursorSql}
    ORDER BY no DESC LIMIT ?
  `).all(...params);
  return { orders: rows.slice(0, ORDER_HISTORY_PAGE_SIZE), hasMore: rows.length > ORDER_HISTORY_PAGE_SIZE };
}
