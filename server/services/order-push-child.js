import { initVapid } from '../db/seed.js';
import { sendPush } from './push.js';

// The parent has initialized the shared DB. VAPID configuration is process-local.
process.once('disconnect', () => process.exit(1));
process.once('message', async ({ cid, notification, keyboard }) => {
  try {
    initVapid();
    const result = await sendPush(cid, notification, keyboard);
    if (!process.connected) process.exit(1);
    process.send(result, error => process.exit(error ? 1 : 0));
  } catch {
    process.exit(1);
  }
});
