/* public/app/orders.js — dispatcher queue, order age and attention cues */

import { getOrderReminderState, shouldRepeatOrderSiren } from './core/order-reminder-policy.js';
import { loadActiveOrderQueue } from './core/order-queue.js';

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
const DEFAULT_DISPATCH_PREFS = Object.freeze({ sound: true, visual: true, volume: 0.65, intensity: 2 });
let dispatchPrefs = loadDispatchPrefs();
let audioContext = null;
let pendingDispatchTone = null;
let dispatchBaselineReady = false;
let lastRenderedOrders = null;
let queueStale = false;
const pendingOrderActions = new Map();
const dispatchKnownOrderIds = new Set(readStoredIds(DISPATCH_KNOWN_KEY));
const dispatchSirenLastAt = new Map();
const dispatchFreshOrderIds = new Set();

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
  const attentionBar = document.getElementById('dispatchAttentionBar');
  if (attentionBar) attentionBar.hidden = !isDispatchScreenActive();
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

function isDispatcherRole() {
  return String(window.me?.role || '') === 'dispatch';
}

function isDispatchScreenActive() {
  return window.mode === 'orders' && isDispatcherRole();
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
  if (!dispatchPrefs.sound || !isDispatchScreenActive() || !audioContext || audioContext.state !== 'running' || document.hidden) return false;
  try {
    const now = audioContext.currentTime;
    const isNewOrder = kind === 'new';
    const isSiren = kind === 'siren';
    const notes = isSiren
      ? [
          { hz: 640, at: 0 }, { hz: 980, at: 0.34 },
          { hz: 640, at: 0.68 }, { hz: 980, at: 1.02 },
          { hz: 640, at: 1.36 }, { hz: 980, at: 1.70 },
        ]
      : isNewOrder
        ? [{ hz: 880, at: 0 }, { hz: 660, at: 0.18 }, { hz: 1046, at: 0.36 }]
        : [{ hz: 520, at: 0 }];
    for (const note of notes) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const duration = isSiren ? 0.30 : isNewOrder ? 0.22 : 0.26;
      const volume = dispatchPrefs.volume * (isSiren ? 0.78 : isNewOrder ? 0.42 : 0.18);
      oscillator.type = 'sine';
      oscillator.frequency.value = note.hz;
      gain.gain.setValueAtTime(0.0001, now + note.at);
      gain.gain.linearRampToValueAtTime(volume, now + note.at + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + duration);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(now + note.at);
      oscillator.stop(now + note.at + duration + 0.02);
    }
    return true;
  } catch {
    return false;
  }
}

function scheduleDispatchTone(kind) {
  if (!isDispatchScreenActive()) return false;
  if (playDispatchTone(kind)) return true;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!dispatchPrefs.sound || document.hidden || !AudioCtor) return false;
  // Keep one pending cue until the browser permits audio after a user gesture.
  if (!pendingDispatchTone || kind === 'siren' || (kind === 'new' && pendingDispatchTone !== 'siren')) pendingDispatchTone = kind;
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
  // Cashier/admin may open the shared queue, but must never consume the dispatcher's arrival baseline.
  if (!isDispatcherRole()) return;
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
    if (isDispatcherRole()) {
      fresh.forEach(order => dispatchFreshOrderIds.add(String(order.id)));
      toast(fresh.length === 1 ? 'Новый заказ #' + fresh[0].no : 'Новых заказов: ' + fresh.length, '🍕');
      scheduleDispatchTone('new');
    }
    writeStoredIds(DISPATCH_KNOWN_KEY, [...dispatchKnownOrderIds]);
  } else if (currentIds.length) {
    writeStoredIds(DISPATCH_KNOWN_KEY, [...dispatchKnownOrderIds]);
  }
}

function processOverdueSignals(list, now = Date.now()) {
  if (queueStale || !dispatchPrefs.sound || !isDispatchScreenActive()) return;
  const overdue = [];
  for (const order of list || []) {
    const state = getOrderReminderState(order, now, dispatchPrefs.intensity);
    if (!state || !['overdue', 'critical'].includes(state.level)) continue;
    const key = String(order.id) + ':' + order.status + ':' + state.startsAt;
    if (shouldRepeatOrderSiren(dispatchSirenLastAt.get(key), now)) overdue.push(key);
  }

  // One siren covers the current overdue queue; each overdue stage is then
  // silenced for one minute, but keeps escalating until its status advances.
  if (overdue.length && scheduleDispatchTone('siren')) {
    overdue.forEach(key => dispatchSirenLastAt.set(key, now));
  }

  const activeKeys = new Set((list || []).map(order => {
    const state = getOrderReminderState(order, now, dispatchPrefs.intensity);
    return state ? String(order.id) + ':' + order.status + ':' + state.startsAt : null;
  }).filter(Boolean));
  dispatchSirenLastAt.forEach((_value, key) => {
    if (!activeKeys.has(key)) dispatchSirenLastAt.delete(key);
  });
}

function renderDispatchAttention(list) {
  const host = document.getElementById('dispatchAttentionBar');
  const countNode = document.getElementById('dispatchAttentionCount');
  const detailNode = document.getElementById('dispatchAttentionDetail');
  if (!host || !countNode || !detailNode) return;
  if (!isDispatchScreenActive()) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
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
      '<div class="hmini">Активных заказов нет</div>';
  }
  syncQueueActions();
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


function orderStatusProgress(o) {
  const stages = o.method === 'pickup'
    ? ['new', 'accept', 'cook', 'done']
    : ['new', 'accept', 'cook', 'way', 'done'];
  const labels = {
    new: 'Новый',
    accept: 'Принят',
    cook: 'Готовится',
    way: 'В пути',
    done: o.method === 'pickup' ? 'Выдан' : 'Выполнен',
  };
  const current = stages.indexOf(o.status);
  return '<ol class="ocProgress" aria-label="Этапы заказа">' + stages.map((stage, index) => {
    const state = index < current ? ' is-complete' : index === current ? ' is-current' : '';
    const currentAttr = index === current ? ' aria-current="step"' : '';
    return '<li class="ocProgressStep' + state + '"' + currentAttr + '><span class="ocProgressDot"></span><span class="ocProgressLabel">' + labels[stage] + '</span></li>';
  }).join('') + '</ol>';
}

function orderCard(o, includeDate = false) {
  const reminder = includeDate || !isDispatcherRole() ? null : getOrderReminderState(o, Date.now(), dispatchPrefs.intensity);
  const reminderLevel = dispatchPrefs.visual && reminder ? reminder.level : 'normal';
  const ageText = reminder?.level === 'scheduled'
    ? 'Напоминания с начала слота · через ' + formatElapsed(reminder.remainingMs)
    : reminder
      ? 'На этапе: ' + formatElapsed(reminder.elapsedMs) + ' из ' + formatElapsed(reminder.thresholdMs) +
        (reminder.remainingMs > 0
          ? ' · осталось ' + formatElapsed(reminder.remainingMs)
          : ' · просрочка ' + formatElapsed(reminder.elapsedMs - reminder.thresholdMs))
      : '';
  const urgencyText = !dispatchPrefs.visual ? ''
    : reminder?.level === 'scheduled' ? 'Ожидает времени предзаказа'
    : reminder?.level === 'soon' ? 'Скоро проверить'
    : reminder?.level === 'overdue' ? 'Пора выполнить следующий шаг заказа'
    : reminder?.level === 'critical' ? 'Срок этапа превышен — измените статус сейчас' : '';
  // Диспетчер может выполнить только следующий этап; отмена остаётся отдельным действием.
  const next = o.status === 'cancel' || o.status === 'done' ? []
    : o.status === 'new' ? ['accept']
    : o.status === 'accept' ? ['cook']
    : o.status === 'cook' ? (o.method === 'pickup' ? ['done'] : ['way'])
    : o.status === 'way' ? ['done']
    : [];
  const actionLabels = {
    accept: '✅ Принять заказ',
    cook: '👨‍🍳 Начать приготовление',
    way: '🛵 Передать курьеру · в путь',
    done: o.method === 'pickup' ? '✅ Заказ выдан гостю' : '🏁 Подтвердить доставку',
  };
  const isTerminal = o.status === 'cancel' || o.status === 'done';
  const isFresh = !includeDate && dispatchPrefs.visual && isDispatcherRole() && o.status === 'new' && dispatchFreshOrderIds.has(String(o.id));
  const nextActionAttention = !dispatchPrefs.visual || !isDispatcherRole() ? ''
    : reminder?.level === 'critical' ? ' is-critical'
    : reminder?.level === 'overdue' ? ' is-overdue'
    : reminder?.level === 'soon' ? ' is-soon'
    : isFresh ? ' is-new' : ' is-next';
  const nextActionHint = reminder?.level === 'critical' || reminder?.level === 'overdue'
    ? 'ПРОСРОЧЕНО · НАЖАТЬ СЕЙЧАС'
    : reminder?.level === 'soon' ? 'СРОК СКОРО ИСТЕКАЕТ' : 'Следующий обязательный шаг';

  // Рендер позиций заказа с вложенными модификаторами для кухни и диспетчера.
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

  var preBadge = o.is_preorder
    ? '<span class="ocStatus" style="background:#FFF3D6;color:#8A6D3B;border:1px solid #F2D9A5">⏰ Предзаказ</span> '
    : '';
  var slotDisplay = o.is_preorder
    ? '<span style="color:#B26A05;font-weight:700">⏰ Ко времени: ' + esc(o.slot) + '</span>'
    : '⏰ ' + (o.slot === 'asap' ? 'как можно скорее' : esc(o.slot));
  var addrString = o.method === 'pickup'
    ? '🛍 Самовывоз, Советская 38А'
    : '🚗 ' + esc(o.place) + ', ' + esc(o.addr) + (o.address_truncated ? ' (адрес сокращён — уточните у клиента)' : '');
  var createdAt = new Date(o.created);
  var createdLabel = includeDate
    ? createdAt.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Kaliningrad' }) + ' · ' + createdAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kaliningrad' })
    : createdAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kaliningrad' });
  const progress = isTerminal || includeDate ? '' : orderStatusProgress(o);

  return '<div class="orderCard' + (isFresh ? ' is-new-arrival' : '') + '" data-oid="' + o.id + '" data-new-arrival="' + (isFresh ? 'true' : 'false') + '" data-reminder-level="' + reminderLevel + '">' +
    '<div class="ocHead"><b>#' + o.no + '</b> ' + preBadge +
      (isFresh ? '<span class="ocNewFlag">НОВЫЙ ЗАКАЗ</span> ' : '') +
      '<span class="ocStatus st-' + o.status + '">' + orderLabel(o.status) + '</span>' +
      '<span class="ocTime">' + createdLabel + '</span></div>' +
    progress +
    (ageText ? '<div class="ocStageAge">◷ ' + esc(ageText) + '</div>' : '') +
    (urgencyText ? '<div class="ocUrgency">' + esc(urgencyText) + '</div>' : '') +
    '<div class="ocWho">' + esc(o.name) + ' · ' + esc(o.phone) + '</div>' +
    '<div class="ocAddr">' + addrString + '<br>' + slotDisplay + ' · 💳 ' + (o.pay === 'cash' ? 'наличные' : 'карта при получении') + '</div>' +
    (o.eta ? '<div class="ocAddr">Задержка: ' + esc(o.eta) + '</div>' : '') +
    '<div class="ocItems">' + items + (gifts ? '<br>' + gifts : '') + '</div>' +
    '<div class="ocTotal">Итого: <b>' + fmt(o.total) + '</b>' +
      (o.discount ? ' · ' + esc(o.discount_label || 'скидка') + ' −' + fmt(o.discount) : '') +
      (o.fee ? ' · доставка ' + fmt(o.fee) : '') + '</div>' +
    (o.comment ? '<div class="ocComment">💬 ' + esc(o.comment) + '</div>' : '') +
    '<div class="ocActs">' + (isTerminal || includeDate ? '' : '<div class="ocActionState" hidden></div>') + (isTerminal ? '' : next.map(function(stage) {
      return '<div class="ocNextStep"><span class="ocNextHint">' + nextActionHint + '</span><button type="button" class="btn fire ocNextAction' + nextActionAttention + '" data-os="' + stage + '" aria-label="' + (nextActionAttention ? 'Срочно: ' : '') + actionLabels[stage] + '">' + actionLabels[stage] + '</button></div>';
    }).join('') +
    '<button type="button" class="btn ghost danger" data-os="cancel">❌ Отменить заказ</button>') + '</div>' +
    (isTerminal ? '' :
      '<div class="delayBtns" aria-label="Задержка заказа #' + o.no + '">' +
        '<button type="button" data-dly="15" data-oid="' + o.id + '">⏰ +15 мин</button>' +
        '<button type="button" data-dly="30" data-oid="' + o.id + '">⏰ +30 мин</button>' +
      '</div>') +
  '</div>';
}
let queueRequest = null;
let lastQueueSignature = null;
function queueSession() {
  return JSON.stringify([Number(window.__authSessionRevision) || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
}

function currentPendingActions() {
  const session = queueSession();
  return [...pendingOrderActions.values()].filter(action => action.session === session);
}
function orderActionBlocked(id) {
  const actions = currentPendingActions();
  return queueStale || actions.some(action => action.id === null || id === null || action.id === id);
}
function syncQueueActions() {
  const notice = document.getElementById('ordersQueueStatus');
  if (notice) {
    notice.hidden = !queueStale;
    notice.textContent = queueStale ? 'Очередь не обновлена. Проверьте соединение и нажмите «Обновить». Действия временно недоступны.' : '';
  }
  document.querySelectorAll('#ordersList .orderCard').forEach(card => {
    const blocked = orderActionBlocked(card.dataset.oid);
    const state = queueStale ? 'stale' : blocked ? 'pending' : '';
    card.dataset.actionState = state;
    card.setAttribute('aria-busy', state === 'pending' ? 'true' : 'false');
    const label = card.querySelector('.ocActionState');
    if (label) {
      label.hidden = !state;
      label.textContent = state === 'stale' ? 'Нет актуальных данных · обновите очередь' :
        state === 'pending' ? 'Проверяем результат операции…' : '';
    }
  });
  document.querySelectorAll('#ordersList [data-os], #ordersList [data-dly], #delayAllBox [data-dlyall]').forEach(button => {
    const id = button.closest('.orderCard')?.dataset.oid ?? null;
    button.disabled = orderActionBlocked(id);
  });
}
function beginOrderAction(id) {
  if (!window.USER_TOKEN || !['admin','dispatch','cashier'].includes(window.me?.role) || orderActionBlocked(id)) return null;
  if (id !== null && !lastRenderedOrders?.some(order => String(order.id) === id)) return null;
  const action = { id, session: queueSession() };
  pendingOrderActions.set(action, action);
  syncQueueActions();
  return action;
}
async function reconcileOrderAction(action) {
  try {
    if (action.session !== queueSession()) return;
    queueStale = true;
    syncQueueActions();
    // A pre-mutation GET may still be in the shared GET dedup cache.
    // The forced read must start after the write response, not reuse it.
    await renderOrders(true, true);
  } finally {
    pendingOrderActions.delete(action);
    if (action.session === queueSession()) syncQueueActions();
  }
}

async function renderOrders(silent, force = false) {
  const session = queueSession();
  if (silent && !force && queueRequest?.session === session) return queueRequest.promise;
  const freshRead = force || queueStale;
  const revision = ++ordersRenderRevision;
  const isCurrent = () => revision === ordersRenderRevision && session === queueSession();
  const request = { session, promise: null };
  queueRequest = request;
  request.promise = (async () => {
    try {
      const orders = await loadActiveOrderQueue(path => api(path, freshRead ? { headers: {} } : undefined), isCurrent);
      if (!orders || !isCurrent()) return false;
      const list = orders.filter(o => o.status !== 'done' && o.status !== 'cancel');
      const signature = session + '|' + JSON.stringify(list);
      const wasStale = queueStale;
      queueStale = false;
      if (silent && !force && !wasStale && signature === lastQueueSignature) { syncQueueActions(); return false; }
      lastQueueSignature = signature;
      list.forEach(order => { if (order.status !== 'new') dispatchFreshOrderIds.delete(String(order.id)); });
      lastRenderedOrders = list;
      processNewOrderSignals(list);
      processOverdueSignals(list);
      renderDispatchAttention(list);
      $('#ordersList').innerHTML = list.map(order => orderCard(order)).join('') || '<div class="hmini">Активных заказов нет</div>';
      syncQueueActions();
      return true;
    } catch (e) {
      if (isCurrent()) {
        queueStale = true;
        syncQueueActions();
        if (!silent) toast(e.message, '⚠️');
      }
      return false;
    } finally {
      if (queueRequest === request) queueRequest = null;
    }
  })();
  return request.promise;
}

let lastQueueSession = queueSession();
if (window.ztBus) window.ztBus.on('auth:user-changed', () => {
  const session = queueSession();
  if (lastQueueSession === session) return;
  lastQueueSession = session;
  ordersRenderRevision++;
  queueRequest = null;
  lastQueueSignature = null;
  lastRenderedOrders = null;
  const host = document.getElementById('ordersList');
  if (host) host.innerHTML = '';
  queueStale = false;
  syncQueueActions();
});

document.addEventListener('click', async function (e) {
  var b = e.target.closest('[data-os]'); if (!b) return;
  var card = b.closest('.orderCard'); if (!card) return;
  var id = card.dataset.oid; if (!id || b.disabled || orderActionBlocked(id)) return;
  if (!card.closest('#ordersList')) return;
  e.stopPropagation();
  if (b.dataset.os === 'cancel') {
    var orderNo = card.querySelector('.ocHead > b');
    var label = orderNo ? orderNo.textContent.trim() : 'этот заказ';
    if (!window.confirm('Отменить заказ ' + label + '? Это действие нельзя выполнить случайным нажатием.')) return;
  }
  const action = beginOrderAction(id);
  if (!action) return;
  try {
    await api('/orders/' + encodeURIComponent(id) + '/status', { method: 'POST', body: { status: b.dataset.os } });
  } catch (error) {
    if (action.session === queueSession()) toast(error.message + ' · сверяем актуальный статус', '⚠️');
  } finally {
    await reconcileOrderAction(action);
  }
}, true);

$('#ordersRefresh').onclick = () => renderOrders();

// The stage clock runs independently from network polling so a stable order
// still escalates at its deadline without waiting for another server change.
setInterval(() => {
  if (!isDispatchScreenActive() || !Array.isArray(lastRenderedOrders)) return;
  processOverdueSignals(lastRenderedOrders);
  rerenderDispatchVisuals();
}, 5_000);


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
var pendingListRevision = 0;
var pendingDeletes = new Set();
let pendingSession = queueSession();
window.ztBus?.on('auth:user-changed', () => {
  const changed = queueSession();
  if (pendingSession === changed) return;
  pendingSession = changed;
  ++pendingListRevision;
  for (const id of ['pendingBox','pendingBoxD']) document.getElementById(id)?.replaceChildren();
});
window.loadPending = async function () {
  const revision = ++pendingListRevision;
  const session = queueSession();
  try {
    var r = await api('/staff/pending');
    if (revision !== pendingListRevision || session !== queueSession()) return;
    const canDelete = window.me?.role === 'admin';
    var html = r.pending.length ? r.pending.map(function (p) {
      const disabled = pendingDeletes.has(p.id) ? ' disabled' : '';
      return '<div class="hmini pending-guest-row" data-pending-id="' + esc(p.id) + '"><div class="pending-guest-info"><b>' + esc(p.name) + '</b> · ' + esc(p.phone) + '<br>Код для гостя (8 цифр): <b>' + esc(p.actcode) + '</b></div><div class="pending-guest-actions"><button type="button" class="btn fire" data-actg="' + esc(p.id) + '"' + disabled + '>Активировать</button>' +
        (canDelete ? '<button type="button" class="btn ghost danger" data-delete-pending="' + esc(p.id) + '" data-phone="' + esc(p.phone) + '" aria-label="Удалить неактивированную регистрацию: ' + esc(p.phone) + '"' + disabled + '>Удалить</button>' : '') + '</div></div>';
    }).join('') : '<div class="hmini">Все гости активированы ✅</div>';
    var a = document.getElementById('pendingBox'); if (a) a.innerHTML = html;
    var b = document.getElementById('pendingBoxD'); if (b) b.innerHTML = html;
  } catch (e) {
    if (revision === pendingListRevision && session === queueSession()) {
      for (const id of ['pendingBox','pendingBoxD']) {
        const box = document.getElementById(id);
        if (box && !box.children.length) box.innerHTML = '<div class="hmini" role="status">Не удалось загрузить список гостей.</div>';
      }
    }
  }
};

document.addEventListener('click', async function (e) {
  const button = e.target.closest('[data-delete-pending]');
  if (!button || window.me?.role !== 'admin') return;
  const {deletePending:id,phone} = button.dataset;
  if (!id || !phone || pendingDeletes.has(id)) return;
  const session = queueSession();
  if (!window.confirm('Удалить ошибочную неактивированную регистрацию?\nНомер: ' + phone + '\nПосле удаления номер можно зарегистрировать заново.')) return;
  if (session !== queueSession()) return;
  pendingDeletes.add(id);
  ++pendingListRevision;
  const relatedRows = () => [...document.querySelectorAll('[data-pending-id]')].filter(row => row.dataset.pendingId === id);
  relatedRows().forEach(row => row.querySelectorAll('button').forEach(control => { control.disabled = true; }));
  try {
    await api('/admin/pending-guests/delete',{method:'POST',body:{id,phone}});
    if (session !== queueSession()) return;
    relatedRows().forEach(row => row.remove());
    toast('Ошибочная регистрация удалена. Номер свободен.', '✅');
  } catch (error) {
    if (session === queueSession()) toast(error.message, '⚠️');
  } finally {
    pendingDeletes.delete(id);
    if (session === queueSession()) {
      relatedRows().forEach(row => row.querySelectorAll('button').forEach(control => { control.disabled = false; }));
      await window.loadPending();
    }
  }
});

renderOrders = (function (_ro) { 
  return async function (s, force) {
    var r = await _ro(s, force);
    if (r) window.loadPending();
    return r;
  };
})(renderOrders);

document.addEventListener('click', async function (e) {
  var b = e.target.closest('[data-actg]'); if (!b || pendingDeletes.has(b.dataset.actg)) return;
  const pin = window.prompt('Попросите гостя выбрать новый PIN из четырёх цифр. Прежние PIN и сессии будут сброшены.');
  if (pin === null) return;
  if (!/^\d{4}$/.test(pin.trim())) { toast('PIN — ровно 4 цифры', '⚠️'); return; }
  try {
    await api('/staff/activate-guest', { method: 'POST', body: { id: b.dataset.actg, pin:pin.trim() } });
    toast('Гость активирован. Войдите с новым PIN.', '✅');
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
  const id = b.dataset.dly ? b.dataset.oid : null;
  if (b.disabled || (b.dataset.dly && !id) || orderActionBlocked(id)) return;
  e.stopPropagation(); e.preventDefault();
  var comment = prompt('Причина задержки (необязательно):', '');
  if (comment === null) return;
  var min = +(b.dataset.dly || b.dataset.dlyall);
  const action = beginOrderAction(id);
  if (!action) return;
  try {
    if (id !== null) await api('/orders/' + encodeURIComponent(id) + '/delay', { method: 'POST', body: { min: min, comment: comment } });
    else {
      const r = await api('/orders/delay-all', { method: 'POST', body: { min: min, comment: comment } });
      if (action.session === queueSession()) toast('Задержка обновлена у заказов: ' + r.count, '⏰');
    }
  } catch (err) {
    if (action.session === queueSession()) toast(err.message + ' · проверьте время заказа перед повторной задержкой', '⚠️');
  } finally {
    await reconcileOrderAction(action);
  }
}, true);

/* ── Ф5.8f: ESM-шим: catalog.js setMode и views.js sv() ── */
window.renderOrders = renderOrders;