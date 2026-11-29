import { Router } from 'express';
import { db } from '../db/connection.js';
import { adminGuard } from '../middleware/auth.js';

const reviewsRouter = Router();
const PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 50;

function parseDay(value, field) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { error: 'Некорректный фильтр даты: ' + field };
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return { error: 'Некорректный фильтр даты: ' + field };
  }
  return value;
}

function buildFilters(query) {
  const from = parseDay(query.from, 'from');
  const to = parseDay(query.to, 'to');
  if (from?.error) return { error: from.error };
  if (to?.error) return { error: to.error };
  if (from && to && from > to) return { error: 'Начало периода позже окончания' };

  let rating = null;
  if (query.rating !== undefined && query.rating !== '') {
    if (query.rating === 'negative') {
      rating = 'negative';
    } else {
      rating = Number(query.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Оценка должна быть от 1 до 5' };
    }
  }
  const brand = query.brand === undefined || query.brand === '' ? null : String(query.brand);
  if (brand && !['coffee', 'delivery'].includes(brand)) return { error: 'Неизвестный бренд' };

  const clauses = ['r.rating IS NOT NULL'];
  const params = [];
  // Date inputs represent calendar days in the shop's Europe/Kaliningrad timezone (UTC+02:00).
  // Convert those local boundaries to UTC before comparing ISO timestamps.
  if (from) {
    clauses.push('r.rating_at >= ?');
    params.push(new Date(from + 'T00:00:00.000+02:00').toISOString());
  }
  if (to) {
    clauses.push('r.rating_at <= ?');
    params.push(new Date(to + 'T23:59:59.999+02:00').toISOString());
  }
  if (rating === 'negative') {
    clauses.push('r.rating IN (1,2)');
  } else if (rating) {
    clauses.push('r.rating = ?');
    params.push(rating);
  }
  if (brand) {
    clauses.push('r.brand = ?');
    params.push(brand);
  }
  return { where: clauses.join(' AND '), params };
}

function parseCursor(query) {
  const beforeAt = query.beforeAt === undefined ? null : String(query.beforeAt);
  const beforeId = query.beforeId === undefined ? null : String(query.beforeId);
  if ((beforeAt === null) !== (beforeId === null)) return { error: 'Некорректный курсор страницы' };
  if (beforeAt !== null && (!Number.isFinite(Date.parse(beforeAt)) || !/^[a-f0-9-]{16,64}$/i.test(beforeId))) {
    return { error: 'Некорректный курсор страницы' };
  }
  return { beforeAt, beforeId };
}

reviewsRouter.get('/api/admin/reviews', adminGuard, (req, res) => {
  const filters = buildFilters(req.query || {});
  if (filters.error) return res.status(400).json({ error: filters.error });
  const cursor = parseCursor(req.query || {});
  if (cursor.error) return res.status(400).json({ error: cursor.error });

  const summary = db.prepare(`
    SELECT COUNT(*) AS total, ROUND(AVG(rating), 2) AS average
    FROM order_reviews r
    WHERE ${filters.where} AND r.is_valid=1 AND r.is_counted=1
  `).get(...filters.params);
  const distributionRows = db.prepare(`
    SELECT rating, COUNT(*) AS count
    FROM order_reviews r
    WHERE ${filters.where} AND r.is_valid=1 AND r.is_counted=1
    GROUP BY rating
  `).all(...filters.params);
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const row of distributionRows) distribution[row.rating] = row.count;

  let cursorClause = '';
  const params = [...filters.params];
  if (cursor.beforeAt !== null) {
    cursorClause = ' AND (r.rating_at < ? OR (r.rating_at = ? AND r.id < ?))';
    params.push(cursor.beforeAt, cursor.beforeAt, cursor.beforeId);
  }
  const limitValue = Number(req.query.limit || PAGE_SIZE);
  const limit = Number.isInteger(limitValue) ? Math.max(1, Math.min(MAX_PAGE_SIZE, limitValue)) : PAGE_SIZE;
  const rows = db.prepare(`
    SELECT r.id, r.order_id, r.order_no, r.brand, r.rating,
      r.comment, r.rating_at, r.state, r.is_valid, r.is_counted,
      o.created AS order_created, o.status AS order_status, o.total AS order_total,
      o.method AS order_method
    FROM order_reviews r
    LEFT JOIN orders o ON o.id=r.order_id
    WHERE ${filters.where}${cursorClause}
    ORDER BY r.rating_at DESC, r.id DESC
    LIMIT ?
  `).all(...params, limit + 1);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  res.json({
    reviews: page.map(row => ({
      ...row,
      hasComment: Boolean(String(row.comment || '').trim()),
    })),
    summary: {
      total: summary.total,
      average: summary.average === null ? null : Number(summary.average),
      distribution,
      counted: summary.total,
    },
    hasMore,
    nextCursor: hasMore && last ? { beforeAt: last.rating_at, beforeId: last.id } : null,
  });
});

reviewsRouter.get('/api/admin/reviews/:id', adminGuard, (req, res) => {
  const row = db.prepare(`
    SELECT r.id, r.order_id, r.order_no, r.brand, r.rating,
      r.comment, r.rating_at, r.state, r.is_valid, r.is_counted,
      r.created_at, r.updated_at, r.completed_at,
      o.created AS order_created, o.status AS order_status,
      o.method AS order_method, o.place AS order_place, o.addr AS order_address,
      o.slot AS order_slot, o.total AS order_total, o.items AS order_items,
      o.comment AS order_comment
    FROM order_reviews r
    LEFT JOIN orders o ON o.id=r.order_id
    WHERE r.id=?
  `).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Отзыв не найден' });

  const { order_items: rawItems, ...review } = row;
  let items = [];
  try { items = JSON.parse(rawItems || '[]'); } catch {}
  return res.json({
    review: { ...review, hasComment: Boolean(String(review.comment || '').trim()) },
    order: {
      id: review.order_id,
      no: review.order_no,
      created: review.order_created,
      status: review.order_status,
      method: review.order_method,
      place: review.order_place,
      address: review.order_address,
      slot: review.order_slot,
      total: review.order_total,
      items,
      comment: review.order_comment,
    },
  });
});

export default reviewsRouter;
