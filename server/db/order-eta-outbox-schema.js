// Durable ETA revisions. Persist only the bounded reason and identifiers.
export function initOrderEtaOutboxSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS order_eta_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 180),
      comment TEXT NOT NULL DEFAULT '' CHECK(length(comment)<=140),
      state TEXT NOT NULL DEFAULT 'queued'
        CHECK(state IN ('queued','sending','retry','accepted','partial','failed','skipped')),
      created_at INTEGER NOT NULL,
      next_attempt_at INTEGER NOT NULL,
      lease_until INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER,
      outcome TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_order_eta_outbox_pending ON order_eta_outbox(state,next_attempt_at,id);
    CREATE INDEX IF NOT EXISTS idx_order_eta_outbox_order ON order_eta_outbox(order_id,id);
    CREATE INDEX IF NOT EXISTS idx_order_eta_outbox_customer ON order_eta_outbox(customer_id);
  `);
}
