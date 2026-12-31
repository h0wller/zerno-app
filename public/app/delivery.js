import { attachGridDnD, canDragMenu, dragAttr } from './core/dnd.js';
import { getVisibleComposition, guestRailCategories } from './core/menu-content.js';
import { getMenuBadgeClass, getMenuBadgeLabel } from './core/menu-badges.js';
function getKaliningradTime() {
  if (typeof window !== "undefined" && typeof window.getKaliningradTime === "function" && window.getKaliningradTime !== getKaliningradTime) {
    return window.getKaliningradTime();
  }
  var dt = new Date(Date.now() + 2 * 3600000);
  return { hour: dt.getUTCHours(), minute: dt.getUTCMinutes() };
}

function getKaliningradNow() {
  var calendar = new Date(Date.now() + 2 * 3600000);
  var clock = getKaliningradTime();
  return new Date(Date.UTC(
    calendar.getUTCFullYear(),
    calendar.getUTCMonth(),
    calendar.getUTCDate(),
    Number(clock.hour),
    Number(clock.minute || 0)
  ) - 2 * 3600000);
}

function todayDeliveryCutoff() {
  var today = window.deliveryInfo && window.deliveryInfo.today;
  var date = new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 10);
  if (!today || today.date !== date || !Number.isInteger(today.cutoffMinutes)
      || today.cutoffMinutes < 0 || today.cutoffMinutes >= 1440) return null;
  var time = getKaliningradTime();
  return { reached: today.cutoffReached === true || time.hour * 60 + time.minute >= today.cutoffMinutes,
    blockAll: today.blockAll === true, cutoffMinutes: today.cutoffMinutes, closed: today.closed === true || today.cutoffMinutes === 0 };
}

window.nextDeliveryDateText = function () {
  var day=(window.deliveryInfo?.days || []).find(item=>Number(item.offset)>0&&!item.closed);
  if (!day) return '';
  var parts=String(day.date).split('-');
  return parts[2]+'.'+parts[1];
};
window.deliveryCutoffText = function () {
  var cutoff = todayDeliveryCutoff();
  if (!cutoff) return '';
  if (cutoff.closed) return 'Сегодня не работаем.';
  var hour = String(Math.floor(cutoff.cutoffMinutes / 60)).padStart(2, '0');
  var minute = String(cutoff.cutoffMinutes % 60).padStart(2, '0');
  return 'Сегодня приём заказов ' + (cutoff.reached ? 'завершён в ' : 'до ') + hour + ':' + minute + '.';
};

function isDeliveryServiceOpen() {
  var schedule = deliveryInfo && (deliveryInfo.today || deliveryInfo.schedule);
  if (!schedule) return false;

  var open = Number(schedule.open);
  var close = Number(schedule.close);
  if (!Number.isFinite(open) || !Number.isFinite(close) || close <= open) return false;

  var time = getKaliningradTime();
  var currentMinute = time.hour * 60 + time.minute;
  return !todayDeliveryCutoff()?.reached && currentMinute >= open * 60 && currentMinute < close * 60;
}

if (typeof window !== 'undefined') {
  window.isDeliveryServiceOpen = isDeliveryServiceOpen;
  window.getKaliningradTime = getKaliningradTime;
}



/* public/app/delivery.js — F2.5: доставка — state, рендер меню, субфильтры и корзина */

window.DMENU = [];
var deliverySearchQuery = '';

window.deliveryInfo = null;
window.promoInfo = null;
window.cartPromoCode = localStorage.getItem('zt_cartpromo') || '';

/* Early LCP contract: delivery.js remains the sole DOM owner of the static hero image. */
function applyPrimedDeliveryHero(item) {
  if (!item || !item.img) return false;

  const grid = document.getElementById('deliveryGrid');
  const firstCard = grid && grid.querySelector('.card:not(.skeleton-card)');
  const image = firstCard && firstCard.querySelector('.media img');
  if (!image) return false;

  const currentUrl = image.getAttribute('src') || image.getAttribute('data-deferred-src');
  if (!currentUrl) return false;

  try {
    if (new URL(currentUrl, location.href).pathname !== new URL(item.img, location.href).pathname) {
      return false;
    }
  } catch {
    return false;
  }

  image.alt = item.name || '';
  if (item.imgSrcset) {
    image.setAttribute('srcset', item.imgSrcset);
    image.setAttribute('sizes', '(max-width: 519px) calc(100vw - 110px), (max-width: 1180px) 42vw, (max-width: 1599px) 30vw, 23vw');
  } else {
    image.removeAttribute('srcset');
    image.removeAttribute('sizes');
  }
  image.setAttribute('loading', 'eager');
  image.setAttribute('fetchpriority', 'high');
  image.setAttribute('decoding', 'async');
  image.dataset.zoom = 'true';
  image.dataset.zoomSrc = item.img.replace('-card.webp', '-zoom.webp');
  if (image.getAttribute('src') !== item.img) image.src = item.img;
  image.removeAttribute('data-deferred-src');
  return true;
}

window.__ztApplyDeliveryHero = applyPrimedDeliveryHero;
if (window.__ztPendingDeliveryHero && applyPrimedDeliveryHero(window.__ztPendingDeliveryHero)) {
  window.__ztPendingDeliveryHero = null;
}

async function fetchDeliveryInfo() {
  var response = await fetch(API_BASE + '/api/delivery/info');
  if (!response.ok) throw new Error('Не удалось обновить график работы');
  var info = await response.json();
  if (!info || !info.today || !Array.isArray(info.days)) {
    throw new Error('Сервер не вернул актуальное расписание');
  }
  deliveryInfo = info;
  return info;
}

var deliveryInfoRequest = null;
window.refreshDeliveryInfo = function (afterWrite = false) {
  // A read started before the admin save cannot confirm the new offer.
  if (afterWrite && deliveryInfoRequest) {
    return deliveryInfoRequest.catch(function () {}).then(function () { return window.refreshDeliveryInfo(); });
  }
  if (!deliveryInfoRequest) {
    deliveryInfoRequest = fetchDeliveryInfo()
      .then(function (info) {
        populatePlaces();
        window.populateSlots();
        if (typeof window.restoreCheckoutDraft === "function") window.restoreCheckoutDraft();
        if (typeof window.applyBrandChrome === 'function') window.applyBrandChrome(true);
        window.syncFridayCutoffNotice?.();
        return info;
      })
      .finally(function () {
        deliveryInfoRequest = null;
      });
  }
  return deliveryInfoRequest;
};

const DCATS = window.DCATS = [
  { id: 'pizza', e: '🍕', l: 'Пиццы' },
  { id: 'rolls', e: '🍣', l: 'Роллы' },
  { id: 'sets', e: '🍱', l: 'Сеты' },
  { id: 'drinks', e: '🥤', l: 'Напитки' },
  { id: 'sauces', e: '🥫', l: 'Допы и соусы', shortLabel: 'Добавки' }
];
window.dcat = 'pizza';

/* ── Субфильтрация: состояние и табы ── */
var activeAddonTab = 'all';
var activeIngredient = 'all';

// Только допы: без напитков
var ADDON_TABS = [
  { id: 'all', label: 'Все' },
  { id: 'sauces', label: '🥫 Соусы' },
  { id: 'pizza', label: '🍕 К пицце' },
  { id: 'rolls', label: '🍣 К роллам' }
];

/* Классификатор допов по категориям */
function getSafeAddonType(item) {
  if (!item) return 'sauces';
  var n = ((item.name || '') + ' ' + (item.desc || '')).toLowerCase();
  var c = (item.cat || '').toLowerCase();

  if (c === 'drinks' || /напиток|сок|кола|морс|вода|чай|лимонад|добрый/i.test(n)) return 'drinks';

  if (/васаби|имбир|палочк|к роллам/i.test(n)) return 'rolls';
  if (/соев/i.test(n)) return 'rolls';

  if (/^соус|соус красный|соус розовый|соус чесночный|соус белый|сырный соус|кетчуп|барбекю|майонез|тар-тар|кисло-сладк/i.test(n)) {
    return 'sauces';
  }

  if (/ветчин|пепперони|чеддер|перец|лук|огурец|халапень|куриц|шампиньон|гриб|ананас|моцарелл|тунец|фарш|мяс|помидор|томат|борт|сыр|к пицце/i.test(n)) {
    return 'pizza';
  }

  if (/соус/i.test(n)) return 'sauces';
  return 'pizza';
}

/* Приоритетные категории ингредиентов: мясо/рыба всегда в начале списка */
var INGREDIENT_GROUPS = [
  // 1. Мясо / Птица (высший приоритет)
  { id: 'chicken', label: '🍗 Курица', re: /куриц|цыплен/i, score: 600 },
  { id: 'pepperoni', label: '🍕 Пепперони', re: /пепперони|салями/i, score: 580 },
  { id: 'ham', label: '🥓 Ветчина', re: /ветчин|бекон/i, score: 560 },
  { id: 'meat', label: '🥩 Мясо/фарш', re: /мяс|говядин|фарш/i, score: 540 },
  // 2. Рыба / Морепродукты
  { id: 'salmon', label: '🐟 Лосось', re: /лосос|семг|форел/i, score: 520 },
  { id: 'tuna', label: '🐟 Тунец', re: /тунец/i, score: 500 },
  { id: 'shrimp', label: '🦐 Креветки', re: /креветк/i, score: 480 },
  { id: 'eel', label: '🥢 Угорь', re: /угор/i, score: 460 },
  { id: 'crab', label: '🦀 Краб', re: /краб/i, score: 440 },
  // 3. Сыры
  { id: 'cheese', label: '🧀 Сыр', re: /чеддер|пармезан|дорблю|фета|сырный|моцарелл/i, score: 380 },
  // 4. Грибы
  { id: 'mushrooms', label: '🍄 Грибы', re: /гриб|шампиньон/i, score: 340 },
  // 5. Острое
  { id: 'spicy', label: '🌶 Острая', re: /халапень|остр|чили/i, score: 300 },
  // 6. Овощи и добавки
  { id: 'tomatoes', label: '🍅 Томаты', re: /томат|помидор/i, score: 240 },
  { id: 'pineapple', label: '🍍 Ананас', re: /ананас/i, score: 200 },
  { id: 'veggies', label: '🥦 Овощи', re: /перец|цукини|баклажан|броккол|овощ|руккол/i, score: 160 }
];

function getTopIngredients(items) {
  var matched = [];
  INGREDIENT_GROUPS.forEach(function (grp) {
    var count = items.filter(function (p) {
      var str = ((p.name || '') + ' ' + (p.desc || '') + ' ' + (p.comp || []).join(' '));
      return grp.re.test(str);
    }).length;

    if (count >= 1) {
      matched.push({
        id: grp.id,
        label: grp.label,
        totalScore: grp.score + count * 15
      });
    }
  });

  matched.sort(function (a, b) { return b.totalScore - a.totalScore; });
  return matched.slice(0, 8);
}

function matchesIngredient(p, ingId) {
  if (!ingId || ingId === 'all') return true;
  var grp = INGREDIENT_GROUPS.find(function (g) { return g.id === ingId; });
  if (!grp) return true;
  var str = ((p.name || '') + ' ' + (p.desc || '') + ' ' + (p.comp || []).join(' '));
  return grp.re.test(str);
}

var deliverySubFilterCueResizeObserver = null;

function syncDeliverySubFilterCue(bar) {
  if (!bar) return;

  var viewport = bar.parentElement &&
    bar.parentElement.classList.contains('subfilter-viewport')
    ? bar.parentElement
    : null;

  // Until the first menu render, keep the reserved HTML slot in place.
  // After renderSubFilter decides visibility, the bar's explicit hidden state owns the slot.
  if (viewport && bar.dataset.rendered === '1') {
    viewport.hidden = bar.hidden;
  }

  var hasOverflow = !bar.hidden && bar.scrollWidth > bar.clientWidth + 1;
  var maxScroll = Math.max(0, bar.scrollWidth - bar.clientWidth);
  var atEnd = hasOverflow && bar.scrollLeft >= maxScroll - 2;

  bar.classList.toggle('has-overflow', hasOverflow);
  bar.classList.toggle('at-end', atEnd);

  if (viewport) {
    viewport.classList.toggle('has-overflow', hasOverflow);
    viewport.classList.toggle('at-end', atEnd);
  }
}

function ensureSubFilterBar() {
  var bar = document.getElementById('deliverySubFilter');
  if (!bar) {
    var grid = document.getElementById('deliveryGrid');
    if (!grid || !grid.parentNode) return null;

    // Keep the statically reserved slot so hydration does not move the product grid.
    var viewport = document.getElementById('deliverySubFilterViewport');
    if (!viewport) {
      viewport = document.createElement('div');
      viewport.id = 'deliverySubFilterViewport';
      viewport.className = 'subfilter-viewport';
      grid.parentNode.insertBefore(viewport, grid);
    }
    bar = document.createElement('div');
    bar.id = 'deliverySubFilter';
    bar.className = 'subfilter-bar';
    bar.hidden = true;
    viewport.appendChild(bar);
  }

  if (bar && !(bar.parentElement &&
      bar.parentElement.classList.contains('subfilter-viewport'))) {
    var viewport = document.createElement('div');
    viewport.className = 'subfilter-viewport';
    viewport.hidden = !!bar.hidden;
    bar.parentNode.insertBefore(viewport, bar);
    viewport.appendChild(bar);
  }

  if (bar && bar.dataset.scrollCueBound !== '1') {
    bar.dataset.scrollCueBound = '1';
    bar.addEventListener('scroll', function () {
      syncDeliverySubFilterCue(bar);
    }, { passive: true });
    window.addEventListener('resize', function () {
      syncDeliverySubFilterCue(bar);
    }, { passive: true });

    if (typeof ResizeObserver !== 'undefined' && !deliverySubFilterCueResizeObserver) {
      deliverySubFilterCueResizeObserver = new ResizeObserver(function () {
        syncDeliverySubFilterCue(bar);
      });
      deliverySubFilterCueResizeObserver.observe(bar);
    }
  }

  syncDeliverySubFilterCue(bar);
  return bar;
}

function renderSubFilter(categoryItems) {
  var bar = ensureSubFilterBar();
  if (!bar) return;
  bar.dataset.rendered = '1';

  if (deliverySearchQuery) {
    bar.hidden = true;
    bar.innerHTML = '';
    syncDeliverySubFilterCue(bar);
    return;
  }

  var isAddons = (dcat === 'sauces');

  if (isAddons) {
    bar.hidden = false;
    bar.innerHTML = ADDON_TABS.map(function (tab) {
      var on = (activeAddonTab === tab.id) ? ' on' : '';
      return '<button type="button" class="subchip' + on + '" data-addon-tab="' + tab.id + '">' + tab.label + '</button>';
    }).join('');
    syncDeliverySubFilterCue(bar);
    return;
  }

  if (categoryItems.length > 5) {
    var chips = getTopIngredients(categoryItems);
    if (!chips.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      syncDeliverySubFilterCue(bar);
      return;
    }
    bar.hidden = false;
    var allOn = (activeIngredient === 'all') ? ' on' : '';
    var html = '<button type="button" class="subchip' + allOn + '" data-ing="all">Все</button>';
    html += chips.map(function (c) {
      var on = (activeIngredient === c.id) ? ' on' : '';
      return '<button type="button" class="subchip' + on + '" data-ing="' + c.id + '">' + c.label + '</button>';
    }).join('');
    bar.innerHTML = html;
    syncDeliverySubFilterCue(bar);
  } else {
    bar.hidden = true;
    bar.innerHTML = '';
    syncDeliverySubFilterCue(bar);
  }
}

function renderDeliveryRail() {
  var rail = $('#deliveryRail');
  var current = new Map(
    Array.from(rail.querySelectorAll('button[data-dcat]')).map(button => [button.dataset.dcat, button])
  );
  const categories = guestRailCategories(DCATS, DMENU, editMode || ['admin', 'cashier', 'dispatch'].includes(me?.role));
  if (!categories.some(c => c.id === dcat)) {
    dcat = categories[0]?.id || 'pizza';
    activeAddonTab = 'all';
    activeIngredient = 'all';
  }
  categories.forEach(function (c, index) {
    var button = current.get(c.id);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.dataset.dcat = c.id;
      button.setAttribute('aria-label', c.l);
      button.title = c.l;
      button.innerHTML = '<span class="re">' + c.e + '</span><span class="category-label">' + esc(c.shortLabel || c.l) + '</span>';
      const next = categories.slice(index + 1).map(item => current.get(item.id)).find(Boolean);
      rail.insertBefore(button, next || null);
    }
    var selected = c.id === dcat;
    button.classList.toggle('on', selected);
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    if (selected) button.setAttribute('aria-current', 'location');
    else button.removeAttribute('aria-current');
  });
  rail.querySelectorAll('button[data-dcat]').forEach(function (button) {
    if (!categories.some(function (c) { return c.id === button.dataset.dcat; })) button.remove();
  });
}
$('#deliveryRail').setAttribute('role', 'group');
$('#deliveryRail').setAttribute('aria-label', 'Категории доставки');

$('#deliveryRail').addEventListener('click', e => {
  const b = e.target.closest('[data-dcat]');
  if (b) {
    if (b.classList.contains('on')) {
      window.scrollToTopWithoutRailFade();
      return;
    }
    dcat = b.dataset.dcat;
    activeAddonTab = 'all';
    activeIngredient = 'all';
    renderDeliveryRail();
    if (typeof renderDeliverySkeleton === 'function') {
      renderDeliverySkeleton();
    }
    requestAnimationFrame(() => {
      window.renderDeliveryMenu();
      if (window.usesHorizontalCategoryRailViewport &&
          window.usesHorizontalCategoryRailViewport() &&
          typeof window.scrollMenuContentToStart === 'function') {
        window.scrollMenuContentToStart(
          '#deliverySubFilterViewport:not([hidden]), #deliveryGrid',
          '#deliveryRail',
          false
        );
      }
    });
  }
});

function usesStableSimpleMetaSlots(p, opts) {
  return opts.length === 0 && ['drinks', 'sets', 'sauces'].includes(p.cat);
}

function renderDeliveryDescription(p, opts) {
  if (!usesStableSimpleMetaSlots(p, opts)) {
    return p.desc ? '<div class="desc">' + esc(p.desc) + '</div>' : '';
  }
  // Simple products reserve two description lines even when the source is empty.
  return '<div class="desc"' + (p.desc ? '' : ' aria-hidden="true"') + '>' +
    esc(p.desc || '') +
  '</div>';
}

function renderCompositionChips(item) {
  const composition = getVisibleComposition(item);
  if (!composition.length) {
    if (!usesStableSimpleMetaSlots(item, item.opts || [])) return '';
    return '<div class="comp" aria-hidden="true"></div>';
  }
  return '<div class="comp">' +
    composition.map(function (name) { return '<i>' + esc(name) + '</i>'; }).join('') +
  '</div>';
}

function renderPizzaOptsHtml(p, opts) {
  const groupName = 'pizza-option-' + Array.from(new TextEncoder().encode(String(p.id)))
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  return '<fieldset class="opts">' +
    '<legend>Размер и тесто</legend>' +
    opts.map(function (o, i) {
      var lStr = String(o.l || '');
      var parts = lStr.split(',').map(function (s) { return s.trim(); });
      var sizeText = parts[0] || lStr;
      var crustText = parts[1] || '';
      var weightText = o.w ? esc(o.w) : '';
      var priceText = fmt(o.p);

      return '<label class="opt-btn" for="' + groupName + '-' + i + '">' +
        '<input class="opt-radio" type="radio" name="' + groupName + '" id="' + groupName + '-' + i +
          '" value="' + i + '" data-id="' + esc(String(p.id)) + '" data-oi="' + i + '">' +
        '<span class="opt-content">' +
          '<span class="opt-row opt-top">' +
            '<span class="opt-size">' + esc(sizeText) + '</span>' +
            '<span class="opt-crust">' + esc(crustText) + '</span>' +
          '</span>' +
          '<span class="opt-row opt-bottom">' +
            '<span class="opt-weight">' + weightText + '</span>' +
            '<span class="opt-price">' + priceText + '</span>' +
          '</span>' +
        '</span>' +
      '</label>';
    }).join('') +
    '<p class="opts-error" id="' + groupName + '-error" hidden>Выберите размер и тесто.</p>' +
  '</fieldset>';
}

function renderSingleMetaHtml(p) {
  var priceStr = fmt(Number(p.price) || 0);
  var volStr = p.vol ? esc(String(p.vol).trim()) : '';
  return '<div class="single-meta" style="display:flex;align-items:baseline;justify-content:space-between;margin:8px 0 12px;padding:4px 0;border-bottom:1px solid rgba(18,58,107,0.06)">' +
    (volStr ? '<span class="vol" style="font-size:13px;font-weight:600;color:#5B6670">' + volStr + '</span>' : '<span></span>') +
    '<span class="price" style="font-size:18px;font-weight:800;color:var(--flame,#C03B2A)">' + priceStr + '</span>' +
  '</div>';
}

function syncDeliveryImagePriorities() {
  var grid = document.getElementById('deliveryGrid');
  if (!grid || !grid.getClientRects().length) return;
  var cards = Array.from(grid.querySelectorAll(':scope > .card[data-product-id]'));
  if (!cards.length) return;

  var firstRowTop = cards[0].getBoundingClientRect().top;
  var hasHighPriorityImage = false;
  cards.forEach(function (card) {
    var image = card.querySelector('.media img[src]');
    if (!image) return;
    var isFirstRow = Math.abs(card.getBoundingClientRect().top - firstRowTop) <= 1;
    image.setAttribute('loading', isFirstRow ? 'eager' : 'lazy');
    var isLcpImage = isFirstRow && !hasHighPriorityImage;
    image.setAttribute('fetchpriority', isLcpImage ? 'high' : 'auto');
    if (isLcpImage) hasHighPriorityImage = true;
  });
}

var deliveryImagePriorityFrame = 0;
function scheduleDeliveryImagePriorities() {
  if (deliveryImagePriorityFrame) return;
  deliveryImagePriorityFrame = requestAnimationFrame(function () {
    deliveryImagePriorityFrame = 0;
    syncDeliveryImagePriorities();
  if (typeof window.alignRailWithCard === 'function') requestAnimationFrame(window.alignRailWithCard);
  });
}

window.addEventListener('resize', scheduleDeliveryImagePriorities, { passive: true });
window.addEventListener('load', scheduleDeliveryImagePriorities, { once: true });
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(scheduleDeliveryImagePriorities);
}

function renderDeliveryCard(p, n0) {
  var opts = p.opts || [];
  var stableMetaClass = usesStableSimpleMetaSlots(p, opts) ? ' stable-meta-card' : '';
  var bodyMiddleHTML = opts.length > 0 ? renderPizzaOptsHtml(p, opts) : renderSingleMetaHtml(p);
  var imageSet = p.imgSrcset
    ? ' srcset="' + esc(p.imgSrcset) + '" sizes="(max-width: 519px) calc(100vw - 110px), (max-width: 1180px) 42vw, (max-width: 1599px) 30vw, 23vw"'
    : '';
  var mediaContent = p.img
    ? '<img src="' + p.img + '"' + imageSet + ' alt="' + esc(p.name) + '" data-fallback-emoji="' + esc(p.e || '🍕') + '" width="300" height="180" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center;display:block;" loading="lazy" fetchpriority="auto" decoding="async">'
    : '<span class="em">' + (p.e || '🍕') + '</span>';

  return '<article class="card' + (p.on ? '' : ' stopped') + stableMetaClass + '" data-product-id="' + p.id + '"' + dragAttr() + '>' +
      '<div class="media" style="--tint:#F3E2CE;position:relative;overflow:hidden;">' +
      mediaContent +
      (p.tag ? '<span class="tag ' + getMenuBadgeClass(p.tag) + '">' + esc(getMenuBadgeLabel(p.tag)) + '</span>' : '') +
      (p.on ? '' : '<span class="stopbadge">СТОП</span>') +
    '</div>' +
    '<div class="cbody">' +
      '<h3>' + esc(p.name) + '</h3>' +
      renderDeliveryDescription(p, opts) +
      renderCompositionChips(p) +
      bodyMiddleHTML +
      '<div class="steprow">' +
        '<button type="button" class="step" data-step="-1" data-sid="' + p.id + '" ' + (n0 ? '' : 'hidden') + '>−</button>' +
        '<button class="cta" data-add="' + p.id + '">' + (n0 ? 'В корзине · ' + n0 : 'Добавить') + '</button>' +
        '<button type="button" class="step" data-step="1" data-sid="' + p.id + '" ' + (n0 ? '' : 'hidden') + '>+</button>' +
      '</div>' +
    '</div>' +
  '</article>';
}

function getFilteredDeliveryItems(catItems) {
  if (dcat === 'sauces' && activeAddonTab !== 'all') {
    return catItems.filter(p => getSafeAddonType(p) === activeAddonTab);
  }
  if (dcat !== 'sauces' && catItems.length > 5 && activeIngredient !== 'all') {
    return catItems.filter(p => matchesIngredient(p, activeIngredient));
  }
  return catItems;
}

function updateFirstDeliveryCard(gridEl, firstCard, list) {
  const p0 = list[0];
  const n0 = cart.reduce((a, c) => (String(c.id) === String(p0.id) ? a + c.qty : a), 0);
  firstCard.setAttribute('data-product-id', p0.id);
  firstCard.draggable = canDragMenu();
  firstCard.classList.toggle('stopped', !p0.on);
  firstCard.classList.toggle('stable-meta-card', usesStableSimpleMetaSlots(p0, p0.opts || []));

  const firstImage = firstCard.querySelector('.media img');
  if (firstImage && p0.img) {
    firstImage.alt = p0.name || '';
    if (p0.imgSrcset) {
      firstImage.setAttribute('srcset', p0.imgSrcset);
      firstImage.setAttribute('sizes', '(max-width: 519px) calc(100vw - 110px), (max-width: 1180px) 42vw, (max-width: 1599px) 30vw, 23vw');
    } else {
      firstImage.removeAttribute('srcset');
      firstImage.removeAttribute('sizes');
    }
    firstImage.setAttribute('loading', 'eager');
    firstImage.setAttribute('fetchpriority', 'high');
    firstImage.setAttribute('decoding', 'async');
    firstImage.dataset.zoom = 'true';
    firstImage.dataset.zoomSrc = p0.img.replace('-card.webp', '-zoom.webp');
    if (firstImage.getAttribute('src') !== p0.img) firstImage.src = p0.img;
    firstImage.removeAttribute('data-deferred-src');
  }

  const cbody0 = firstCard.querySelector('.cbody');
  if (cbody0) {
    const opts0 = p0.opts || [];
    const bodyMid0 = opts0.length > 0 ? renderPizzaOptsHtml(p0, opts0) : renderSingleMetaHtml(p0);
    cbody0.innerHTML =
      '<h3>' + esc(p0.name) + '</h3>' +
      renderDeliveryDescription(p0, opts0) +
      renderCompositionChips(p0) +
      bodyMid0 +
      '<div class="steprow">' +
        '<button type="button" class="step" data-step="-1" data-sid="' + p0.id + '" ' + (n0 ? '' : 'hidden') + '>−</button>' +
        '<button type="button" class="cta" data-add="' + p0.id + '">' + (n0 ? 'В корзине · ' + n0 : 'Добавить') + '</button>' +
        '<button type="button" class="step" data-step="1" data-sid="' + p0.id + '" ' + (n0 ? '' : 'hidden') + '>+</button>' +
      '</div>';
  }

  while (firstCard.nextElementSibling) {
    firstCard.nextElementSibling.remove();
  }

  let restHtml = list.slice(1).map((p) => {
    const n = cart.reduce((a, c) => (String(c.id) === String(p.id) ? a + c.qty : a), 0);
    return renderDeliveryCard(p, n);
  }).join('');
  if (typeof editMode !== 'undefined' && editMode) {
    restHtml += '<article class="card add-card" id="addDelivCard">' +
      '<div style="font-size:32px">➕</div>' +
      '<div>Добавить позицию в доставку</div>' +
    '</article>';
  }
  if (restHtml) gridEl.insertAdjacentHTML('beforeend', restHtml);
}

function applyPendingDeliveryHeroForList(list) {
  const pending = window.__ztPendingDeliveryHero;
  if (!pending) return;

  if (Array.isArray(list) && list.length > 0 &&
      String(pending.id) === String(list[0].id)) {
    applyPrimedDeliveryHero(list[0]);
  }

  // The initial-category render has now resolved the pending preload. Do not
  // leave a hero from another category attached to the delivery view.
  window.__ztPendingDeliveryHero = null;
}

function renderDeliveryGrid(list) {
  const gridEl = $('#deliveryGrid');
  const firstCard = gridEl && gridEl.querySelector('.card:not(.skeleton-card)');
  const firstImg = firstCard && firstCard.querySelector('.media img');
  const firstImageUrl = firstImg &&
    (firstImg.getAttribute('src') || firstImg.getAttribute('data-deferred-src'));
  const canKeepFirst = !!(
    firstCard &&
    firstImg &&
    list.length > 0 &&
    firstImageUrl === list[0].img
  );

  if (canKeepFirst) {
    updateFirstDeliveryCard(gridEl, firstCard, list);
    applyPendingDeliveryHeroForList(list);
    return;
  }

  let html = list.map((p) => {
    const n0 = cart.reduce((a, c) => (String(c.id) === String(p.id) ? a + c.qty : 0), 0);
    return renderDeliveryCard(p, n0);
  }).join('');
  if (typeof editMode !== 'undefined' && editMode) {
    html += '<article class="card add-card" id="addDelivCard">' +
      '<div style="font-size:32px">➕</div>' +
      '<div>Добавить позицию в доставку</div>' +
    '</article>';
  }
  if (list.length === 0 && (typeof editMode === 'undefined' || !editMode)) {
    html += '<div class="gempty">В этой категории пока пусто</div>';
  }
  gridEl.innerHTML = html;
  applyPendingDeliveryHeroForList(list);
}

function getDeliverySearchText(item) {
  var composition = Array.isArray(item.comp) ? item.comp : [];
  if (typeof item.comp === 'string') {
    try {
      var parsed = JSON.parse(item.comp);
      if (Array.isArray(parsed)) composition = parsed;
    } catch (e) {}
  }
  return [item.name, item.desc].concat(composition).filter(Boolean).join(' ').toLowerCase();
}

function renderDeliveryMenu() {
  renderDeliveryRail();
  const catItems = DMENU.filter(p => p.cat === dcat);

  if (dcat === 'sauces') {
    activeIngredient = 'all';
  } else {
    activeAddonTab = 'all';
    if (catItems.length <= 5) activeIngredient = 'all';
  }

  // A non-empty search spans the full delivery catalog; category/subfilter
  // selection resumes unchanged as soon as the query is cleared.
  renderSubFilter(catItems);
  const list = deliverySearchQuery
    ? DMENU.filter(item => getDeliverySearchText(item).includes(deliverySearchQuery))
    : getFilteredDeliveryItems(catItems);
  renderDeliveryGrid(list);
  patchDeliveryCards(list);
  syncDeliveryImagePriorities();

  const addCard = document.getElementById('addDelivCard');
  if (addCard) addCard.onclick = () => openEditor(null, 'delivery');

  if (window.ztBus && typeof window.ztBus.emit === 'function') {
    window.ztBus.emit('delivery:menu-rendered', {
      category: dcat,
      query: deliverySearchQuery,
    });
  }
}

if (window.ztBus && typeof window.ztBus.on === 'function') {
  window.ztBus.on('delivery:search-changed', function (detail) {
    deliverySearchQuery = String(detail && detail.query || '').trim().toLowerCase();
    window.renderDeliveryMenu();
  });
}

/* ── Слушатель кликов по чипсам и табам субфильтров ── */
document.addEventListener('click', function (e) {
  var bAddon = e.target.closest('#deliverySubFilter [data-addon-tab]');
  if (bAddon) {
    var tabId = bAddon.dataset.addonTab;
    activeAddonTab = (activeAddonTab === tabId && tabId !== 'all') ? 'all' : tabId;
    renderDeliveryMenu();
    return;
  }
  var bIng = e.target.closest('#deliverySubFilter [data-ing]');
  if (bIng) {
    var ingId = bIng.dataset.ing;
    activeIngredient = (activeIngredient === ingId && ingId !== 'all') ? 'all' : ingId;
    renderDeliveryMenu();
  }
});

/* ── Состояния карточек: поддержка Retina и авто-зум ── */
function patchDeliveryCardMedia(media, product, index) {
  if (!media) return;

  let menuBadge = media.querySelector('.tag');
  if (product.tag) {
    if (!menuBadge) {
      menuBadge = document.createElement('span');
      media.appendChild(menuBadge);
    }
    menuBadge.className = 'tag ' + getMenuBadgeClass(product.tag);
    menuBadge.textContent = getMenuBadgeLabel(product.tag);
  } else if (menuBadge) {
    menuBadge.remove();
  }

  let badge = media.querySelector('.stopbadge');
  if (!product.on && !badge) {
    badge = document.createElement('span');
    badge.className = 'stopbadge';
    badge.textContent = 'СТОП';
    media.appendChild(badge);
  }
  if (product.on && badge) badge.remove();

  if (product.img && !media.querySelector('img')) {
    const placeholder = media.querySelector('.em');
    if (placeholder) placeholder.remove();
    const image = document.createElement('img');
    image.src = product.img;
    image.alt = product.name || '';
    image.loading = index === 0 ? 'eager' : 'lazy';
    image.decoding = 'async';
    if (index === 0) {
      try { image.fetchPriority = 'high'; } catch (e) {}
    }
    image.dataset.zoom = 'true';
    image.dataset.zoomSrc = product.img.replace('-card.webp', '-zoom.webp');
    image.style.cssText = 'width:100%;height:100%;object-fit:cover;object-position:center;display:block;cursor:zoom-in;';
    media.appendChild(image);
  }
}

function patchDeliveryCardAction(card, product) {
  const add = card.querySelector('[data-add]');
  if (!add) return;
  if (!product.on) {
    add.disabled = true;
    add.classList.remove('incart', 'added');
    add.textContent = 'СТОП — недоступно';
  } else if (add.disabled) {
    add.disabled = false;
  }
}

function patchDeliveryCardEditor(card, product, editing) {
  if (!editing) {
    const stopControl = card.querySelector('.donoff');
    if (stopControl) stopControl.remove();
    const editButton = card.querySelector('.edBtn');
    if (editButton) editButton.remove();
    return;
  }

  if (!card.querySelector('.edBtn') && window.canEditMenu && window.canEditMenu()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'edBtn';
    button.dataset.ed = product.id;
    button.textContent = '✏️';
    card.appendChild(button);
  }

  const canToggle = window.canToggleStopList && window.canToggleStopList('delivery');
  let label = card.querySelector('.donoff');
  if (canToggle && !label) {
    label = document.createElement('label');
    label.className = 'donoff';
    label.innerHTML = '<input type="checkbox" data-onoff="' + product.id + '">в меню';
    card.appendChild(label);
  } else if (!canToggle && label) {
    label.remove();
    return;
  }

  if (canToggle) {
    const input = label.querySelector('input');
    if (input) {
      input.checked = !!product.on;
      input.disabled = !!window.isStopListPending?.(product.id);
    }
  }
}

function patchDeliveryCard(card, product, index, editing) {
  if (!product) return;
  card.classList.toggle('stopped', !product.on);
  patchDeliveryCardMedia(card.querySelector('.media'), product, index);
  patchDeliveryCardAction(card, product);
  patchDeliveryCardEditor(card, product, editing);
}

function patchDeliveryCards(list) {
  const cards = $('#deliveryGrid').querySelectorAll('.card');
  const editing = (typeof editMode !== 'undefined' && editMode);
  cards.forEach((card, index) => patchDeliveryCard(card, list[index], index, editing));
  syncAddButtons();
}

function syncAddButtons() {
  document.querySelectorAll('#deliveryGrid [data-add]').forEach(b => {
    const n = cart.reduce((a, c) => a + (String(c.id) === String(b.dataset.add) ? c.qty : 0), 0);
    const row = b.closest('.steprow');
    const compact = n > 0 && window.innerWidth <= 260;
    if (row) {
      row.classList.toggle('compact-quantity-row', compact);
      row.querySelectorAll('.step').forEach(s => {
        s.hidden = !n || (compact && s.dataset.step === '1');
      });
    }
    if (b.disabled) return;
    b.classList.toggle('incart', n > 0);
    const label = n > 0 ? ('В корзине · ' + n + '. Добавить ещё') : 'Добавить';
    b.setAttribute('aria-label', label);
    if (n > 0) b.title = label;
    else b.removeAttribute('title');
    if (!b.classList.contains('added')) b.textContent = n > 0 ? ('В корзине · ' + n) : 'Добавить';
  });
}

window.addEventListener('resize', syncAddButtons, { passive: true });

function handleDeliveryZoomClick(e) {
  const zoomImg = e.target.closest('[data-zoom], .media img');
  if (!zoomImg) return false;
  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
  const card = zoomImg.closest('.card, article');
  const title = card ? (card.querySelector('h3') || {}).textContent : '';
  const price = card ? (card.querySelector('.price') || {}).textContent : '';
  const fullSrc = zoomImg.dataset.zoomSrc || zoomImg.src;
  const product = card && card.dataset.productId
    ? DMENU.find(item => String(item.id) === String(card.dataset.productId))
    : null;
  if (typeof window.openZoom === 'function') window.openZoom(fullSrc, title, price, product);
  return true;
}

function handleDeliveryStepperClick(e) {
  const step = e.target.closest('[data-step]');
  if (!step) return false;
  const id = step.dataset.sid;
  const delta = +step.dataset.step;
  const count = typeof window.adjustDeliveryCartItem === 'function'
    ? window.adjustDeliveryCartItem(id, delta)
    : 0;
  const row = step.closest('.steprow');
  const addButton = row && row.querySelector('[data-add]');
  if (addButton) {
    const label = count ? ('В корзине · ' + count + '. Добавить ещё') : 'Добавить';
    addButton.textContent = count > 0 ? ('В корзине · ' + count) : 'Добавить';
    addButton.setAttribute('aria-label', label);
    if (count) addButton.title = label;
    else addButton.removeAttribute('title');
    addButton.classList.toggle('incart', count > 0);
  }
  const compact = count > 0 && window.innerWidth <= 260;
  if (row) {
    row.classList.toggle('compact-quantity-row', compact);
    row.querySelectorAll('.step').forEach(button => {
      button.hidden = !count || (compact && button.dataset.step === '1');
    });
  }
  return true;
}

function handleDeliveryCardClick(e) {
  const card = e.target.closest('#deliveryGrid .card');
  if (!card || e.target.closest('.opts') || e.target.closest('[data-add]') ||
      e.target.closest('.edBtn') || e.target.closest('.donoff')) return false;

  const addButton = card.querySelector('[data-add]');
  const product = DMENU.find(item => String(item.id) === String(addButton && addButton.dataset.add));
  if (product && !(product.opts || []).length && addButton) addButton.click();
  return true;
}

function resolveDeliveryAddSelection(addButton, product) {
  const options = product.opts || [];
  const cardBody = addButton.closest('.cbody');
  const optionsBox = cardBody && cardBody.querySelector('.opts');
  const selectedOption = optionsBox ? optionsBox.querySelector('input[type="radio"]:checked') : null;
  if (!selectedOption && options.length > 0) {
    if (optionsBox) {
      const error = optionsBox.querySelector('.opts-error');
      if (error) error.hidden = false;
      const firstOption = optionsBox.querySelector('input[type="radio"]');
      const scrollBehavior = typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth';
      if (firstOption) {
        if (error) firstOption.setAttribute('aria-describedby', error.id);
        firstOption.focus();
        firstOption.scrollIntoView({ block: 'center', behavior: scrollBehavior });
      }
      optionsBox.classList.remove('shake');
      void optionsBox.offsetWidth;
      optionsBox.classList.add('shake');
      optionsBox.scrollIntoView({ block: 'center', behavior: scrollBehavior });
    }
    return null;
  }

  if (optionsBox) {
    const error = optionsBox.querySelector('.opts-error');
    if (error) error.hidden = true;
    optionsBox.querySelectorAll('input[type="radio"]').forEach(radio => radio.removeAttribute('aria-describedby'));
  }
  const optionIndex = selectedOption ? Number.parseInt(selectedOption.dataset.oi, 10) : -1;
  const option = options[optionIndex];
  const price = option ? Number(option.p) : (Number(product.price) || 0);
  if (price <= 0) {
    if (typeof toast === 'function') toast('Ошибка цены', '⚠️');
    return null;
  }
  return { optionIndex, option, price };
}

function handleDeliveryAddClick(e) {
  const addButton = e.target.closest('[data-add]');
  if (!addButton) return false;
  const product = DMENU.find(item => String(item.id) === String(addButton.dataset.add));
  if (!product) return true;
  const selection = resolveDeliveryAddSelection(addButton, product);
  if (!selection) return true;

  if (typeof window.addDeliveryCartItem !== 'function') return true;
  window.addDeliveryCartItem(product, selection);
  if (typeof syncAddButtons === 'function') syncAddButtons();
  addButton.classList.add('added');
  if (window.TgUx) window.TgUx.haptic('medium');
  setTimeout(() => addButton.classList.remove('added'), 700);
  if (typeof updateCartFab === 'function') updateCartFab();
  if (typeof window.renderCart === 'function') window.renderCart();
  if (typeof toast === 'function') {
    const choice = selection.option ? ' · ' + selection.option.l : '';
    toast('Добавлено: ' + product.name + choice + ' · ' + fmt(selection.price), '🛒');
  }
  return true;
}

function handleDeliveryGridClick(e) {
  if (handleDeliveryZoomClick(e)) return;
  if (e.target.closest('.edBtn') || e.target.closest('.donoff')) return;
  if (handleDeliveryStepperClick(e)) return;
  if (e.target.closest('.opts')) return;
  if (handleDeliveryCardClick(e)) return;
  handleDeliveryAddClick(e);
}

$('#deliveryGrid').addEventListener('click', handleDeliveryGridClick);
$('#deliveryGrid').addEventListener('change', function (e) {
  const radio = e.target.closest('.opts input[type="radio"]');
  if (!radio) return;
  const optionsBox = radio.closest('.opts');
  if (!optionsBox) return;
  const error = optionsBox.querySelector('.opts-error');
  if (error) error.hidden = true;
  optionsBox.querySelectorAll('input[type="radio"]').forEach(input => input.removeAttribute('aria-describedby'));
});

/* Cart DOM, state and controls are owned by cart.js. */

function populatePlaces() {
  if (!deliveryInfo) return;
  const select = $('#checkoutPlace');
  const previous = select.value;
  const places = Array.from(new Set(deliveryInfo.zones.flatMap(z => z.places || [])));
  select.innerHTML =
    '<option value="" disabled>Выберите населённый пункт</option>' +
    places.map(p => '<option value="' + esc(p) + '">' + esc(p) + '</option>').join('');
  select.value = places.includes(previous) ? previous : '';
}

function skelCards(n){
  var c='<div class="card skeleton-card"><div class="media skeleton-pulse"></div><div class="cbody"><div class="skeleton-line skeleton-pulse" style="width:65%;height:14px"></div><div class="skeleton-line skeleton-pulse" style="width:85%;height:12px"></div><div class="skeleton-line skeleton-pulse" style="width:45%;height:12px;margin-top:auto"></div></div><div class="skeleton-foot skeleton-pulse"></div></div>';
  var out='';for(var i=0;i<n;i++)out+=c;return out;
}

function renderDeliverySkeleton() {
  var grid = document.getElementById('deliveryGrid');
  if (!grid) return;
  grid.innerHTML = skelCards(6);
}

window.loadDelivery = async function() {
  const session = JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
  const isCurrent = () => session === JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
  try {
    var g = document.getElementById('deliveryGrid');
    // Ставим скелетоны ТОЛЬКО если нет реальных карточек (SSR или уже загруженных)
    if (g && g.dataset.catalogReady !== '1'
      && !DMENU.length && !g.querySelector('.card:not(.skeleton-card)')) {
      g.innerHTML = skelCards(6);
    }
    var r = (me && ['admin','cashier','dispatch'].indexOf(me.role) !== -1)
      ? await api('/menu/all').then(function(all) {
          if (!isCurrent()) return null;
          MENU = all.items || [];
          return {
            items: MENU.filter(function(p){ return p.section === 'delivery'; }),
            updatedAt: all.updatedAt,
          };
        })
      : await api('/dmenu');
    if (!isCurrent() || !r) return false;
    DMENU = r.items || [];
    if (typeof window.syncDeliveryCartPrices === 'function') window.syncDeliveryCartPrices(DMENU);
    if (r.updatedAt) {
      window.meta.updatedAt = r.updatedAt;
      if (typeof window.renderUpd === 'function') window.renderUpd();
    }
    renderDeliveryRail();
    window.renderDeliveryMenu();
    if (g) g.dataset.catalogReady = '1';
    updateCartFab();
    return true;
  } catch(e) { return false; }
};

function buildSlotItem(now, daySchedule, startMinute, busyList, pad) {
  var parts = String(daySchedule.date || '').split('-').map(Number);
  if (parts.length !== 3) return null;

  var year = parts[0];
  var month = parts[1];
  var day = parts[2];
  var step = Number(deliveryInfo && deliveryInfo.slotStep) || 30;
  var endMinute = startMinute + step;
  var startInstant = new Date(Date.UTC(
    year, month - 1, day, Math.floor(startMinute / 60), startMinute % 60
  ) - 2 * 3600000);

  if (Number(daySchedule.offset) === 0
    && startInstant.getTime() - now.getTime() < (Number(deliveryInfo && deliveryInfo.eta) || 45) * 60000) {
    return null;
  }

  var datePart = pad(day) + '.' + pad(month);
  var startPart = pad(Math.floor(startMinute / 60)) + ':' + pad(startMinute % 60);
  var endPart = pad(Math.floor(endMinute / 60)) + ':' + pad(endMinute % 60);
  var slotVal = datePart + ' | ' + startPart + '–' + endPart;
  var slotShort = startPart + ' – ' + endPart;
  var slotFull = (Number(daySchedule.offset) === 0 ? 'Сегодня' : Number(daySchedule.offset) === 1 ? 'Завтра' : 'Предзаказ')
    + ' (' + datePart + ') · ' + slotShort;
  var isBusy = busyList.indexOf(slotVal) > -1;

  return {
    v: slotVal,
    shortLabel: slotShort + (isBusy ? ' (мест нет)' : ''),
    fullLabel: slotFull + (isBusy ? ' (мест нет)' : ''),
    disabled: isBusy,
  };
}

function buildDaySlots(now, daySchedule, busyList, pad) {
  if (!daySchedule || daySchedule.closed) return null;
  var items = [];
  var step = Number(deliveryInfo && deliveryInfo.slotStep) || 30;
  var firstMinute = Number(daySchedule.open) * 60 + step;
  var closeMinute = Number(daySchedule.close) * 60;

  for (var minute = firstMinute; minute + step <= closeMinute; minute += step) {
    var item = buildSlotItem(now, daySchedule, minute, busyList, pad);
    if (item) items.push(item);
  }
  if (!items.length) return null;

  var parts = String(daySchedule.date || '').split('-');
  return {
    label: (Number(daySchedule.offset) === 0 ? 'Сегодня' : Number(daySchedule.offset) === 1 ? 'Завтра' : 'Предзаказ')
      + ' (' + parts[2] + '.' + parts[1] + ')',
    items: items,
  };
}

function renderSlotGroupOptions(days, pm) {
  var html = '';
  if (pm) {
    html += '<option value="" disabled selected data-short="⏰ Выберите время доставки…" data-full="⏰ Выберите время доставки…">⏰ Выберите время доставки…</option>';
  } else {
    html += '<option value="asap" data-short="Как можно скорее (~45 мин)" data-full="Как можно скорее (~45 мин)">Как можно скорее (~45 мин)</option>';
  }

  Object.keys(days).forEach(function (key) {
    html += '<optgroup label="' + days[key].label + '">' +
      days[key].items.map(function (slot) {
        return '<option value="' + slot.v + '" data-short="' + esc(slot.shortLabel)
          + '" data-full="' + esc(slot.fullLabel) + '"'
          + (slot.disabled ? ' disabled style="color:#8E9AA5;background:#F0F4F8"' : '')
          + '>' + esc(slot.shortLabel) + '</option>';
      }).join('') +
      '</optgroup>';
  });
  return html;
}

window.populateSlots = function () {
  var now = getKaliningradNow();
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var pm = typeof window.preorderMode === 'function' ? window.preorderMode() : 'today';
  var sel = document.getElementById('checkoutSlot');
  var previousValue = sel ? sel.value : '';
  var previousMode = sel && (sel.dataset.checkoutTimeMode || sel.__checkoutTimeMode);
  var days = {};
  var scheduleDays = deliveryInfo && Array.isArray(deliveryInfo.days) ? deliveryInfo.days : [];
  var nextOffset=Number(scheduleDays.find(function(day){return Number(day.offset)>0&&!day.closed;})?.offset);
  var future=Number.isFinite(nextOffset)?[nextOffset]:[];
  var allowedOffsets = pm === 'closed' ? [] : pm === 'today' ? (nextOffset>1?[0,...future]:[0]) : pm === 'tomorrow' ? future : [0,...future];
  var busyList = (deliveryInfo && Array.isArray(deliveryInfo.busySlots)) ? deliveryInfo.busySlots : [];

  allowedOffsets.forEach(function (offset) {
    var daySchedule = scheduleDays.find(function (day) { return Number(day.offset) === offset; });
    var dayData = buildDaySlots(now, daySchedule, busyList, pad);
    if (dayData) days[offset] = dayData;
  });

  if (sel) {
    sel.innerHTML = renderSlotGroupOptions(days, pm);
    var restoredSelection = false;
    if (previousValue) {
      for (var i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === previousValue && !sel.options[i].disabled) {
          sel.value = previousValue;
          restoredSelection = true;
          break;
        }
      }
    }

    if (previousMode === 'slot' && !restoredSelection) {
      sel.value = '';
      sel.__checkoutTimeMode = 'slot';
      sel.dataset.checkoutTimeMode = 'slot';
    } else if (previousMode === 'asap' || (previousValue === 'asap' && !restoredSelection)) {
      sel.value = pm ? '' : 'asap';
      sel.__checkoutTimeMode = pm ? 'slot' : 'asap';
      sel.dataset.checkoutTimeMode = sel.__checkoutTimeMode;
    } else if (pm && (!restoredSelection || !sel.value || sel.value === 'asap')) {
      sel.value = '';
      sel.__checkoutTimeMode = 'slot';
      sel.dataset.checkoutTimeMode = 'slot';
    } else if (!restoredSelection && !previousMode) {
      sel.value = pm ? '' : 'asap';
      sel.__checkoutTimeMode = pm ? 'slot' : 'asap';
      sel.dataset.checkoutTimeMode = sel.__checkoutTimeMode;
    }

    sel.classList.toggle('need-slot', !!pm && !sel.value);
    setupSlotDisplayToggle(sel);
    if (typeof sel.__syncTimeMode === 'function') sel.__syncTimeMode();
  }
};

function setupSlotDisplayToggle(sel) {
  function showFull() {
    var cur = sel.options[sel.selectedIndex];
    if (cur && cur.dataset && cur.dataset.full) {
      cur.textContent = cur.dataset.full;
    }
  }

  function showShort() {
    for (var i = 0; i < sel.options.length; i++) {
      var o = sel.options[i];
      if (o.dataset && o.dataset.short) o.textContent = o.dataset.short;
    }
  }

  if (!sel.__displayBound) {
    sel.__displayBound = true;
    ['pointerdown', 'mousedown', 'touchstart', 'focus'].forEach(function(ev) {
      sel.addEventListener(ev, showShort, { passive: true });
    });
    ['change', 'blur', 'focusout'].forEach(function(ev) {
      sel.addEventListener(ev, showFull);
    });
  }

  showFull();
  window.syncSlotDisplay = showFull;
}

window.totalsNow = function(){
  var sum = cart.reduce(function(a,c){ return a + c.price * c.qty; }, 0);
  var method = document.getElementById('checkoutMethod').value;
  var pickup = method === 'pickup' ? Math.round(sum * 0.10) : 0;
  var fee = 0;
  if (method === 'delivery' && deliveryInfo) {
    var z = deliveryInfo.zones.find(function(z){ return z.places.includes(document.getElementById('checkoutPlace').value); });
    fee = z ? z.fee : 0;
  }
  var pd = promoInfo ? promoDisc(sum, promoInfo) : 0;
  return { sum: sum, pickup: pickup, fee: fee, pd: pd, total: sum - pickup - pd + fee };
};

window.paintTotals = function(){
  var t = totalsNow();
  var el = document.getElementById('cartTotal');
  if (el) el.textContent = fmt(t.total);
  var s = document.getElementById('cartSum');
  var cnt = cart.reduce(function(a,c){ return a + c.qty; }, 0);
  if (s) s.textContent = cnt + ' поз · ' + Number(t.total).toLocaleString('ru-RU');
};

function promoDisc(sum, info){
  if (info.kind === 'freeship') return 0;
  return info.kind === 'percent' ? Math.round(sum * Math.min(90, info.value) / 100) : Math.min(info.value || 0, sum);
}

window.preorderMode = function () {
  if (!deliveryInfo || !deliveryInfo.today) return null;
  var cutoff = todayDeliveryCutoff();
  if (cutoff && cutoff.reached) return cutoff.blockAll ? 'closed' : 'tomorrow';

  var time = getKaliningradTime();
  var currentMinute = Number(time.hour) * 60 + Number(time.minute || 0);
  var openMinute = Number(deliveryInfo.today.open) * 60;
  var closeMinute = Number(deliveryInfo.today.close) * 60;
  var etaMinutes = Number(deliveryInfo.eta) || 45;

  if (currentMinute < openMinute) return 'today';
  if (currentMinute >= closeMinute || currentMinute + etaMinutes >= closeMinute) return 'tomorrow';
  return null;
};
window.assertServiceOpen = function () { return window.preorderMode() === null; };
window.preorderSlot = function () { return ''; };

/* ── Ф3.28: стоп-лист и редактор карточек доставки ── */
$('#deliveryGrid').addEventListener('change', async function (e) {
  const t = e.target.closest('.donoff [data-onoff]'); if (!t) return;
  e.stopPropagation();
  const p = DMENU.find(x => String(x.id) === String(t.dataset.onoff)); if (!p) return;
  if (!window.canToggleStopList || !window.canToggleStopList('delivery')) {
    t.checked = !!p.on;
    return;
  }
  await window.changeStopList(p, t, 'delivery');
}, true);

$('#deliveryGrid').addEventListener('click', function (e) {
  const b = e.target.closest('.edBtn[data-ed]'); if (!b) return;
  e.stopPropagation(); e.preventDefault();
  if (typeof openEditor === 'function') openEditor(b.dataset.ed);
}, true);

/* ── Ф5.8h: ESM-шимы ── */
window.renderDeliveryRail = renderDeliveryRail;
window.renderDeliverySkeleton = renderDeliverySkeleton;
window.renderDeliveryMenu = renderDeliveryMenu;
window.patchDeliveryCards = patchDeliveryCards;
window.syncAddButtons = syncAddButtons;
window.populatePlaces = populatePlaces;
window.setupSlotDisplayToggle = setupSlotDisplayToggle;
window.promoDisc = promoDisc;
/* ── F3.70: DnD порядка доставки ── */
attachGridDnD(document.getElementById('deliveryGrid'), {
  canDrag: canDragMenu,
  getIds: () => (window.DMENU || []).map(p => p.id),
  onReorder: async (ids) => {
    await api('/menu/reorder', { method: 'PUT', body: { brand: 'delivery', ids } });
    await loadDelivery();
  },
  rerender: () => renderDeliveryMenu()
});
/* ── ScrollSpy: подсветка активной категории #deliveryRail при скролле витрины ──
   Перенесено из cart.js: владелец рейла и грида — delivery.js (docs/module-map.md). */
(function initDeliveryRailScrollSpy() {
  var spyTick = false;
  function isDeliveryNow() {
    if (typeof brand !== "undefined" && brand) return brand === "delivery";
    return document.documentElement.getAttribute("data-brand") === "delivery";
  }
  function resolveCardCat(card) {
    if (!card) return null;
    var direct = card.getAttribute("data-cat") || card.getAttribute("data-cat-anchor");
    if (direct) return direct;
    var addBtn = card.querySelector("[data-add]");
    var id = addBtn ? addBtn.getAttribute("data-add") : card.getAttribute("data-item-id");
    if (id && typeof window.DMENU !== "undefined" && Array.isArray(window.DMENU)) {
      var prod = window.DMENU.find(function (x) { return String(x.id) === String(id); });
      if (prod && prod.cat) { card.setAttribute("data-cat", prod.cat); return prod.cat; }
    }
    return null;
  }
  function syncRailActiveOnScroll() {
    spyTick = false;
    if (!isDeliveryNow()) return;
    var rail = document.getElementById("deliveryRail");
    var grid = document.getElementById("deliveryGrid");
    if (!rail || !grid) return;
    var cards = Array.from(grid.querySelectorAll("[data-cat-anchor], .cat-section[data-cat], .card:not(.skeleton-card)"))
      .filter(function (el) { return el.offsetParent !== null; });
    if (!cards.length) return;
    var topThreshold = 160, currentCat = null;
    for (var i = 0; i < cards.length; i++) {
      var r = cards[i].getBoundingClientRect();
      if (r.bottom > 90 && r.top <= topThreshold) { currentCat = resolveCardCat(cards[i]); if (currentCat) break; }
    }
    if (!currentCat && cards.length) currentCat = resolveCardCat(cards[0]);
    if (currentCat) {
      rail.querySelectorAll("button").forEach(function (btn) {
        var bCat = btn.getAttribute("data-dcat") || btn.getAttribute("data-cat") || btn.dataset.dcat || btn.dataset.cat;
        if (!bCat) return;
        var isCurrent = bCat === currentCat;
        btn.classList.toggle("on", isCurrent);
        if (isCurrent) btn.setAttribute("aria-current", "location");
        else btn.removeAttribute("aria-current");
      });
    }
  }
  window.__syncDeliveryScrollSpy = syncRailActiveOnScroll;
  window.addEventListener("scroll", function () {
    if (!spyTick) { spyTick = true; requestAnimationFrame(syncRailActiveOnScroll); }
  }, { passive: true });
})();