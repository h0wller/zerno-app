import { initVapid } from '../db/seed.js';
import { db } from '../db/connection.js';
import { readCreationDeliveryOrder } from './order-creation-outbox.js';
import { createPushSender, sendPush } from './push.js';

// The parent has initialized the shared DB. VAPID configuration is process-local.
process.once('disconnect', () => process.exit(1));
process.once('message', async ({ cid, notification, keyboard, guard }) => {
  try {
    initVapid();
    let result;
    if (guard) {
      const order = cid === guard.recipientId ? readCreationDeliveryOrder(db, guard) : null;
      if (!order) result = { status: 'unavailable', reason: 'recipient_or_order_changed' };
      else if (order.status !== guard.expectedStatus) result = { status: 'failed', errors: [{ code: 'ORDER_STATUS_CHANGED', retryable: true }] };
    }
    if (!result) {
      if (guard) {
        // Latch revocation for the remainder of this attempt; recheck before each provider request.
        let authorized = true;
        const authorizeDelivery = () => {
          if (authorized) {
            try {
              authorized = Boolean(readCreationDeliveryOrder(db, guard));
            } catch {
              authorized = false;
            }
          }
          return authorized;
        };
        result = await createPushSender({ authorizeDelivery })(cid, notification, keyboard);
      } else {
        result = await sendPush(cid, notification, keyboard);
      }
    }
    if (!process.connected) process.exit(1);
    process.send(result, error => process.exit(error ? 1 : 0));
  } catch {
    process.exit(1);
  }
});
