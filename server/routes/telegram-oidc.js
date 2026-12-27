import express from 'express';
import { randomBytes } from 'node:crypto';
import { beginTelegramOidc, discoverTelegramOidc, readTelegramOidcSettings, telegramOidcStatus } from '../domain/telegram-oidc.js';
import { createOidcGuestLifecycle, readOidcGuestName } from '../domain/telegram-oidc-guests.js';
import { reserveOtpClientAttempt } from '../utils/auth-rate-limits.js';

const COOKIE = '__Host-zerno-oidc';
const MAX_PENDING = 128;
const TTL_MS = 5 * 60_000;
const cookieOptions = Object.freeze({ secure: true, httpOnly: true, sameSite: 'lax', path: '/' });
const unavailable = { status: 'fallback', fallback: 'telegram-contact-or-otp' };

function configuredSettings() {
  // Independent ownership switch: valid credentials alone never enable.
  return process.env.TG_OIDC_NEW_GUEST_ENABLED === '1' ? readTelegramOidcSettings() : undefined;
}

function readBinding(req) {
  const values = String(req.headers.cookie || '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(COOKIE + '=')).map(part => part.slice(COOKIE.length + 1));
  return values.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(values[0]) ? values[0] : undefined;
}
// Browser-bound, bounded, in-memory continuation. This does not confer any
// access and is consumed only after a separately successful existing login.
const linkContinuations = new Map();
function pruneLinks() {
  for (const [key, row] of linkContinuations) if (row.expiresAt <= Date.now()) linkContinuations.delete(key);
}
export function bindTelegramAfterExistingLogin(req, res, customerId) {
  pruneLinks();
  const binding = readBinding(req);
  const row = linkContinuations.get(binding);
  if (!row) return false;
  linkContinuations.delete(binding);
  res.clearCookie(COOKIE, cookieOptions);
  try {
    if (req.body?.rememberTelegram !== true || req.get('origin') !== row.origin || !row.stillEnabled()) return false;
    return row.confirm(customerId) === true;
  } catch { return false; }
}

// Provider trust and settings are internal composition only; production
// uses fixed Telegram discovery. The separate local fixture supplies its own
// trusted configuration, never request-selected endpoint or issuer.
export function createTelegramOidcRouter({
  getSettings = configuredSettings,
  discover = discoverTelegramOidc,
  reserve = req => reserveOtpClientAttempt(req, 'oidc'),
  diagnostic = event => console.info('[telegram-oidc]', event),
} = {}) {
  const router = express.Router();
  const pending = new Map();
  // Coarse, fixed event names only. No account IDs, phone, callback query,
  // cookie, code, state, nonce, provider error or session body.
  function record(event) { try { diagnostic(event); } catch { /* telemetry must not affect login */ } }
  function prune() {
    for (const [key, row] of pending) {
      if (row.expiresAt <= Date.now()) pending.delete(key);
    }
  }
  function noStore(res) {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  }
  function reject(res, status = 400) {
    noStore(res);
    return res.status(status).json(unavailable);
  }
  function sameOrigin(req, settings) {
    return req.get('origin') === new URL(settings.redirectUri).origin;
  }
  function returnPage(res, settings, brand, outcome) {
    noStore(res);
    const target = new URL('/', settings.redirectUri);
    target.searchParams.set('brand', brand === 'delivery' ? 'delivery' : 'coffee');
    target.searchParams.set('oidc', outcome);
    return res.redirect(303, target.href);
  }

  router.get('/api/auth/telegram-oidc/status', (_req, res) => {
    noStore(res);
    res.json(telegramOidcStatus(!!getSettings()));
  });

  router.post('/api/auth/telegram-oidc/start', async (req, res) => {
    const settings = getSettings();
    if (!settings) return reject(res, 404);
    if (!sameOrigin(req, settings) || req.get('authorization')) return reject(res, 403);
    const { brand, consent, sharePhoneConsent, src, intent, name } = req.body || {};
    if (!['coffee', 'delivery'].includes(brand) || !['register', 'login'].includes(intent) || consent !== true || sharePhoneConsent !== true) return reject(res);
    const registrationName = intent === 'register' ? readOidcGuestName(name) : undefined;
    if (intent === 'register' && !registrationName) return reject(res);
    prune();
    try {
      if (!reserve(req)) return reject(res, 429);
    } catch { return reject(res, 503); }
    const previous = readBinding(req);
    if (previous) { pending.delete(previous); linkContinuations.delete(previous); }
    if (pending.size >= MAX_PENDING) return reject(res, 503);
    const binding = randomBytes(32).toString('base64url');
    const row = { brand, intent, name: registrationName, source: intent === 'register' && src === 'qr' ? 'qr' : '', expiresAt: Date.now() + TTL_MS, phase: 'starting' };
    pending.set(binding, row);
    try {
      const connection = await discover(settings);
      if (!connection || pending.get(binding) !== row || Date.now() >= row.expiresAt) throw new Error('continuation unavailable');
      const lifecycle = createOidcGuestLifecycle({ enabled: true, configuration: connection.configuration, source: row.source, intent: row.intent, name: row.name, onExistingLink: confirm => { row.confirmLink = confirm; return true; } });
      row.attempt = await beginTelegramOidc(connection, { brand, privacyConsent: consent, sharePhoneConsent, diagnostic: reason => { row.proofDiagnostic = reason; } }, capability => {
        // Store only a one-use opaque proof closure. No account or session
        // is created by the cross-site callback itself.
        row.finish = () => lifecycle(capability);
        return { status: 'ready' };
      });
      if (!row.attempt || pending.get(binding) !== row || Date.now() >= row.expiresAt) throw new Error('continuation unavailable');
      row.phase = 'pending';
      record('start-ready');
      noStore(res);
      res.cookie(COOKIE, binding, { ...cookieOptions, maxAge: TTL_MS });
      return res.json({ authorizationUrl: row.attempt.authorizationUrl });
    } catch {
      pending.delete(binding);
      record('start-unavailable');
      return reject(res, 503);
    }
  });

  router.get('/api/auth/telegram-oidc/callback', async (req, res) => {
    const settings = getSettings();
    if (!settings) return reject(res, 404);
    prune();
    const binding = readBinding(req);
    const row = pending.get(binding);
    if (!row || row.phase !== 'pending') {
      record(!binding ? 'callback-no-browser-binding' : !row ? 'callback-no-continuation' : 'callback-not-pending');
      res.clearCookie(COOKIE, cookieOptions);
      return returnPage(res, settings, 'coffee', 'fallback');
    }
    row.phase = 'callback';
    try {
      // Only callback query is read; the trusted registered URL owns origin/path.
      const callback = new URL(settings.redirectUri);
      callback.search = new URL(req.originalUrl, callback).search;
      const result = await row.attempt.complete(callback);
      if (result.status === 'ready' && row.finish && pending.get(binding) === row && Date.now() < row.expiresAt) {
        row.phase = 'ready';
        record('callback-ready');
        return returnPage(res, settings, row.brand, 'ready');
      }
    } catch { /* No provider details or credentials in logs or response. */ }
    record(row.proofDiagnostic ? 'callback-' + row.proofDiagnostic : 'callback-not-ready');
    pending.delete(binding);
    res.clearCookie(COOKIE, cookieOptions);
    return returnPage(res, settings, row.brand, 'fallback');
  });

  router.post('/api/auth/telegram-oidc/complete', (req, res) => {
    const settings = getSettings();
    if (!settings) return reject(res, 404);
    if (!sameOrigin(req, settings) || req.get('authorization')) return reject(res, 403);
    prune();
    const binding = readBinding(req);
    const row = pending.get(binding);
    if (!row || row.phase !== 'ready') { record('complete-no-ready-continuation'); return reject(res, 409); }
    pending.delete(binding);
    try {
      let result = row.finish();
      pruneLinks();
      if (result?.canLink === true && row.confirmLink && linkContinuations.size < MAX_PENDING) {
        // Only the already-validated existing-account confirmation gets a fresh bounded window.
        linkContinuations.set(binding, { origin: new URL(settings.redirectUri).origin, expiresAt: Date.now() + TTL_MS, confirm: row.confirmLink, stillEnabled: () => { const current = getSettings(); return !!current && current.redirectUri === settings.redirectUri && current.clientId === settings.clientId && current.clientSecret === settings.clientSecret; } });
        res.cookie(COOKIE, binding, { ...cookieOptions, maxAge: TTL_MS });
      } else {
        if (result?.canLink === true) { result = { ...result }; delete result.canLink; }
        res.clearCookie(COOKIE, cookieOptions);
      }
      const outcomes = ['registered','signed-in','registration-required','existing-ownership-flow','unavailable'];
      record(outcomes.includes(result?.status) ? 'complete-' + result.status : 'complete-unavailable');
      noStore(res);
      return res.json(result);
    } catch { linkContinuations.delete(binding); res.clearCookie(COOKIE, cookieOptions); record('complete-unavailable'); return reject(res, 503); }
  });

  return router;
}
