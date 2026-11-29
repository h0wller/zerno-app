/* public/app/orders.js — F2.5.5: диспетчер заказов на клиенте */
window.ordersPoll = null;
let lastOrderNo = 0; /* Ф5.8f-fix: module-private */
let ordersRenderRevision = 0;

function orderLabel(s) {
  return ({ 
    new: '🆕 Новый', accept: '✅ Принят', cook: '👨‍🍳 Готовится', 
    way: '🛵 В пути', done: '🏁 Выполнен', cancel: '❌ Отменён' 
  })[s] || s;
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g);
    g.connect(ctx.destination);
    o.frequency.value = 880;
    g.gain.value = 0.15;
    o.start();
    setTimeout(() => { o.stop(); ctx.close(); }, 300);
  } catch (e) {}
}

function orderCard(o, includeDate = false) {
  // Отменённые и выполненные заказы терминальны в диспетчерской ленте.
  // Предзаказы остаются видимыми после выполнения, но не предлагают повторно менять статус.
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

  return '<div class="orderCard" data-oid="' + o.id + '">' +
    '<div class="ocHead"><b>#' + o.no + '</b> ' + preBadge + '<span class="ocStatus st-' + o.status + '">' + orderLabel(o.status) + '</span>' +
      '<span class="ocTime">' + createdLabel + '</span></div>' +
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
    // Терминальные заказы отображаются только в истории, включая предзаказы.
    const list = (r.orders || []).filter(o => o.status !== 'done' && o.status !== 'cancel');
    const maxNo = list.length ? list[0].no : 0;
    if (!silent && lastOrderNo && maxNo > lastOrderNo) { toast(`Новый заказ #${maxNo}!`, '🍕'); beep(); }
    if (maxNo) lastOrderNo = maxNo;
    $('#ordersList').innerHTML = list.map(orderCard).join('') || '<div class="hmini">Заказов за последние 3 дня нет</div>';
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
        ? (hasMore ? 'Показаны первые 50 заказов. Можно загрузить следующие.' : 'Найдено заказов: ' + results.querySelectorAll('.orderCard').length)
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