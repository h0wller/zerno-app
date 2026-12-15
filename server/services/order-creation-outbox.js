import { processOrderNotificationOnce, createOrderNotificationWorker } from './order-notification-worker.js';

const STAFF_ROLES = new Set(['cashier', 'admin', 'dispatch']);

export function enqueueOrderCreation(database, order, now = Date.now()) {
  if (!database.inTransaction) throw new Error('Creation notification requires a transaction');
  const buyer = database.prepare('SELECT id,tg FROM customers WHERE id=?').get(order.cid);
  if (!buyer) throw new Error('Order buyer missing');
  const insert = database.prepare(`
    INSERT INTO order_creation_outbox(order_id,customer_id,kind,created_at,next_attempt_at)
    VALUES(?,?,?,?,?)
  `);
  const seen = new Set(buyer.tg ? [String(buyer.tg)] : []);
  const staff = database.prepare("SELECT id,tg FROM customers WHERE role IN ('cashier','admin','dispatch') ORDER BY id").all();
  for (const recipient of staff) {
    const tg = recipient.tg ? String(recipient.tg) : '';
    if (tg && seen.has(tg)) continue;
    if (tg) seen.add(tg);
    insert.run(order.id, recipient.id, 'staff', now, now);
  }
  insert.run(order.id, buyer.id, 'customer', now, now);
}

// Recheck in the parent and immediately before invoking the provider in the child.
export function readCreationDeliveryOrder(database, { orderId, buyerId, recipientId, kind }) {
  const order = database.prepare("SELECT * FROM orders WHERE id=? AND cid=? AND status IN ('new','accept','cook','way')")
    .get(orderId, buyerId);
  if (!order) return null;
  const buyer = database.prepare('SELECT id,tg FROM customers WHERE id=?').get(buyerId);
  const recipient = database.prepare('SELECT id,tg,role FROM customers WHERE id=?').get(recipientId);
  if (!buyer || !recipient) return null;
  if (kind === 'customer') return recipient.id === buyer.id ? order : null;
  if (kind !== 'staff' || !STAFF_ROLES.has(recipient.role)) return null;
  if (buyer.tg && recipient.tg && String(buyer.tg) === String(recipient.tg)) return null;
  return order;
}

export async function processOrderCreationOutboxOnce({ database, send, render, clock = Date.now }) {
  return processOrderNotificationOnce({
    database, send, clock,
    resolve(row) {
      const current = database.prepare('SELECT cid FROM orders WHERE id=?').get(row.order_id);
      if (!current) return null;
      const guard = { orderId: row.order_id, buyerId: current.cid, recipientId: row.customer_id, kind: row.kind };
      const order = readCreationDeliveryOrder(database, guard);
      if (!order) return null;
      return { ...render(order, row.kind), guard: { ...guard, expectedStatus: order.status } };
    },
  }, 'order_creation_outbox');
}

const worker = createOrderNotificationWorker(processOrderCreationOutboxOnce, '[order-creation-outbox]');
export function startOrderCreationOutbox(options) { worker.start(options); }
export function stopOrderCreationOutbox() { worker.stop(); }
