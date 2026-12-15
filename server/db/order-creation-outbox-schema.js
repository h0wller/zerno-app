// Queue contains identifiers and delivery state only, not notification bodies.
export function initOrderCreationOutboxSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS order_creation_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      buyer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('staff','customer')),
      state TEXT NOT NULL DEFAULT 'queued'
        CHECK(state IN ('queued','sending','retry','accepted','partial','failed','skipped')),
      created_at INTEGER NOT NULL,
      next_attempt_at INTEGER NOT NULL,
      lease_until INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER,
      outcome TEXT,
      UNIQUE(order_id, customer_id, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_order_creation_outbox_pending
      ON order_creation_outbox(state,next_attempt_at,id);
    CREATE INDEX IF NOT EXISTS idx_order_creation_outbox_customer
      ON order_creation_outbox(customer_id);
    CREATE INDEX IF NOT EXISTS idx_order_creation_outbox_buyer
      ON order_creation_outbox(buyer_id);
  `);
}
