// Durable order-status events contain identifiers only, never message text or tokens.
export function initOrderStatusOutboxSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS order_status_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      order_status TEXT NOT NULL CHECK(order_status IN ('accept','cook','way','done','cancel')),
      review_state TEXT,
      state TEXT NOT NULL DEFAULT 'queued'
        CHECK(state IN ('queued','sending','retry','accepted','partial','failed','skipped')),
      created_at INTEGER NOT NULL,
      next_attempt_at INTEGER NOT NULL,
      lease_until INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER,
      outcome TEXT,
      UNIQUE(order_id, order_status)
    );
    CREATE INDEX IF NOT EXISTS idx_order_status_outbox_pending
      ON order_status_outbox(state,next_attempt_at,id);
    CREATE INDEX IF NOT EXISTS idx_order_status_outbox_customer
      ON order_status_outbox(customer_id);
  `);
}
