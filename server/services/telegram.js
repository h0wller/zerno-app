// server/services/telegram.js
// Сервис Telegram: константы, tgSend, tgEnsureWebhook
// appKb остаётся в server.js (module-09)

// Боевой токен — TELEGRAM_BOT_TOKEN. TEST_TOKEN используем только вне production.
export const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN ||
  (process.env.NODE_ENV !== 'production' ? (process.env.TEST_TOKEN || '') : '');
export const TG_CHANNEL = process.env.TG_CHANNEL_ID || '';
export const TG_BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || 'and_coffee_bot';
export const TG_WEBHOOK_SECRET = process.env.TG_WEBHOOK_SECRET || '';
export const PUBLIC_URL = String(process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '')).replace(/\/+$/, '');
export const APP_URL = PUBLIC_URL || 'https://friday.andcoffee.online';

export function escapeTelegramHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function telegramHtmlToPlainText(value) {
  const newline = String.fromCharCode(10);
  return String(value || '')
    .replace(/<br[^>]*>/gi, newline)
    .replaceAll('</p>', newline)
    .replaceAll('</div>', newline)
    .replaceAll('</li>', newline)
    .replace(/<[^>]*>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

const NETWORK_DIAGNOSTIC_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'EAI_FAIL',
  'EHOSTUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ENOTFOUND',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UND_ERR_ABORTED',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const NETWORK_DIAGNOSTIC_SYSCALLS = new Set([
  'connect',
  'getaddrinfo',
  'lookup',
  'read',
  'socket',
  'write',
]);

const NETWORK_DIAGNOSTIC_NAMES = new Set([
  'AbortError',
  'AggregateError',
  'DOMException',
  'Error',
  'FetchError',
  'SocketError',
  'TimeoutError',
  'TypeError',
]);

const MAX_DIAGNOSTIC_DEPTH = 4;
const MAX_DIAGNOSTIC_NODES = 16;
const MAX_AGGREGATE_ERRORS = 4;

function readErrorProperty(value, property) {
  try {
    return value?.[property];
  } catch {
    return undefined;
  }
}

function isArraySafely(value) {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function getNetworkErrorDiagnostics(error) {
  const seen = new Set();
  const records = [];

  function visit(value, depth = 0) {
    if (
      !value
      || (typeof value !== 'object' && typeof value !== 'function')
      || depth > MAX_DIAGNOSTIC_DEPTH
      || records.length >= MAX_DIAGNOSTIC_NODES
      || seen.has(value)
    ) return;

    seen.add(value);

    // Read each potentially hostile property once. A throwing getter or Proxy trap
    // must not escape the error-normalization path.
    const record = {
      name: readErrorProperty(value, 'name'),
      code: readErrorProperty(value, 'code'),
      syscall: readErrorProperty(value, 'syscall'),
      hostname: readErrorProperty(value, 'hostname'),
      cause: readErrorProperty(value, 'cause'),
      errors: readErrorProperty(value, 'errors'),
    };
    records.push(record);

    visit(record.cause, depth + 1);

    if (isArraySafely(record.errors)) {
      const length = readErrorProperty(record.errors, 'length');
      const count = Number.isSafeInteger(length)
        ? Math.min(length, MAX_AGGREGATE_ERRORS)
        : 0;
      for (let index = 0; index < count; index += 1) {
        visit(readErrorProperty(record.errors, String(index)), depth + 1);
      }
    }
  }

  try {
    visit(error);
  } catch {
    // Diagnostics are best-effort; the caller must still receive a safe result.
  }

  const uniqueAllowed = (property, allowlist) => [
    ...new Set(records
      .map(record => record[property])
      .filter(value => typeof value === 'string' && allowlist.has(value))),
  ].slice(0, 4);

  const outerName = records[0]?.name;
  const codes = uniqueAllowed('code', NETWORK_DIAGNOSTIC_CODES);
  const syscalls = uniqueAllowed('syscall', NETWORK_DIAGNOSTIC_SYSCALLS);
  const hostnames = [
    ...new Set(records
      .map(record => record.hostname)
      .filter(value => value === 'api.telegram.org')),
  ];

  return {
    name: typeof outerName === 'string' && NETWORK_DIAGNOSTIC_NAMES.has(outerName)
      ? outerName
      : 'Error',
    codes,
    syscalls,
    hostnames,
    timedOut: records.some(record => (
      record.name === 'TimeoutError'
      || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']
        .includes(record.code)
    )),
  };
}

export async function tgSend(chatId, text, kb, authorizeDelivery) { // [tg-logging-v1]
  const token = TG_TOKEN;
  if (!token) return { ok: false, reason: 'no_token' };
  if (!chatId) return { ok: false, reason: 'no_chat' };

  if (TG_CHANNEL && String(chatId) === String(TG_CHANNEL) &&
      process.env.NODE_ENV !== 'production' && !process.env.TELEGRAM_FORCE_SEND) {
    console.log('[tg-dev-skip channel]:', String(text).slice(0, 70));
    return { ok: true, skipped: 'dev_channel' };
  }

  const TG_MAX = 4096;
  let html = String(text);
  let parseMode = 'HTML';
  if (html.length > TG_MAX) {
    // Never cut through an HTML tag/entity. Long messages fall back to readable plain text.
    html = telegramHtmlToPlainText(html);
    parseMode = null;
  }
  if (html.length > TG_MAX) html = html.slice(0, TG_MAX - 1) + '…';

  const send = async (message, mode) => {
    const body = { chat_id: chatId, text: message };
    if (mode) body.parse_mode = mode;
    if (kb) body.reply_markup = kb;
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json().catch(() => ({}));
    return { response, result, payload: body };
  };

  try {
    if (authorizeDelivery && !authorizeDelivery()) return { ok: false, reason: 'delivery_not_authorized' };
    let sent = await send(html, parseMode);
    const description = String(sent.result?.description || '');
    const parseError = /can't parse entities|can't find end of the entity|unsupported start tag|unsupported end tag/i.test(description);
    if ((!sent.response.ok || !sent.result?.ok) && parseMode === 'HTML' && parseError) {
      let plain = telegramHtmlToPlainText(html);
      if (plain.length > TG_MAX) plain = plain.slice(0, TG_MAX - 1) + '…';
      if (authorizeDelivery && !authorizeDelivery()) return { ok: false, reason: 'delivery_not_authorized' };
      sent = await send(plain, null);
      if (sent.response.ok && sent.result?.ok) {
        return { ok: true, messageId: sent.result.result?.message_id ?? null, parseModeFallback: true };
      }
    }
    if (!sent.response.ok || !sent.result?.ok) {
      const responseStatus = Number(sent.response.status);
      const statusCode = Number.isInteger(responseStatus) && responseStatus >= 400 && responseStatus <= 599
        ? responseStatus
        : 502;
      const retryAfterValue = Number(sent.result?.parameters?.retry_after);
      const retryAfter = Number.isSafeInteger(retryAfterValue) && retryAfterValue >= 0
        ? Math.min(retryAfterValue, 6 * 60 * 60)
        : 0;
      console.error('[tg] tgSend API ERR', 'TELEGRAM_HTTP_' + statusCode);
      return {
        ok: false,
        reason: 'telegram_api_error',
        code: statusCode,
        retryAfter,
        error: 'Telegram Bot API request failed'
      };
    }
    return { ok: true, messageId: sent.result.result?.message_id ?? null, plainFallback: !parseMode };
  } catch (error) {
    const diagnostics = getNetworkErrorDiagnostics(error);
    console.error('[tg] tgSend NETWORK ERR', JSON.stringify(diagnostics));
    return {
      ok: false,
      reason: 'network_error',
      code: diagnostics.timedOut ? 'ETIMEDOUT' : (diagnostics.codes[0] || 'FETCH_FAILED'),
      error: 'Telegram network request failed'
    };
  }
}

export async function tgEnsureWebhook() {
  if (!TG_TOKEN || !PUBLIC_URL) { console.log('[tg] webhook пропущен: нет TOKEN или PUBLIC_URL'); return; }
  const want = PUBLIC_URL + '/api/tg/webhook';
  try {
    const info = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/getWebhookInfo`).then(r => r.json());
    // [tg-ensure-webhook-allowed-updates-v1]
    const hasUpdates = Array.isArray(info.result?.allowed_updates) &&
      ['message', 'callback_query', 'edited_message'].every(x => info.result.allowed_updates.includes(x));
    // Секрет Telegram не показывает, поэтому при заданном секрете переустанавливаем вебхук каждый запуск.
    if (!TG_WEBHOOK_SECRET && info.ok && info.result && info.result.url === want && hasUpdates) { console.log('[tg] webhook уже наш и актуален:', want); return; }
    const body = { url: want, allowed_updates: ['message', 'callback_query', 'edited_message'] };
    if (TG_WEBHOOK_SECRET) body.secret_token = TG_WEBHOOK_SECRET;
    const set = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/setWebhook`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
    console.log('[tg] setWebhook:', set.ok ? 'ok' : 'request rejected');
  } catch { console.log('[tg] webhook ensure error: request failed'); }
}