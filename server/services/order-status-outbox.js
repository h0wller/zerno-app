const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 6;
const MAX_AGE_MS = 24 * 60 * 60_000;
const RETENTION_MS = 7 * 24 * 60 * 60_000;
const INTERVAL_MS = 2_000;

// Call only inside the same transaction as the order status mutation.
// Historical orders can lack a live customer; such orders have no recipient.
export function enqueueOrderStatus(database, order, reviewState, now = Date.now()) {
  if (!database.inTransaction) throw new Error('Status notification requires a transaction');
  database.prepare(`
    INSERT INTO order_status_outbox(order_id,customer_id,order_status,review_state,created_at,next_attempt_at)
    SELECT ?,id,?,?,?,? FROM customers WHERE id=?
  `).run(order.id, order.status, reviewState || null, now, now, order.cid);
}

function claim(database, now) {
  return database.transaction(() => {
    database.prepare(`
      UPDATE order_status_outbox
      SET state='retry', lease_until=NULL, next_attempt_at=?, outcome='lease_expired'
      WHERE state='sending' AND lease_until<=?
    `).run(now, now);
    database.prepare(`
      UPDATE order_status_outbox
      SET state='failed',finished_at=?,outcome='expired',lease_until=NULL
      WHERE state IN ('queued','retry') AND (created_at<=? OR attempts>=?)
    `).run(now, now - MAX_AGE_MS, MAX_ATTEMPTS);
    database.prepare('DELETE FROM order_status_outbox WHERE finished_at<=?').run(now - RETENTION_MS);
    const row = database.prepare(`
      SELECT * FROM order_status_outbox
      WHERE state IN ('queued','retry') AND next_attempt_at<=?
      ORDER BY next_attempt_at,id LIMIT 1
    `).get(now);
    if (!row) return null;
    database.prepare(`
      UPDATE order_status_outbox SET state='sending',attempts=attempts+1,lease_until=? WHERE id=?
    `).run(now + LEASE_MS, row.id);
    return { ...row, attempts: row.attempts + 1 };
  }).immediate();
}

function complete(database, row, state, outcome, now) {
  const retry = state === 'retry';
  const next = retry ? now + Math.min(60 * 60_000, 30_000 * 2 ** (row.attempts - 1)) : 0;
  database.prepare(`
    UPDATE order_status_outbox SET state=?,outcome=?,next_attempt_at=?,lease_until=NULL,finished_at=?
    WHERE id=? AND state='sending' AND attempts=?
  `).run(state, outcome, next, retry ? null : now, row.id, row.attempts);
}

export async function processOrderStatusOutboxOnce({ database, send, render, clock = Date.now }) {
  const row = claim(database, clock());
  if (!row) return false;
  // Do not deliver a stale status or an order reassigned to another recipient.
  const order = database.prepare('SELECT * FROM orders WHERE id=? AND cid=? AND status=?')
    .get(row.order_id, row.customer_id, row.order_status);
  if (!order) {
    complete(database, row, 'skipped', 'superseded_or_missing', clock());
    return true;
  }
  let result;
  try {
    const { notification, keyboard } = render(order, row.review_state);
    result = await send(row.customer_id, notification, keyboard);
  } catch {
    // A provider exception may have occurred after acceptance. Retrying is best effort.
    result = { status: 'failed', errors: [{ retryable: true }] };
  }
  const status = result?.status;
  if (status === 'accepted' || status === 'partial') {
    // Do not replay a successful channel to compensate for a different failed channel.
    complete(database, row, status, status, clock());
  } else if (status === 'unavailable') {
    complete(database, row, 'skipped', 'unavailable', clock());
  } else {
    const retryable = result?.reason === 'customer_lookup_failed'
      || (Array.isArray(result?.errors) && result.errors.some(error => error?.retryable === true));
    const retry = retryable && row.attempts < MAX_ATTEMPTS && clock() - row.created_at < MAX_AGE_MS;
    complete(database, row, retry ? 'retry' : 'failed', retryable ? 'transient_failure' : 'permanent_failure', clock());
  }
  return true;
}

let timer = null;
let busy = false;

export function startOrderStatusOutbox(options) {
  if (timer) return;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await processOrderStatusOutboxOnce(options);
    } catch {
      console.error('[order-status-outbox] worker failure');
    } finally {
      busy = false;
    }
  };
  timer = setInterval(tick, options.intervalMs ?? INTERVAL_MS);
  timer.unref?.();
  void tick();
}

export function stopOrderStatusOutbox() {
  if (timer) clearInterval(timer);
  timer = null;
}
