const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 6;
const MAX_AGE_MS = 24 * 60 * 60_000;
const RETENTION_MS = 7 * 24 * 60 * 60_000;
const INTERVAL_MS = 2_000;

// Table selection is internal and constrained to schema-owned queues.
const TABLES = new Set(['order_status_outbox', 'order_creation_outbox', 'order_eta_outbox']);

function claim(database, now, table) {
  return database.transaction(() => {
    database.prepare(`
      UPDATE ${table}
      SET state='retry', lease_until=NULL, next_attempt_at=?, outcome='lease_expired'
      WHERE state='sending' AND lease_until<=?
    `).run(now, now);
    database.prepare(`
      UPDATE ${table}
      SET state='failed',finished_at=?,outcome='expired',lease_until=NULL
      WHERE state IN ('queued','retry') AND (created_at<=? OR attempts>=?)
    `).run(now, now - MAX_AGE_MS, MAX_ATTEMPTS);
    database.prepare(`DELETE FROM ${table} WHERE finished_at<=?`).run(now - RETENTION_MS);
    const row = database.prepare(`
      SELECT * FROM ${table}
      WHERE state IN ('queued','retry') AND next_attempt_at<=?
      ORDER BY next_attempt_at,id LIMIT 1
    `).get(now);
    if (!row) return null;
    database.prepare(`
      UPDATE ${table} SET state='sending',attempts=attempts+1,lease_until=? WHERE id=?
    `).run(now + LEASE_MS, row.id);
    return { ...row, attempts: row.attempts + 1 };
  }).immediate();
}

function complete(database, row, state, outcome, now, table) {
  const retry = state === 'retry';
  const next = retry ? now + Math.min(60 * 60_000, 30_000 * 2 ** (row.attempts - 1)) : 0;
  database.prepare(`
    UPDATE ${table} SET state=?,outcome=?,next_attempt_at=?,lease_until=NULL,finished_at=?
    WHERE id=? AND state='sending' AND attempts=?
  `).run(state, outcome, next, retry ? null : now, row.id, row.attempts);
}

export async function processOrderNotificationOnce({ database, send, resolve, clock = Date.now }, table) {
  if (!TABLES.has(table)) throw new Error('Unknown order notification queue');
  const row = claim(database, clock(), table);
  if (!row) return false;
  let result;
  try {
    const delivery = resolve(row);
    if (!delivery) {
      complete(database, row, 'skipped', 'superseded_or_missing', clock(), table);
      return true;
    }
    result = await send(row.customer_id, delivery.notification, delivery.keyboard, delivery.guard);
  } catch {
    // A provider exception may have occurred after acceptance. Retrying is best effort.
    result = { status: 'failed', errors: [{ retryable: true }] };
  }
  const status = result?.status;
  if (status === 'accepted' || status === 'partial') {
    // Do not replay a successful channel to compensate for a different failed channel.
    complete(database, row, status, status, clock(), table);
  } else if (status === 'unavailable') {
    complete(database, row, 'skipped', 'unavailable', clock(), table);
  } else {
    const retryable = result?.reason === 'customer_lookup_failed'
      || (Array.isArray(result?.errors) && result.errors.some(error => error?.retryable === true));
    const retry = retryable && row.attempts < MAX_ATTEMPTS && clock() - row.created_at < MAX_AGE_MS;
    complete(database, row, retry ? 'retry' : 'failed', retryable ? 'transient_failure' : 'permanent_failure', clock(), table);
  }
  return true;
}

export function createOrderNotificationWorker(processOnce, label) {
  let timer = null;
  let busy = false;
  return {
    start(options) {
      if (timer) return;
      const tick = async () => {
        if (busy) return;
        busy = true;
        try {
          await processOnce(options);
        } catch {
          console.error(label + ' worker failure');
        } finally {
          busy = false;
        }
      };
      timer = setInterval(tick, options.intervalMs ?? INTERVAL_MS);
      timer.unref?.();
      void tick();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
