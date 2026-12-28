/* Owns only the feature-gated OIDC controls. Existing PIN/OTP/contact flows
   and auth modal/session owners remain intact. */
(function () {
  'use strict';
  var controls = ['regOidcConsentRow','regOidcBtn','loginOidcConsentRow','loginOidcBtn'];
  var available = false;
  var pendingRefresh = false;
  var busy = false;
  var otherMethods = false;
  var intentRevision = 0;
  function invalidateIntent() { intentRevision += 1; }
  var linkPhone = '';
  var successNotice;
  window.ztBus?.on('auth:staff-intent', () => { successNotice?.remove(); successNotice = undefined; });
  var intentKey = 'zt_oidc_return_intent';
  var get = id => document.getElementById(id);
  var revision = () => Number(window.__authSessionRevision) || 0;
  var currentBrand = () => window.brand === 'delivery' ? 'delivery' : 'coffee';
  var isLogin = () => get('toLogin')?.getAttribute('aria-pressed') === 'true';

  function clearLinkOffer() {
    linkPhone = '';
    if (get('loginRememberTelegramHint')) get('loginRememberTelegramHint').hidden = true;
    if (get('loginRememberTelegramRow')) get('loginRememberTelegramRow').hidden = true;
    if (get('loginRememberTelegram')) get('loginRememberTelegram').checked = false;
  }
  function offerLink(phone) {
    clearLinkOffer();
    if (!phone) return;
    linkPhone = phone;
    if (get('loginRememberTelegramHint')) get('loginRememberTelegramHint').hidden = false;
    if (get('loginRememberTelegramRow')) get('loginRememberTelegramRow').hidden = false;
  }
  window.telegramLinkConsent = function () {
    return !!linkPhone && fmtPhone(get('logPhone')?.value || '') === fmtPhone(linkPhone) && !get('loginRememberTelegramRow')?.hidden && get('loginRememberTelegram')?.checked === true;
  };

  function hasSession() {
    try { return !!window.USER_TOKEN || !!localStorage.getItem('zt_user'); }
    catch (_) { return true; } // no new auth if client session storage unavailable
  }
  function canOffer() {
    return !hasSession() && !window.__isTgMiniApp && !window.__tgInitData &&
      !window.Telegram?.WebApp?.initData;
  }
  function showControls(value) {
    available = value === true && canOffer();
    controls.forEach(id => { if (get(id)) get(id).hidden = !available || otherMethods; });
    var modal = get('authModal');
    var wasFirst = modal?.classList.contains('oidc-first');
    modal?.classList.toggle('oidc-first', available && !otherMethods);
    var manual = available && otherMethods && !isLogin();
    modal?.classList.toggle('oidc-manual', manual);
    window.setOidcManualRegistration?.(manual);
    if (get('regName')) {
      if (available && !otherMethods) get('regName').setAttribute('aria-required','true');
      else get('regName').removeAttribute('aria-required');
    }
    if (isLogin() && get('authTitle')) {
      if (available && !otherMethods) get('authTitle').textContent = 'Вход в профиль';
      else if (wasFirst) get('authTitle').textContent = 'Вход по номеру';
    }
    var alternate = get('oidcOtherMethods');
    if (alternate) {
      alternate.hidden = !available;
      alternate.setAttribute('aria-expanded', String(otherMethods));
      alternate.textContent = isLogin()
        ? (otherMethods ? 'К способам входа' : 'Код из Telegram или PIN')
        : (otherMethods ? 'Выбрать способ регистрации' : 'Нет Telegram');
    }
  }
  function message(login, text) {
    var status = get(login ? 'loginOidcStatus' : 'regOidcStatus');
    if (status) { status.textContent = text; status.hidden = !text; }
  }
  async function json(path, body) {
    var options = { credentials: 'same-origin', cache: 'no-store' };
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    var response = await fetch('/api/auth/telegram-oidc/' + path, options);
    if (!response.ok) throw new Error('OIDC unavailable');
    return response.json();
  }
  async function refreshTelegramOidcControls() {
    if (!canOffer()) { showControls(false); return; }
    if (pendingRefresh) return;
    pendingRefresh = true;
    try {
      var result = await json('status');
      showControls(result && result.available === true);
    } catch (_) { showControls(false); }
    finally { pendingRefresh = false; }
  }

  async function start(login) {
    if (!available || otherMethods || !canOffer()) return;
    if (busy) {
      message(login, 'Дождитесь завершения предыдущего запроса и нажмите ещё раз.');
      return;
    }
    clearLinkOffer();
    var nameInput = get('regName');
    var registrationName = login ? undefined : nameInput?.value.trim();
    if (!login && (!registrationName || registrationName.length < 2 || registrationName.length > 24)) {
      nameInput?.focus(); message(false, 'Введите имя от 2 до 24 символов.'); return;
    }
    var phoneConsent = get(login ? 'loginOidcConsent' : 'regOidcConsent');
    var privacyConsent = phoneConsent; // combined explicit privacy + verified phone consent
    if (!privacyConsent?.checked || !phoneConsent?.checked) {
      var first = !privacyConsent?.checked ? privacyConsent : phoneConsent;
      if (first) first.focus();
      message(login, 'Отметьте согласие на обработку данных и передачу номера Telegram.');
      return;
    }
    var button = get(login ? 'loginOidcBtn' : 'regOidcBtn');
    var startedRevision = revision();
    var startedIntent = intentRevision;
    var brand = currentBrand();
    function stillCurrent() {
      return canOffer() && !otherMethods && revision() === startedRevision && intentRevision === startedIntent &&
        currentBrand() === brand && isLogin() === login && get('authModal')?.classList.contains('show');
    }
    var src = '';
    try { src = !login && localStorage.getItem('zt_src') === 'qr' ? 'qr' : ''; } catch (_) {}
    busy = true;
    if (button) { button.disabled = true; button.setAttribute('aria-busy','true'); }
    message(login, '');
    window.beginAuthOperation?.();
    try {
      var result = await json('start', { brand, intent: login ? 'login' : 'register', consent: true, sharePhoneConsent: true, src, ...(login ? {} : {name:registrationName}) });
      var target = new URL(result.authorizationUrl);
      if (target.origin !== 'https://oauth.telegram.org' || target.pathname !== '/auth' ||
          target.username || target.password || target.hash) throw new Error('Unexpected authorization URL');
      // Don't navigate after the user closed the modal, changed brand, or
      // entered a different session in this or another tab.
      if (!stillCurrent()) return;
      try { sessionStorage.setItem(intentKey, login ? 'login' : 'register'); } catch (_) {}
      window.location.assign(target.href);
    } catch (_) {
      if (stillCurrent()) message(login, 'Telegram Login недоступен. Используйте подтверждение контакта, код или PIN.');
    } finally {
      busy = false;
      if (button) { button.disabled = false; button.removeAttribute('aria-busy'); }
      window.endAuthOperation?.();
    }
  }

  async function resumeTelegramOidc() {
    var url = new URL(window.location.href);
    // Existing deep-link startup removes one-use query parameters before boot.
    // Use its preserved initial search, then remove our marker from both copies.
    var initial = new URLSearchParams(window.__initialSearch || url.search);
    var outcome = initial.get('oidc');
    if (outcome !== 'ready' && outcome !== 'fallback') return false;
    initial.delete('oidc');
    window.__initialSearch = initial.size ? '?' + initial.toString() : '';
    url.searchParams.delete('oidc');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    var returnLogin = false;
    try {
      returnLogin = sessionStorage.getItem(intentKey) === 'login';
      sessionStorage.removeItem(intentKey);
    } catch (_) {}
    if (hasSession()) return false;
    if (outcome === 'fallback') {
      window.toast?.('Вход через Telegram не завершён. Используйте обычную регистрацию или вход.', '🔑');
      otherMethods = false;
      window.openAuth?.(returnLogin);
      return false;
    }
    var startedRevision = revision();
    try {
      var result = await json('complete', {});
      if (hasSession() || revision() !== startedRevision) return false;
      if (result.status === 'registration-required') {
        // A verified, previously unknown subject/phone is not registered from
        // login intent. A fresh explicit registration and name are required.
        otherMethods = false;
        window.openAuth?.(false);
        window.toast?.('Профиль через Telegram ещё не создан. Зарегистрируйтесь или выберите другой способ.', '🔑');
        message(false, 'Для первого входа создайте профиль.');
        return false;
      }
      if (result.status === 'existing-ownership-flow') {
        otherMethods = true;
        var phone = typeof result.loginPhone === 'string' && /^\+7\d{10}$/.test(result.loginPhone) ? result.loginPhone : undefined;
        window.openTelegramCodeLogin?.(phone, false);
        showControls(available);
        if (result.canLink === true && phone) offerLink(phone);
        else window.toast?.('Автоматический вход недоступен. Используйте PIN или код из Telegram.', '🔑');
        return false;
      }
      if (!['registered','signed-in'].includes(result.status) || typeof result.token !== 'string' ||
          !result.token || !result.customer?.id || !['guest','cashier','dispatch','admin'].includes(result.customer.role) ||
          (result.status === 'registered' && result.customer.role !== 'guest') || Number(result.customer.verified) !== 1) {
        throw new Error('OIDC completion unavailable');
      }
      window.markAuthResetOnIdle?.();
      window.setUser(result.token, result.customer);
      if (get('authModal')?.classList.contains('show')) window.closeAuth?.();
      successNotice = window.toast?.(result.needPin ? 'Номер подтверждён через Telegram. Задайте PIN в профиле на случай недоступности Telegram.' : 'Профиль открыт.', '✅');
      return true;
    } catch (_) {
      if (!hasSession()) {
        window.toast?.('Не удалось завершить вход. Начните заново или используйте обычный способ.', '🔑');
        otherMethods = false;
        window.openAuth?.(returnLogin);
      }
      return false;
    }
  }

  window.invalidateTelegramOidcIntent = invalidateIntent;
  window.selectTelegramLegacyLogin = function () { invalidateIntent(); clearLinkOffer(); otherMethods = true; showControls(available); };
  window.resetTelegramOidcControls = function () { invalidateIntent(); clearLinkOffer(); otherMethods = false; showControls(available); };
  window.resetTelegramOidcChoiceForTab = function () { invalidateIntent(); clearLinkOffer(); if (available) otherMethods = false; };
  window.syncTelegramOidcControls = function () { showControls(available); };
  window.refreshTelegramOidcControls = refreshTelegramOidcControls;
  window.resumeTelegramOidc = resumeTelegramOidc;
  document.addEventListener('DOMContentLoaded', function () {
    get('oidcOtherMethods')?.addEventListener('click', () => {
      invalidateIntent(); clearLinkOffer(); otherMethods = !otherMethods; showControls(available);
      ['regOidcConsent','loginOidcConsent'].forEach(id => { if (get(id)) get(id).checked=false; });
      message(false, ''); message(true, '');
      get(isLogin() ? (otherMethods ? 'logPhone' : 'loginOidcConsent') : 'regName')?.focus();
    });
    get('logPhone')?.addEventListener('input', () => { if (linkPhone && fmtPhone(get('logPhone').value) !== fmtPhone(linkPhone)) clearLinkOffer(); });
    get('regOidcBtn')?.addEventListener('click', () => start(false));
    get('loginOidcBtn')?.addEventListener('click', () => start(true));
  });
})();
