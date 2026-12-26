// Server-only Telegram OIDC plumbing. Account-ownership policy is deliberately
// not wired: no guest, link, session, activation, benefits, or messaging writes.
export const TELEGRAM_OIDC_ISSUER = 'https://oauth.telegram.org';
export const TELEGRAM_OIDC_CALLBACK = '/api/auth/telegram-oidc/callback';
const BRANDS = new Set(['coffee', 'delivery']);
// Opaque capabilities are created only after the standard client validates the
// signed ID token. No public raw-claim endpoint or synthetic trust seam.
const verifiedCapabilities = new WeakMap();

export function consumeVerifiedTelegramOidcIdentity(configuration, capability) {
  const record = verifiedCapabilities.get(capability);
  if (!record || record.configuration !== configuration) return undefined;
  verifiedCapabilities.delete(capability);
  return Date.now() < record.expiresAt ? record.identity : undefined;
}


export function telegramOidcStatus(available = false) {
  return { available: available === true, fallback: 'telegram-contact-or-otp' };
}

export function readTelegramOidcSettings(env = process.env) {
  if (env.TG_OIDC_ENABLED !== '1') return undefined;
  const clientId = env.TG_OIDC_CLIENT_ID;
  const clientSecret = env.TG_OIDC_CLIENT_SECRET;
  const registered = env.TG_OIDC_REDIRECT_URI;
  if (typeof clientId !== 'string' || !/^\d{1,32}$/.test(clientId) ||
      typeof clientSecret !== 'string' || !clientSecret || clientSecret.length > 1024 ||
      clientSecret.trim() !== clientSecret ||
      typeof registered !== 'string' || typeof env.WEBAPP_URL !== 'string') return undefined;
  try {
    const app = new URL(env.WEBAPP_URL);
    if (app.protocol !== 'https:' || app.username || app.password ||
        app.search || app.hash || app.pathname !== '/') return undefined;
    const redirectUri = new URL(TELEGRAM_OIDC_CALLBACK, app.origin).href;
    if (registered !== redirectUri) return undefined;
    return Object.freeze({ clientId, clientSecret, redirectUri });
  } catch { return undefined; }
}

// The production route does not call discovery while ownership is unresolved.
// Fixed official issuer, no dynamic discovery from browser input.
export async function discoverTelegramOidc(settings) {
  if (!settings) return undefined;
  const client = await import('openid-client');
  const configuration = await client.discovery(new URL(TELEGRAM_OIDC_ISSUER), settings.clientId,
    settings.clientSecret, client.ClientSecretBasic(settings.clientSecret), {
      execute: [client.enableNonRepudiationChecks],
    });
  const metadata = configuration.serverMetadata();
  if (metadata.issuer !== TELEGRAM_OIDC_ISSUER ||
      metadata.authorization_endpoint !== TELEGRAM_OIDC_ISSUER + '/auth' ||
      metadata.token_endpoint !== TELEGRAM_OIDC_ISSUER + '/token' ||
      metadata.jwks_uri !== TELEGRAM_OIDC_ISSUER + '/.well-known/jwks.json' ||
      !metadata.supportsPKCE('S256')) throw new Error('Unsupported Telegram OIDC configuration');
  return { configuration, redirectUri: settings.redirectUri };
}

// Only a verified ID-token result from the standard client reaches this
// decision; this is a readiness classification, not authentication.
function reportDiagnostic(diagnostic, event) { try { diagnostic(event); } catch { /* diagnostics cannot affect verification */ } }

export function classifyVerifiedTelegramClaims(claims, expectedIssuer, diagnostic = () => {}) {
  if (!claims || claims.iss !== expectedIssuer || typeof claims.sub !== 'string' ||
      !claims.sub.trim() || claims.sub.length > 255) { reportDiagnostic(diagnostic, 'identity-unavailable'); return { status: 'fallback' }; }
  const phone = claims.phone_number;
  // Telegram documents international digits without + as an example. Zerno's
  // current phone format is +7; never truncate, guess prefixes, or equate to tg.
  // These are diagnostic distinctions only. Keep the exact original
  // acceptance predicate: verified === true, string, complete +7 number.
  let phoneFailure;
  if (claims.phone_number_verified === undefined) phoneFailure = 'verified-phone-flag-absent';
  else if (claims.phone_number_verified === false) phoneFailure = 'verified-phone-flag-false';
  else if (claims.phone_number_verified !== true) phoneFailure = 'verified-phone-flag-invalid';
  else if (phone === undefined || phone === null) phoneFailure = 'phone-number-absent';
  else if (typeof phone !== 'string') phoneFailure = 'phone-number-invalid-type';
  else if (!/^\+?7\d{10}$/.test(phone)) phoneFailure = 'phone-number-unsupported-format';
  if (phoneFailure) { reportDiagnostic(diagnostic, phoneFailure); return { status: 'fallback' }; }
  return { status: 'ownership-review-required' };
}

// openid-client 6.9.1 forwards oauth4webapi 3.8.9 error codes. Use only a
// closed set of documented codes; read only the fixed claim selector for
// the nonce case. Never read or log error text, response parameters, claim
// values, expected values, tokens, signatures, or complete cause objects.
export function oidcProtocolDiagnostic(error) {
  try {
    switch (error?.code) {
      case 'OAUTH_AUTHORIZATION_RESPONSE_ERROR': return 'provider-authorization-error';
      case 'OAUTH_RESPONSE_BODY_ERROR': return 'token-response-error';
      case 'OAUTH_JWT_CLAIM_COMPARISON_FAILED':
        return error.cause?.cause?.claim === 'nonce' ? 'nonce-check-failed' : 'jwt-claim-check-failed';
      case 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED': return 'jwt-time-check-failed';
      case 'OAUTH_KEY_SELECTION_FAILED': return 'signature-key-selection-failed';
      // State and signature verification failures may share this stable code.
      // Do not guess which one from potentially sensitive exception messages.
      case 'OAUTH_INVALID_RESPONSE': return 'protocol-invalid-response';
      case 'OAUTH_RESPONSE_IS_NOT_CONFORM':
      case 'OAUTH_RESPONSE_IS_NOT_JSON':
      case 'OAUTH_PARSE_ERROR':
      case 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED': return 'provider-response-rejected';
      case 'OAUTH_TIMEOUT': case 'OAUTH_ABORT': return 'transport-timeout-or-abort';
      default:
        return ['ECONNRESET','ECONNREFUSED','ENOTFOUND','ENETDOWN','ENETUNREACH','EHOSTDOWN','UND_ERR_SOCKET'].includes(error?.cause?.code)
          ? 'transport-network-failed' : 'protocol-proof-rejected';
    }
  } catch { return 'protocol-proof-rejected'; }
}

/**
 * Internal protocol primitive. The disabled-by-default route owns a bounded browser-bound continuation.
 * No credentials, claims, or token set are returned to UI or persisted here.
 */
export async function beginTelegramOidc({ configuration, redirectUri }, { brand, privacyConsent, sharePhoneConsent, diagnostic = () => {} } = {}, onVerifiedIdentity) {
  if (!BRANDS.has(brand) || privacyConsent !== true || sharePhoneConsent !== true) return undefined;
  const client = await import('openid-client');
  const metadata = configuration.serverMetadata();
  if (!metadata.supportsPKCE('S256')) return undefined;
  client.enableNonRepudiationChecks(configuration);
  const verifier = client.randomPKCECodeVerifier();
  const challenge = await client.calculatePKCECodeChallenge(verifier);
  const expectedState = client.randomState();
  // Telegram documents the confidential authorization-code flow with state
  // and S256 PKCE, without a nonce parameter. A nonce sent in a request must
  // be returned in its ID token; do not make that optional after the fact.
  // For new Telegram requests, use the documented code-flow profile. Keep
  // strict state, per-attempt PKCE, signed ID-token checks and browser binding.
  const expectedNonce = metadata.issuer === TELEGRAM_OIDC_ISSUER ? undefined : client.randomNonce();
  const expiresAt = Date.now() + 5 * 60_000;
  const expected = new URL(redirectUri);
  const authorizationUrl = client.buildAuthorizationUrl(configuration, {
    redirect_uri: redirectUri, response_type: 'code', scope: 'openid phone',
    code_challenge: challenge, code_challenge_method: 'S256',
    state: expectedState, ...(expectedNonce === undefined ? {} : { nonce: expectedNonce }),
  }).href;
  let consumed = false;
  return Object.freeze({
    brand, authorizationUrl,
    async complete(callbackUrl) {
      if (consumed || Date.now() >= expiresAt) { reportDiagnostic(diagnostic, 'proof-expired-or-consumed'); return { status: 'restart-required' }; }
      consumed = true;
      let failure = 'callback-target-rejected';
      let verifyingProtocol = false;
      try {
        const callback = new URL(callbackUrl);
        if (callback.origin !== expected.origin || callback.pathname !== expected.pathname ||
            callback.username || callback.password || callback.hash) { reportDiagnostic(diagnostic, failure); return { status: 'fallback' }; }
        // The standard client still validates every protocol assertion.
        verifyingProtocol = true;
        const tokens = await client.authorizationCodeGrant(configuration, callback, {
          pkceCodeVerifier: verifier, expectedState, expectedNonce, idTokenExpected: true,
        });
        verifyingProtocol = false;
        failure = 'verified-proof-continuation-failed';
        const claims = tokens.claims();
        const result = classifyVerifiedTelegramClaims(claims, metadata.issuer, diagnostic);
        if (result.status !== 'ownership-review-required' || typeof onVerifiedIdentity !== 'function') return result;
        const capability = Object.freeze({});
        verifiedCapabilities.set(capability, { configuration, expiresAt, identity: Object.freeze({
          issuer: metadata.issuer,
          clientId: configuration.clientMetadata().client_id,
          subject: claims.sub,
          phone: claims.phone_number.startsWith('+') ? claims.phone_number : '+' + claims.phone_number,
        }) });
        // An internal browser-bound callback may retain this opaque capability
        // until its same-origin completion POST. WeakMap retention is bounded
        // by that server continuation; the capability itself expires.
        try { return await onVerifiedIdentity(capability); }
        catch (error) { verifiedCapabilities.delete(capability); throw error; }
      } catch (error) {
        // Never leak provider exception text, code, tokens, or personal claims.
        reportDiagnostic(diagnostic, verifyingProtocol ? oidcProtocolDiagnostic(error) : failure);
        return { status: 'fallback' };
      }
    },
  });
}
