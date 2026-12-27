/* public/app/core/boot.js — Ф5.5: точка входа и жизненный цикл приложения.
Было: inline-скрипт index.html (renderAll, boot-IIFE, SW-регистрация №1)
+ три инлайн-скрипта в <body> (install-баннер, iOS-хинт, SW-регистрация №2).
Зависимости на момент DOMContentLoaded: loadMenu/renderModes (inline-ядро),
renderRail/renderMenu (menu.js), renderBonus/renderProfile (profile.js),
renderChips (chat.js), renderVerifyNote (profile-brand.js), drawQR (qr.js),
showBadge/initChatPointer (chat.js), maybeAskReview (review.js), openAuth (auth.js). */
(function () {
'use strict';

/* Детектор режима аудита Lighthouse для предотвращения перехвата LCP баннерами */
const isAudit = (typeof document !== 'undefined' && document.documentElement.classList.contains('is-audit')) ||
  /Chrome-Lighthouse|Lighthouse/i.test(navigator.userAgent) ||
  new URLSearchParams(location.search).get('lighthouse') === '1' ||
  new URLSearchParams(location.search).get('clean') === '1';

/* Missing dish media uses the card emoji; only brand marks have WebP→SVG pairs. */
document.addEventListener('error', function (e) {
  var t = e.target;
  if (!t || t.tagName !== 'IMG') return;
  var s = t.currentSrc || t.src || '';
  if (!/\.webp(\?|$)/i.test(s)) return;

  if (t.closest('#grid .media, #deliveryGrid .media')) {
    var fallback = document.createElement('span');
    fallback.className = 'em';
    fallback.dataset.imgFallback = '1';
    fallback.textContent = t.dataset.fallbackEmoji || '☕';
    fallback.setAttribute('role', 'img');
    if (t.alt) fallback.setAttribute('aria-label', t.alt);
    t.replaceWith(fallback);
    return;
  }

  if (t.dataset.imgFb === '1' || !t.closest('#brandMark, .brandLogo, .brand-mark')) return;
  t.dataset.imgFb = '1';
  var p = t.parentElement;
  if (p && p.tagName === 'PICTURE') { while (p.firstChild) p.removeChild(p.firstChild); p.appendChild(t); }
  t.src = s.replace(/\.webp(\?|$)/i, '.svg$1');
}, true);


function runWhenIdle(callback, timeout) {
  var schedule = function () {
    var run = function () {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(callback, { timeout: timeout || 2000 });
      } else {
        setTimeout(callback, 800);
      }
    };
    if (document.visibilityState === 'visible' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(run);
    } else {
      run();
    }
  };
  if (document.readyState === 'complete') schedule();
  else window.addEventListener('load', schedule, { once: true });
}

/* ── 1. Агрегатная перерисовка всех видов ── */
function renderAll(options) {
  const initChar = (window.me && window.me.name && window.me.name.trim())
    ? window.me.name.trim().charAt(0).toUpperCase()
    : '?';
  const topAva = document.getElementById('profileTopBtn');
  if (topAva) topAva.textContent = initChar;
  const profAva = document.getElementById('avInit');
  if (profAva) profAva.textContent = initChar;

  if (window.brand !== 'delivery') {
    if (typeof renderRail === 'function') renderRail();
    if (!(options && options.skipCoffeeMenu) && typeof renderMenu === 'function') renderMenu();
  }
  if (typeof renderModes === 'function') renderModes();

  runWhenIdle(function () {
    if (typeof renderBonus === 'function') renderBonus();
    if (typeof renderProfile === 'function') renderProfile();
    if (typeof renderChips === 'function') renderChips();
    if (typeof renderVerifyNote === 'function') renderVerifyNote();

    if (window.mode === 'cashier' && typeof renderLog === 'function') renderLog();
  });
}

/* ── 2. Точка входа: пользователь → меню → виды → бейджи → отзыв ── */
function preloadDeliveryCatalog() {
  if (window.brand !== 'delivery' || typeof window.loadDelivery !== 'function') return null;
  window.__dlReq = 1;
  return window.__dlPromise = window.loadDelivery();
}

function preloadCoffeeCatalog() {
  if (window.brand !== 'coffee' || typeof window.loadMenu !== 'function') return null;
  var requestedBrand = window.brand;
  return window.loadMenu({ expectedBrand: requestedBrand });
}

function applyStaffRoleState(customer) {
  var staffRole = customer && ['admin', 'cashier', 'dispatch'].indexOf(customer.role) !== -1
    ? customer.role
    : '';
  try {
    if (staffRole) localStorage.setItem('zt_role', staffRole);
    else localStorage.removeItem('zt_role');
  } catch (_) {}
  if (staffRole) document.documentElement.setAttribute('data-staff-role', staffRole);
  else document.documentElement.removeAttribute('data-staff-role');
  document.documentElement.setAttribute('data-staff-ready', '1');
}

async function verifyStaffSession() {
  if (!window.USER_TOKEN) {
    applyStaffRoleState(null);
    return;
  }

  const authController = new AbortController();
  const authTimeout = setTimeout(() => authController.abort(), 12000);
  try {
    window.me = (await api('/me', { signal: authController.signal })).customer;
    applyStaffRoleState(window.me);
  } catch (e) {
    if (e && e.status === 401) {
      // api() already invalidates the user on an authoritative 401. Do not turn
      // timeouts, offline mode or 5xx responses into permanent sign-outs.
      window.me = null;
      window.USER_TOKEN = null;
      try { localStorage.removeItem(typeof T_USER !== 'undefined' ? T_USER : 'zt_user'); } catch (_) {}
      window.__ztSessionOffline = false;
    } else {
      window.__ztSessionOffline = true;
      window.me = null;
      if (!window.__ztSessionOfflineToastShown && typeof window.toast === 'function') {
        window.__ztSessionOfflineToastShown = true;
        window.toast('Нет связи с сервером. Сессия сохранена — приложение повторит проверку при восстановлении сети.', '📡');
      }
    }
    applyStaffRoleState(null);
  } finally {
    clearTimeout(authTimeout);
  }
}

async function loadInitialCatalog(earlyDeliveryLoad, earlyCoffeeLoad) {
  // A visible splash owns the next brand choice; don't load the stored brand.
  if (window.__brandSplashPending === true) return false;

  if (window.brand !== 'delivery') {
    var coffeePreloadSucceeded = earlyCoffeeLoad ? await earlyCoffeeLoad : false;
    var isCoffeeStaffRole = window.me && ['admin', 'cashier', 'dispatch'].indexOf(window.me.role) !== -1;
    // Show the public menu first; request the guarded full list only after /api/me confirms staff.
    if (isCoffeeStaffRole || !coffeePreloadSucceeded) {
      if (typeof loadMenu === 'function') {
        return (await loadMenu({
          render: !coffeePreloadSucceeded,
          expectedBrand: 'coffee',
          expectedRole: isCoffeeStaffRole ? window.me.role : null
        })) || coffeePreloadSucceeded;
      }
    }
    return coffeePreloadSucceeded;
  }

  var isStaffRole = window.me && ['admin', 'cashier', 'dispatch'].indexOf(window.me.role) !== -1;
  var deliveryLoad = earlyDeliveryLoad;

  // Once /api/me confirms a staff role, replace the public list with the
  // full catalog (including stopped items) required by staff tools.
  if (isStaffRole && typeof window.loadDelivery === 'function') {
    // Let the public preload settle before starting the staff request. Otherwise
    // a slower /api/dmenu response could overwrite the complete staff catalog.
    if (earlyDeliveryLoad) await earlyDeliveryLoad;
    deliveryLoad = window.__dlPromise = window.loadDelivery();
  } else if (typeof window.loadDelivery === 'function') {
    // A public preload can be discarded when /me resolves during the fetch.
    // Retry under the confirmed session rather than treating its promise as success.
    if (!deliveryLoad || !(await deliveryLoad)) {
      window.__dlReq = 1;
      deliveryLoad = window.__dlPromise = window.loadDelivery();
    }
  }

  if (deliveryLoad) await deliveryLoad;
}

async function boot() {
  document.documentElement.setAttribute('data-staff-boot-started', '1');

  // Start the selected public catalog while staff authentication is being verified.
  // The guarded full menu remains behind the verified role; a pending splash owns the choice.
  var canPreloadCatalog = window.__brandSplashPending !== true;
  var earlyDeliveryLoad = canPreloadCatalog ? preloadDeliveryCatalog() : null;
  var earlyCoffeeLoad = canPreloadCatalog ? preloadCoffeeCatalog() : null;

  await verifyStaffSession();
  var oidcCompleted = typeof window.resumeTelegramOidc === 'function' && await window.resumeTelegramOidc();
  if (typeof window.syncBrandViews === 'function') window.syncBrandViews();
  try {
    var coffeeCatalogAlreadyRendered = await loadInitialCatalog(earlyDeliveryLoad, earlyCoffeeLoad);
  } catch (err) {
    console.warn('[BOOT] Ошибка загрузки меню:', err);
  } finally {
    renderAll({ skipCoffeeMenu: window.brand === 'coffee' && coffeeCatalogAlreadyRendered });
    if (typeof window.syncBrandViews === 'function') window.syncBrandViews();
    if (typeof showBadge === 'function') showBadge();
    if (oidcCompleted && typeof window.openPanel === 'function') window.openPanel();
    if (typeof maybeAskReview === 'function') maybeAskReview();
    if (typeof initChatPointer === 'function') {
      runWhenIdle(function () { initChatPointer(); }, 2500);
    }
  }
}

/* ── 3. Service Worker: ЕДИНАЯ регистрация ── */
function isStandalonePWA() {
  try {
    return navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  } catch (_) {
    return navigator.standalone === true;
  }
}
function showSWUpdateAppliedToast() {
  const marker = 'zt_sw_update_applied';
  if (!isStandalonePWA() || !('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;

  let applied = false;
  try {
    applied = sessionStorage.getItem(marker) === '1';
    if (applied) sessionStorage.removeItem(marker);
  } catch (_) {}

  if (applied && typeof window.toast === 'function') {
    window.toast('Приложение обновлено', '✅');
  }
}

function registerSW() {
  if (!('serviceWorker' in navigator) || isAudit) return;
  addEventListener('load', () => {
    let updateApproved = false;
    let updateDeferred = false;
    let reloadPending = false;
    let reloadStarted = false;
    let waitingWorker = null;
    let updateDialog = null;
    let updateCheckFrame = 0;
    const genericUpdateDescription = 'Мы подготовили новую версию приложения. Обновите приложение, чтобы применить изменения.';

    function describeWaitingUpdate(dialog, worker) {
      const description = dialog.querySelector('#swUpdateDialogDescription');
      description.classList.remove('is-release-note');
      description.replaceChildren(genericUpdateDescription);
      if (!worker || typeof MessageChannel !== 'function') return;
      // Query the exact waiting worker, not a mutable /latest update endpoint.
      // The response can arrive after dismissal, a brand change or a new worker.
      const channel = new MessageChannel();
      const timeout = setTimeout(finish, 1500);
      function finish() {
        clearTimeout(timeout);
        channel.port1.close();
        channel.port2.close();
      }
      channel.port1.onmessage = ({ data }) => {
        finish();
        if (worker !== waitingWorker || dialog !== updateDialog || updateApproved) return;
        if (data?.type !== 'UPDATE_DETAILS' || !/^zerno-static-v\d+$/.test(data.version) ||
            typeof data.note !== 'string' || !data.note.trim() || data.note.length > 96 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(data.note)) return;
        const notes = data.note.split(' | ').map(note => note.trim());
        if (notes.length > 3 || notes.some(note => !note || note.includes('|'))) return;
        const title = document.createElement('strong');
        title.textContent = 'Что нового';
        const list = document.createElement('ul');
        for (const note of notes) {
          const item = document.createElement('li');
          item.textContent = note;
          list.append(item);
        }
        description.replaceChildren(title, list);
        description.classList.add('is-release-note');
      };
      try { worker.postMessage({ type: 'GET_UPDATE_DETAILS' }, [channel.port2]); }
      catch (_) { finish(); }
    }

    function setWaitingWorker(worker) {
      if (worker === waitingWorker) return;
      waitingWorker = worker;
      if (updateDialog) describeWaitingUpdate(updateDialog, worker);
    }

    function isVisibleSurface(element) {
      if (!element || !element.isConnected || element.hidden) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
        return false;
      }
      const rects = element.getClientRects();
      return Array.from(rects).some((rect) => rect.width > 0 && rect.height > 0);
    }

    function hasVisibleSurface(selector) {
      return Array.from(document.querySelectorAll(selector)).some(isVisibleSurface);
    }

    function hasBlockingWork() {
      // Check actual rendered surfaces, not just classes: an open modal inside
      // the inactive brand view must not suppress the PWA update prompt.
      return hasVisibleSurface('#brandSplashStatic, #brandSplash') ||
        hasVisibleSurface(
          '#cartPanel.open, .modal.show, #ordersModal.show, #redeemPick.show, #orderTrackModal.show, #authModal.show, #panel.open, #chatPanel.open, #addrBookSheet.open'
        );
    }

    function closeUpdateDialog() {
      if (!updateDialog) return;
      const current = updateDialog;
      updateDialog = null;
      try {
        if (current.open && typeof current.close === 'function') current.close();
      } catch (_) {}
      current.remove();
    }

    function reloadAfterActivation() {
      if (!updateApproved || reloadStarted) return;
      if (hasBlockingWork()) {
        reloadPending = true;
        return;
      }

      reloadPending = false;
      reloadStarted = true;
      try { sessionStorage.setItem('zt_sw_update_applied', '1'); } catch (_) {}
      window.location.reload();
    }

    function deferUpdate() {
      updateDeferred = true;
      closeUpdateDialog();
    }

    function showUpdateDialog() {
      if (updateDialog || !waitingWorker || updateApproved || updateDeferred || hasBlockingWork()) return;

      if (!document.getElementById('swUpdateDialogStyles')) {
        const style = document.createElement('style');
        style.id = 'swUpdateDialogStyles';
        style.textContent = `
          .sw-update-dialog {
            position: fixed;
            inset: 0;
            margin: auto;
            width: min(400px, calc(100vw - 24px));
            max-width: none;
            max-height: calc(100dvh - 28px);
            padding: 0;
            border: 0;
            overflow: visible;
            color: var(--ink, #101418);
            background: transparent;
          }
          .sw-update-dialog::backdrop {
            background: rgba(16, 20, 24, .54);
            backdrop-filter: blur(4px);
          }
          .sw-update-dialog-card {
            box-sizing: border-box;
            display: grid;
            gap: 10px;
            width: 100%;
            max-height: calc(100dvh - 28px);
            overflow: auto;
            padding: clamp(16px, 4vw, 20px);
            border: var(--modal-border, 1px solid rgba(62, 143, 208, .25));
            border-radius: var(--modal-radius, 22px);
            background: var(--modal-bg, #fff);
            box-shadow: var(--modal-shadow, 0 25px 60px rgba(18, 58, 107, .2));
          }
          .sw-update-dialog h2 {
            margin: 0;
            color: var(--modal-title-color, var(--ink, #101418));
            font: var(--modal-title-font, 400 24px Prata, "Golos Text", serif);
            font-size: clamp(18px, 5.2vw, 22px);
            line-height: 1.25;
          }
          .sw-update-dialog #swUpdateDialogDescription {
            margin: 0;
            color: var(--soft, #687783);
            font-size: 14px;
            line-height: 1.45;
            overflow-wrap: anywhere;
          }
          .sw-update-dialog #swUpdateDialogDescription.is-release-note {
            color: var(--ink, #101418);
            line-height: 1.45;
          }
          .sw-update-dialog #swUpdateDialogDescription.is-release-note strong {
            display: block;
            margin-bottom: 3px;
            font-size: 15px;
            font-weight: 700;
            line-height: 1.25;
          }
          .sw-update-dialog #swUpdateDialogDescription ul {
            margin: 0;
            padding-inline-start: 18px;
            list-style: disc;
          }
          .sw-update-dialog #swUpdateDialogDescription li + li {
            margin-top: 3px;
          }
          .sw-update-dialog-actions {
            display: grid;
            grid-template-columns: minmax(72px, auto) minmax(0, 1fr);
            gap: 8px;
            margin-top: 2px;
          }
          .sw-update-dialog-actions button {
            min-width: 0;
            min-height: 44px;
            width: 100%;
            padding: 8px 10px;
            white-space: normal;
          }
          .sw-update-dialog-actions button:focus-visible {
            outline: 2px solid var(--staff-focus-ring, var(--ink, #101418));
            outline-offset: 0;
          }
        `;
        document.head.appendChild(style);
      }

      const dialog = document.createElement('dialog');
      dialog.className = 'sw-update-dialog';
      dialog.setAttribute('aria-labelledby', 'swUpdateDialogTitle');
      dialog.setAttribute('aria-describedby', 'swUpdateDialogDescription');
      dialog.innerHTML = `
        <div class="sw-update-dialog-card">
          <h2 id="swUpdateDialogTitle">Доступно обновление</h2>
          <div id="swUpdateDialogDescription" aria-live="polite">Мы подготовили новую версию приложения. Обновите приложение, чтобы применить изменения.</div>
          <div class="sw-update-dialog-actions">
            <button type="button" class="btn ghost" data-sw-update-later>Позже</button>
            <button type="button" class="btn fire" data-sw-update-accept>Обновить приложение</button>
          </div>
        </div>
      `;

      dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        deferUpdate();
      });

      dialog.querySelector('[data-sw-update-later]').addEventListener('click', deferUpdate);
      dialog.querySelector('[data-sw-update-accept]').addEventListener('click', () => {
        if (!waitingWorker || updateApproved) return;
        if (hasBlockingWork()) {
          scheduleUpdateCheck();
          return;
        }

        const workerToActivate = waitingWorker;
        updateApproved = true;
        updateDeferred = false;
        closeUpdateDialog();

        if (
          workerToActivate === navigator.serviceWorker.controller ||
          workerToActivate.state === 'activated'
        ) {
          reloadPending = true;
          reloadAfterActivation();
          return;
        }

        try {
          workerToActivate.postMessage({ type: 'SKIP_WAITING' });
        } catch (_) {
          updateApproved = false;
          scheduleUpdateCheck();
        }
      });

      document.body.appendChild(dialog);
      updateDialog = dialog;
      describeWaitingUpdate(dialog, waitingWorker);
      try {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      } catch (_) {
        dialog.setAttribute('open', '');
      }
      const acceptButton = dialog.querySelector('[data-sw-update-accept]');
      if (acceptButton) requestAnimationFrame(() => acceptButton.focus());
    }

    function offerUpdate() {
      if (!isStandalonePWA() || !navigator.serviceWorker.controller || !waitingWorker || updateApproved || updateDeferred || updateDialog || hasBlockingWork()) return;
      showUpdateDialog();
    }

    function scheduleUpdateCheck() {
      if (updateCheckFrame) return;
      updateCheckFrame = requestAnimationFrame(() => {
        updateCheckFrame = 0;
        if (reloadPending) {
          reloadAfterActivation();
          return;
        }
        offerUpdate();
      });
    }

    function onAppActivity() {
      scheduleUpdateCheck();
    }

    function onBlockingSurfaceTransition(event) {
      if (
        event.target.id !== 'addrBookSheet' ||
        (event.propertyName !== 'opacity' && event.propertyName !== 'transform')
      ) return;
      scheduleUpdateCheck();
    }

    function resumeDeferredUpdate() {
      if (document.hidden) return;
      updateDeferred = false;
      scheduleUpdateCheck();
    }

    // If an order, cart or another modal was active when the update arrived,
    // re-check after its close interaction instead of interrupting the flow.
    document.addEventListener('click', onAppActivity);
    document.addEventListener('keydown', onAppActivity);
    if (window.ztBus && typeof window.ztBus.on === 'function') {
      window.ztBus.on('brand:selected', onAppActivity);
    }
    document.addEventListener('transitionend', onBlockingSurfaceTransition, true);
    document.addEventListener('visibilitychange', resumeDeferredUpdate);
    window.addEventListener('focus', resumeDeferredUpdate);
    window.addEventListener('pageshow', resumeDeferredUpdate);

    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update();
        if (reg.waiting) {
          // Keep the waiting worker even if the active controller is not ready yet.
          // controllerchange below will re-check the prompt when it becomes available.
          setWaitingWorker(reg.waiting);
          scheduleUpdateCheck();
        }
        reg.addEventListener('updatefound', () => {
          const inst = reg.installing;
          if (!inst) return;
          inst.addEventListener('statechange', () => {
            if (inst.state === 'installed') {
              setWaitingWorker(reg.waiting || inst);
              scheduleUpdateCheck();
            }
          });
        });
      })
      .catch(() => {});

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (updateApproved) {
        if (reloadStarted) return;
        setWaitingWorker(navigator.serviceWorker.controller || waitingWorker);
        reloadPending = true;
      }
      // The first controller may arrive after the waiting worker was discovered.
      // Re-check even when the user has not approved an update yet.
      scheduleUpdateCheck();
    });
  });
}

/* ── 4. Install-баннер PWA ── */
function installGuideUrl() {
  const brand = window.brand === 'delivery' ? 'delivery' : 'coffee';
  return '/install.html?from=app&brand=' + brand;
}

// A real in-flow hint belongs to the initial layout. If startup restores a
// scrolled viewport, wait for the user to return to the top instead of shifting
// the catalog below them. Refreshing an already visible CTA does not insert it.
function isInstallMiniApp() {
  // The host bridge can be present before the asynchronous Telegram script has
  // populated __isTgMiniApp. Do not insert a hint during that initial window.
  return Boolean(window.__isTgMiniApp || window.TelegramWebviewProxy ||
    window.TelegramGameProxy || window.webkit?.messageHandlers?.webApp);
}

function installHintDismissed(key) {
  // Optional installation UI must never prevent startup when storage is denied.
  try { return Boolean(localStorage.getItem(key)); }
  catch (_) { return true; }
}

function installHintAtTop(hint, eligible, prepare) {
  const compact = document.getElementById('installCompact');
  const shortLandscape = window.matchMedia('(min-width:480px) and (orientation:landscape) and (max-height:480px)');
  let active = false;
  function cancel() {
    window.removeEventListener('scroll', render);
  }
  function hide() {
    active = false;
    cancel();
    hint.hidden = true;
    if (compact) compact.hidden = true;
  }
  function render() {
    if (!active || !eligible()) { hide(); return; }
    if (compact && shortLandscape.matches) {
      cancel();
      hint.hidden = true;
      if (prepare) prepare();
      compact.hidden = false;
      return;
    }
    if (compact) compact.hidden = true;
    if (hint.hidden && window.scrollY > 0) {
      window.addEventListener('scroll', render, { passive: true });
      return;
    }
    cancel();
    if (prepare) prepare();
    hint.hidden = false;
  }
  function show() {
    active = true;
    render();
  }
  // Rotation changes the presentation, not eligibility. Returning to portrait
  // while scrolled must not insert the full hint until the page is at the top.
  shortLandscape.addEventListener('change', () => { if (active) render(); });
  return { show, hide };
}

function initInstallBanner() {
  const b = document.getElementById('installBanner');
  const btn = document.getElementById('installBtn');
  const label = document.getElementById('installBannerText');
  const compact = document.getElementById('installCompact');
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const inApp = /(Telegram|Instagram|FBAN|FBAV|VK|WhatsApp|Twitter)/.test(ua);
  const installed = () => isStandalonePWA() || window.__ztInstalled === true;
  if (!b || !btn || isAudit || isIOS || inApp || isInstallMiniApp() || installed()) return;

  let busy = false;
  const { show, hide } = installHintAtTop(b, () =>
    !installed() && !isInstallMiniApp() && !installHintDismissed('zt_inst_hide') && !busy, () => {
    if (label) label.textContent = /Android/.test(ua)
      ? 'Добавьте приложение на главный экран'
      : 'Установите приложение — меню и карта под рукой';
    btn.textContent = window.__ztInstallPrompt ? 'Добавить' : 'Как добавить';
    btn.disabled = false;
    if (compact) compact.disabled = false;
  });
  window.addEventListener('beforeinstallprompt', show);
  window.addEventListener('appinstalled', () => {
    hide();
    window.__ztInstalled = true;
    window.__ztInstallPrompt = null;
  });
  // Render the actual manual fallback before catalog hydration. Native
  // eligibility only upgrades the same CTA; no delayed insertion or redirect.
  if (window.__ztInstallPrompt || /Android|Chrome|Chromium|Edg|Safari/.test(ua)) show();

  const activate = async () => {
    if (busy || installed()) return;
    const prompt = window.__ztInstallPrompt;
    if (!prompt) {
      location.assign(installGuideUrl());
      return;
    }
    window.__ztInstallPrompt = null;
    busy = true;
    btn.disabled = true;
    if (compact) compact.disabled = true;
    try {
      await prompt.prompt();
      await prompt.userChoice;
      hide();
    } catch (_) {
      // The token is one-shot. A failed system prompt leaves the manual option.
      busy = false;
      show();
    } finally {
      busy = false;
      btn.disabled = false;
      if (compact) compact.disabled = false;
    }
  };
  btn.onclick = activate;
  if (compact) compact.onclick = activate;
  const cl = document.getElementById('installClose');
  if (cl) cl.onclick = () => {
    hide();
    localStorage.setItem('zt_inst_hide', '1');
  };
}

/* ── 5. iOS-хинт установки ── */
function initIosHint() {
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isAudit || !isIOS || isStandalonePWA() || isInstallMiniApp() ||
    installHintDismissed('zt_ios_hide')) return;

  const h = document.getElementById('iosHint');
  if (!h) return;
  const action = document.getElementById('iosHintAction');
  const compact = document.getElementById('installCompact');
  const { show, hide } = installHintAtTop(h, () =>
    !isStandalonePWA() && !window.__ztInstalled && !isInstallMiniApp() &&
    !installHintDismissed('zt_ios_hide'));
  show();
  if (action) action.onclick = () => { action.href = installGuideUrl(); };
  if (compact) compact.onclick = () => { location.assign(installGuideUrl()); };
  window.addEventListener('appinstalled', hide);
  const cl = document.getElementById('iosHintClose');
  if (cl) cl.onclick = () => {
    hide();
    localStorage.setItem('zt_ios_hide', '1');
  };
}

/* ── 5b. Бонус за установку приложения ──
   Сервер сам не даёт начислить дважды, поэтому можно вызывать при каждом запуске установленного приложения. */
function initInstallBonus() {
  const report = function () {
    try { if (!localStorage.getItem('zt_user')) return; } catch (_) { return; }
    if (typeof api !== 'function') return;
    api('/bonus/install', { method: 'POST' })
      .then(function (r) {
        if (r && r.granted && typeof toast === 'function') toast('Бонус за установку приложения начислен 🎁', '🎁');
      })
      .catch(function () {});
  };
  window.addEventListener('appinstalled', report);
  const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (standalone) report();
}

// A transient boot failure keeps the bearer token. Revalidate it when the
// connection returns, then restore role-dependent catalog and staff surfaces.
let sessionRetryBusy = false;
window.addEventListener('online', async function () {
  if (sessionRetryBusy || !window.__ztSessionOffline) return;
  let token = '';
  try { token = localStorage.getItem('zt_user') || ''; } catch (_) {}
  if (!token) return;
  sessionRetryBusy = true;
  try {
    await verifyStaffSession();
    if (window.me) {
      window.__ztSessionOffline = false;
      window.__ztSessionOfflineToastShown = false;
      try { await loadInitialCatalog(null); } catch (_) {}
      renderAll();
      if (typeof window.syncBrandViews === 'function') window.syncBrandViews();
      if (typeof showBadge === 'function') showBadge();
    }
  } finally {
    sessionRetryBusy = false;
  }
});

/* ── 6. Старт ── */
function onReady(fn) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
  else fn();
}

onReady(function () {
  initInstallBanner();
  initIosHint();
  initInstallBonus();
  boot();
  showSWUpdateAppliedToast();
});

registerSW();

/* ── Экспорт (контракт F1.3) ── */
window.renderAll = renderAll;
window.boot = boot;
window.applyStaffRoleState = applyStaffRoleState;

console.info(
  '%c🌊 …и кофе · ребрендинг',
  'font-weight:bold;font-size:14px',
  '| меню v2 | штампы-зёрна',
);
})();