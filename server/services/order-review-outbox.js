import { db as defaultDb } from '../db/connection.js';
import { tgSend } from './telegram.js';

const OUTBOX_INTERVAL_MS = 2_000;
const LEASE_MS = 3 * 60_000;
const MAX_ATTEMPTS = 10;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;

function reviewMessage(row) {
  return {
    text: 'Спасибо за заказ №' + row.order_no + '! Как вам всё понравилось? Оцените, пожалуйста, заказ:',
    markup: {
      inline_keyboard: [[1, 2, 3, 4, 5].map(rating => ({
        text: '⭐'.repeat(rating),
        callback_data: 'orv:' + row.callback_token + ':' + rating,
      }))],
    },
  };
}

function retryDelay(attempt, retryAfterSeconds = 0) {
  const parsedServerDelay = Number(retryAfterSeconds);
  const serverDelay = Number.isFinite(parsedServerDelay) && parsedServerDelay > 0
    ? Math.min(MAX_BACKOFF_MS, parsedServerDelay * 1000)
    : 0;
  const exponential = Math.min(MAX_BACKOFF_MS, 60_000 * (2 ** Math.max(0, attempt - 1)));
  return Math.max(serverDelay, exponential);
}

const SAFE_NETWORK_CODES = new Set([
  'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'EAI_FAIL',
  'EHOSTUNREACH', 'EPIPE', 'ETIMEDOUT', 'ENETUNREACH', 'ENOTFOUND',
  'ERR_SSL_UNSUPPORTED_PROTOCOL', 'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UND_ERR_ABORTED', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
]);

function safeTelegramErrorCode(result, reason) {
  if (reason === 'telegram_api_error') {
    const status = Number(result?.code);
    return Number.isInteger(status) && status >= 400 && status <= 599
      ? 'TELEGRAM_HTTP_' + status
      : 'TELEGRAM_API_ERROR';
  }
  if (reason === 'network_error') {
    return typeof result?.code === 'string' && SAFE_NETWORK_CODES.has(result.code)
      ? result.code
      : 'TELEGRAM_NETWORK_ERROR';
  }
  if (reason === 'exception') return 'TELEGRAM_SEND_EXCEPTION';
  if (reason === 'empty_result') return 'TELEGRAM_EMPTY_RESULT';
  return 'TELEGRAM_SEND_FAILED';
}

function safeTelegramErrorMessage(reason) {
  if (reason === 'network_error') return 'Telegram network request failed';
  if (reason === 'telegram_api_error') return 'Telegram Bot API request failed';
  if (reason === 'exception') return 'Telegram send failed';
  if (reason === 'empty_result') return 'Telegram send returned no result';
  return 'Telegram delivery failed';
}

function claimNext(database, nowMs) {
  const transaction = database.transaction(() => {
    const stale = database.prepare(`
      SELECT id FROM order_reviews
      WHERE state='sending' AND lease_until IS NOT NULL AND lease_until<=?
    `).all(nowMs);
    for (const row of stale) {
      database.prepare(`
        UPDATE order_review_attempts SET status='unknown', finished_at=?,
          error_code='LEASE_EXPIRED', error_message='Worker lease expired before delivery result was persisted'
        WHERE review_id=? AND status='started'
      `).run(new Date(nowMs).toISOString(), row.id);
      database.prepare(`
        UPDATE order_reviews SET state='uncertain', next_attempt_at=?, lease_until=NULL,
          last_error_code='LEASE_EXPIRED', last_error='Delivery outcome is unknown after worker lease expiry',
          updated_at=? WHERE id=? AND state='sending'
      `).run(nowMs + 5 * 60_000, new Date(nowMs).toISOString(), row.id);
    }

    database.prepare(`
      UPDATE order_reviews SET state='expired', lease_until=NULL, updated_at=?
      WHERE state IN ('queued','retry','uncertain') AND expires_at<=?
    `).run(new Date(nowMs).toISOString(), nowMs);

    const row = database.prepare(`
      SELECT * FROM order_reviews
      WHERE state IN ('queued','retry','uncertain')
        AND rating IS NULL
        AND next_attempt_at<=? AND expires_at>?
        AND callback_token IS NOT NULL AND telegram_id IS NOT NULL
      ORDER BY next_attempt_at ASC, created_at ASC
      LIMIT 1
    `).get(nowMs, nowMs);
    if (!row) return null;

    const attemptNo = Number(row.attempt_count || 0) + 1;
    database.prepare(`
      UPDATE order_reviews SET state='sending', attempt_count=?, lease_until=?, updated_at=?
      WHERE id=? AND state IN ('queued','retry','uncertain')
    `).run(attemptNo, nowMs + LEASE_MS, new Date(nowMs).toISOString(), row.id);
    const attempt = database.prepare(`
      INSERT INTO order_review_attempts(review_id,attempt_no,status,started_at)
      VALUES(?,?,'started',?)
    `).run(row.id, attemptNo, new Date(nowMs).toISOString());
    return { ...row, attempt_count: attemptNo, attemptId: Number(attempt.lastInsertRowid) };
  });
  return transaction.immediate();
}

function markSkipped(database, row, reason, nowIso) {
  database.prepare(`
    UPDATE order_reviews SET state=?, lease_until=NULL, next_attempt_at=0, updated_at=?
    WHERE id=? AND state='sending'
  `).run(reason, nowIso, row.id);
  database.prepare(`
    UPDATE order_review_attempts SET status='skipped', finished_at=?,
      error_code=?, error_message=?
    WHERE id=? AND status='started'
  `).run(nowIso, reason.toUpperCase(), 'Telegram recipient is no longer eligible', row.attemptId);
}

export async function processOrderReviewOutboxOnce(options = {}) {
  const database = options.database || defaultDb;
  const send = options.send || tgSend;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const row = claimNext(database, nowMs);
  if (!row) return { processed: false };

  const customer = database.prepare('SELECT tg, notify_tg FROM customers WHERE id=?').get(row.customer_id);
  if (!customer || !customer.tg || String(customer.tg) !== String(row.telegram_id)) {
    markSkipped(database, row, 'skipped_unlinked', nowIso);
    return { processed: true, state: 'skipped_unlinked' };
  }
  if (Number(customer.notify_tg) === 0) {
    markSkipped(database, row, 'skipped_disabled', nowIso);
    return { processed: true, state: 'skipped_disabled' };
  }

  const current = database.prepare('SELECT state, rating FROM order_reviews WHERE id=?').get(row.id);
  if (!current || current.state !== 'sending' || current.rating !== null) {
    const status = current?.state || 'missing';
    database.prepare(`
      UPDATE order_review_attempts SET status='skipped', finished_at=?,
        error_code='REVIEW_ALREADY_PROCESSED', error_message='Review state changed before the external send'
      WHERE id=? AND status='started'
    `).run(new Date().toISOString(), row.attemptId);
    return { processed: true, state: status };
  }

  const message = reviewMessage(row);
  let result;
  try {
    result = await send(row.telegram_id, message.text, message.markup);
  } catch (error) {
    result = { ok: false, reason: 'network_error', error: error?.message || 'Unknown delivery error' };
  }

  if (result?.ok) {
    database.transaction(() => {
      database.prepare(`
        UPDATE order_reviews SET state='sent', message_id=?, lease_until=NULL,
          next_attempt_at=0, last_error_code=NULL, last_error=NULL, updated_at=?
        WHERE id=? AND state='sending'
      `).run(result.messageId ?? null, new Date().toISOString(), row.id);
      database.prepare(`
        UPDATE order_review_attempts SET status='accepted', finished_at=?
        WHERE id=? AND status='started'
      `).run(new Date().toISOString(), row.attemptId);
    }).immediate();
    return { processed: true, state: 'sent' };
  }

  const reason = String(result?.reason || 'unknown_error');
  const transientUnknown = ['network_error', 'exception', 'empty_result'].includes(reason);
  const providerStatus = Number(result?.code);
  const permanentClientError = reason === 'telegram_api_error' &&
    Number.isInteger(providerStatus) && providerStatus >= 400 && providerStatus < 500 && providerStatus !== 429;
  const exhausted = row.attempt_count >= MAX_ATTEMPTS;
  const nextState = permanentClientError || exhausted ? 'failed' : (transientUnknown ? 'uncertain' : 'retry');
  const delay = retryDelay(row.attempt_count, result?.retryAfter);
  const nextAttemptAt = nowMs + delay;
  const errorCode = safeTelegramErrorCode(result, reason);
  const errorMessage = safeTelegramErrorMessage(reason);

  database.transaction(() => {
    database.prepare(`
      UPDATE order_reviews SET state=?, lease_until=NULL,
        next_attempt_at=?, last_error_code=?, last_error=?, updated_at=?
      WHERE id=? AND state='sending'
    `).run(nextState, nextState === 'failed' ? 0 : nextAttemptAt, errorCode, errorMessage, new Date().toISOString(), row.id);
    database.prepare(`
      UPDATE order_review_attempts SET status=?, finished_at=?, error_code=?, error_message=?
      WHERE id=? AND status='started'
    `).run(transientUnknown ? 'unknown' : 'rejected', new Date().toISOString(), errorCode, errorMessage, row.attemptId);
  }).immediate();

  return { processed: true, state: nextState, retryAt: nextState === 'failed' ? null : nextAttemptAt };
}

let workerTimer = null;
let workerBusy = false;

export function startOrderReviewOutbox(options = {}) {
  if (workerTimer) return workerTimer;
  const database = options.database || defaultDb;
  const send = options.send || tgSend;
  const tick = async () => {
    if (workerBusy) return;
    workerBusy = true;
    try {
      await processOrderReviewOutboxOnce({ database, send });
    } catch (error) {
      console.error('[order-reviews] outbox worker error:', error?.message || error);
    } finally {
      workerBusy = false;
    }
  };
  workerTimer = setInterval(tick, OUTBOX_INTERVAL_MS);
  workerTimer.unref?.();
  void tick();
  return workerTimer;
}

export function stopOrderReviewOutbox() {
  if (workerTimer) clearInterval(workerTimer);
  workerTimer = null;
}
