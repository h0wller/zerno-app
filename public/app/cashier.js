/* public/app/cashier.js — F2.3: кассир — поиск гостя, штампы, списание, журнал. */
var found = null;
var foundRevision = 0;
var foundRefreshing = false;
var cashierSelection = 0;
var stampBusy = false;
var newGuestBusy = false;
var displayedLoyaltyKey = null;

function cashierSession() {
  return JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
}
function cashierSelectionCurrent(revision, session) {
  return revision === cashierSelection && session === cashierSession();
}
// A pending intent is shared by cashier search and QR in this tab, including reloads.
const pendingLoyalty = new Map(), activeLoyalty = new Set();
function loyaltyStorageKey(id) {
  return 'zt_staff_loyalty:' + JSON.stringify([window.me?.id ?? null, id]);
}
function staffLoyaltyPending(id) {
  if (!id || !window.me?.id) return null;
  const key = loyaltyStorageKey(id);
  if (pendingLoyalty.has(key)) return pendingLoyalty.get(key);
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (value && ['stamp','redeem'].includes(value.kind) && typeof value.item === 'string' &&
        /^[a-f0-9-]{36}$/.test(value.operation_id)) {
      pendingLoyalty.set(key, value);
      return value;
    }
  } catch (_) {}
  return null;
}
function saveLoyaltyPending(key, value) {
  if (value) {
    // Refuse to mutate when the retry identity cannot survive a reload.
    try { sessionStorage.setItem(key, JSON.stringify(value)); }
    catch (error) { throw new Error('Не удалось сохранить ключ операции. Проверьте настройки браузера.', { cause: error }); }
  } else {
    try { sessionStorage.removeItem(key); } catch (_) {}
  }
  pendingLoyalty.set(key, value);
}
async function performStaffLoyaltyAction(kind, id, item = '', displayedKey) {
  if (!window.me?.id || !window.USER_TOKEN) throw new Error('Войдите как сотрудник');
  const storageKey = loyaltyStorageKey(id);
  if (activeLoyalty.has(storageKey)) throw new Error('Дождитесь результата операции');
  let intent = staffLoyaltyPending(id);
  if (displayedKey !== undefined && displayedKey !== (intent?.operation_id ?? null)) {
    throw new Error('Состояние операции изменилось. Проверьте карточку гостя.');
  }
  if (intent && (intent.kind !== kind || intent.item !== item)) {
    throw new Error('Сначала подтвердите предыдущую операцию с этим гостем');
  }
  if (!intent) {
    intent = { kind, item, operation_id: window.crypto.randomUUID() };
    saveLoyaltyPending(storageKey, intent);
  }
  activeLoyalty.add(storageKey);
  try {
    const result = await api('/staff/' + kind, {
      method: 'POST', body: { id, ...(kind === 'redeem' ? { item } : {}), operation_id: intent.operation_id }
    });
    if (result?.customer?.id !== id) throw new Error('Некорректный ответ сервера');
    saveLoyaltyPending(storageKey, null);
    return result;
  } catch (error) {
    if ([400,404,409].includes(error.status)) {
      saveLoyaltyPending(storageKey, null);
      throw error;
    }
    throw new Error('Результат не подтверждён. Повторите ту же операцию, не создавая новую.', { cause: error });
  } finally {
    activeLoyalty.delete(storageKey);
  }
}
window.staffLoyaltyPending = staffLoyaltyPending;
window.performStaffLoyaltyAction = performStaffLoyaltyAction;

function syncStampButton() {
  const pending = staffLoyaltyPending(found?.id);
  displayedLoyaltyKey = pending?.operation_id ?? null;
  const retryStamp = pending?.kind === 'stamp';
  const retryRedeem = pending?.kind === 'redeem';
  const stamp = $('#giveStampBtn'), gift = $('#redeemBtn');
  stamp.disabled = stampBusy || !found || retryRedeem || (!retryStamp && Number(found.stamps) >= 9);
  if (found) {
    stamp.textContent = retryStamp ? 'Повторить начисление' : found.stamps >= 9
      ? '🎁 Бесплатный кофе уже доступен'
      : found.stamps === 8 ? '☕ Пробить 9-й штамп → 10-й кофе в подарок'
      : `🫘 Пробить штамп · будет ${found.stamps + 1} из 9`;
  }
  gift.hidden = !found || (!retryRedeem && !(Number(found.free) > 0));
  gift.disabled = stampBusy || retryStamp;
  gift.textContent = retryRedeem ? 'Повторить списание' : '🎁 Списать бесплатный кофе';
}

function dotsHTML(u, last) {
  let h = '';
  for (let i = 0; i < 9; i++)
    h += `<span class="cdot ${i < u.stamps ? 'f' : ''} ${i === last ? 'last' : ''}">${i < u.stamps ? stampIcon(i) : ''}</span>`;
  h += '<span class="cdot cdot-gift" aria-label="Десятый кофе бесплатно">🎁</span>';
  return h;
}

function hrow(h) {
  return `<div class="hmini"><b>${fmtTs(h.ts)}</b> · ${esc(h.a)} <i>— ${esc(h.by)}</i></div>`;
}

function showCust(u, last = null) {
  foundRevision++;
  if (!found || found.id !== u.id) cashierSelection++;
  found = u;
  window.__foundId = u.id;
  $('#custCard').classList.add('show');
  $('#custInit').textContent = (u.name[0] || 'Г').toUpperCase();
  $('#custName').textContent = u.name;
  $('#custPhone').textContent = u.phone + ' · профиль по номеру';
  $('#custDots').innerHTML = dotsHTML(u, last);
  $('#custNote').textContent = `Штампов: ${u.stamps} из 9` + (u.free ? ` · бесплатных кофе: ${u.free}` : '');
  const fb = $('#custFree');
  if (fb) { fb.hidden = u.free < 1; const fn = $('#custFreeN'); if (fn) fn.textContent = u.free; }
  $('#custHist').innerHTML = (u.history || []).map(hrow).join('') || '<div class="hmini">История пуста</div>';
  syncStampButton();
  renderBonus();
}

function clearCustomerCard() {
  found = null;
  foundRevision++;
  cashierSelection++;
  syncStampButton();
  window.__foundId = null;
  $('#custCard').classList.remove('show');
  $('#redeemBtn').hidden = true;
  const freeBanner = $('#custFree');
  if (freeBanner) freeBanner.hidden = true;
}

$('#findBtn').onclick = async () => {
  let q = $('#findInput').value.trim();
  const clean = q.replace(/\D/g, '');
  if (clean.length >= 7) q = clean.slice(-10);
  clearCustomerCard();
  const revision = cashierSelection, session = cashierSession();
  try {
    const r = await api('/staff/customers?search=' + encodeURIComponent(q));
    if (!cashierSelectionCurrent(revision, session)) return;
    if (!r.customers || !r.customers.length) {
      return toast('Гость не найден. Создайте профиль → «＋ Новый гость»', '🔍');
    }
    if (r.customers.length > 1) {
      return toast('Найдено несколько профилей. Уточните телефон или попросите администратора проверить дубликаты.', 'ℹ️');
    }
    showCust(r.customers[0]);
  } catch (e) {
    if (cashierSelectionCurrent(revision, session)) toast(e.message, '⚠️');
  }
};

$('#findInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('#findBtn').click(); });

$('#giveStampBtn').onclick = async () => {
  if (!found || stampBusy || $('#giveStampBtn').disabled) return;
  const customer = found, revision = cashierSelection, session = cashierSession(), operationKey = displayedLoyaltyKey;
  stampBusy = true;
  foundRevision++;
  syncStampButton();
  try {
    const r = await performStaffLoyaltyAction('stamp', customer.id, '', operationKey);
    if (session !== cashierSession()) return;
    if (cashierSelectionCurrent(revision, session) && found?.id === customer.id) {
      showCust(r.customer, r.ten ? -1 : r.customer.stamps - 1);
    }
    renderLog();
    if (r.ten && !r.replayed) confetti();
    toast(customer.name + ': ' + r.msg, r.ten ? '🎉' : '🫘');
  } catch (e) {
    if (session === cashierSession()) toast(e.message, '⚠️');
  } finally {
    stampBusy = false;
    syncStampButton();
  }
};

const toggleNgModal = () => {
  const c = $('#ngCard');
  if (!c) return;
  c.hidden = !c.hidden;
  if (!c.hidden) {
    const f = $('#ngName');
    if (f) f.focus();
  }
};
$('#newGuestBtn').onclick = toggleNgModal;
const ng2 = $('#newGuestBtn2');
if (ng2) ng2.onclick = toggleNgModal;

$('#ngCancel').onclick = () => { $('#ngCard').hidden = true; $('#ngPin').value = ''; };

$('#ngSave').onclick = async () => {
  if (newGuestBusy) return;
  const name = $('#ngName').value.trim();
  const phone = $('#ngPhone').value;
  const pin = $('#ngPin').value.trim();
  if (name.length < 2) return toast('Введите имя гостя', '✍️');
  if (ph10(phone).length < 10) return toast('Введите номер полностью', '📵');
  if (!/^\d{4}$/.test(pin)) return toast('PIN гостя должен состоять ровно из 4 цифр', '🔐');
  const revision = cashierSelection, session = cashierSession();
  newGuestBusy = true;
  $('#ngSave').disabled = true;
  try {
    const r = await api('/staff/customers', {
      method: 'POST',
      body: { name, phone, pin }
    });
    if (session !== cashierSession()) return;
    $('#ngCard').hidden = true;
    $('#ngName').value = '';
    $('#ngPhone').value = '';
    $('#ngPin').value = '';
    if (cashierSelectionCurrent(revision, session)) showCust(r.customer);
    renderLog();
    if (r.created) {
      toast(`Профиль создан: ${esc(r.customer.name)}. Передайте гостю PIN для входа`, '✅');
    } else if (r.pinPreserved) {
      toast(`Профиль уже существует. Его прежний PIN сохранён`, '🔔');
    } else {
      toast(`Профиль найден и активирован. PIN установлен`, '✅');
    }
  } catch (e) {
    if (session === cashierSession()) toast(e.message, '⚠️');
  } finally {
    newGuestBusy = false;
    $('#ngSave').disabled = false;
  }
};


async function refreshFoundCustomer() {
  const current = found;
  const view = document.getElementById('cashierView');
  const picker = document.getElementById('redeemPick');
  if (!current || !current.id || foundRefreshing || stampBusy || document.hidden ||
      !view || view.hidden || (picker && picker.classList.contains('show'))) return;

  const customerId = current.id;
  const revision = foundRevision, session = cashierSession();
  foundRefreshing = true;
  try {
    const response = await api('/staff/customers/' + encodeURIComponent(customerId));
    if (session !== cashierSession() || !response.customer || !found || found.id !== customerId || foundRevision !== revision) return;

    const latest = response.customer;
    const changed =
      Number(latest.free) !== Number(found.free) ||
      Number(latest.stamps) !== Number(found.stamps) ||
      latest.name !== found.name ||
      latest.phone !== found.phone ||
      JSON.stringify(latest.history || []) !== JSON.stringify(found.history || []);
    if (changed) showCust(latest);
    else found = latest;
  } catch (_) {
    // A transient refresh failure must not erase the last valid cashier card.
  } finally {
    foundRefreshing = false;
  }
}

window.addEventListener('focus', refreshFoundCustomer);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshFoundCustomer();
});
setInterval(refreshFoundCustomer, 15000);

async function renderLog() {
  if (typeof window.loadPending === 'function') window.loadPending();   // ← вне try
  try {
    const r = await api('/staff/log?scope=coffee');
    const rows = r.log || [];
    $('#cashLog').innerHTML = rows.length
      ? rows.map(l =>
          `<div class="logrow cashlog"><span class="lt">${esc(l.t)}</span><span class="la">${esc(l.w)} — ${esc(l.a)}</span></div>`
        ).join('')
      : '<div class="hmini">Журнал пуст</div>';

    const h = $('#cashLog').previousElementSibling;
    if (h && h.tagName === 'H4') h.style.display = '';
    if (typeof window.filterCashLog === 'function') window.filterCashLog();
  } catch (e) {
    $('#cashLog').innerHTML = '';
  }
}

function cashierClean(){
  var ng2 = document.getElementById('newGuestBtn2');
  if (ng2) ng2.style.display = 'none';
}

// Наблюдатель привязан СТРОГО к #cashierView, не перегружая весь DOM приложения
(function initCashierObserver() {
  var cv = document.getElementById('cashierView');
  if (cv && typeof MutationObserver !== 'undefined') {
    new MutationObserver(function() {
      if (!cv.hidden) {
        cashierClean();
        refreshFoundCustomer();
      }
    }).observe(cv, { attributes: true, attributeFilter: ['hidden'] });
  }
})();

window.clearCustomerCard = clearCustomerCard;
let lastCashierSession = cashierSession();
if (window.ztBus) window.ztBus.on('auth:user-changed', () => {
  const session = cashierSession();
  if (session === lastCashierSession) return;
  lastCashierSession = session;
  clearCustomerCard();
  $('#ngCard').hidden = true;
  $('#ngPin').value = '';
  if (typeof window.closeRedeemPicker === 'function') window.closeRedeemPicker();
});

(function(){
  var modal = document.getElementById('redeemPick');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'redeemPick';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'redeemPickTitle');
    modal.innerHTML = '<div class="omCard" style="max-width:420px"><button type="button" class="omClose" aria-label="Закрыть">✕</button><h3 id="redeemPickTitle" style="margin:0 0 12px">🎁 Какой кофе списать?</h3><div id="rpList" style="display:grid;gap:8px"></div></div>';
    document.body.appendChild(modal);
  }

  var drinks = ['Эспрессо','Американо','Капучино','Латте','Флэт уайт','Батч брю'];
  var list = modal.querySelector('#rpList');
  if (list && !list.children.length) {
    list.innerHTML = drinks.map(function(name) {
      return '<button type="button" class="btn ghost" data-rp="' + name + '" style="width:100%">' + name + '</button>';
    }).join('');
  }

  var redeemButton = document.getElementById('redeemBtn');
  var redeemTarget = null;
  var redeemOnSuccess = null;
  var redeemReturnFocus = null;
  var redeemGeneration = 0;
  var redeemBusy = false;
  var redeemIsCurrent = null;
  var redeemDisplayedKey = null;

  function closePicker() {
    redeemGeneration++;
    modal.classList.remove('show');
    if (typeof window.syncOverlay === 'function') window.syncOverlay();
    var focusTarget = redeemReturnFocus || redeemButton;
    redeemTarget = null;
    redeemOnSuccess = null;
    redeemReturnFocus = null;
    redeemIsCurrent = null;
    redeemDisplayedKey = null;
    if (focusTarget && focusTarget.isConnected && !focusTarget.hidden && !focusTarget.disabled) {
      focusTarget.focus();
    }
  }

  async function openRedeemPicker(customer, onCustomerUpdate, returnFocus, selectionCurrent) {
    if (!customer || !customer.id || redeemBusy) return false;
    const generation = ++redeemGeneration, session = cashierSession();
    const isCurrent = () => session === cashierSession() && (typeof selectionCurrent !== 'function' || selectionCurrent());

    var latest;
    try {
      var response = await api('/staff/customers/' + encodeURIComponent(customer.id));
      latest = response.customer;
    } catch (error) {
      if (generation === redeemGeneration && isCurrent()) toast(error.message || 'Не удалось обновить карточку гостя', '⚠️');
      return false;
    }
    if (!latest || latest.id !== customer.id || generation !== redeemGeneration || !isCurrent() || redeemBusy) return false;
    // Пока выполнялся lookup, кассир мог выбрать другого гостя.
    if (returnFocus === redeemButton && (!found || found.id !== customer.id)) return false;

    redeemOnSuccess = typeof onCustomerUpdate === 'function' ? onCustomerUpdate : null;
    if (redeemOnSuccess) {
      try { redeemOnSuccess(latest); } catch (callbackError) {
        console.error('[cashier] gift picker refresh callback failed', callbackError);
      }
    }
    const pending = staffLoyaltyPending(latest.id);
    if (pending?.kind === 'stamp') { toast('Сначала подтвердите начисление', '⚠️'); redeemOnSuccess = null; return false; }
    if (!(Number(latest.free) > 0) && pending?.kind !== 'redeem') {
      toast('У гостя уже нет доступных бесплатных кофе', '⚠️');
      redeemOnSuccess = null;
      return false;
    }

    redeemTarget = latest;
    redeemDisplayedKey = pending?.operation_id ?? null;
    redeemIsCurrent = isCurrent;
    redeemReturnFocus = returnFocus || redeemButton;
    modal.classList.add('show');
    if (typeof window.syncOverlay === 'function') window.syncOverlay();
    modal.querySelectorAll('[data-rp]').forEach(button => { button.disabled = pending?.kind === 'redeem' && button.dataset.rp !== pending.item; });
    var firstDrink = modal.querySelector('[data-rp]:not(:disabled)');
    if (firstDrink) firstDrink.focus();
    return true;
  }

  if (redeemButton) {
    // Capture the click before any legacy/direct-redeem handler can consume the gift.
    redeemButton.addEventListener('click', async function(event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const customer = found, revision = cashierSelection, session = cashierSession();
      await openRedeemPicker(customer, function(updatedCustomer) {
        showCust(updatedCustomer);
      }, redeemButton, () => cashierSelectionCurrent(revision, session) && found?.id === customer?.id);
    }, true);
  }

  modal.addEventListener('click', async function(event) {
    if (event.target === modal || event.target.closest('.omClose')) {
      closePicker();
      return;
    }

    var drinkButton = event.target.closest('[data-rp]');
    if (!drinkButton || drinkButton.disabled || redeemBusy) return;

    if (!redeemIsCurrent || !redeemIsCurrent()) { closePicker(); return; }
    var customer = redeemTarget;
    if (!customer || (!(Number(customer.free) > 0) && staffLoyaltyPending(customer.id)?.kind !== 'redeem')) {
      closePicker();
      return toast('У гостя нет доступных подарков', '⚠️');
    }

    var selectedDrink = drinkButton.dataset.rp;
    var onSuccess = redeemOnSuccess;
    const generation = redeemGeneration, isCurrent = redeemIsCurrent, session = cashierSession(), operationKey = redeemDisplayedKey;
    redeemBusy = true;
    var buttons = Array.from(modal.querySelectorAll('[data-rp]'));
    buttons.forEach(function(button) { button.disabled = true; });

    try {
      var result = await performStaffLoyaltyAction('redeem', customer.id, selectedDrink, operationKey);
      if (session !== cashierSession()) return;
      if (generation === redeemGeneration) closePicker();
      if (onSuccess && isCurrent()) {
        try { onSuccess(result.customer); } catch (callbackError) {
          console.error('[cashier] gift picker success callback failed', callbackError);
        }
      }
      renderLog();
      if (typeof renderProfile === 'function') renderProfile();
      toast(customer.name + ': списано ' + selectedDrink, '🎁');
    } catch (error) {
      if (session !== cashierSession()) return;
      try {
        var fresh = await api('/staff/customers/' + encodeURIComponent(customer.id));
        if (fresh.customer && onSuccess && isCurrent()) onSuccess(fresh.customer);
        if (generation === redeemGeneration && (!fresh.customer || (!(Number(fresh.customer.free) > 0) && staffLoyaltyPending(customer.id)?.kind !== 'redeem'))) closePicker();
      } catch (_) {}
      if (session === cashierSession()) toast(error.message || 'Не удалось списать подарок', '⚠️');
    } finally {
      redeemBusy = false;
      const pending = staffLoyaltyPending(customer.id);
      if (generation === redeemGeneration) redeemDisplayedKey = pending?.operation_id ?? null;
      buttons.forEach(function(button) { button.disabled = pending?.kind === 'redeem' && button.dataset.rp !== pending.item; });
      syncStampButton();
    }
  });

  // Shared entry point for cashier search and QR scanner guest cards.
  window.openRedeemPicker = openRedeemPicker;
  window.closeRedeemPicker = closePicker;
})();
(function(){
window.renderLog = renderLog; /* Ф5.6-финал шаг 2-fix: голый вызов из catalog setMode */
})();
/* ── Ф5.8f: ESM-шимы: scanner.js/views.js/cashier-card/admin-extra ── */
window.showCust = showCust;
window.dotsHTML = dotsHTML;
window.hrow = hrow;
window.cashierClean = cashierClean;
