// server/services/fcm.js
// Firebase Cloud Messaging: safe per-token delivery diagnostics.

import { initializeApp, cert } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { db } from '../db/connection.js';

let fcmReady = false;

if (process.env.FIREBASE_SA) {
  try {
    initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SA)) });
    fcmReady = true;
  } catch {
    console.error('[fcm] initialization failed');
  }
}

const SAFE_FCM_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
  'messaging/mismatched-credential',
  'messaging/third-party-auth-error',
  'messaging/quota-exceeded',
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
  'messaging/server-unavailable',
  'messaging/internal-error',
  'messaging/unknown-error',
  'app/invalid-credential',
  'app/no-app',
]);

const INVALID_REGISTRATION_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

const RETRYABLE_FCM_CODES = new Set([
  'messaging/quota-exceeded',
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
  'messaging/server-unavailable',
  'messaging/internal-error',
  'messaging/unknown-error',
]);

function safeFcmCode(error) {
  try {
    const code = error?.code;
    return typeof code === 'string' && SAFE_FCM_CODES.has(code)
      ? code
      : 'FCM_SEND_FAILED';
  } catch {
    return 'FCM_SEND_FAILED';
  }
}

function fcmError(code) {
  return {
    channel: 'fcm',
    code,
    retryable: RETRYABLE_FCM_CODES.has(code),
  };
}

function deliveryStatus(sent, failed) {
  if (sent > 0 && failed > 0) return 'partial';
  if (sent > 0) return 'accepted';
  if (failed > 0) return 'failed';
  return 'unavailable';
}

export function createFcmSender({
  database = db,
  isReady = () => fcmReady,
  getMessagingClient = () => getMessaging(),
} = {}) {
  return async function sendFcm(cid, title, body, authorizeDelivery) {
    if (!isReady()) {
      return {
        status: 'unavailable',
        reason: 'not_configured',
        attempted: 0,
        sent: 0,
        failed: 0,
        errors: [],
      };
    }

    let rows;
    try {
      rows = database.prepare('SELECT token FROM fcm WHERE cid=?').all(cid);
    } catch {
      console.error('[fcm] token lookup failed');
      return {
        status: 'failed',
        reason: 'token_lookup_failed',
        attempted: 0,
        sent: 0,
        failed: 1,
        errors: [fcmError('FCM_TOKEN_LOOKUP_FAILED')],
      };
    }

    if (!rows.length) {
      return {
        status: 'unavailable',
        reason: 'no_token',
        attempted: 0,
        sent: 0,
        failed: 0,
        errors: [],
      };
    }

    let messaging;
    try {
      messaging = getMessagingClient();
    } catch (error) {
      const code = safeFcmCode(error);
      console.error('[fcm] messaging client unavailable:', code);
      return {
        status: 'failed',
        reason: 'client_unavailable',
        attempted: 0,
        sent: 0,
        failed: 1,
        errors: [fcmError(code)],
      };
    }

    let sent = 0;
    let failed = 0;
    const errors = [];

    let attempted = 0;
    for (const row of rows) {
      if (authorizeDelivery && !authorizeDelivery()) break;
      // A token may have been reassigned while an earlier provider call was pending.
      // Check the exact current binding, not merely the recipient's account role.
      try {
        if (!database.prepare('SELECT 1 FROM fcm WHERE cid=? AND token=?').get(cid, row.token)) continue;
      } catch {
        console.error('[fcm] token ownership lookup failed');
        failed++;
        errors.push(fcmError('FCM_TOKEN_LOOKUP_FAILED'));
        break;
      }
      attempted++;
      try {
        await messaging.send({
          token: row.token,
          notification: { title, body },
        });
        sent++;
      } catch (error) {
        failed++;
        const code = safeFcmCode(error);
        errors.push(fcmError(code));

        if (INVALID_REGISTRATION_CODES.has(code)) {
          try {
            // Token ownership can change during delivery; only delete the row
            // that still belongs to this customer.
            database.prepare('DELETE FROM fcm WHERE cid=? AND token=?').run(cid, row.token);
          } catch {
            console.error('[fcm] invalid token cleanup failed');
          }
        }
      }
    }

    return {
      status: deliveryStatus(sent, failed),
      attempted,
      sent,
      failed,
      errors: errors.slice(0, 5),
    };
  };
}

export const sendFcm = createFcmSender();
