/* public/app/admin-extra.js — Ф3.20: админ-кластер — промо-лист, guard'ы кофейного меню,
брендовый хром (тикер/логотип). */
(function () {
  'use strict';

  /* ── список промокодов (модалка админа): кэш + чипы-фильтр ── */
  var promoCache = [];
  var promoFilter = 'all';
  let promoListRevision = 0, promoCacheReady = false;
  const promoListSession = () => JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
  const canShowPromos = () => window.me?.role === 'admin' && document.getElementById('promoModal')?.classList.contains('show');
  function clearPromoList(message = '') {
    promoListRevision++;
    promoCacheReady = false;
    promoCache = [];
    const list = document.getElementById('pmList'), chips = document.getElementById('pmChips');
    if (list) list.innerHTML = message ? '<div class="hmini" role="status">' + esc(message) + '</div>' : '';
    if (chips) chips.innerHTML = '';
  }

  function promoRow(p) {
    var exp = p.expires
      ? new Date(p.expires).toLocaleDateString('ru-RU')
      : 'бессрочно';
    var dead = p.expires && new Date(p.expires) < new Date();
    var kind =
      p.kind === 'stamp'
        ? '+' + p.value + ' штамп(а) 🌊'
        : p.kind === 'free'
          ? '+' + p.value + ' кофе 🌊'
          : p.kind === 'freeship'
            ? 'бесплатная доставка 🛵'
            : p.kind === 'percent'
              ? '−' + p.value + '% 🍕'
              : '−' + p.value + ' ₽ 🍕';
    return (
      '<div class="logrow" style="align-items:center;gap:8px;flex-wrap:wrap">' +
      '<span class="lt">' +
      esc(p.code) +
      '</span>' +
      '<span style="flex:1;min-width:150px">' +
      kind +
      ' · ' +
      (dead ? 'истёк' : 'до ' + exp) +
      ' · лимит ' +
      (p.maxuses || '∞') +
      ' · исп. ' +
      p.uses +
      (p.owner ? ' · 🤖 авто' : '') +
      '</span>' +
      '<button class="btn ghost" data-pt="' +
      p.id +
      '">' +
      (p.active ? 'Выкл' : 'Вкл') +
      '</button>' +
      '<button class="btn ghost danger" data-pd="' +
      p.id +
      '">🗑</button></div>'
    );
  }

  function paintPromoList() {
    var list = document.getElementById('pmList');
    var chips = document.getElementById('pmChips');
    if (!list || !promoCacheReady || !canShowPromos()) return;
    var auto = promoCache.filter(function (p) { return p.owner; });
    var manual = promoCache.filter(function (p) { return !p.owner; });
    var shown =
      promoFilter === 'auto'
        ? auto
        : promoFilter === 'manual'
          ? manual
          : promoCache;
    if (chips) {
      chips.innerHTML = [
        ['all', 'Все', promoCache.length],
        ['manual', 'Ручные', manual.length],
        ['auto', 'Авто', auto.length]
      ]
        .map(function (c) {
          return (
            '<button type="button" class="pm-chip' +
            (promoFilter === c[0] ? ' on' : '') +
            '" data-pf="' +
            c[0] +
            '">' +
            c[1] +
            ' · ' +
            c[2] +
            '</button>'
          );
        })
        .join('');
    }
    list.innerHTML =
      shown.map(promoRow).join('') ||
      '<div class="hmini">Пока пусто — создайте первый код</div>';
  }

  var chipsHost = document.getElementById('pmChips');
  if (chipsHost) {
    chipsHost.addEventListener('click', function (e) {
      var c = e.target.closest('[data-pf]');
      if (!c) return;
      promoFilter = c.getAttribute('data-pf') || 'all';
      paintPromoList();
    });
  }

  window.loadPromos = async function () {
    if (!canShowPromos()) return;
    clearPromoList('Загружаем промокоды…');
    const revision = promoListRevision, session = promoListSession();
    const isCurrent = () => revision === promoListRevision && session === promoListSession() && canShowPromos();
    try {
      const r = await api('/promos', { headers: {} });
      if (!isCurrent()) return;
      if (!Array.isArray(r?.promos)) throw new Error('Некорректный ответ списка');
      promoCache = r.promos;
      promoCacheReady = true;
      paintPromoList();
    } catch (error) {
      if (isCurrent()) {
        clearPromoList('Не удалось загрузить промокоды. Откройте список заново.');
        toast(error.message, '⚠️');
      }
    }
  };
  window.ztBus?.on('promo:closed', () => clearPromoList());
  let lastPromoListSession = promoListSession();
  window.ztBus?.on('auth:user-changed', () => {
    if (lastPromoListSession === promoListSession()) return;
    lastPromoListSession = promoListSession();
    promoFilter = 'all';
    clearPromoList();
  });

  /* ── guard'ы: не рисуем кофейное меню, пока MENU не загружен ── */
  if (typeof renderMenu === 'function') {
    renderMenu = (function (_rm) {
      return function () {
        if (typeof MENU === 'undefined' || !Array.isArray(MENU)) return;
        return _rm.apply(this, arguments);
      };
    })(renderMenu);
  }
  if (typeof renderRail === 'function') {
    renderRail = (function (_rr) {
      return function () {
        if (typeof MENU === 'undefined' || !Array.isArray(MENU)) return;
        return _rr.apply(this, arguments);
      };
    })(renderRail);
  }
  if (typeof loadMenu === 'function') {
    loadMenu = (function (_lm) {
      return async function (options) {
        var r = await _lm.apply(this, arguments);
        try {
          if (brand === 'coffee' && (!options || options.render !== false)) {
            renderRail();
          }
        } catch (e) {}
        return r;
      };
    })(loadMenu);
  }

  /* ── R5: тикер и логотип по бренду ── */
  var __chromeLast = null;

  var tickerResizeObserver = null;
  var tickerResizeBound = false;
  var tickerPaused = false;
  var tickerReducedMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  if (tickerReducedMotion && tickerReducedMotion.matches) tickerPaused = true;

  function updateTickerPauseState(box, viewport) {
    if (!box || !viewport) return;
    box.classList.toggle('is-paused', tickerPaused);
    box.classList.toggle(
      'is-user-playing',
      !!(tickerReducedMotion && tickerReducedMotion.matches && !tickerPaused)
    );
    viewport.setAttribute('aria-pressed', tickerPaused ? 'true' : 'false');
    viewport.setAttribute(
      'aria-label',
      tickerPaused ? 'Возобновить движение объявлений' : 'Приостановить движение объявлений'
    );
  }

  function bindTickerInteraction(box, viewport) {
    if (!box || !viewport || viewport.dataset.tickerInteractionBound === 'true') return;
    viewport.dataset.tickerInteractionBound = 'true';
    viewport.setAttribute('role', 'button');
    viewport.setAttribute('tabindex', '0');
    viewport.setAttribute('aria-pressed', 'false');
    updateTickerPauseState(box, viewport);

    function toggleTicker() {
      tickerPaused = !tickerPaused;
      updateTickerPauseState(box, viewport);
    }
    viewport.addEventListener('click', toggleTicker);
    viewport.addEventListener('keydown', function (event) {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (event.key === 'Enter' || !event.repeat) toggleTicker();
    });
  }

  function syncTickerMotion(track) {
    var box = track && track.closest('.ticker');
    var viewport = box && box.querySelector('.tickerViewport');
    var group = track && track.querySelector('.tickerGroup:not([aria-hidden="true"])');
    if (!box || !viewport || !group) return;

    var groupWidth = group.getBoundingClientRect().width;
    var viewportWidth = viewport.clientWidth;
    if (!groupWidth || !viewportWidth) return;

    // Build two identical cycles. Each cycle is wider than the viewport,
    // even when the announcement text itself is very short.
    track.querySelectorAll('.tickerGroup[aria-hidden="true"]').forEach(function (clone) {
      clone.remove();
    });
    var copiesPerCycle = Math.max(1, Math.ceil(viewportWidth / groupWidth) + 1);
    for (var i = 1; i < copiesPerCycle * 2; i += 1) {
      var clone = group.cloneNode(true);
      clone.setAttribute('aria-hidden', 'true');
      track.appendChild(clone);
    }

    box.style.setProperty('--ticker-duration', (30 * copiesPerCycle) + 's');
    box.classList.add('is-overflowing');
    bindTickerInteraction(box, viewport);
    updateTickerPauseState(box, viewport);
  }

  function bindTickerMotion(track) {
    var box = track.closest('.ticker');
    var viewport = box && box.querySelector('.tickerViewport');
    var group = track.querySelector('.tickerGroup:not([aria-hidden="true"])');
    if (!box || !viewport || !group) return;

    if (tickerResizeObserver) tickerResizeObserver.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      tickerResizeObserver = new ResizeObserver(function () {
        syncTickerMotion(track);
      });
      tickerResizeObserver.observe(viewport);
      tickerResizeObserver.observe(group);
    }
    if (!tickerResizeBound) {
      window.addEventListener('resize', function () {
        var current = document.getElementById('tickerTrack');
        if (current) syncTickerMotion(current);
      });
      if (tickerReducedMotion) {
        tickerReducedMotion.addEventListener('change', function () {
          var current = document.getElementById('tickerTrack');
          if (current) {
            tickerPaused = tickerReducedMotion.matches;
            syncTickerMotion(current);
          }
        });
      }
      tickerResizeBound = true;
    }
    requestAnimationFrame(function () {
      syncTickerMotion(track);
    });
  }

  function renderTickerItems(bConfig) {
    var track = document.getElementById('tickerTrack');
    if (!track) return;
    var rawList = Array.isArray(bConfig.ticker) ? bConfig.ticker.slice() : [];
    if (
      typeof brand !== 'undefined' &&
      brand === 'delivery' &&
      window.deliveryInfo
    ) {
      var wp = window.deliveryInfo.weekPromo;
      var pm = window.deliveryInfo.pizzaMonth;
      var promoItems = [];
      if (wp && wp.text && String(wp.text).trim()) {
        promoItems.push('🎁 ' + String(wp.text).trim());
      } else if (wp && wp.gift && Number(wp.threshold) > 0) {
        promoItems.push(
          '🎁 Каждые ' + wp.threshold + ' ₽ в чеке — ' + wp.gift + ' в подарок'
        );
      }
      if (pm && pm.name && String(pm.name).trim()) {
        promoItems.push(
          '🍕 При заказе двух пицц по 35 см — «' + String(pm.name).trim() + '» 30 см в подарок'
        );
      }
      if (promoItems.length) {
        rawList = promoItems.concat(
          rawList.filter(function (x) {
            return !/в подарок/i.test(String(x || ''));
          })
        );
      }
    }
    var L = rawList
      .map(function (x) {
        if (x === '__DELIVERY_HOURS__') {
          return typeof window.deliveryHoursTickerText === 'function'
            ? window.deliveryHoursTickerText()
            : '';
        }
        return String(x || '').trim();
      })
      .filter(Boolean);
    var tickerBox = track.closest('.ticker');
    if (tickerBox) {
      tickerBox.classList.toggle('is-empty', !L.length);
      tickerBox.classList.remove('is-overflowing');
    }
    track.innerHTML = L.length
      ? '<div class="tickerGroup">' +
        L.map(function (x) {
          return '<span class="ti">' + esc(x) + '</span>';
        }).join('') +
        '</div>'
      : '';
    if (!L.length) {
      if (tickerResizeObserver) tickerResizeObserver.disconnect();
      return;
    }
    bindTickerMotion(track);
  }

  function applyBrandChrome(force) {
    if (!force && __chromeLast === brand) return;
    __chromeLast = brand;

    var bConfig =
      typeof window.BRANDS !== 'undefined'
        ? window.BRANDS[brand] || window.BRANDS.coffee
        : {
            ticker: ['…и кофе'],
            logo: { src: '/andCoffee.svg', w: 42, h: 42, alt: '…и кофе' },
            emoji: '☕'
          };

    if (brand === 'delivery' && !window.deliveryInfo && typeof window.refreshDeliveryInfo === 'function') {
      window.refreshDeliveryInfo().catch(function () {});
    }
    renderTickerItems(bConfig);

    var mark =
      document.getElementById('brandMark') ||
      document.querySelector('.topbar .brand .mark');
    if (mark) {
      var lg = bConfig.logo || {
        src: '/andCoffee.svg',
        w: 42,
        h: 42,
        alt: '…и кофе'
      };
      var img = mark.querySelector('#brandLogoImg') || mark.querySelector('img');
      if (!img) {
        img = document.createElement('img');
        mark.appendChild(img);
      }

      // Keep the first-frame image node stable; synchronize attributes in place.
      img.className = 'brandLogo';
      img.id = 'brandLogoImg';
      var logoAttributes = {
        src: lg.src,
        alt: lg.alt,
        width: lg.w,
        height: lg.h,
        decoding: 'async',
        fetchpriority: 'high'
      };
      Object.keys(logoAttributes).forEach(function (name) {
        var value = String(logoAttributes[name]);
        if (img.getAttribute(name) !== value) img.setAttribute(name, value);
      });
      img.hidden = false;

      if (!img.dataset.brandLogoFallbackBound) {
        img.dataset.brandLogoFallbackBound = 'true';
        img.addEventListener('error', function () {
          var fallback = mark.querySelector('.brandLogoFallback');
          if (!fallback) {
            fallback = document.createElement('span');
            fallback.className = 'brandLogoFallback';
            fallback.setAttribute('aria-hidden', 'true');
            fallback.style.fontSize = '26px';
            mark.appendChild(fallback);
          }
          fallback.textContent = img.dataset.brandLogoFallbackText || '☕';
          fallback.hidden = false;
          img.hidden = true;
        });
        img.addEventListener('load', function () {
          img.hidden = false;
          var fallback = mark.querySelector('.brandLogoFallback');
          if (fallback) fallback.hidden = true;
        });
      }
      img.dataset.brandLogoFallbackText = bConfig.emoji || '☕';
      var existingFallback = mark.querySelector('.brandLogoFallback');
      if (existingFallback) existingFallback.hidden = true;
    }
  }

  window.applyBrandChrome = applyBrandChrome;
  var bs = document.getElementById('brandSeg');
  if (bs) {
    bs.addEventListener('click', function () {
      setTimeout(function () {
        applyBrandChrome(true);
      }, 60);
    });
  }

  /* Согласие регистрации управляется модулем auth.js и разметкой authModal. */
})();

if (typeof window.applyBrandChrome === 'function') window.applyBrandChrome();
setTimeout(function () {
  if (typeof window.applyBrandChrome === 'function') window.applyBrandChrome();
}, 400);