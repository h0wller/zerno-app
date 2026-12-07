/* public/app/core/deeplink.js — Ф3.15: диплинки (brand/tab/no/support) + Telegram Mini App. */
import { restoreOrderItems } from './order-reorder.js';
(function(){
'use strict';

var QS = new URLSearchParams(location.search);

function buildAppReturnPath(brandOverride) {
  var pathname = window.__initialPathname || location.pathname || '/';
  var search = typeof window.__initialSearch === 'string' ? window.__initialSearch : location.search;
  var hash = typeof window.__initialHash === 'string' ? window.__initialHash : location.hash;
  var target = new URL(pathname + search + hash, location.origin);

  [
    'auth_token', 'access_token', 'token', 'pollToken', 'ref',
    'tgWebAppData', 'tgWebAppPlatform', 'tgWebAppVersion', 'tgWebAppBotId'
  ].forEach(function (key) {
    target.searchParams.delete(key);
  });

  if (brandOverride === 'coffee' || brandOverride === 'delivery') {
    target.searchParams.set('brand', brandOverride);
  }

  // Older Telegram clients may place signed launch data inside the URL hash.
  if (/tgWebApp(?:Data|Platform|Version|BotId)=/i.test(target.hash)) {
    target.hash = '';
  }

  return target.pathname + target.search + target.hash;
}
window.getAppReturnPath = buildAppReturnPath;


// A one-time Telegram auth token must not remain in browser history/referrers.
if (QS.has('auth_token')) {
  var safeQuery = new URLSearchParams(location.search);
  safeQuery.delete('auth_token');
  var safeSearch = safeQuery.toString();
  try {
    history.replaceState(null, '', location.pathname + (safeSearch ? '?' + safeSearch : '') + location.hash);
  } catch (_) {}
}
if (typeof window.__initialSearch === 'undefined') {
  window.__initialSearch = location.search;
}

/* ── QR с постера: ?ref=qr → запомнить источник и сразу открыть регистрацию (если гость не вошёл) ── */
(function initQrRef() {
  if (QS.get('ref') !== 'qr') return;
  try { localStorage.setItem('zt_src', 'qr'); } catch (_) {}
  var t0 = Date.now();
  var iv = setInterval(function () {
    var loggedIn = false;
    try { loggedIn = !!localStorage.getItem('zt_user'); } catch (_) {}
    if (loggedIn || Date.now() - t0 > 8000) { clearInterval(iv); return; }
    if (typeof window.openAuth === 'function') {
      clearInterval(iv);
      window.openAuth(false);
    }
  }, 300);
})();

  // [tg-web-seamless-auth-v1]
  (function initAuthTokenLogin() {
    var at = QS.get('auth_token');
    if (!at) return;
    var t0 = Date.now(), iv = setInterval(function() {
      if (typeof api === 'function' && typeof window.setUser === 'function') {
        clearInterval(iv);
        var revision = Number(window.__authSessionRevision) || 0;
        api('/me', { headers: { Authorization: 'Bearer ' + at } })
          .then(function(res) {
            if (res && res.customer && (Number(window.__authSessionRevision) || 0) === revision) {
              window.setUser(at, res.customer);
              if (typeof renderAll === 'function') renderAll();
              if (typeof toast === 'function') toast('Вход выполнен! С возвращением, ' + res.customer.name, '👋');
            }
          })
          .catch(function() {});
      }
      if (Date.now() - t0 > 4000) clearInterval(iv);
    }, 150);
  })();

/* ── v10-support: диплинк выбора темы поддержки (?support=choose) ── */
/* Support topic selection and #supportChooseOverlay are owned by chat-core.js. */

/* ── v69: диплинк заказов: «мой заказ» → фокус, «мои заказы» → история ── */
(function(){
  function prefersReducedMotion() {
    return typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  var css = document.createElement('style');
  css.textContent = '.myOrderCard.flash{outline:3px solid rgba(31,78,140,.55);outline-offset:2px;animation:oflash 2.4s}' +
  '@keyframes oflash{0%{background:#EAF1F9}100%{background:#fff}}' +
  '@media (prefers-reduced-motion:reduce){.myOrderCard.flash{animation:none}}';
  document.head.appendChild(css);

  var bP = QS.get('brand');
  var tab = QS.get('tab');
  var no = QS.get('no');

  function ensureProfileReady() {
    var pv = document.getElementById('pvProfile');
    if (pv && !pv.hidden) {
      var nu = document.getElementById('profileNoUser');
      var pb = document.getElementById('profileBox');
      if (nu && nu.hidden && pb && pb.hidden && typeof renderProfile === 'function') {
        renderProfile();
      }
    }
  }

  function orderSession() {
    return JSON.stringify([Number(window.__authSessionRevision) || 0,
      window.USER_TOKEN || localStorage.getItem('zt_user'), window.me?.id ?? null]);
  }

  function isOrderSession(session) {
    return !!window.me && session === orderSession() && window.brand === 'delivery';
  }

  async function openRequestedOrder() {
    var session = orderSession();
    openOrdersView();
    if (!no) {
      if (typeof window.renderOrdersModal === 'function') window.renderOrdersModal();
      return;
    }
    try {
      var recent = await api('/orders/mine');
      if (!isOrderSession(session)) return;
      var order = (recent.orders || []).find(function(item) { return String(item.no) === no; });
      if (!order && /^[1-9][0-9]*$/.test(no)) {
        var exact = await api('/orders/mine?no=' + encodeURIComponent(no));
        if (!isOrderSession(session)) return;
        order = (exact.orders || []).find(function(item) { return String(item.no) === no; });
      }
      if (!order) {
        if (typeof toast === 'function') toast('Заказ не найден в вашем профиле', 'ℹ️');
        return;
      }
      if (typeof window.loadMyOrders === 'function') await window.loadMyOrders();
      if (!isOrderSession(session)) return;
      if (typeof window.focusMyOrder === 'function' && window.focusMyOrder(order.no, prefersReducedMotion())) return;
      if (typeof window.openOrderTrackModal === 'function') window.openOrderTrackModal(order);
    } catch (e) {
      if (isOrderSession(session) && typeof toast === 'function') toast('Не удалось открыть заказ. Попробуйте ещё раз.', '⚠️');
    }
  }

  function openStaffOrdersView() {
    if (!window.me || !['dispatch', 'cashier', 'admin'].includes(window.me.role)) {
      if (typeof toast === 'function') toast('Доступно только сотрудникам', '⚠️');
      return;
    }
    if (typeof window.closePanel === 'function') window.closePanel();
    if (typeof window.setMode === 'function') window.setMode('orders');
  }

  function openOrdersView() {
    try {
      openPanel('profile');
      setTab('profile');
      if (typeof renderProfile === 'function') renderProfile();
      setTimeout(ensureProfileReady, 600);
    } catch(e) {}
  }

  function openReviewView(_forReview) {
    try {
      openPanel('profile');
      setTab('profile');
      if (typeof renderProfile === 'function') renderProfile();
      setTimeout(function() {
        ensureProfileReady();
        var btn = document.getElementById('reviewBtn');
        if (btn) {
          btn.scrollIntoView({
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            block: 'center'
          });
          btn.classList.add('glow');
        }
      }, 500);
    } catch(e) {}
  }

  function apply() {
    try {
      if (bP && bP !== brand) {
        brand = bP;
        document.querySelectorAll('#brandSeg button').forEach(function(x) {
          x.classList.toggle('on', x.dataset.brand === brand);
        });
        if (typeof window.syncBrandViews === 'function') window.syncBrandViews();
        if (brand === 'delivery' && (!window.DMENU || !window.DMENU.length) && typeof loadDelivery === 'function') loadDelivery();
      }

      if (tab === 'orders' || tab === 'staff_orders') {
        if (window.me) {
          if (tab === 'staff_orders') openStaffOrdersView();
          else openRequestedOrder();
        } else { window.__ztPendingDeep = tab; openAuth(); }
      }
      if (tab === 'profile' || tab === 'review') {
        if (window.me) { openReviewView(tab === 'review'); }
        else { window.__ztPendingDeep = tab; openAuth(); }
      }
      if (tab === 'bonus') {
        if (window.me) {
          openPanel('profile');
          setTab('bonus');
          setTimeout(function () {
            if (typeof openQRFull === 'function') {
              try { openQRFull(); } catch (e) {}
            }
          }, 500);
        }
        else { window.__ztPendingDeep = 'bonus'; openAuth(); }
      }
      
      if (tab === 'staff_chat') {
        const targetKey = QS.get('key');
        setTimeout(() => {
          if (targetKey && typeof window.openStaffChatThread === 'function') {
            window.openStaffChatThread(targetKey);
          } else if (typeof window.openStaffChat === 'function') {
            window.openStaffChat();
          }
        }, 300);
      }
  
      if (tab === 'chat') {
        var cp = document.getElementById('chatPanel');
        if (cp && QS.get('support') !== 'choose') cp.classList.add('open');
        if (QS.get('ctx')) {
          setTimeout(function () {
            if (typeof window.reloadChatThread === 'function') window.reloadChatThread();
            if (typeof window.setBotName === 'function') window.setBotName();
          }, 350);
        }
      }
    } catch(e) {}
  }

  var t0 = Date.now(), iv = setInterval(function() {
    var ready = (typeof me !== 'undefined' && (me || !localStorage.getItem('zt_user')));
    if (ready || Date.now() - t0 > 4000) { clearInterval(iv); apply(); }
  }, 150);

  if (window.ztBus) window.ztBus.on('auth:user-changed', function(customer) {
    if (!customer || !window.me) return;
    var pend = window.__ztPendingDeep;
    if (!pend) return;
    window.__ztPendingDeep = null;
    var session = orderSession();
    setTimeout(function() {
      if (!window.me || session !== orderSession()) return;
      if (pend === 'orders') openRequestedOrder();
      else if (pend === 'staff_orders') openStaffOrdersView();
      else if (pend === 'bonus') { openPanel('profile'); setTab('bonus'); }
      else if (pend === 'profile' || pend === 'review') openReviewView(pend === 'review');
    }, 150);
  });

  // [tg-mini-app-reorder]
  (function () {
    var rid = QS.get('reorder');
    if (!rid) return;
    var tries = 0;
    var ivReorder = setInterval(function () {
      tries++;
      if (window.me && typeof api === 'function') {
        clearInterval(ivReorder);
        var session = orderSession();
        api('/orders/mine?id=' + encodeURIComponent(rid)).then(async function (data) {
          if (!isOrderSession(session)) return;
          var order = (data.orders || []).find(function (x) { return x.id === rid; });
          if (!order) {
            if (typeof toast === 'function') toast('Заказ не найден в вашем профиле', 'ℹ️');
            return;
          }
          if ((!Array.isArray(window.DMENU) || !window.DMENU.length) &&
              (order.items || []).some(function (item) { return item.opt && !Number.isInteger(item.oi); }) &&
              typeof window.loadDelivery === 'function') {
            await window.loadDelivery();
          }
          if (!isOrderSession(session)) return;
          var restored = restoreOrderItems(order.items, window.DMENU);
          if (restored.some(function (item) { return item.opt && item.oi < 0; })) {
            if (typeof toast === 'function') toast('Не удалось восстановить вариант одной из позиций. Проверьте меню и повторите заказ.', '⚠️');
            return;
          }
          if (!isOrderSession(session) || typeof window.replaceCartItems !== 'function') return;
          window.replaceCartItems(restored);
          if (typeof window.syncAddButtons === 'function') window.syncAddButtons();
          var cp = document.getElementById('cartPanel');
          if (cp) cp.classList.add('open');
          if (typeof window.syncOverlay === 'function') window.syncOverlay();
          if (typeof toast === 'function') toast('Заказ восстановлен в корзине', '🛒');
        }).catch(function () {});
      }
      if (tries > 40) clearInterval(ivReorder);
    }, 250);
  })();

  if (QS.get('support') !== 'choose') {
    try { history.replaceState(null, '', location.pathname); } catch(e) {}
  }
})();

})();
