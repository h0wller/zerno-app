import { processOrderNotificationOnce, createOrderNotificationWorker } from './order-notification-worker.js';

export function enqueueOrderEta(database, order, minutes, comment, now = Date.now()) {
  if (!database.inTransaction) throw new Error('ETA notification requires a transaction');
  database.prepare(`
    INSERT INTO order_eta_outbox(order_id,customer_id,minutes,comment,created_at,next_attempt_at)
    SELECT ?,id,?,?,?,? FROM customers WHERE id=?
  `).run(order.id, minutes, comment, now, now, order.cid);
}

// The newest revision wins even when the dispatcher sets the same minutes
// again with a different reason. The order's updated timestamp is not a revision:
// unrelated status changes also update it.
export function readEtaDeliveryOrder(database, { orderId, recipientId, eventId }) {
  return database.prepare(`
    SELECT o.id,o.no,o.cid,o.status,e.minutes,e.comment
    FROM order_eta_outbox e
    JOIN orders o ON o.id=e.order_id AND o.cid=e.customer_id
    JOIN customers c ON c.id=e.customer_id
    WHERE e.id=? AND e.order_id=? AND e.customer_id=?
      AND o.status IN ('new','accept','cook','way')
      AND o.eta='+' || e.minutes || ' мин'
      AND NOT EXISTS (SELECT 1 FROM order_eta_outbox newer WHERE newer.order_id=e.order_id AND newer.id>e.id)
  `).get(eventId, orderId, recipientId) || null;
}

export async function processOrderEtaOutboxOnce({ database, send, render, clock = Date.now }) {
  return processOrderNotificationOnce({
    database, send, clock,
    resolve(row) {
      const guard = { kind: 'eta', orderId: row.order_id, recipientId: row.customer_id, eventId: row.id };
      const order = readEtaDeliveryOrder(database, guard);
      return order ? { ...render(order, order.minutes, order.comment), guard } : null;
    },
  }, 'order_eta_outbox');
}

const worker = createOrderNotificationWorker(processOrderEtaOutboxOnce, '[order-eta-outbox]');
export function startOrderEtaOutbox(options) { worker.start(options); }
export function stopOrderEtaOutbox() { worker.stop(); }
