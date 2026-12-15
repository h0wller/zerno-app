// server/services/push.js
// Unified fan-out: Telegram HTML, Web Push and FCM plain text.
// Provider handoff is not proof that a device displayed or a person read a message.

import { createRequire } from 'node:module';
import { ECDH } from 'node:crypto';
import { db } from '../db/connection.js';
import { tgSend, escapeTelegramHtml } from './telegram.js';
import { sendFcm } from './fcm.js';

const require = createRequire(import.meta.url);
const { sendNotification } = require('web-push');

const TELEGRAM_NETWORK_CODES = new Set([
  'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND',
  'ECONNREFUSED', 'FETCH_FAILED',
]);
const FCM_CODES = new Set([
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
  'FCM_SEND_FAILED',
  'FCM_TOKEN_LOOKUP_FAILED',
]);

function deliveryStatus(sent, failed) {
  if (sent > 0 && failed > 0) return 'partial';
  if (sent > 0) return 'accepted';
  if (failed > 0) return 'failed';
  return 'unavailable';
}

function safeTelegramError(result) {
  let code = 'TELEGRAM_SEND_FAILED';
  let retryable = false;

  try {
    const candidate = result?.code;
    const numeric = Number(candidate);
    if (Number.isInteger(numeric) && numeric >= 400 && numeric <= 599) {
      code = 'TELEGRAM_HTTP_' + numeric;
      retryable = numeric === 408 || numeric === 429 || numeric >= 500;
    } else if (typeof candidate === 'string' && TELEGRAM_NETWORK_CODES.has(candidate)) {
      code = candidate;
      retryable = true;
    }
  } catch {
    // Provider error objects are untrusted; never inspect their message/body.
  }

  return { channel: 'telegram', code, retryable };
}

function safeFcmErrors(errors) {
  if (!Array.isArray(errors)) return [];
  return errors.slice(0, 5).map(error => {
    let code = 'FCM_SEND_FAILED';
    let retryable = false;
    try {
      if (typeof error?.code === 'string' && FCM_CODES.has(error.code)) {
        code = error.code;
        retryable = new Set([
          'messaging/quota-exceeded',
          'messaging/message-rate-exceeded',
          'messaging/device-message-rate-exceeded',
          'messaging/server-unavailable',
          'messaging/internal-error',
          'messaging/unknown-error',
        ]).has(code);
      }
    } catch {
      // Ignore hostile or malformed provider error objects.
    }
    return { channel: 'fcm', code, retryable };
  });
}

function isCanonicalBase64Url(value, expectedLength, minimumLength = expectedLength) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value
    && decoded.length >= minimumLength
    && (expectedLength === null || decoded.length === expectedLength);
}

function isValidWebPushSubscription(subscription) {
  if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription)) return false;
  if (typeof subscription.endpoint !== 'string' || !subscription.endpoint.trim()) return false;

  let endpoint;
  try {
    endpoint = new URL(subscription.endpoint);
  } catch {
    return false;
  }
  if (endpoint.protocol !== 'https:' || !endpoint.hostname || endpoint.username || endpoint.password) {
    return false;
  }

  const keys = subscription.keys;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) return false;
  const publicKey = keys.p256dh;
  const authSecret = keys.auth;
  if (!isCanonicalBase64Url(publicKey, 65)) return false;
  const decodedPublicKey = Buffer.from(publicKey, 'base64url');
  try {
    // Validate the actual uncompressed P-256 point, not just its length/prefix.
    ECDH.convertKey(decodedPublicKey, 'prime256v1', undefined, undefined, 'uncompressed');
  } catch {
    return false;
  }
  return isCanonicalBase64Url(authSecret, null, 16);
}

function safeWebPushFailure(error) {
  let statusCode = 0;
  try {
    const value = error?.statusCode;
    if (Number.isInteger(Number(value))) statusCode = Number(value);
  } catch {
    // Ignore hostile error accessors.
  }

  if (statusCode === 404 || statusCode === 410) {
    return { code: 'WEB_PUSH_GONE', retryable: false, removeSubscription: true };
  }
  if (statusCode === 401 || statusCode === 403) {
    return { code: 'WEB_PUSH_AUTH_ERROR', retryable: false, removeSubscription: false };
  }
  if (statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500) {
    return { code: 'WEB_PUSH_TRANSIENT_ERROR', retryable: true, removeSubscription: false };
  }
  if (statusCode >= 400 && statusCode < 500) {
    return { code: 'WEB_PUSH_REJECTED', retryable: false, removeSubscription: false };
  }
  return { code: 'WEB_PUSH_TRANSPORT_ERROR', retryable: true, removeSubscription: false };
}

function normalizeFcmResult(value) {
  const count = candidate => {
    const parsed = Number(candidate);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  };
  const sent = count(value?.sent);
  const failed = count(value?.failed);
  const attempted = Math.max(count(value?.attempted), sent + failed);
  const status = sent > 0
    ? (failed > 0 ? 'partial' : 'accepted')
    : (failed > 0 ? 'failed' : (value?.status === 'skipped' ? 'skipped' : 'unavailable'));
  const safeReasons = new Set(['not_configured', 'no_token', 'token_lookup_failed', 'client_unavailable']);

  return {
    ok: sent > 0,
    status,
    reason: sent > 0 ? undefined : 'not_delivered',
    diagnosticReason: safeReasons.has(value?.reason) ? value.reason : undefined,
    attempted,
    sent,
    failed,
    errors: safeFcmErrors(value?.errors),
  };
}

function summarizeChannels(telegram, web, fcm) {
  const channelResults = [telegram, web, fcm];
  const accepted = channelResults.reduce((sum, channel) => sum + Number(channel.sent || 0), 0);
  const failed = channelResults.reduce((sum, channel) => sum + Number(channel.failed || 0), 0);
  const attempted = channelResults.reduce((sum, channel) => sum + Number(channel.attempted || 0), 0);
  const skipped = channelResults.filter(channel => channel.status === 'skipped').length;
  const unavailable = channelResults.filter(channel => channel.status === 'unavailable').length;
  const hasFailure = channelResults.some(channel => channel.status === 'failed' || channel.status === 'partial');
  const status = accepted > 0
    ? (hasFailure ? 'partial' : 'accepted')
    : (hasFailure ? 'failed' : 'unavailable');

  return {
    ok: accepted > 0,
    status,
    channels: { attempted, accepted, failed, skipped, unavailable, status },
  };
}

export async function sendTg(cid, title, htmlBody, markup, authorizeDelivery) {
  try {
    const customer = db.prepare('SELECT id, tg FROM customers WHERE id=?').get(cid);
    if (!customer || !customer.tg) return { ok: false, reason: 'no_tg' };
    const html = title
      ? escapeTelegramHtml(title) + (htmlBody ? String.fromCharCode(10) + htmlBody : '')
      : String(htmlBody || '');
    const result = await tgSend(customer.tg, html, markup, authorizeDelivery);
    if (!result?.ok) {
      console.error('[push] Telegram provider did not accept the message');
      return result || { ok: false, reason: 'empty_result' };
    }
    console.log('[push] Telegram API accepted message for customer');
    return result;
  } catch {
    console.error('[push] Telegram service failed');
    return { ok: false, reason: 'exception' };
  }
}

/**
 * Canonical form: sendPush(cid, { title, text, html }, markup?)
 * The legacy positional signature remains supported for maintenance scripts.
 * Optional dependencies are an explicit test seam; production uses module defaults.
 */
export function createPushSender({
  database = db,
  sendTelegram = sendTg,
  sendFcm: sendFcmMessage = sendFcm,
  sendNotification: sendWebPush = sendNotification,
  authorizeDelivery,
} = {}) {
  return async function sendPush(cid, notification, bodyOrMarkup, legacyMarkup, legacyTelegramBody) {
    try {
      const canonical = notification && typeof notification === 'object' && !Array.isArray(notification);
      const title = String(canonical ? notification.title || '' : notification || '');
      const text = String(canonical ? notification.text || '' : bodyOrMarkup || '');
      const html = String(canonical
        ? (notification.html === undefined ? escapeTelegramHtml(text) : notification.html)
        : (legacyTelegramBody === undefined ? escapeTelegramHtml(text) : legacyTelegramBody));
      const markup = canonical ? bodyOrMarkup : legacyMarkup;
      const skipTelegram = canonical && notification.skipTelegram === true;

      const initial = {
        ok: false,
        status: 'unavailable',
        telegram: null,
        web: null,
        fcm: null,
        channels: { attempted: 0, accepted: 0, failed: 0, skipped: 0, unavailable: 0, status: 'unavailable' },
        errors: [],
      };

      let customer;
      try {
        customer = database.prepare('SELECT tg, notify_tg, notify_web FROM customers WHERE id=?').get(cid);
      } catch {
        console.error('[push] customer lookup failed');
        return { ...initial, status: 'failed', reason: 'customer_lookup_failed' };
      }
      if (!customer) return { ...initial, reason: 'customer_not_found' };

      const wantTelegram = customer.notify_tg !== 0;
      const wantWeb = customer.notify_web !== 0;
      let telegram;

      if (authorizeDelivery && !authorizeDelivery()) {
        telegram = { ok: false, status: 'skipped', reason: 'delivery_not_authorized', attempted: 0, sent: 0, failed: 0, errors: [] };
      } else if (!wantTelegram) {
        telegram = { ok: false, status: 'skipped', reason: 'disabled', attempted: 0, sent: 0, failed: 0, errors: [] };
      } else if (skipTelegram) {
        telegram = { ok: false, status: 'skipped', reason: 'skipped_for_dedicated_flow', attempted: 0, sent: 0, failed: 0, errors: [] };
      } else if (!customer.tg) {
        telegram = { ok: false, status: 'unavailable', reason: 'no_tg', attempted: 0, sent: 0, failed: 0, errors: [] };
      } else {
        try {
          const response = await sendTelegram(cid, title, html, markup, authorizeDelivery);
          if (response?.ok && response?.skipped === 'dev_channel') {
            telegram = { ok: false, status: 'skipped', reason: 'dev_channel', attempted: 0, sent: 0, failed: 0, errors: [] };
          } else if (response?.ok) {
            telegram = { ok: true, status: 'accepted', attempted: 1, sent: 1, failed: 0, errors: [] };
          } else if (response?.reason === 'delivery_not_authorized') {
            telegram = { ok: false, status: 'skipped', reason: response.reason, attempted: 0, sent: 0, failed: 0, errors: [] };
          } else if (['no_tg', 'no_chat', 'no_token'].includes(response?.reason)) {
            telegram = { ok: false, status: 'unavailable', reason: response.reason, attempted: 0, sent: 0, failed: 0, errors: [] };
          } else {
            const error = safeTelegramError(response);
            telegram = { ok: false, status: 'failed', reason: 'telegram_delivery_failed', attempted: 1, sent: 0, failed: 1, errors: [error] };
          }
        } catch {
          telegram = {
            ok: false, status: 'failed', reason: 'telegram_delivery_failed',
            attempted: 1, sent: 0, failed: 1,
            errors: [{ channel: 'telegram', code: 'TELEGRAM_SEND_FAILED', retryable: true }],
          };
        }
      }

      let fcm;
      let web;

      if (authorizeDelivery && !authorizeDelivery()) {
        fcm = { ok: false, status: 'skipped', reason: 'delivery_not_authorized', attempted: 0, sent: 0, failed: 0, errors: [] };
        web = { ...fcm };
      } else if (!wantWeb) {
        fcm = { ok: false, status: 'skipped', reason: 'disabled', attempted: 0, sent: 0, failed: 0, errors: [] };
        web = { ok: false, status: 'skipped', reason: 'disabled', attempted: 0, sent: 0, failed: 0, errors: [] };
      } else {
        try {
          fcm = normalizeFcmResult(await sendFcmMessage(cid, title, text, authorizeDelivery));
        } catch {
          fcm = {
            ok: false, status: 'failed', reason: 'send_failed', attempted: 0, sent: 0, failed: 1,
            errors: [{ channel: 'fcm', code: 'FCM_SEND_FAILED', retryable: false }],
          };
        }

        let subscriptions;
        try {
          subscriptions = database.prepare('SELECT sub FROM subs WHERE cid=?').all(cid);
        } catch {
          subscriptions = null;
        }

        if (!subscriptions) {
          web = {
            ok: false, status: 'failed', reason: 'subscription_lookup_failed',
            attempted: 0, sent: 0, failed: 1,
            errors: [{ channel: 'web', code: 'WEB_PUSH_LOOKUP_FAILED', retryable: false }],
          };
        } else if (!subscriptions.length) {
          web = { ok: false, status: 'unavailable', reason: 'no_subscription', attempted: 0, sent: 0, failed: 0, errors: [] };
        } else {
          let sent = 0;
          let failed = 0;
          const errors = [];

          let attempted = 0;
          for (const row of subscriptions) {
            if (authorizeDelivery && !authorizeDelivery()) break;
            // Subscription registration can move the same stored subscription to another account.
            // Never send or clean up a stale binding from the earlier snapshot.
            try {
              if (!database.prepare('SELECT 1 FROM subs WHERE cid=? AND sub=?').get(cid, row.sub)) continue;
            } catch {
              console.error('[push] subscription ownership lookup failed');
              failed++;
              errors.push({ channel: 'web', code: 'WEB_PUSH_LOOKUP_FAILED', retryable: false });
              break;
            }
            attempted++;
            let subscription;
            try {
              subscription = JSON.parse(row.sub);
              if (!isValidWebPushSubscription(subscription)) {
                throw new Error('invalid subscription');
              }
            } catch {
              failed++;
              errors.push({ channel: 'web', code: 'WEB_PUSH_INVALID_SUBSCRIPTION', retryable: false });
              try {
                database.prepare('DELETE FROM subs WHERE cid=? AND sub=?').run(cid, row.sub);
              } catch {
                console.error('[push] malformed subscription cleanup failed');
              }
              continue;
            }

            try {
              await sendWebPush(subscription, JSON.stringify({ title, body: text }), { timeout: 15_000 });
              sent++;
            } catch (error) {
              failed++;
              const failure = safeWebPushFailure(error);
              errors.push({ channel: 'web', code: failure.code, retryable: failure.retryable });
              if (failure.removeSubscription) {
                try {
                  database.prepare('DELETE FROM subs WHERE cid=? AND sub=?').run(cid, row.sub);
                } catch {
                  console.error('[push] expired subscription cleanup failed');
                }
              }
            }
          }

          web = {
            ok: sent > 0,
            status: deliveryStatus(sent, failed),
            attempted,
            sent,
            failed,
            errors: errors.slice(0, 5),
          };
        }
      }

      const summary = summarizeChannels(telegram, web, fcm);
      const errors = [...telegram.errors, ...web.errors, ...fcm.errors].slice(0, 10);
      if (summary.status === 'partial' || summary.status === 'failed') {
        console.warn('[push] delivery outcome:', JSON.stringify({
          status: summary.status,
          channels: summary.channels,
          errors,
        }));
      }
      return {
        ...summary,
        telegram,
        web,
        fcm,
        errors,
      };
    } catch {
      // sendPush is also used by fire-and-forget order notifications.
      // Contain unexpected failures so no caller creates an unhandled rejection.
      console.error('[push] delivery orchestration failed');
      return {
        ok: false,
        status: 'failed',
        reason: 'push_delivery_failed',
        telegram: null,
        web: null,
        fcm: null,
        channels: { attempted: 1, accepted: 0, failed: 1, skipped: 0, unavailable: 0, status: 'failed' },
        errors: [{ channel: 'push', code: 'PUSH_SEND_FAILED', retryable: false }],
      };
    }
  };
}

export const sendPush = createPushSender();
