import { randomBytes, randomUUID } from 'node:crypto';

export const ORDER_REVIEW_TTL_MS = 7 * 24 * 60 * 60_000;
export const ORDER_REVIEW_COMMENT_MAX_LENGTH = 1200;

function isValidOrderPayload(order) {
  if (!order?.id || !order?.cid || order.status !== 'done' || Number(order.by_staff) === 1) return false;
  let items;
  try {
    items = Array.isArray(order.items) ? order.items : JSON.parse(order.items || '[]');
  } catch {
    return false;
  }
  return Array.isArray(items) && items.length > 0 &&
    items.every(item => item && (typeof item.name === 'string' || typeof item.id === 'string') && Number(item.qty) > 0);
}

export function createOrderReviewRequest(database, order, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const nowIso = now.toISOString();
  const expiresAt = now.getTime() + ORDER_REVIEW_TTL_MS;
  const candidateToken = options.token || randomBytes(12).toString('hex');
  const callbackToken = /^[a-f0-9]{24}$/.test(candidateToken) ? candidateToken : null;

  let state = 'queued';
  let telegramId = null;
  let token = callbackToken;

  if (!isValidOrderPayload(order)) {
    state = 'skipped_ineligible';
    token = null;
  } else {
    const customer = database.prepare('SELECT id, tg, notify_tg FROM customers WHERE id=?').get(order.cid);
    if (!customer) {
      state = 'skipped_no_customer';
      token = null;
    } else if (!customer.tg || !String(customer.tg).trim()) {
      state = 'skipped_unlinked';
      token = null;
    } else if (Number(customer.notify_tg) === 0) {
      state = 'skipped_disabled';
      token = null;
    } else if (!callbackToken) {
      state = 'skipped_invalid_token';
      token = null;
    } else {
      telegramId = String(customer.tg);
    }
  }

  const id = randomUUID();
  const insert = database.prepare(`
    INSERT INTO order_reviews(
      id, order_id, order_no, customer_id, telegram_id, brand, callback_token,
      state, is_valid, is_counted, expires_at, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,1,1,?,?,?)
    ON CONFLICT(order_id) DO NOTHING
  `);
  const result = insert.run(
    id, order.id, Number(order.no) || 0, String(order.cid || ''), telegramId,
    'delivery', token, state, expiresAt, nowIso, nowIso,
  );
  if (!result.changes) {
    const existing = database.prepare('SELECT id, state, callback_token FROM order_reviews WHERE order_id=?').get(order.id);
    return { created: false, ...existing };
  }
  return { created: true, id, state, callbackToken: token, telegramId };
}

function currentReview(database, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{24}$/.test(token)) return null;
  return database.prepare('SELECT * FROM order_reviews WHERE callback_token=?').get(token) || null;
}

function expireIfNeeded(database, review, now) {
  if (['completed', 'expired'].includes(review.state)) return review.state === 'expired';
  if (Number(review.expires_at) > now.getTime()) return false;
  database.prepare(`
    UPDATE order_reviews SET state='expired', updated_at=?
    WHERE id=? AND state NOT IN ('completed','expired')
  `).run(now.toISOString(), review.id);
  return true;
}

export function applyOrderReviewRating(database, token, telegramId, rating, nowValue = new Date()) {
  const now = nowValue instanceof Date ? nowValue : new Date(nowValue);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { status: 'invalid_rating' };
  const review = currentReview(database, token);
  if (!review) return { status: 'not_found' };
  if (!telegramId || String(review.telegram_id) !== String(telegramId)) return { status: 'forbidden' };
  if (expireIfNeeded(database, review, now)) return { status: 'expired' };
  if (review.rating !== null && review.rating !== undefined) return { status: 'already_rated' };
  if (!['sent', 'sending', 'retry', 'uncertain'].includes(review.state)) return { status: 'not_ready' };

  const result = database.prepare(`
    UPDATE order_reviews SET rating=?, rating_at=?, state='comment_prompt', lease_until=NULL, next_attempt_at=0, updated_at=?
    WHERE id=? AND rating IS NULL AND state IN ('sent','sending','retry','uncertain') AND expires_at>?
  `).run(rating, now.toISOString(), now.toISOString(), review.id, now.getTime());
  return result.changes ? { status: 'accepted', customerId: review.customer_id } : { status: 'already_rated' };
}

export function beginOrderReviewComment(database, token, telegramId, nowValue = new Date()) {
  const now = nowValue instanceof Date ? nowValue : new Date(nowValue);
  const review = currentReview(database, token);
  if (!review) return { status: 'not_found' };
  if (!telegramId || String(review.telegram_id) !== String(telegramId)) return { status: 'forbidden' };
  if (expireIfNeeded(database, review, now)) return { status: 'expired' };
  if (!review.rating) return { status: 'not_rated' };
  if (review.state !== 'comment_prompt') return { status: 'closed' };

  const transaction = database.transaction(() => {
    database.prepare(`
      UPDATE order_reviews SET state='completed', completed_at=?, updated_at=?
      WHERE customer_id=? AND state='comment_input' AND id<>?
    `).run(now.toISOString(), now.toISOString(), review.customer_id, review.id);
    const update = database.prepare(`
      UPDATE order_reviews SET state='comment_input', updated_at=?
      WHERE id=? AND state='comment_prompt' AND expires_at>?
    `).run(now.toISOString(), review.id, now.getTime());
    return update.changes > 0;
  });
  return transaction.immediate() ? { status: 'accepted' } : { status: 'closed' };
}

export function skipOrderReviewComment(database, token, telegramId, nowValue = new Date()) {
  const now = nowValue instanceof Date ? nowValue : new Date(nowValue);
  const review = currentReview(database, token);
  if (!review) return { status: 'not_found' };
  if (!telegramId || String(review.telegram_id) !== String(telegramId)) return { status: 'forbidden' };
  if (expireIfNeeded(database, review, now)) return { status: 'expired' };
  if (review.state !== 'comment_prompt') return { status: 'closed' };
  const update = database.prepare(`
    UPDATE order_reviews SET state='completed', completed_at=?, updated_at=?
    WHERE id=? AND state='comment_prompt' AND expires_at>?
  `).run(now.toISOString(), now.toISOString(), review.id, now.getTime());
  return update.changes ? { status: 'skipped' } : { status: 'closed' };
}

export function saveOrderReviewComment(database, telegramId, text, nowValue = new Date()) {
  const now = nowValue instanceof Date ? nowValue : new Date(nowValue);
  if (!telegramId) return { status: 'not_found' };
  const expired = database.prepare(`
    SELECT id FROM order_reviews WHERE telegram_id=? AND state='comment_input' AND expires_at<=?
    ORDER BY updated_at DESC LIMIT 1
  `).get(String(telegramId), now.getTime());
  if (expired) {
    database.prepare(`
      UPDATE order_reviews SET state='expired', updated_at=?
      WHERE id=? AND state='comment_input'
    `).run(now.toISOString(), expired.id);
    return { status: 'expired' };
  }
  const review = database.prepare(`
    SELECT * FROM order_reviews
    WHERE telegram_id=? AND state='comment_input' AND expires_at>?
    ORDER BY updated_at DESC LIMIT 1
  `).get(String(telegramId), now.getTime());
  if (!review) return { status: 'not_found' };
  const comment = String(text || '').trim().slice(0, ORDER_REVIEW_COMMENT_MAX_LENGTH);
  if (!comment) return { status: 'empty' };
  const update = database.prepare(`
    UPDATE order_reviews SET comment=?, state='completed', completed_at=?, updated_at=?
    WHERE id=? AND state='comment_input' AND expires_at>?
  `).run(comment, now.toISOString(), now.toISOString(), review.id, now.getTime());
  return update.changes ? { status: 'saved', orderNo: review.order_no } : { status: 'closed' };
}
