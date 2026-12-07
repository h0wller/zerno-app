/* public/app/core/auth-session.js — состояние пользовательской сессии */
(function () {
  'use strict';

  var STAFF_ROLE_ATTRIBUTE = 'data-staff-role';
  var STAFF_READY_ATTRIBUTE = 'data-staff-ready';

  function setUser(token, customer) {
    // Increment only when session identity changes; profile refreshes for the
    // same token/customer must not invalidate unrelated async auth work.
    var previousToken = window.USER_TOKEN || null;
    var previousCustomerId = window.me && window.me.id != null ? String(window.me.id) : null;
    var nextToken = token || null;
    var nextCustomerId = customer && customer.id != null ? String(customer.id) : null;
    var identityChanged = previousToken !== nextToken || previousCustomerId !== nextCustomerId;
    if (identityChanged) {
      window.__authSessionRevision = (Number(window.__authSessionRevision) || 0) + 1;
    }
    window.USER_TOKEN = token;
    window.__ztAuthDead = !token;
    try {
      if (token) localStorage.setItem('zt_user', token);
      else localStorage.removeItem('zt_user');
    } catch (_) {}

    window.me = customer;
    if (window.ztBus && typeof window.ztBus.emit === 'function') {
      window.ztBus.emit('auth:user-changed', customer);
    }
    var staffRole = token && customer && ['admin', 'cashier', 'dispatch'].indexOf(customer.role) !== -1
      ? customer.role
      : '';
    var root = document.documentElement;
    try {
      if (staffRole) localStorage.setItem('zt_role', staffRole);
      else localStorage.removeItem('zt_role');
    } catch (_) {}
    if (staffRole) root.setAttribute(STAFF_ROLE_ATTRIBUTE, staffRole);
    else root.removeAttribute(STAFF_ROLE_ATTRIBUTE);
    root.setAttribute(STAFF_READY_ATTRIBUTE, '1');
    if (identityChanged) {
      // Chat owns its scoped transcript and cursor; legacy callers keep these mirrors.
      window.historyLoaded = false;
      window.lastChatId = 0;
    }

    if (typeof initChatPointer === 'function') initChatPointer();
    if (typeof showBadge === 'function') showBadge();

    window.onboarded = true;
    try { localStorage.setItem('zt_onb', '1'); } catch (_) {}

    var initChar = (customer && customer.name && customer.name.trim())
      ? customer.name.trim().charAt(0).toUpperCase()
      : '?';
    var topAva = document.getElementById('profileTopBtn');
    if (topAva) topAva.textContent = initChar;
    var profAva = document.getElementById('avInit');
    if (profAva) profAva.textContent = initChar;

    var qm = document.getElementById('qrMini');
    var qmain = document.getElementById('qrMain');
    if (customer && customer.qr && typeof drawQR === 'function') {
      if (qm) drawQR(qm, customer.qr);
      if (qmain) drawQR(qmain, customer.qr);
    }

    var fcmT = '';
    try { fcmT = localStorage.getItem('zt_fcm_token') || ''; } catch (_) {}
    if (fcmT && customer && typeof api === 'function') {
      api('/push/fcm', { method: 'POST', body: { token: fcmT } }).catch(function () {});
    }
  }

  window.setUser = setUser;

  /* Both keys are hints from another tab: revalidate through /api/me before layout changes. */
  var storageReloadPending = false;
  window.addEventListener('storage', function (e) {
    if (!e || (e.key !== 'zt_user' && e.key !== 'zt_role')) return;
    var root = document.documentElement;

    if (e.key === 'zt_role') {
      // Without a token, a role hint cannot grant staff layout or access.
      if (!localStorage.getItem('zt_user')) {
        root.removeAttribute(STAFF_ROLE_ATTRIBUTE);
        root.setAttribute(STAFF_READY_ATTRIBUTE, '1');
        return;
      }
      if (e.newValue === root.getAttribute(STAFF_ROLE_ATTRIBUTE) || storageReloadPending) return;

      root.removeAttribute(STAFF_ROLE_ATTRIBUTE);
      root.removeAttribute(STAFF_READY_ATTRIBUTE);
      storageReloadPending = true;
      window.location.reload();
      return;
    }

    if (!e.newValue) {
      if (typeof window.setUser === 'function') {
        window.setUser(null, null);
      } else {
        root.removeAttribute(STAFF_ROLE_ATTRIBUTE);
        root.setAttribute(STAFF_READY_ATTRIBUTE, '1');
        window.USER_TOKEN = null;
        window.me = null;
      }
      return;
    }

    if (e.newValue === window.USER_TOKEN || storageReloadPending) return;

    // The new token must pass /api/me in boot() before staff layout is restored.
    root.removeAttribute(STAFF_ROLE_ATTRIBUTE);
    root.removeAttribute(STAFF_READY_ATTRIBUTE);
    storageReloadPending = true;
    window.location.reload();
  });
})();
