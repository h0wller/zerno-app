// A date-specific order cutoff. The server owns validation and persistence.
const toggle = document.getElementById('deliveryCutoffToggle');
const dialog = document.getElementById('deliveryCutoffDialog');
const form = document.getElementById('deliveryCutoffForm');
const date = document.getElementById('deliveryCutoffDate');
const time = document.getElementById('deliveryCutoffTime');
const blockAll = document.getElementById('deliveryCutoffBlockAll');
const status = document.getElementById('deliveryCutoffStatus');
const save = document.getElementById('deliveryCutoffSave');
const reset = document.getElementById('deliveryCutoffReset');
const close = document.getElementById('deliveryCutoffClose');
const permitted = () => window.me?.role === 'admin' && !!window.USER_TOKEN
  && window.brand === 'delivery' && window.mode === 'admin';
const session = () => JSON.stringify([window.__authSessionRevision || 0,
  window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
const kaliningradToday = () => new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 10);
const clockText = minutes => String(Math.floor(minutes / 60)).padStart(2, '0')
  + ':' + String(minutes % 60).padStart(2, '0');
const timeMinutes = () => {
  if (!/^\d{2}:\d{2}$/.test(time.value)) return null;
  const [hours, minutes] = time.value.split(':').map(Number);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
};

let revision = 0, dialogSession = '', loaded = null, saving = false;
const current = (id, day, owner) => dialog.open && permitted() && session() === owner
  && dialogSession === owner && revision === id && date.value === day;

function controls() {
  const ready = permitted() && loaded?.date === date.value && !saving;
  date.disabled = saving;
  time.disabled = !ready;
  blockAll.disabled = !ready;
  save.disabled = !ready || timeMinutes() === null;
  reset.disabled = !ready || loaded?.cutoffMinutes === null;
  close.disabled = saving;
}

function validResult(value, day) {
  return value?.date === day && typeof value.blockAll === 'boolean'
    && (value.cutoffMinutes === null || (Number.isInteger(value.cutoffMinutes)
      && value.cutoffMinutes >= 0 && value.cutoffMinutes < 1440));
}

function showResult(value) {
  loaded = value;
  time.value = value.cutoffMinutes === null ? '' : clockText(value.cutoffMinutes);
  blockAll.checked = value.cutoffMinutes !== null && value.blockAll;
  status.textContent = value.cutoffMinutes === null
    ? 'На эту дату действует обычный график.'
    : 'Исключение сохранено: до ' + clockText(value.cutoffMinutes) + '.';
  controls();
}

async function loadDate() {
  const id = ++revision, day = date.value, owner = dialogSession;
  loaded = null;
  time.value = '';
  blockAll.checked = false;
  controls();
  if (!day || !date.validity.valid || !permitted() || session() !== owner) {
    status.textContent = 'Выберите дату.';
    return;
  }
  status.textContent = 'Загружаем график…';
  try {
    const result = await window.api('/admin/delivery-cutoff?date=' + encodeURIComponent(day));
    if (!current(id, day, owner)) return;
    if (!validResult(result, day)) throw new Error('Сервер не вернул график.');
    showResult(result);
  } catch (error) {
    if (current(id, day, owner)) status.textContent = error.message || 'Не удалось загрузить график. Откройте окно заново.';
  }
}

async function writeCutoff(minutes) {
  const day = date.value, owner = dialogSession;
  if (saving || !permitted() || session() !== owner || loaded?.date !== day) return;
  const id = ++revision;
  saving = true;
  controls();
  status.textContent = 'Сохраняем график…';
  try {
    const result = await window.api('/admin/delivery-cutoff', {
      method: 'PUT',
      body: { date: day, cutoffMinutes: minutes, blockAll: minutes !== null && blockAll.checked },
    });
    if (!current(id, day, owner)) return;
    if (!validResult(result, day)) throw new Error('Сервер не подтвердил график.');
    showResult(result);
    try {
      if (typeof window.refreshDeliveryInfo === 'function') await window.refreshDeliveryInfo(true);
    } catch {
      if (current(id, day, owner)) status.textContent += ' Обновите страницу для нового графика в меню.';
    }
  } catch (error) {
    if (current(id, day, owner)) {
      loaded = null;
      status.textContent = (error.message || 'Не удалось подтвердить сохранение.') + ' Откройте окно заново для проверки.';
    }
  } finally {
    saving = false;
    controls();
    window.syncDeliveryCutoffAdmin();
  }
}

window.syncDeliveryCutoffAdmin = function () {
  toggle.hidden = !permitted();
  toggle.disabled = saving;
  if (dialog.open && (!permitted() || dialogSession !== session())) dialog.close();
};

toggle.addEventListener('click', () => {
  if (!permitted() || saving || dialog.open) return;
  dialogSession = session();
  date.value = kaliningradToday();
  date.min = date.value;
  date.max = new Date(Date.parse(date.value + 'T00:00:00Z') + 366 * 86400000).toISOString().slice(0, 10);
  dialog.showModal();
  loadDate();
});
date.addEventListener('input', () => {
  if (!saving && date.value !== loaded?.date) loadDate();
});
time.addEventListener('input', controls);
form.addEventListener('submit', event => {
  event.preventDefault();
  const minutes = timeMinutes();
  if (minutes !== null) writeCutoff(minutes);
});
reset.addEventListener('click', () => writeCutoff(null));
close.addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => {
  if (saving) event.preventDefault();
});
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  revision++;
  dialogSession = '';
  loaded = null;
  time.value = '';
  blockAll.checked = false;
  status.textContent = '';
  controls();
  if (permitted()) toggle.focus();
});
window.ztBus?.on('auth:user-changed', window.syncDeliveryCutoffAdmin);
window.ztBus?.on('brand:selected', window.syncDeliveryCutoffAdmin);
