/* public/app/orders.js — dispatcher queue, order age and attention cues */

import { getOrderReminderState } from './core/order-reminder-policy.js';

(function attachDispatchStylesheet() {
  if (document.getElementById('dispatchOrdersStyles')) return;
  const link = document.createElement('link');
  link.id = 'dispatchOrdersStyles';
  link.rel = 'stylesheet';
  link.href = '/app/ui/dispatch-orders.css';
  document.head.appendChild(link);
})();


const DISPATCH_PREFS_KEY = 'zt_dispatch_reminder_prefs';
const DISPATCH_KNOWN_KEY = 'zt_dispatch_known_order_ids';
const DISPATCH_ALERTED_KEY = 'zt_dispatch_alerted_stages';
const DEFAULT_DISPATCH_PREFS = Object.freeze({ sound: true, visual: true, volume: 0.35, intensity: 2 });
let dispatchPrefs = loadDispatchPrefs();
let audioContext = null;
let pendingDispatchTone = null;
let dispatchBaselineReady = false;
let lastRenderedOrders = null;
const dispatchKnownOrderIds = new Set(readStoredIds(DISPATCH_KNOWN_KEY));
const dispatchAlertedStageIds = new Set(readStoredIds(DISPATCH_ALERTED_KEY));

function rememberDispatchId(set, id) {
  set.add(String(id));
  while (set.size > 500) set.delete(set.values().next().value);
}

function loadDispatchPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(DISPATCH_PREFS_KEY) || 'null');
    return {
      ...DEFAULT_DISPATCH_PREFS,
      ...(saved && typeof saved === 'object' ? saved : {}),
      sound: saved?.sound !== false,
      visual: saved?.visual !== false,
      volume: Math.max(0, Math.min(1, Number(saved?.volume ?? DEFAULT_DISPATCH_PREFS.volume))),
      intensity: Math.max(1, Math.min(3, Number(saved?.intensity ?? DEFAULT_DISPATCH_PREFS.intensity))),
    };
  } catch {
    return { ...DEFAULT_DISPATCH_PREFS };
  }
}

function saveDispatchPrefs() {
  if (!dispatchPrefs.sound) pendingDispatchTone = null;
  try { localStorage.setItem(DISPATCH_PREFS_KEY, JSON.stringify(dispatchPrefs)); } catch {}
  syncDispatchControls();
}

function syncDispatchControls() {
  const toggle = document.getElementById('dispatchSoundToggle');
  const visual = document.getElementById('dispatchVisualAlerts');
  const volume = document.getElementById('dispatchVolume');
  const intensity = document.getElementById('dispatchIntensity');
  if (toggle) {
    toggle.textContent = dispatchPrefs.sound ? 'Звук включён' : 'Звук выключен';
    toggle.setAttribute('aria-pressed', dispatchPrefs.sound ? 'true' : 'false');
  }
  if (visual) visual.checked = dispatchPrefs.visual;
  if (volume) volume.value = String(dispatchPrefs.volume);
  if (intensity) intensity.value = String(dispatchPrefs.intensity);
}

function isDispatchScreenActive() {
  return window.mode === 'orders' &&
    window.me &&
    ['cashier', 'dispatch', 'admin'].includes(String(window.me.role || ''));
}

async function unlockDispatchAudio(flushPending = true) {
  if (!dispatchPrefs.sound || !isDispatchScreenActive()) return false;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return false;
  try {
    if (!audioContext) audioContext = new AudioCtor();
    if (audioContext.state === 'suspended') await audioContext.resume();
    const ready = audioContext.state === 'running';
    if (ready && flushPending && pendingDispatchTone) {
      const pending = pendingDispatchTone;
      pendingDispatchTone = null;
      playDispatchTone(pending);
    }
    return ready;
  } catch {
    return false;
  }
}

document.addEventListener('pointerdown', unlockDispatchAudio, { capture: true, passive: true });
document.addEventListener('keydown', unlockDispatchAudio, { capture: true });

function playDispatchTone(kind) {
  if (!dispatchPrefs.sound || !audioContext || audioContext.state !== 'running' || document.hidden) return false;
  try {
    const now = audioContext.currentTime;
    const notes = kind === 'new' ? [{ hz: 880, at: 0 }, { hz: 660, at: 0.16 }] : [{ hz: 520, at: 0 }];
    for (const note of notes) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = note.hz;
      gain.gain.setValueAtTime(0.0001, now + note.at);
      gain.gain.linearRampToValueAtTime(dispatchPrefs.volume * (kind === 'new' ? 0.16 : 0.10), now + note.at + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + (kind === 'new' ? 0.14 : 0.22));
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(now + note.at);
      oscillator.stop(now + note.at + (kind === 'new' ? 0.15 : 0.23));
    }
    return true;
  } catch {
    return false;
  }
}

function scheduleDispatchTone(kind) {
  if (playDispatchTone(kind)) return true;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!dispatchPrefs.sound || document.hidden || !AudioCtor) return false;
  // Keep one pending cue until the browser permits audio after a user gesture.
  if (!pendingDispatchTone || kind === 'new') pendingDispatchTone = kind;
  return true;
}

function formatElapsed(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return minutes + ' мин';
  return Math.floor(minutes / 60) + ' ч ' + String(minutes % 60).padStart(2, '0') + ' мин';
}

function readStoredIds(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeStoredIds(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value.slice(-500))); } catch {}
}

function processNewOrderSignals(list) {
  const currentIds = list.map(order => String(order.id));
  let fresh;

  if (!dispatchBaselineReady) {
    dispatchBaselineReady = true;
    // On a first visit with empty storage, announce only recent orders;
    // older active orders form the baseline rather than a backlog alert burst.
    fresh = dispatchKnownOrderIds.size
      ? list.filter(order => !dispatchKnownOrderIds.has(String(order.id)))
      : list.filter(order => {
          const createdAt = Date.parse(order.created || '');
          const age = Date.now() - createdAt;
          return Number.isFinite(createdAt) && age >= 0 && age <= 120_000;
        });
  } else {
    fresh = list.filter(order => !dispatchKnownOrderIds.has(String(order.id)));
  }

  currentIds.forEach(id => rememberDispatchId(dispatchKnownOrderIds, id));
  if (fresh.length) {
    writeStoredIds(DISPATCH_KNOWN_KEY, [...dispatchKnownOrderIds]);
    toast(fresh.length === 1 ? 'Новый заказ #' + fresh[0].no : 'Новых заказов: ' + fresh.length, '🍕');
    scheduleDispatchTone('new');
  } else if (currentIds.length) {
    writeStoredIds(DISPATCH_KNOWN_KEY, [...dispatchKnownOrderIds]);
  }
}

function processOverdueSignals(list) {
  if (!dispatchPrefs.sound) return;
  let sounded = false;
  for (const order of list) {
    const state = getOrderReminderState(order, Date.now(), dispatchPrefs.intensity);
    if (!state || !['overdue', 'critical'].includes(state.level)) continue;
    const key = String(order.id) + ':' + order.status;
    if (dispatchAlertedStageIds.has(key)) continue;
    if (!sounded && scheduleDispatchTone('reminder')) sounded = true;
    if (sounded) rememberDispatchId(dispatchAlertedStageIds, key);
  }
  if (dispatchAlertedStageIds.size) writeStoredIds(DISPATCH_ALERTED_KEY, [...dispatchAlertedStageIds]);
}

function renderDispatchAttention(list) {
  const host = document.getElementById('dispatchAttentionBar');
  const countNode = document.getElementById('dispatchAttentionCount');
  const detailNode = document.getElementById('dispatchAttentionDetail');
  if (!host || !countNode || !detailNode) return;
  const states = list.map(order => ({
    order,
    reminder: getOrderReminderState(order, Date.now(), dispatchPrefs.intensity),
  })).filter(item => item.reminder);
  const due = dispatchPrefs.visual ? states.filter(item => ['overdue', 'critical'].includes(item.reminder.level)) : [];
  const soon = dispatchPrefs.visual ? states.filter(item => item.reminder.level === 'soon') : [];
  host.classList.toggle('visual-muted', !dispatchPrefs.visual);
  countNode.textContent = dispatchPrefs.visual ? String(due.length) : '—';
  countNode.dataset.level = due.some(item => item.reminder.level === 'critical') ? 'critical' : (due.length ? 'overdue' : 'normal');
  detailNode.textContent = !dispatchPrefs.visual
    ? 'Визуальные сигналы выключены · возраст этапа остаётся в карточках'
    : [due.length ? 'Требуют действия: ' + due.length : 'Просроченных действий нет',
       soon.length ? 'Скоро потребуют внимания: ' + soon.length : ''].filter(Boolean).join(' · ');
  syncDispatchControls();
}

function rerenderDispatchVisuals() {
  if (!Array.isArray(lastRenderedOrders)) return;
  renderDispatchAttention(lastRenderedOrders);
  const host = document.getElementById('ordersList');
  if (host) {
    host.innerHTML = lastRenderedOrders.map(order => orderCard(order)).join('') ||
      '<div class="hmini">Заказов за последние 3 дня нет</div>';
  }
}


(function bindDispatchAttentionControls() {
  const toggle = document.getElementById('dispatchSoundToggle');
  const test = document.getElementById('dispatchSoundTest');
  const visual = document.getElementById('dispatchVisualAlerts');
  const volume = document.getElementById('dispatchVolume');
  const intensity = document.getElementById('dispatchIntensity');
  if (toggle && !toggle.dataset.bound) {
    toggle.dataset.bound = '1';
    toggle.addEventListener('click', async () => {
      dispatchPrefs.sound = !dispatchPrefs.sound;
      if (dispatchPrefs.sound) await unlockDispatchAudio();
      saveDispatchPrefs();
    });
  }
  if (test && !test.dataset.bound) {
    test.dataset.bound = '1';
    test.addEventListener('click', async () => {
      await unlockDispatchAudio(false);
      if (!playDispatchTone('new')) toast('Нажмите ещё раз после разрешения звука браузером.', '🔈');
    });
  }
  if (visual && !visual.dataset.bound) {
    visual.dataset.bound = '1';
    visual.addEventListener('change', () => {
      dispatchPrefs.visual = visual.checked;
      saveDispatchPrefs();
      rerenderDispatchVisuals();
    });
  }
  if (volume && !volume.dataset.bound) {
    volume.dataset.bound = '1';
    volume.addEventListener('input', () => { dispatchPrefs.volume = Number(volume.value); saveDispatchPrefs(); });
  }
  if (intensity && !intensity.dataset.bound) {
    intensity.dataset.bound = '1';
    intensity.addEventListener('change', () => {
      dispatchPrefs.intensity = Number(intensity.value);
      saveDispatchPrefs();
      processOverdueSignals(lastRenderedOrders || []);
      rerenderDispatchVisuals();
    });
  }
  syncDispatchControls();
})();

window.ordersPoll = null;
let ordersRenderRevision = 0;

function orderLabel(s) {
  return ({ 
    new: '🆕 Новый', accept: '✅ Принят', cook: '👨‍🍳 Готовится', 
    way: '🛵 В пути', done: '🏁 Выполнен', cancel: '❌ Отменён' 
  })[s] || s;
}


function orderCard(o, includeDate = false) {
  const reminder = includeDate ? null : getOrderReminderState(o, Date.now(), dispatchPrefs.intensity);
  const reminderLevel = dispatchPrefs.visual && reminder ? reminder.level : 'normal';
  const ageText = reminder?.level === 'scheduled'
    ? 'Напоминания с начала слота · через ' + formatElapsed(reminder.remainingMs)
    : reminder ? 'На этапе: ' + formatElapsed(reminder.elapsedMs) : '';
  const urgencyText = !dispatchPrefs.visual ? ''
    : reminder?.level === 'scheduled' ? 'Ожидает времени предзаказа'
    : reminder?.level === 'soon' ? 'Скоро проверить'
    : reminder?.level === 'overdue' ? 'Пора переключить статус'
    : reminder?.level === 'critical' ? 'Требует внимания сейчас' : '';
  // Терминальные статусы — только для чтения; они доступны через историю, а не активную очередь.
  var next = o.status === 'cancel' || o.status === 'done' ? []
    : o.status === 'new' ? ['accept', 'done']
    : o.status === 'accept' ? ['cook', 'done']
    : o.status === 'cook' ? (o.method === 'pickup' ? ['done'] : ['way', 'done'])
    : o.status === 'way' ? ['done']
    : ['accept', 'done'];

  // Рендер позиций заказа с вложенными модификаторами для кухни и диспетчера
  var items = (o.items || []).map(function(i) {
    var line = '<div>' + i.qty + '× ' + esc(i.name) + (i.opt ? ' (' + esc(i.opt) + ')' : '') + '</div>';
    if (i.modifiers && i.modifiers.length) {
      line += i.modifiers.map(function(m) {
        return '<div style="color:var(--soft,#586470);font-size:12px;padding-left:14px;line-height:1.35">└ ＋ ' + esc(m.name) + ' (+' + fmt(m.price) + ')</div>';
      }).join('');
    }
    return line;
  }).join('<div style="height:4px"></div>');

  var gifts = (o.gifts || []).map(function(g) {
    return '🎁 ' + esc(g.name) + ' ×' + g.qty;
  }).join('<br>');

  // Метка предзаказа для диспетчера
  var preBadge = o.is_preorder
    ? '<span class="ocStatus" style="background:#FFF3D6;color:#8A6D3B;border:1px solid #F2D9A5">⏰ Предзаказ</span> '
    : '';

  var slotDisplay = o.is_preorder
    ? '<span style="color:#B26A05;font-weight:700">⏰ Ко времени: ' + esc(o.slot) + '</span>'
    : '⏰ ' + (o.slot === 'asap' ? 'как можно скорее' : esc(o.slot));

  var addrString = o.method === 'pickup'
    ? '🛍 Самовывоз, Советская 38А'
    : '🚗 ' + esc(o.place) + ', ' + esc(o.addr);
  var createdAt = new Date(o.created);
  var createdLabel = includeDate
    ? createdAt.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Kaliningrad' }) + ' · ' + createdAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kaliningrad' })
    : createdAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  return '<div class="orderCard" data-oid="' + o.id + '" data-reminder-level="' + reminderLevel + '">' +
    '<div class="ocHead"><b>#' + o.no + '</b> ' + preBadge + '<span class="ocStatus st-' + o.status + '">' + orderLabel(o.status) + '</span>' +
      '<span class="ocTime">' + createdLabel + '</span></div>' +
    (ageText ? '<div class="ocStageAge">◷ ' + esc(ageText) + '</div>' : '') +
    (urgencyText ? '<div class="ocUrgency">' + esc(urgencyText) + '</div>' : '') +
    '<div class="ocWho">' + esc(o.name) + ' · ' + esc(o.phone) + '</div>' +
    '<div class="ocAddr">' + addrString + '<br>' + slotDisplay + ' · 💳 ' + (o.pay === 'cash' ? 'наличные' : 'карта при получении') + '</div>' +
    '<div class="ocItems">' + items + (gifts ? '<br>' + gifts : '') + '</div>' +
    '<div class="ocTotal">Итого: <b>' + fmt(o.total) + '</b>' +
      (o.discount ? ' · ' + esc(o.discount_label || 'скидка') + ' −' + fmt(o.discount) : '') +
      (o.fee ? ' · доставка ' + fmt(o.fee) : '') + '</div>' +
    (o.comment ? '<div class="ocComment">💬 ' + esc(o.comment) + '</div>' : '') +
    // Терминальные статусы не показывают кнопки смены статуса.
    '<div class="ocActs">' + ((o.status === 'cancel' || o.status === 'done') ? '' : next.map(function(s) {
      return '<button class="btn fire" data-os="' + s + '">' + orderLabel(s) + '</button>';
    }).join('') +
    '<button class="btn ghost danger" data-os="cancel">❌ Отменить</button>') + '</div>' +
    ((o.status === 'cancel' || o.status === 'done') ? '' :
      '<div class="delayBtns" aria-label="Задержка заказа #' + o.no + '">' +
        '<button type="button" data-dly="15" data-oid="' + o.id + '">⏰ +15 мин</button>' +
        '<button type="button" data-dly="30" data-oid="' + o.id + '">⏰ +30 мин</button>' +
      '</div>') +
  '</div>';
}

async function renderOrders(silent) {
  const revision = ++ordersRenderRevision;
  try {
    const r = await api('/orders');
    if (revision !== ordersRenderRevision) return;
    const list = (r.orders || []).filter(o => o.status !== 'done' && o.status !== 'cancel');
    lastRenderedOrders = list;
    // live.js passes silent=true for polling changes. New IDs still need a cue;
    // status updates keep the same ID and therefore stay quiet.
    processNewOrderSignals(list);
    processOverdueSignals(list);
    renderDispatchAttention(list);
    $('#ordersList').innerHTML = list.map(order => orderCard(order)).join('') || '<div class="hmini">Заказов за последние 3 дня нет</div>';
  } catch (e) {
    if (revision === ordersRenderRevision && !silent) toast(e.message, '⚠️');
  }
}

document.addEventListener('click', async function (e) {
  var b = e.target.closest('[data-os]'); if (!b) return;
  var card = b.closest('.orderCard'); if (!card) return;
  var id = card.dataset.oid; if (!id) return;
  e.stopPropagation();
  if (b.dataset.os === 'cancel') {
    var orderNo = card.querySelector('.ocHead > b');
    var label = orderNo ? orderNo.textContent.trim() : 'этот заказ';
    if (!window.confirm('Отменить заказ ' + label + '? Это действие нельзя выполнить случайным нажатием.')) return;
  }
  b.disabled = true; b.style.opacity = '.6';
  try {
    await api('/orders/' + id + '/status', { method: 'POST', body: { status: b.dataset.os } });
    renderOrders(true);
  } catch (e2) { toast(e2.message, '⚠️'); b.disabled = false; b.style.opacity = ''; }
}, true);

$('#ordersRefresh').onclick = () => renderOrders();


/* ── История заказов диспетчера: запрос только после явного поиска ── */
(function () {
  const dialog = document.getElementById('ordersHistoryModal');
  const openButton = document.getElementById('ordersHistoryOpen');
  const closeButton = document.getElementById('ordersHistoryClose');
  const form = document.getElementById('ordersHistoryForm');
  const numberInput = document.getElementById('ordersHistoryNo');
  const dateInput = document.getElementById('ordersHistoryDate');
  const status = document.getElementById('ordersHistoryStatus');
  const results = document.getElementById('ordersHistoryResults');
  const submitButton = document.getElementById('ordersHistorySubmit');
  const moreButton = document.getElementById('ordersHistoryMore');
  if (!dialog || !openButton || !form || !results || !status) return;

  let searchParams = null;
  let beforeNo = null;
  let requestRevision = 0;
  let loading = false;

  function resetHistory() {
    requestRevision += 1;
    loading = false;
    searchParams = null;
    beforeNo = null;
    form.reset();
    results.innerHTML = '';
    status.textContent = 'Введите номер заказа или дату оформления. Архив загрузится только после поиска.';
    moreButton.hidden = true;
    moreButton.disabled = false;
    submitButton.disabled = false;
  }

  async function loadHistory(reset) {
    if (!searchParams || loading) return;
    loading = true;
    const revision = requestRevision;
    submitButton.disabled = true;
    moreButton.disabled = true;
    if (reset) {
      results.innerHTML = '';
      beforeNo = null;
      status.textContent = 'Ищем заказы…';
    }
    const params = new URLSearchParams(searchParams);
    if (!reset && beforeNo !== null) params.set('beforeNo', String(beforeNo));
    try {
      const response = await api('/orders/history?' + params.toString());
      if (revision !== requestRevision || !dialog.open) return;
      const orders = Array.isArray(response.orders) ? response.orders : [];
      if (orders.length) {
        results.insertAdjacentHTML('beforeend', orders.map(order => orderCard(order, true)).join(''));
        beforeNo = Number(orders[orders.length - 1].no);
      }
      const hasMore = Boolean(response.hasMore && Number.isSafeInteger(beforeNo) && beforeNo > 0);
      moreButton.hidden = !hasMore;
      status.textContent = orders.length
        ? (hasMore ? 'Показано заказов: ' + results.querySelectorAll('.orderCard').length + '. Можно загрузить следующие.' : 'Найдено заказов: ' + results.querySelectorAll('.orderCard').length)
        : (reset ? 'По этому запросу завершённых заказов не найдено.' : 'Больше заказов нет.');
    } catch (error) {
      if (revision === requestRevision && dialog.open) {
        status.textContent = 'Не удалось загрузить историю: ' + (error.message || 'ошибка запроса');
        moreButton.hidden = true;
      }
    } finally {
      if (revision === requestRevision) {
        loading = false;
        submitButton.disabled = false;
        moreButton.disabled = false;
      }
    }
  }

  openButton.addEventListener('click', () => {
    resetHistory();
    dialog.showModal();
    numberInput.focus();
  });
  closeButton.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', resetHistory);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const no = numberInput.value.trim();
    const date = dateInput.value.trim();
    if (Boolean(no) === Boolean(date)) {
      status.textContent = no ? 'Заполните только одно поле: номер заказа или дата.' : 'Введите номер заказа или выберите дату.';
      return;
    }
    if (no && !/^[1-9]\d*$/.test(no)) {
      status.textContent = 'Номер заказа должен быть положительным целым числом.';
      numberInput.focus();
      return;
    }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      status.textContent = 'Выберите корректную дату.';
      dateInput.focus();
      return;
    }
    requestRevision += 1;
    searchParams = no ? { no } : { date };
    beforeNo = null;
    loadHistory(true);
  });
  moreButton.addEventListener('click', () => loadHistory(false));
})();

/* ── Активация гостей ── */
window.loadPending = async function () {
  try {
    var r = await api('/staff/pending');
    var html = r.pending.length ? r.pending.map(function (p) {
      return '<div class="hmini"><b>' + esc(p.name) + '</b> · ' + esc(p.phone) + ' · код: <b style="font-size:15px">' + p.actcode + '</b> <button class="btn fire" data-actg="' + p.id + '" style="margin-left:6px;padding:4px 10px;font-size:11px">Активировать</button></div>';
    }).join('') : '<div class="hmini">Все гости активированы ✅</div>';
    var a = document.getElementById('pendingBox'); if (a) a.innerHTML = html;
    var b = document.getElementById('pendingBoxD'); if (b) b.innerHTML = html;
  } catch (e) {}
};

renderOrders = (function (_ro) { 
  return async function (s) { 
    var r = await _ro(s); 
    window.loadPending(); 
    return r; 
  }; 
})(renderOrders);

document.addEventListener('click', async function (e) {
  var b = e.target.closest('[data-actg]'); if (!b) return;
  try { 
    await api('/staff/activate-guest', { method: 'POST', body: { id: b.dataset.actg } }); 
    toast('Гость активирован', '✅'); 
    window.loadPending(); 
  } catch (e2) { 
    toast(e2.message, '⚠️'); 
  }
});

/* ── Задержки доставки ── */
(function () {
  var top = document.querySelector('#ordersView .cash-top');
  if (top && !document.getElementById('delayAllBox')) {
    var d = document.createElement('div'); d.id = 'delayAllBox'; d.className = 'delayBtns';
    d.innerHTML = '<b>Задержать все:</b> <button type="button" data-dlyall="15">+15 мин</button> <button type="button" data-dlyall="30">+30 мин</button>';
    top.appendChild(d);
  }
  /* Блок «Списано бесплатных кофе» теперь рисует dash.js вместе с остальной статистикой (без гонки). */
})();

document.addEventListener('click', async function (e) {
  var b = e.target.closest('[data-dly],[data-dlyall]'); if (!b) return;
  e.stopPropagation(); e.preventDefault();
  var comment = prompt('Причина задержки (необязательно):', '');
  if (comment === null) return;
  var min = +(b.dataset.dly || b.dataset.dlyall);
  try {
    if (b.dataset.dly) await api('/orders/' + b.dataset.oid + '/delay', { method: 'POST', body: { min: min, comment: comment } });
    else { var r = await api('/orders/delay-all', { method: 'POST', body: { min: min, comment: comment } }); toast('Уведомлено заказов: ' + r.count, '⏰'); }
    renderOrders(true);
  } catch (err) { toast(err.message, '⚠️'); }
}, true);

/* ── Ф5.8f: ESM-шим: catalog.js setMode и views.js sv() ── */
window.renderOrders = renderOrders;