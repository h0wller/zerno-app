/* public/app/core/auth.js — владелец модалки и входа */
(function () {
  'use strict';

  var loginMode = 'pin';
  var authReturnFocus = null;
  var authFocusTimer = null;
  var authPendingOperations = 0;
  var authClosePendingReset = false;
  var authResetOnIdle = false;
  var qrManualRegistration = false;
  var oidcOwnsManualRegistration = false;

  function beginAuthOperation() {
    authPendingOperations += 1;
    window.__authPendingOperations = authPendingOperations;
  }

  function endAuthOperation() {
    authPendingOperations = Math.max(0, authPendingOperations - 1);
    window.__authPendingOperations = authPendingOperations;
    if (!authPendingOperations && authClosePendingReset && authResetOnIdle) {
      authClosePendingReset = false;
      authResetOnIdle = false;
      resetAuthTransientState();
    }
  }

  function markAuthResetOnIdle() {
    authResetOnIdle = true;
  }

  function setAuthFormMode(login) {
    var rf = document.getElementById('regForm');
    var lf = document.getElementById('loginForm');
    var at = document.getElementById('authTitle');
    if (rf) rf.style.display = login ? 'none' : 'flex';
    if (lf) lf.style.display = login ? 'flex' : 'none';
    if (at) at.textContent = login ? 'Вход по номеру' : 'Создание профиля';
    var regTab = document.getElementById('toReg');
    var loginTab = document.getElementById('toLogin');
    if (regTab) regTab.setAttribute('aria-pressed', String(!login));
    if (loginTab) loginTab.setAttribute('aria-pressed', String(!!login));
  }

  function resetLoginPinState() {
    loginMode = 'pin';
    var pr = document.getElementById('logPinRow'); if (pr) pr.style.display = '';
    var ow = document.getElementById('logOtpWrap'); if (ow) ow.style.display = 'none';
    var bk = document.getElementById('otpBackRow'); if (bk) bk.style.display = 'none';
    var lb = document.getElementById('logBtn'); if (lb) lb.textContent = 'Войти';
    var getCode = document.getElementById('otpBtn'); if (getCode) getCode.style.display = '';
    var hint = document.getElementById('logOtpHint');
    if (hint) { hint.hidden = true; hint.textContent = ''; }
  }

  // Confirmation is not a session. Offer OTP as the primary next action,
  // but do not send a code until the guest explicitly requests it.
  function openTelegramCodeLogin(phone, codeFirst = true) {
    window.selectTelegramLegacyLogin?.();
    var modal = document.getElementById('authModal');
    var form = document.getElementById('loginForm');
    if (loginMode === 'otp' && modal?.classList.contains('show') && form?.style.display !== 'none') return;
    openAuth(true);
    resetLoginPinState();
    var input = document.getElementById('logPhone');
    if (input && phone) input.value = fmtPhone(phone);
    window.syncTelegramOidcControls?.();
    if (!codeFirst) return;
    loginMode = 'telegram-ready';
    var pin = document.getElementById('logPinRow'); if (pin) pin.style.display = 'none';
    var back = document.getElementById('otpBackRow'); if (back) back.style.display = '';
    var btn = document.getElementById('logBtn'); if (btn) btn.textContent = 'Получить код из Telegram';
    var getCode = document.getElementById('otpBtn'); if (getCode) getCode.style.display = 'none';
  }

  function getValidatedLoginPhone() {
    var phone = (document.getElementById('logPhone') || {}).value;
    if (ph10(phone).length < 10) {
      toast('Введите номер полностью', '📵');
      return null;
    }
    return phone;
  }

  function armPw() {
    ['regPin', 'logPin', 'logOtp', 'pinInput'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.type = 'password';
    });
  }

  function adaptAuthForTelegram(modal) {
    if (!modal) return;
    var webApp = window.Telegram && window.Telegram.WebApp;
    var isTg = !!(
      window.__isTgMiniApp ||
      window.__tgInitData ||
      (webApp && typeof webApp.initData === 'string' && webApp.initData.length > 0)
    );
    modal.classList.toggle('tg-mode', isTg);
    var telegramEntry = document.getElementById('regTgBtn');
    if (telegramEntry) telegramEntry.hidden = isTg;
    if (!isTg) return;

    var hint = modal.querySelector('.mhint, .subhint, #regForm .hint');
    if (hint) hint.style.display = 'none';
    // Согласие рендерится в authModal и проверяется обработчиком регистрации независимо от среды.

    if (window.__tgUser && window.__tgUser.name) {
      var rn = document.getElementById('regName');
      if (rn && !rn.value) rn.value = window.__tgUser.name;
    }
  }

  function applyQrRegistration(modal, login) {
    var params = new URLSearchParams(window.__initialSearch || location.search);
    var isQr = !login && !modal.classList.contains('tg-mode') && params.get('ref') === 'qr';
    var compact = isQr && !qrManualRegistration;
    modal.classList.toggle('qr-registration', compact);
    var choice = document.getElementById('regManualChoice');
    if (choice) {
      choice.hidden = !isQr;
      choice.setAttribute('aria-expanded', String(isQr && qrManualRegistration));
      choice.textContent = qrManualRegistration ? 'Скрыть ручную регистрацию' : 'Без Telegram';
    }
    var telegram = document.getElementById('regTgBtn');
    if (telegram) {
      telegram.classList.toggle('cta', compact);
      for (var cls of ['btn', 'ghost', 'auth-telegram-button']) telegram.classList.toggle(cls, !compact);
    }
    return compact;
  }

  // Only the feature-gated OIDC chooser may explicitly open/close the existing
  // manual QR form; the legacy QR toggle retains ownership when OIDC is off.
  window.setOidcManualRegistration = function (manual) {
    if (!manual && !oidcOwnsManualRegistration) return;
    oidcOwnsManualRegistration = manual;
    qrManualRegistration = manual;
    if (document.getElementById('toReg')?.getAttribute('aria-pressed') === 'true') applyAuthBrand(false);
  };

  function applyAuthBrand(login) {
    var modal = document.getElementById('authModal');
    if (!modal) return;
    adaptAuthForTelegram(modal);
    var compactQr = applyQrRegistration(modal, login);

    var title = document.getElementById('authTitle');
    var subtitle = modal.querySelector('.msub');
    if (login) {
      if (title) title.textContent = 'Вход по номеру';
      if (subtitle) {
        subtitle.textContent = 'Войдите по номеру телефона, чтобы вернуться к своему профилю и заказам.';
        subtitle.hidden = false;
      }
      return;
    }

    if (title) title.textContent = 'Создание профиля';
    if (subtitle) {
      subtitle.textContent = compactQr ? 'Номер телефона и подтверждение в Telegram.' : '';
      subtitle.hidden = !compactQr;
    }
  }

  function openAuth(login) {
    if (typeof login === 'undefined') login = false;
    armPw();

    var am = document.getElementById('authModal');
    if (am && !am.classList.contains('show')) {
      var active = document.activeElement;
      authReturnFocus = active && active !== document.body ? active : null;
    }
    if (am && !am.classList.contains('show')) {
      authClosePendingReset = false;
      authResetOnIdle = false;
    }
    if (am) am.classList.add('show');

    setAuthFormMode(login);
    applyAuthBrand(login);
    if (typeof window.refreshTelegramOidcControls === 'function') window.refreshTelegramOidcControls();
    if (typeof syncOverlay === 'function') syncOverlay();
    if (authFocusTimer) clearTimeout(authFocusTimer);
    authFocusTimer = setTimeout(function () {
      authFocusTimer = null;
      if (!am || !am.classList.contains('show')) return;
      // Do not steal focus after the user has started interacting with the dialog.
      if (am.contains(document.activeElement)) return;
      var target = document.getElementById(am.classList.contains('oidc-first') ? (login ? 'loginOidcConsent' : 'regName') : login ? 'logPhone' : am.classList.contains('qr-registration') ? 'regPhone' : 'regName');
      if (target) target.focus();
    }, 180);
  }

  function resetAuthTransientState() {
    // Временные состояния не должны переживать закрытие модалки.
    loginMode = 'pin';
    qrManualRegistration = false;
    oidcOwnsManualRegistration = false;

    ['consentBox', 'regOidcConsent', 'loginOidcConsent'].forEach(function (id) {
      var consent = document.getElementById(id);
      if (consent) consent.checked = false;
    });

    ['regOtp', 'logOtp'].forEach(function (id) {
      var input = document.getElementById(id);
      if (input) input.value = '';
    });

    resetLoginPinState();
    window.resetTelegramOidcControls?.();
  }

  function closeAuth() {
    // Closing a dialog is a user decision even while its request is pending.
    window.invalidateTelegramOidcIntent?.();
    if (authFocusTimer) {
      clearTimeout(authFocusTimer);
      authFocusTimer = null;
    }
    var am = document.getElementById('authModal');
    if (am) am.classList.remove('show');
    if (authPendingOperations) authClosePendingReset = true;
    else {
      authClosePendingReset = false;
      authResetOnIdle = false;
      resetAuthTransientState();
    }
    if (typeof syncOverlay === 'function') syncOverlay();
    var returnTarget = authReturnFocus;
    authReturnFocus = null;
    if (returnTarget && returnTarget.isConnected && typeof returnTarget.focus === 'function') returnTarget.focus();
  }


  // Clicking the backdrop dismisses the auth dialog; clicks inside the card do not.
  document.addEventListener('click', function (event) {
    var modal = document.getElementById('authModal');
    if (modal && modal.classList.contains('show') && event.target === modal) closeAuth();
  });

  // A modal dialog keeps keyboard focus inside and closes on Escape.
  document.addEventListener('keydown', function (event) {
    var modal = document.getElementById('authModal');
    if (!modal || !modal.classList.contains('show')) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      closeAuth();
      return;
    }

    if (event.key !== 'Tab') return;
    var focusable = Array.prototype.filter.call(
      modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      function (element) {
        return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
      }
    );
    if (!focusable.length) {
      event.preventDefault();
      modal.focus();
      return;
    }

    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  });

  function authSwap(login) {
    setAuthFormMode(login);
    applyAuthBrand(login);
    window.resetTelegramOidcChoiceForTab?.();
    window.syncTelegramOidcControls?.();
    if (login) resetLoginPinState();
    var modal = document.getElementById('authModal');
    var target = document.getElementById(modal?.classList.contains('oidc-first') ? (login ? 'loginOidcConsent' : 'regName') : login ? 'logPhone' : modal?.classList.contains('qr-registration') ? 'regPhone' : 'regName');
    if (modal && modal.classList.contains('show') && target) target.focus();
  }


  async function unsubscribePushSubscription(notifyServer) {
    var subscription = null;
    var token = '';
    try { token = localStorage.getItem('zt_fcm_token') || ''; } catch (_) {}
    try {
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        var registration = await navigator.serviceWorker.ready;
        subscription = await registration.pushManager.getSubscription();
      }
    } catch (_) {}

    var device = {
      endpoint: subscription ? subscription.endpoint : '',
      token: token
    };

    if (notifyServer && window.USER_TOKEN && (device.endpoint || device.token)) {
      try {
        await api('/push/unsubscribe', { method: 'POST', body: device });
      } catch (_) {
        // /api/exit receives the same device tuple and retries revocation.
      }
    }

    if (subscription) {
      try { await subscription.unsubscribe(); } catch (_) {}
    }
    return device;
  }

  function resetAuthenticatedUser() {
    window.setUser(null, null);
    window.mode = 'guest';
    if (typeof window.closeProfileSettings === 'function') window.closeProfileSettings();
    if (typeof closePanel === 'function') closePanel();
    if (typeof renderAll === 'function') renderAll();
  }

  async function performAccountDeletion() {
    try {
      await api('/me', { method: 'DELETE' });
    } catch (error) {
      alert(error?.data?.code === 'ACTIVE_ORDERS_EXIST'
        ? error.message
        : 'Не удалось удалить профиль. Попробуйте позже или напишите на почту из политики конфиденциальности.');
      return false;
    }
    // A rejected deletion must not disable delivery notifications on this device.
    await unsubscribePushSubscription(false);
    resetAuthenticatedUser();
    alert('Профиль удалён.');
    openAuth();
    return true;
  }
  window.performAccountDeletion = performAccountDeletion;

  document.addEventListener('DOMContentLoaded', function () {
    async function checkTgLaunch() {
      if (localStorage.getItem('zt_user')) return;
      var tg = window.Telegram && window.Telegram.WebApp;
      var initData = tg && tg.initData;
      if (!initData) return;
      var revision = Number(window.__authSessionRevision) || 0;
      try {
        if (typeof tg.ready === 'function') tg.ready();
        var r = await api('/auth/tg-link', {
          method: 'POST',
          body: { initData: initData }
        });
        if ((Number(window.__authSessionRevision) || 0) !== revision || localStorage.getItem('zt_user')) return;
        if (r && r.needLogin) {
          openTelegramCodeLogin();
          toast('Для входа подтвердите номер кодом из Telegram или используйте свой PIN.', '🔑');
        } else if (r && r.needPhone) {
          window.__tgInitData = initData;
          window.__tgUser = r.tgUser;
          var rn = document.getElementById('regName');
          if (rn && !rn.value && r.tgUser && r.tgUser.name) rn.value = r.tgUser.name;
        }
      } catch (_) {}
    }
    checkTgLaunch();

    var toLogin = document.getElementById('toLogin');
    if (toLogin) toLogin.onclick = function () { authSwap(true); };

    var manualChoice = document.getElementById('regManualChoice');
    if (manualChoice) manualChoice.onclick = function () {
      qrManualRegistration = !qrManualRegistration;
      applyAuthBrand(false);
      if (qrManualRegistration) document.getElementById('regName')?.focus();
    };

    var toReg = document.getElementById('toReg');
    if (toReg) toReg.onclick = function () { authSwap(false); };

    var authModeSwitch = document.querySelector('#authModal .auth-mode-switch');
    if (authModeSwitch) {
      authModeSwitch.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
        var tabs = [toReg, toLogin].filter(Boolean);
        if (!tabs.length) return;
        event.preventDefault();
        var current = tabs.indexOf(document.activeElement);
        var next = event.key === 'Home' ? 0 : (event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length);
        authSwap(next === 1);
        tabs[next].focus();
      });
    }

    var skipAuth = document.getElementById('skipAuth');
    if (skipAuth) {
      skipAuth.onclick = function () {
        window.onboarded = true;
        localStorage.setItem('zt_onb', '1');
        closeAuth();
        if (typeof toast === 'function') toast('Можно смотреть меню. Профиль — по кнопке с аватаром', '👀');
      };
    }

    // Enter ведёт к следующему видимому полю, а на последнем поле отправляет форму.
    [['regForm', 'regBtn'], ['loginForm', 'logBtn']].forEach(function (pair) {
      var form = document.getElementById(pair[0]);
      if (!form) return;
      form.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
        e.preventDefault();
        var fields = Array.prototype.filter.call(
          form.querySelectorAll('input:not([type="checkbox"])'),
          function (el) { return el.offsetParent !== null && !el.disabled; }
        );
        var idx = fields.indexOf(e.target);
        if (idx > -1 && idx < fields.length - 1) { fields[idx + 1].focus(); return; }
        var btn = document.getElementById(pair[1]);
        if (btn && btn.offsetParent !== null) btn.click();
      });
    });

    var logBtn = document.getElementById('logBtn');
    if (logBtn) {
      logBtn.onclick = async function () {
        if (logBtn.disabled) return;
        if (loginMode === 'telegram-ready') {
          document.getElementById('otpBtn')?.click();
          return;
        }
        var phone = getValidatedLoginPhone();
        if (!phone) return;
        beginAuthOperation();
        logBtn.disabled = true;
        logBtn.setAttribute('aria-busy', 'true');
        logBtn.textContent = 'Входим…';
        try {
          if (loginMode === 'otp') {
            var otpVal = (document.getElementById('logOtp') || {}).value.trim();
            var rOtp = await api('/auth/login', {
              method: 'POST',
              body: { phone: phone, otp: otpVal, ...(window.telegramLinkConsent?.() === true ? {rememberTelegram:true} : {}) }
            });
            markAuthResetOnIdle();
            window.setUser(rOtp.token, rOtp.customer);
            closeAuth();
            if (typeof renderAll === 'function') renderAll();
            if (typeof window.openPanel === 'function') window.openPanel();
            if (rOtp.telegramLinked === true) toast('Профиль открыт. В следующий раз можно войти через Telegram.', '✅');
            else if (rOtp.telegramLinked === false) toast('Профиль открыт, но Telegram не подключён. Выйдите и войдите через Telegram ещё раз, если хотите его подключить.', '🔑');
            else toast('С возвращением, ' + rOtp.customer.name + '! Ваш профиль открыт.', '🔗');
            if (rOtp.needPin) toast('PIN не задан. Задайте PIN в профиле — кнопка 🔐', '🔐');
          } else {
            var pinVal = (document.getElementById('logPin') || {}).value.trim();
            var rPin = await api('/auth/login', {
              method: 'POST',
              body: { phone: phone, pin: pinVal, ...(window.telegramLinkConsent?.() === true ? {rememberTelegram:true} : {}) }
            });
            markAuthResetOnIdle();
            window.setUser(rPin.token, rPin.customer);
            closeAuth();
            if (typeof renderAll === 'function') renderAll();
            if (typeof window.openPanel === 'function') window.openPanel();
            if (rPin.telegramLinked === true) toast('Профиль открыт. В следующий раз можно войти через Telegram.', '✅');
            else if (rPin.telegramLinked === false) toast('Профиль открыт, но Telegram не подключён. Выйдите и войдите через Telegram ещё раз, если хотите его подключить.', '🔑');
            else toast('С возвращением, ' + rPin.customer.name + '! Ваш профиль открыт.', '🔗');
          }
        } catch (e) {
          if (e.code === 409) {
            toast(e.message || 'Сначала подтвердите номер кодом из Telegram или SMS.', '🔑');
          } else {
            toast(e.message, '⚠️');
          }
        } finally {
          logBtn.disabled = false;
          logBtn.removeAttribute('aria-busy');
          logBtn.textContent = loginMode === 'otp' ? 'Войти по коду' : 'Войти';
          endAuthOperation();
        }
      };
    }

    var otpBtn = document.getElementById('otpBtn');
    if (otpBtn) {
      otpBtn.onclick = async function () {
        if (otpBtn.disabled) return;
        var phone = getValidatedLoginPhone();
        if (!phone) return;
        beginAuthOperation();
        otpBtn.disabled = true;
        otpBtn.setAttribute('aria-busy', 'true');
        otpBtn.textContent = 'Отправляем код…';
        var primary = loginMode === 'telegram-ready' ? document.getElementById('logBtn') : null;
        if (primary) {
          primary.disabled = true;
          primary.textContent = 'Отправляем код…';
        }
        try {
          var otpResult = await api('/auth/request-otp', { method: 'POST', body: { phone: phone } });
          var otpChannel = otpResult.via === 'sms' ? 'SMS' : 'Telegram';
          loginMode = 'otp';
          otpBtn.style.display = '';
          var pr = document.getElementById('logPinRow'); if (pr) pr.style.display = 'none';
          var ow = document.getElementById('logOtpWrap'); if (ow) ow.style.display = '';
          var bk = document.getElementById('otpBackRow'); if (bk) bk.style.display = '';
          var lb = document.getElementById('logBtn'); if (lb) lb.textContent = 'Войти по коду';
          var hint = document.getElementById('logOtpHint');
          if (hint) { hint.textContent = 'Код отправлен в ' + otpChannel + '. Введите его в поле выше.'; hint.hidden = false; }
          var otpInput = document.getElementById('logOtp');
          var authModal = document.getElementById('authModal');
          if (otpInput) {
            otpInput.value = '';
            if (authModal && authModal.classList.contains('show')) otpInput.focus();
          }
          toast('Код отправлен в ' + otpChannel, '🔑');
        } catch (e) {
          toast(e.message, '⚠️');
        } finally {
          otpBtn.disabled = false;
          otpBtn.removeAttribute('aria-busy');
          otpBtn.textContent = '🔑 Получить код для входа';
          if (primary) {
            primary.disabled = false;
            if (loginMode === 'telegram-ready') primary.textContent = 'Получить код из Telegram';
          }
          endAuthOperation();
        }
      };
    }

    var otpBack = document.getElementById('otpBack');
    if (otpBack) otpBack.onclick = function () {
      resetLoginPinState();
      var pin = document.getElementById('logPin');
      if (pin) pin.focus();
    };

    var profileTopBtn = document.getElementById('profileTopBtn');
    if (profileTopBtn) {
      profileTopBtn.onclick = function () {
        if (window.me) {
          if (typeof openPanel === 'function') openPanel('profile');
        } else {
          openAuth();
        }
      };
    }

    var brandLogo = document.querySelector('.topbar .brand');
    if (brandLogo) {
      brandLogo.onclick = function () {
        if (typeof mode !== 'undefined' && mode !== 'guest') {
          if (typeof setMode === 'function') setMode('guest');
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      };
    }

    var logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
      logoutBtn.onclick = async function () {
        const device = await unsubscribePushSubscription(true);
        try {
          await api('/exit', { method: 'POST', body: device });
          try {
            localStorage.removeItem('zt_fcm');
            localStorage.removeItem('zt_fcm_token');
          } catch (_) {}
        } catch (_) {}
        resetAuthenticatedUser();
        openAuth();
      };
    }

  });

  window.beginAuthOperation = beginAuthOperation;
  window.endAuthOperation = endAuthOperation;
  window.markAuthResetOnIdle = markAuthResetOnIdle;
  window.openAuth = openAuth;
  window.openTelegramCodeLogin = openTelegramCodeLogin;
  window.closeAuth = closeAuth;
  window.authSwap = authSwap;
  window.applyAuthBrand = applyAuthBrand;
})();
