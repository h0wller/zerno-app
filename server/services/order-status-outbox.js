import { processOrderNotificationOnce, createOrderNotificationWorker } from './order-notification-worker.js';

// Call only inside the same transaction as the order status mutation.
// Historical orders can lack a live customer; such orders have no recipient.
export function enqueueOrderStatus(database, order, reviewState, now = Date.now()) {
  if (!database.inTransaction) throw new Error('Status notification requires a transaction');
  database.prepare(`
    INSERT INTO order_status_outbox(order_id,customer_id,order_status,review_state,created_at,next_attempt_at)
    SELECT ?,id,?,?,?,? FROM customers WHERE id=?
  `).run(order.id, order.status, reviewState || null, now, now, order.cid);
}

export async function processOrderStatusOutboxOnce({ database, send, render, clock = Date.now }) {
  return processOrderNotificationOnce({
    database, send, clock,
    resolve(row) {
      const order = database.prepare('SELECT * FROM orders WHERE id=? AND cid=? AND status=?')
        .get(row.order_id, row.customer_id, row.order_status);
      return order ? render(order, row.review_state) : null;
    },
  }, 'order_status_outbox');
}

const worker = createOrderNotificationWorker(processOrderStatusOutboxOnce, '[order-status-outbox]');

export function startOrderStatusOutbox(options) { worker.start(options); }
export function stopOrderStatusOutbox() { worker.stop(); }
