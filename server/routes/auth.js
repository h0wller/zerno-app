import express from 'express';
import { validateTgInitData, isTgAuthFresh } from '../utils/tg-auth.js';
import crypto from 'crypto';
import { db } from '../db/connection.js';
import { cust, addHist, logEv, issueToken } from '../domain/helpers.js';
import { createCustomer, verifyPendingGuestOwnership, deletePendingGuest } from '../domain/customers.js';
import { linkTelegram } from '../domain/telegram-link.js';
import { createTelegramOidcRouter, bindTelegramAfterExistingLogin } from './telegram-oidc.js';
import { grantWelcome, redeem } from '../domain/loyalty.js';
import { fmtPhone, ph10 } from '../utils/phone.js';
import { hashPin, safeEqual } from '../utils/security.js';
import { lockedSeconds, registerFail, clearLock, getOtpSendState, getOtpSendBlockReason, recordOtpSend, reserveOtpClientAttempt } from '../utils/auth-rate-limits.js';
import { otpStore, isOtpLive, consumeOtp } from '../utils/otp.js';
import { clientNetwork } from '../utils/client-network.js';
import { issueRegistrationFallback } from '../utils/registration-fallback.js';
import { nowISO } from '../utils/id-time.js';
import { sendSms } from '../services/sms.js';
import { tgSend, TG_TOKEN, APP_URL } from '../services/telegram.js';
import { sendPush } from '../services/push.js';
import { userGuard, pendingGuard, adminGuard, getBearerToken } from '../middleware/auth.js';
import { grantBonus, getBonusConfig, setBonusConfig, QR_SOURCE } from '../domain/bonuses.js';
import { validate, RegisterSchema, LoginSchema, SetupPinSchema, ActivateCodeSchema } from '../middleware/validate.js';
import { TG_BOT_USERNAME, ADMIN_CODE, CASHIER_CODE, DISPATCH_CODE, SMS_AUTH_ENABLED } from '../config.js';

export const authRouter = express.Router();

authRouter.use(createTelegramOidcRouter());

function newCashierActivationCode() {
  let code;
  do {
    code = String(crypto.randomInt(10000000,100000000));
  } while (db.prepare('SELECT 1 FROM customers WHERE actcode=? AND verified=0').get(code));
  return code;
}

function createCustomerWithSource(res, name, phone, pin, source) {
  const result = createCustomer(name, phone, pin);
  if (result.err) {
    res.status(result.code).json({ error: result.err });
    return null;
  }
  if (source === QR_SOURCE) {
    db.prepare('UPDATE customers SET src=? WHERE id=?').run(QR_SOURCE, result.customer.id);
  }
  return result;
}

// Keep only the already authenticated request that deliberately changed
// credentials or used the existing staff-access code usable after revocation.
function replacementAfterSecurityChange(req) {
  const token = getBearerToken(req);
  if (!token || db.prepare('SELECT 1 FROM tokens WHERE token=?').get(token)) return {};
  const current = db.prepare('SELECT role,verified FROM customers WHERE id=?').get(req.user.id);
  // Deliberate security changes do not transform an OIDC-proved session into
  // an unscoped PIN/OTP session. The replacement is confined to this role and
  // also revoked on the next change, even though its old link was removed.
  return current && Number(current.verified) === 1 && ['guest','cashier','dispatch','admin'].includes(current.role)
    ? {token:issueToken(req.user.id,current.role,true)} : {};
}
function telegramLinkResult(req, res, customerId) {
  const linked = bindTelegramAfterExistingLogin(req,res,customerId);
  return req.body?.rememberTelegram === true ? {telegramLinked:linked} : {};
}

function respondWithCustomer(res, customerId) {
  res.json({ customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(customerId)) });
}

function respondOtpSendBlock(res, reason) {
  if (!reason) return false;
  const error = reason === 'cooldown'
    ? 'Код уже отправлен — повтор через минуту'
    : 'Слишком много отправок — попробуйте позже';
  res.status(429).json({ error });
  return true;
}

function reserveOtpAttempt(req,res,flow) {
  if (reserveOtpClientAttempt(req,flow)) return true;
  res.status(429).json({error:'Слишком много запросов. Попробуйте позже.',code:'OTP_ATTEMPT_LIMIT'});
  return false;
}

function otpCapacityUnavailable(res) {
  return res.status(503).json({error:'Сервис подтверждения временно занят. Попробуйте позже.',code:'OTP_CAPACITY_FULL'});
}

// Isolated test seam: never registered in production.
if (process.env.NODE_ENV === 'test') {
  authRouter.post('/__test/otp', (req, res) => {
    const key = String(req.body?.key || '');
    const code = String(req.body?.code || '');
    const expiresInMs = Number(req.body?.expiresInMs);
    if ((!key.startsWith('reg:') && !/^[+0-9\s-]{10,24}$/.test(key)) || !code || !Number.isFinite(expiresInMs)) {
      return res.status(400).json({ error: 'Invalid test OTP fixture' });
    }
    if (!otpStore.trySetMany([[key, { code, expires: Date.now() + expiresInMs }]])) return otpCapacityUnavailable(res);
    return res.json({ ok: true });
  });

  authRouter.post('/__test/otp/inspect', (req, res) => {
    const key = String(req.body?.key || '');
    if (!/^(?:tgactivate:[a-f0-9]{48}|tgactivate-chat:[0-9]+)$/.test(key)) {
      return res.status(400).json({ error: 'Invalid test OTP inspection key' });
    }
    const entry = otpStore.get(key);
    if (!entry) return res.json({ exists: false });
    return res.json({
      exists: true,
      customerId: entry.customerId || null,
      phone: entry.phone || null,
      token: entry.token || null,
      expires: entry.expires || null
    });
  });
  authRouter.post('/__test/staff-session', (req, res) => {
    const role = String(req.body?.role || '');
    if (!['admin', 'cashier', 'dispatch'].includes(role)) {
      return res.status(400).json({ error: 'Invalid staff role' });
    }
    const name = String(req.body?.name || 'Playwright Staff').trim().slice(0, 80) || 'Playwright Staff';
    const phone10 = crypto.randomInt(0, 10_000_000_000).toString().padStart(10, '0');
    const phone = '+7' + phone10;
    const id = 'test-staff-' + crypto.randomUUID();
    const qr = 'Z-TEST-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    db.prepare(`
      INSERT INTO customers(id,name,phone,phone10,stamps,free,cups,qr,created_at,role,pin,verified)
      VALUES(?,?,?,?,0,0,0,?,?,?,?,1)
    `).run(id, name, phone, phone10, qr, nowISO(), role, '');
    const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(id);
    const token = issueToken(id);
    return res.status(201).json({ token, customer: cust(customer) });
  });

}

// [tg-link-auth-endpoint-v1]

authRouter.post('/api/auth/tg-link', (req, res) => {
  const initData = String(req.body.initData || '').trim();
  const valid = validateTgInitData(initData, TG_TOKEN);
  if (!valid || !valid.user || !valid.user.id) {
    return res.status(401).json({ error: 'Неверные данные авторизации Telegram' });
  }
  // initData подписан, но без срока годности его можно было бы повторять бесконечно. Берём окно в час.
  if (!isTgAuthFresh(valid.authDate)) {
    return res.status(401).json({ error: 'Сессия Telegram устарела, откройте приложение заново' });
  }

  const tgId = String(valid.user.id);
  const tgName = [valid.user.first_name, valid.user.last_name].filter(Boolean).join(' ') || valid.user.username || 'Гость';

  const linkedRows = db.prepare('SELECT id FROM customers WHERE tg=? LIMIT 2').all(tgId);
  if (linkedRows.length > 1) {
    return res.status(409).json({ error: 'Этот Telegram привязан к нескольким профилям. Обратитесь к администратору.' });
  }
  if (linkedRows.length === 1) {
    // Launch data can be copied into an ordinary browser. Authentication requires
    // a separate one-time code delivered to the verified Telegram identity (or existing PIN).
    return res.json({ needLogin: true });
  }
  const rawPhone = String(req.body.phone || '').trim();
  if (!rawPhone) {
    return res.json({ needPhone: true, tgUser: { id: tgId, name: tgName, username: valid.user.username || null } });
  }
  const p = fmtPhone(rawPhone);
  if (ph10(p).length !== 10) return res.status(400).json({ error: 'Введите номер полностью' });
  if (req.body.consent !== 1 && req.body.consent !== true) {
    return res.status(400).json({ error: 'Нужно согласие с политикой конфиденциальности' });
  }
  const now = Date.now();
  const wait = Math.max(lockedSeconds(req,'reg',p),lockedSeconds(req,'reg-otp-send',p));
  if (wait > 0) return res.status(429).json({ error: 'Слишком часто. Пауза ' + wait + ' сек.' });
  if (respondOtpSendBlock(res,getOtpSendBlockReason(getOtpSendState('register',p),now))) return;
  if (!reserveOtpAttempt(req,res,'registration')) return;
  const botToken = crypto.randomBytes(16).toString('hex');
  // The actual contact share must come from the same Telegram identity. Never
  // accept a requester-selected PIN/name or hand a session to the launch browser.
  const challenge={phone:p,expectedTelegramId:tgId,src:req.body.src===QR_SOURCE?QR_SOURCE:'',expires:now+10*60*1000};
  let start='reg_'+botToken;
  if (!otpStore.tryRegistrationLaunch('regtg:'+botToken,challenge,clientNetwork(req))) {
    const fallback=issueRegistrationFallback(challenge,now);
    if (!fallback) return otpCapacityUnavailable(res);
    start='r2_'+fallback.token;
  }
  recordOtpSend('register',p,now);
  registerFail(req,'reg-otp-send',p);
  return res.json({needBotConfirm:true,tgUrl:'https://t.me/'+TG_BOT_USERNAME+'?start='+start});
});

authRouter.post('/api/auth/request-reg-otp', async (req, res) => {
  const p = fmtPhone(req.body.phone || '');
  const reqPin = String(req.body.pin || '').trim();
  const reqSource = req.body.src === QR_SOURCE ? QR_SOURCE : '';
  if (req.body.consent !== 1 && req.body.consent !== true) {
    return res.status(400).json({ error: 'Нужно согласие с политикой конфиденциальности' });
  }
  if (reqPin && !/^\d{4}$/.test(reqPin)) return res.status(400).json({ error: 'PIN — ровно 4 цифры' });
  const returnUrl = req.body.returnTo ? normalizeAppReturnUrl(req.body.returnTo) : null;
  if (req.body.returnTo && !returnUrl) return res.status(400).json({ error: 'Некорректный адрес возврата в приложение' });
  const via = req.body.via === 'sms' ? 'sms' : 'tg';
  if (ph10(p).length < 10) return res.status(400).json({ error: 'Введите номер полностью' });
  if (via === 'sms' && !SMS_AUTH_ENABLED) {
    return res.status(503).json({ error: 'Подтверждение по SMS пока отключено. Используйте Telegram или получите код активации у кассира.' });
  }
  if (db.prepare('SELECT 1 FROM customers WHERE phone=?').get(p)) {
    return res.status(409).json({ error: 'Номер уже зарегистрирован — войдите' });
  }
  const wait = Math.max(lockedSeconds(req, 'reg', p), lockedSeconds(req, 'reg-otp-send', p));
  if (wait > 0) return res.status(429).json({ error: `Слишком часто. Пауза ${wait} сек.` });

  const now = Date.now();
  const sendBlockReason = getOtpSendBlockReason(getOtpSendState('register', p), now);
  if (respondOtpSendBlock(res, sendBlockReason)) return;

  if (!reserveOtpAttempt(req,res,'registration')) return;
  if (via === 'tg') {
    const token = crypto.randomBytes(16).toString('hex');
    let pollToken = crypto.randomBytes(32).toString('hex');
    let start='reg_'+token;
    let expires=now+10*60*1000;
    const challenge={phone:p,src:reqSource,returnUrl,pollToken,expires};
    // Unverified launches have no access to the bot-proof reservation. When the
    // metadata cache is full, issue an encrypted self-contained invitation.
    if (!otpStore.tryRegistrationLaunch('regtg:'+token,challenge,clientNetwork(req))) {
      const fallback=issueRegistrationFallback(challenge,now);
      if (!fallback) return otpCapacityUnavailable(res);
      start='r2_'+fallback.token;
      pollToken=fallback.pollToken;
      expires=fallback.expires;
    }
    recordOtpSend('register', p, now);
    registerFail(req, 'reg-otp-send', p);
    return res.json({
      ok: true,
      pollToken,
      tgUrl: `https://t.me/${TG_BOT_USERNAME}?start=${start}`,
      expiresAt: new Date(expires).toISOString()
    });
  }

  const code = String(crypto.randomInt(1000, 10000));
  if (!otpStore.canFit(['reg:' + p])) return otpCapacityUnavailable(res);
  const delivery = await sendSms(p, `…и кофе 🌊 Код регистрации: ${code}`);
  if (!delivery?.ok) {
    return res.status(503).json({ error: 'Не удалось отправить SMS. Попробуйте позже.' });
  }
  if (!otpStore.trySetMany([['reg:' + p, { code, via: 'sms', expires: now + 5 * 60 * 1000 }]])) return otpCapacityUnavailable(res);
  recordOtpSend('register', p, now);
  registerFail(req, 'reg-otp-send', p);
  res.json({ ok: true, via: 'sms' });
});

// [tg-web-seamless-auth-v1]
authRouter.post('/api/auth/check-reg', (req, res) => {
  const pollToken = String(req.body?.pollToken || '');
  if (!/^[a-f0-9]{64}$/.test(pollToken)) {
    return res.status(400).json({ error: 'Неверный ключ подтверждения регистрации' });
  }
  const st = otpStore.get('regpoll:' + pollToken);
  if (!isOtpLive(st)) {
    otpStore.delete('regpoll:' + pollToken);
    return res.json({ confirmed: false });
  }
  otpStore.delete('regpoll:' + pollToken);
  return res.json({ confirmed: true });
});

authRouter.post('/api/auth/register', validate(RegisterSchema), (req, res) => {
  // Проверяем согласие до любых изменений БД и до потребления OTP.
  if (req.body.consent !== 1 && req.body.consent !== true) {
    return res.status(400).json({ error: 'Нужно согласие с политикой конфиденциальности' });
  }
  if ((!SMS_AUTH_ENABLED || !req.body.code) && !reserveOtpAttempt(req,res,'pending-create')) return;
  const p = fmtPhone(req.body.phone || '');
  const ex = db.prepare('SELECT * FROM customers WHERE phone=?').get(p);
  if (ex) {
    const age = Date.now() - new Date(ex.created_at).getTime();
    if (!ex.verified && age > 7 * 86400000) {
      db.prepare('DELETE FROM tokens WHERE ref=?').run(ex.id);
      db.prepare('DELETE FROM customers WHERE id=?').run(ex.id);
    } else {
      return res.status(409).json({ error: 'exists' });
    }
  }

  const code = String(req.body.code || '').trim();
  const registrationWait = lockedSeconds(req, 'reg', p);
  if (registrationWait > 0) {
    return res.status(429).json({ error: `Слишком много попыток подтверждения. Пауза ${registrationWait} сек.` });
  }

  const st = otpStore.get('reg:' + p);
  const okSms = SMS_AUTH_ENABLED && isOtpLive(st) && !!st.code && !!code && st.code === code;
  if (SMS_AUTH_ENABLED && code && !okSms) {
    registerFail(req, 'reg', p);
    return res.status(403).json({ error: 'Неверный или просроченный код подтверждения' });
  }
  if (okSms) {
    clearLock(req, 'reg', p);
    clearLock(req, 'reg-otp-send', p);
    consumeOtp('reg:' + p, entry => !!entry.code && entry.code === code);
  }

  const r = createCustomerWithSource(
    res, req.body.name || '', req.body.phone || '', req.body.pin || '', req.body.src
  );
  if (!r) return;

  if (okSms) {
    db.prepare('UPDATE customers SET verified=1 WHERE id=?').run(r.customer.id);
    addHist(r.customer.id, 'Подтверждение по SMS', 'Система');
    db.prepare('UPDATE customers SET consent=? WHERE id=?').run(nowISO() + ' v1', r.customer.id);
  } else {
    const ac = newCashierActivationCode();
    db.prepare('UPDATE customers SET actcode=? WHERE id=?').run(ac, r.customer.id);
    const staff = db.prepare("SELECT id FROM customers WHERE role IN ('cashier','admin')").all();
    for (const s of staff) {
      sendPush(s.id, { title: '🆕 Новый гость ждёт активации', text: `${r.customer.name}, ${r.customer.phone} — код ${ac}` }).catch(() => {});
    }
    logEv(r.customer.name, 'регистрация без TG, ждёт код кассира');
  }

  if (okSms) grantBonus(r.customer.id, req.body.src === QR_SOURCE ? 'qr' : 'signup');
  res.json({ token: issueToken(r.customer.id), customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(r.customer.id)) });
});
function normalizeAppReturnUrl(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value,'utf8') > 2048) return null;
  const raw = value.trim();
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return null;
  }
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  try {
    const target = new URL(raw, APP_URL);
    if (target.origin !== new URL(APP_URL).origin) return null;
    ['auth_token', 'access_token', 'token', 'pollToken','tgWebAppData'].forEach(key => target.searchParams.delete(key));
    const hashParams = new URLSearchParams(target.hash.slice(1));
    if (hashParams.has('tgWebAppData') || hashParams.has('auth_token') || hashParams.has('access_token')) {
      for (const key of [...hashParams.keys()]) {
        if (key.startsWith('tgWebApp') || ['auth_token','access_token','token','pollToken'].includes(key)) hashParams.delete(key);
      }
      target.hash = hashParams.toString();
    }
    const normalized = target.toString();
    return Buffer.byteLength(normalized,'utf8') <= 4096 ? normalized : null;
  } catch (_) {
    return null;
  }
}

authRouter.post('/api/auth/tg-link/request', userGuard, (req, res) => {
  const customerId = String(req.user.id || '');
  const customer = db.prepare('SELECT * FROM customers WHERE id=?').get(customerId);
  if (!customer || customer.role !== 'guest') {
    return res.status(403).json({ error: 'Подтверждение Telegram доступно только гостевому профилю' });
  }
  if (Number(customer.verified) > 0) {
    return res.status(409).json({ error: 'Профиль уже активирован' });
  }
  if (!customer.phone) {
    return res.status(409).json({ error: 'У профиля нет номера телефона для подтверждения' });
  }

  const returnUrl = normalizeAppReturnUrl(req.body?.returnTo);
  if (!returnUrl) {
    return res.status(400).json({ error: 'Не удалось определить безопасный адрес возврата в приложение' });
  }
  if (!/^[A-Za-z0-9_]{5,32}$/.test(String(TG_BOT_USERNAME || ''))) {
    return res.status(503).json({ error: 'Telegram-бот пока не настроен' });
  }

  if (!reserveOtpAttempt(req,res,'activation')) return;
  const userKey = 'tgactivate-user:' + customerId;
  const previous = otpStore.get(userKey);
  if (previous?.token) otpStore.delete('tgactivate:' + previous.token);

  const token = crypto.randomBytes(24).toString('hex');
  const expires = Date.now() + 10 * 60 * 1000;
  if (!otpStore.trySetMany([
    ['tgactivate:' + token, {customerId, phone:fmtPhone(customer.phone), returnUrl, expires}],
    [userKey, {token, expires}]
  ])) return otpCapacityUnavailable(res);

  const tgUrl = 'https://t.me/' + TG_BOT_USERNAME + '?start=activate_' + token;
  return res.json({ ok: true, tgUrl, expiresAt: new Date(expires).toISOString() });
});

authRouter.post('/api/auth/activate-guest', userGuard,(req, res) => {
  const wait = lockedSeconds(req, 'act', req.user.id);
  if (wait > 0) {
    return res.status(429).json({ error: `Слишком много попыток. Пауза ${wait} сек.` });
  }
  const code = String(req.body.code || '').trim();
  if (!/^\d{8}$/.test(code)) return res.status(400).json({ error: 'Код кассира — 8 цифр. Если у вас старый код, попросите кассира обновить его.' });
  if (!reserveOtpAttempt(req,res,'cashier-proof')) return;
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.user.id);
  if (c.verified) return res.status(409).json({ error: 'Профиль уже активирован' });
  if (!c.actcode || c.actcode !== code) {
    registerFail(req, 'act', req.user.id);
    return res.status(403).json({ error: 'Неверный код активации' });
  }
  if (c.role !== 'guest') return res.status(403).json({error:'Активация доступна только гостям'});
  const token = db.transaction(() => {
    const current = db.prepare('SELECT actcode FROM customers WHERE id=?').get(c.id);
    if (!current || current.actcode !== code || !verifyPendingGuestOwnership(db,c.id)) return null;
    return issueToken(c.id);
  }).immediate();
  if (!token) return res.status(409).json({error:'Профиль уже активирован'});
  clearLock(req, 'act', req.user.id);
  addHist(c.id, '✅ Профиль активирован на кассе', 'Кассир');
  grantBonus(c.id, c.src === QR_SOURCE ? 'qr' : 'signup');
  res.json({token,needPin:true,customer:cust(db.prepare('SELECT * FROM customers WHERE id=?').get(c.id))});
});

authRouter.post('/api/auth/login', validate(LoginSchema), (req, res) => {
  const p = fmtPhone(req.body.phone || '');
  const pin = String(req.body.pin || '').trim();
  const otp = String(req.body.otp || '').trim();
  const c = db.prepare('SELECT * FROM customers WHERE phone=?').get(p);
  if (!c) return res.status(404).json({ error: 'Профиль не найден — создайте новый' });

  const wait = lockedSeconds(req, 'login', p);
  if (wait > 0) return res.status(429).json({ error: `Слишком много попыток. Пауза ${wait} сек.` });

  if (otp) {
    const st = otpStore.get(p);
    if (!isOtpLive(st)) return res.status(403).json({ error: 'Код просрочен — запросите новый' });
    if (st.via === 'sms' && !SMS_AUTH_ENABLED) {
      return res.status(503).json({ error: 'Вход по SMS отключён. Запросите новый код в Telegram.' });
    }
    if (st.code !== otp) {
      registerFail(req, 'login', p);
      return res.status(403).json({ error: 'Неверный код' });
    }
    consumeOtp(p, entry => entry.code === otp);
    clearLock(req, 'login', p);
    clearLock(req, 'otp-send', p);
    if (!c.verified) {
      if (c.role === 'guest') verifyPendingGuestOwnership(db,c.id);
      else db.prepare('UPDATE customers SET verified=1, actcode=NULL WHERE id=?').run(c.id);
      addHist(c.id, 'Подтверждение номера по одноразовому коду', 'Система');
      grantBonus(c.id, c.src === QR_SOURCE ? 'qr' : 'signup');
    }
    addHist(c.id, `Вход по коду из ${st.via === 'sms' ? 'SMS' : 'Telegram'}`, 'Приложение');
    const verifiedCustomer = db.prepare('SELECT * FROM customers WHERE id=?').get(c.id);
    return res.json({
      token: issueToken(c.id),
      customer: cust(verifiedCustomer),
      needPin: !verifiedCustomer.pin,
      ...telegramLinkResult(req,res,verifiedCustomer.id),
    });
  }

  if (!c.pin) {
    return res.status(409).json({
      error: 'PIN не задан. Сначала подтвердите номер кодом из Telegram или SMS.',
      setup: true
    });
  }

  if (!pin) return res.status(400).json({ error: 'Введите PIN' });
  if (hashPin(pin) !== c.pin) {
    registerFail(req, 'login', p);
    return res.status(403).json({ error: 'Неверный PIN' });
  }

  clearLock(req, 'login', p);
  addHist(c.id, 'Вход по PIN', 'Приложение');
  res.json({ token: issueToken(c.id), customer: cust(c), ...telegramLinkResult(req,res,c.id) });
});

authRouter.post('/api/auth/setup-pin', userGuard, validate(SetupPinSchema), (req, res) => {
  const pin = String(req.body.pin || '').trim();
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'PIN — ровно 4 цифры' });
  if (req.user.pin) return res.status(403).json({ error: 'PIN уже задан — используйте смену PIN' });
  db.prepare('UPDATE customers SET pin=? WHERE id=?').run(hashPin(pin), req.user.id);
  addHist(req.user.id, 'Задан PIN (первый вход)', 'Приложение');
  res.json({ customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(req.user.id)) });
});

authRouter.post('/api/auth/set-pin', userGuard, (req, res) => {
  const pin = String(req.body.pin || '').trim();
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'PIN — ровно 4 цифры' });
  const hadTelegramLink = !!db.prepare('SELECT 1 FROM telegram_oidc_identities WHERE customer_id=?').get(req.user.id);
  db.prepare('UPDATE customers SET pin=? WHERE id=?').run(hashPin(pin), req.user.id);
  addHist(req.user.id, 'Задан новый PIN', 'Приложение');
  const relinkRequired = hadTelegramLink && !db.prepare('SELECT 1 FROM telegram_oidc_identities WHERE customer_id=?').get(req.user.id);
  res.json({ customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(req.user.id)), ...replacementAfterSecurityChange(req), ...(relinkRequired ? {telegramRelinkRequired:true} : {}) });
});

authRouter.post('/api/auth/request-otp', async (req, res) => {
  const p = fmtPhone(req.body.phone || '');
  if (ph10(p).length !== 10) return res.status(400).json({ error: 'Введите номер полностью' });
  const c = db.prepare('SELECT * FROM customers WHERE phone=?').get(p);
  if (!c) return res.status(404).json({ error: 'Профиль не найден' });

  const ipWait = Math.max(lockedSeconds(req, 'otp-send', p), lockedSeconds(req, 'login', p));
  if (ipWait > 0) return res.status(429).json({ error: `Слишком часто. Пауза ${ipWait} сек.` });

  const now = Date.now();
  const sendBlockReason = getOtpSendBlockReason(getOtpSendState('login', p), now);
  if (respondOtpSendBlock(res, sendBlockReason)) return;

  const code = String(crypto.randomInt(1000, 10000));
  if (!reserveOtpAttempt(req,res,'login')) return;
  if (!otpStore.canFit([p])) return otpCapacityUnavailable(res);
  let via = 'telegram';
  let delivery = c.tg
    ? await tgSend(c.tg, `🔑 Код для входа в приложение: ${code}\nДействует 5 минут. Никому не сообщайте!`)
    : { ok: false, reason: 'telegram_not_linked' };

  if (!delivery?.ok && SMS_AUTH_ENABLED) {
    via = 'sms';
    delivery = await sendSms(p, `Код для входа в приложение: ${code}. Действует 5 минут.`);
  }
  if (!delivery?.ok) {
    const error = SMS_AUTH_ENABLED
      ? 'Не удалось отправить код. Проверьте Telegram или попробуйте позже.'
      : 'Не удалось отправить код в Telegram. Войдите по PIN, если он задан. Если PIN не задан, обратитесь к сотруднику.';
    return res.status(503).json({ error });
  }

  if (!otpStore.trySetMany([[p, { code, via, expires: now + 5 * 60 * 1000 }]])) return otpCapacityUnavailable(res);
  recordOtpSend('login', p, now);
  registerFail(req, 'otp-send', p);
  res.json({ ok: true, via });
});

authRouter.post('/api/auth/activate', userGuard, validate(ActivateCodeSchema), (req, res) => {
  const wait = lockedSeconds(req);
  if (wait > 0) return res.status(429).json({ error: `Слишком много попыток. Пауза ${wait} сек.` });
  const code = String(req.body.code || '').trim();
  let role = null;
  if (ADMIN_CODE.length >= 16 && code.length >= 16 && safeEqual(code, ADMIN_CODE)) role = 'admin';
  else if (CASHIER_CODE.length >= 16 && code.length >= 16 && safeEqual(code, CASHIER_CODE)) role = 'cashier';
  else if (DISPATCH_CODE.length >= 16 && code.length >= 16 && safeEqual(code, DISPATCH_CODE)) role = 'dispatch';
  if (!role) {
    registerFail(req);
    return res.status(403).json({ error: 'Неверный код доступа' });
  }
  // F3.60: админ не понижает себя кодом активации — только «Отключить права» (/api/auth/deactivate, с защитой последнего админа).
  if (req.user.role === 'admin' && role !== 'admin') {
    return res.status(409).json({ error: 'Администратор не может понизить себя кодом активации' });
  }
  // Role changes revoke Telegram Login associations. Do not remove the only
  // working credential of an OIDC-only account; prepare a PIN first.
  if (role !== req.user.role && !req.user.pin && !req.user.tg &&
      db.prepare('SELECT 1 FROM telegram_oidc_identities WHERE customer_id=?').get(req.user.id)) {
    return res.status(409).json({ code:'PIN_REQUIRED_FOR_ROLE', error:'Перед назначением роли задайте PIN для следующего входа.' });
  }
  clearLock(req);
  db.prepare('UPDATE customers SET role=? WHERE id=?').run(role, req.user.id);
  addHist(req.user.id, role === 'admin' ? '🔓 Выдан доступ администратора' : '🧾 Выдан доступ кассира', 'Система');
  logEv(req.user.name, role === 'admin' ? 'активирован админ' : 'активирован кассир');
  res.json({ customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(req.user.id)), ...replacementAfterSecurityChange(req) });
});

authRouter.post('/api/staff/activate-guest', pendingGuard, (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(String(req.body.id || ''));
  if (!c) return res.status(404).json({ error: 'Гость не найден' });
  if (c.role !== 'guest') return res.status(403).json({error:'Активация доступна только гостям'});
  if (c.verified) return res.status(409).json({ error: 'Уже активирован' });
  const pin = String(req.body.pin || '').trim();
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({error:'Попросите гостя выбрать новый PIN из 4 цифр'});
  const freshHash = hashPin(pin);
  const activated = db.transaction(() => {
    const current = db.prepare('SELECT pin FROM customers WHERE id=?').get(c.id);
    if (!current || current.pin === freshHash) return 'same-pin';
    if (!verifyPendingGuestOwnership(db,c.id)) return 'conflict';
    db.prepare('UPDATE customers SET pin=? WHERE id=?').run(freshHash,c.id);
    return 'ok';
  }).immediate();
  if (activated === 'same-pin') return res.status(400).json({error:'Новый PIN должен отличаться от прежнего'});
  if (activated !== 'ok') return res.status(409).json({error:'Уже активирован'});
  addHist(c.id, '✅ Профиль активирован сотрудником', 'Сотрудник');
  grantBonus(c.id, c.src === QR_SOURCE ? 'qr' : 'signup');
  logEv(req.user.name, `активировал гостя ${c.name}`);
  res.json({ ok: true });
});

authRouter.post('/api/admin/pending-guests/delete', adminGuard, (req, res) => {
  const {id,phone} = req.body || {};
  if (typeof id !== 'string' || !id || id.length > 128 || typeof phone !== 'string' || !phone || phone.length > 32) {
    return res.status(400).json({error:'Укажите гостя и номер из списка.'});
  }
  const result = deletePendingGuest(id,phone,req.user.name);
  if (result === 'missing') return res.status(404).json({error:'Регистрация уже отсутствует. Обновите список.'});
  if (result === 'protected') return res.status(409).json({error:'У профиля есть данные или операции. Удаление недоступно.'});
  if (result !== 'ok') return res.status(409).json({error:'Профиль изменился или уже активирован. Обновите список.'});
  res.json({ok:true});
});

authRouter.get('/api/staff/pending', pendingGuard, (req, res) => {
  const pending = db.transaction(() => {
    const rows = db.prepare("SELECT id,name,phone,actcode,created_at FROM customers WHERE role='guest' AND verified=0 AND actcode IS NOT NULL ORDER BY created_at DESC LIMIT 20").all();
    // Upgrade old 4-digit invitations only at the trusted staff boundary.
    for (const row of rows) {
      if (!/^\d{8}$/.test(row.actcode)) {
        row.actcode = newCashierActivationCode();
        db.prepare('UPDATE customers SET actcode=? WHERE id=? AND verified=0').run(row.actcode,row.id);
      }
    }
    return rows;
  }).immediate();
  res.json({pending});
});

// Настройка бонусов (только админ): регистрация, регистрация по QR, установка приложения.
// Для каждого вида отдельно: штампы в кофейне и скидка ₽ в доставке. По умолчанию всё 0.
authRouter.get('/api/admin/bonuses', adminGuard, (req, res) => res.json(getBonusConfig()));
authRouter.put('/api/admin/bonuses', adminGuard, (req, res) => res.json(setBonusConfig(req.body || {})));

// Бонус за установку приложения. Клиент вызывает, когда приложение открыто установленным.
// Сервер сам не даёт начислить дважды.
authRouter.post('/api/bonus/install', userGuard, (req, res) => {
  const r = req.user.verified ? grantBonus(req.user.id, 'install') : null;
  res.json({ granted: !!r, code: r ? r.code : null });
});

authRouter.post('/api/auth/deactivate', userGuard, (req, res) => {
  if (req.user.role === 'admin') {
    const n = db.prepare("SELECT COUNT(*) as c FROM customers WHERE role='admin'").get().c;
    if (n <= 1) return res.status(403).json({ error: 'Нельзя отключить последнего администратора' });
  }
  db.prepare("UPDATE customers SET role='guest' WHERE id=?").run(req.user.id);
  addHist(req.user.id, 'Права сотрудника отключены', 'Система');
  res.json({ customer: cust(db.prepare('SELECT * FROM customers WHERE id=?').get(req.user.id)), ...replacementAfterSecurityChange(req) });
});

authRouter.post('/api/exit', userGuard, (req, res) => {
  const t = getBearerToken(req);
  db.prepare('DELETE FROM tokens WHERE token=?').run(t);
  // Retry device-scoped cleanup in case /push/unsubscribe failed during logout.
  // Never revoke other phones/browsers belonging to the same customer.
  const endpoint = String(req.body?.endpoint || '');
  const fcmToken = String(req.body?.token || '');
  if (endpoint) {
    const rows = db.prepare('SELECT sub FROM subs WHERE cid=?').all(req.user.id);
    for (const row of rows) {
      try {
        if (JSON.parse(row.sub).endpoint === endpoint) {
          db.prepare('DELETE FROM subs WHERE cid=? AND sub=?').run(req.user.id, row.sub);
        }
      } catch (_) {}
    }
  }
  if (fcmToken) db.prepare('DELETE FROM fcm WHERE cid=? AND token=?').run(req.user.id, fcmToken);
  res.json({ ok: true });
});

authRouter.get('/api/me', userGuard, (req, res) => res.json({ customer: cust(req.user) }));

authRouter.put('/api/me', userGuard, (req, res) => {
  const name = String(req.body.name || '').trim() || 'Гость';
  if (name.length < 2 || name.length > 24) {
    return res.status(400).json({ error: 'Имя должно содержать от 2 до 24 символов' });
  }
  db.prepare('UPDATE customers SET name=? WHERE id=?').run(name, req.user.id);
  respondWithCustomer(res, req.user.id);
});

// Удаление профиля клиента. Персональные данные стираются, заказы остаются без привязки
// к человеку (для учёта). Сотрудники не могут удалить себя через приложение.
authRouter.delete('/api/me', userGuard, (req, res) => {
  const cid = req.user.id;
  if (['admin', 'cashier', 'dispatch'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Сотрудник не может удалить профиль. Сначала снимите права.' });
  }
  const deleted = db.transaction(() => {
    // Preserve fulfillment and ownership until staff completes or cancels the order.
    if (db.prepare("SELECT 1 FROM orders WHERE cid=? AND status NOT IN ('done','cancel') LIMIT 1").get(cid)) return false;
    db.prepare("DELETE FROM tokens WHERE kind='user' AND ref=?").run(cid);
    db.prepare('DELETE FROM subs WHERE cid=?').run(cid);
    db.prepare('DELETE FROM fcm WHERE cid=?').run(cid);
    db.prepare('DELETE FROM promo_use WHERE cid=?').run(cid);
    db.prepare('DELETE FROM history WHERE cid=?').run(cid);
    const chatKeys = [cid, cid + ':c', cid + ':d'];
    const chatPlaceholders = chatKeys.map(() => '?').join(',');
    db.prepare(`DELETE FROM chat WHERE key IN (${chatPlaceholders})`).run(...chatKeys);
    db.prepare(`DELETE FROM chat_meta WHERE key IN (${chatPlaceholders})`).run(...chatKeys);
    db.prepare(`DELETE FROM chat_access WHERE key IN (${chatPlaceholders})`).run(...chatKeys);
    db.prepare("UPDATE orders SET cid='', name='', phone='', addr='', comment='' WHERE cid=?").run(cid);
    db.prepare('DELETE FROM customers WHERE id=?').run(cid);
    return true;
  }).immediate();
  if (!deleted) return res.status(409).json({ code: 'ACTIVE_ORDERS_EXIST', error: 'У вас есть незавершённые заказы. Дождитесь выполнения или обратитесь в поддержку для отмены заказа перед удалением профиля.' });
  res.json({ ok: true });
});

authRouter.put('/api/me/notify', userGuard, (req, res) => {
  db.prepare('UPDATE customers SET notify_tg=?, notify_web=? WHERE id=?')
    .run(req.body.tg ? 1 : 0, req.body.web ? 1 : 0, req.user.id);
  respondWithCustomer(res, req.user.id);
});

authRouter.post('/api/redeem', userGuard, (req, res) => {
  const r = redeem(req.user.id, 'Гость');
  r ? res.json(r) : res.status(400).json({ error: 'Нет доступных подарков' });
});