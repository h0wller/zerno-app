/* public/app/chat.js — F2.1: чат гостя (бот) + чаты гостей для стаффа */
/* State-переменные в top-level classic script → window.X.
   fix-views.js (v61) читает/пишет их напрямую — контракт сохраняем. */
var chatOpened = false, unread = 0;
var callTimer = null;
window.lastChatId = 0; window.historyLoaded = false; window.staffIn = false; /* Ф5.8c-1-fix: разделяемое состояние чата (chat-core пишет голыми, auth — через window) */
var CALL_LABEL = '🙋 Позвать сотрудника';
var scKey = null, scClosedView = false;
var staffChatOpener = null;
var scDialogRevision = 0, scLoadedKey = null, scLoadedSession = null;
var scActionPending = false, scRefreshPending = null;
var scRetryIntents = new Map(), scRetrySession = null;
var scThreadClosed = false;

(function () {
  'use strict';

  /* ── гость ↔ бот ── */
  const now = () => new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const unreadKey = () => 'zt_unread_' + activeChatKey();

  let supportSnapshot = null;
  let guestContext = null;
  let guestHistoryRequest = null;
  let guestPollRequest = null;
  function guestScope() {
    const key = activeChatKey(), revision = Number(window.__authSessionRevision) || 0;
    if (!guestContext || guestContext.key !== key || guestContext.revision !== revision) {
      const first = !guestContext;
      // A new object also fences A -> B -> A, even with the same bearer token.
      guestContext = { key, revision, displayedIds: new Set(), stateVersion: 0, localOnly: false };
      supportSnapshot = null;
      window.lastChatId = 0;
      window.historyLoaded = false;
      window.staffIn = false;
      chatOpened = false;
      $('#chatMsgs').innerHTML = "";
      if (!first) $('#chatInput').value = "";
      $('#chatFab').classList.toggle('live', false);
      const hints = $('#chatHintsBar');
      if (hints) hints.innerHTML = "";
      const badge = $('#chatBadge');
      if (badge) { badge.hidden = true; badge.textContent = ""; }
      if (typeof window.setBotName === 'function') window.setBotName('bot');
    }
    return guestContext;
  }
  function getChatSupportState() {
    return supportSnapshot?.scope === guestScope() ? supportSnapshot.state : 'bot';
  }
  function applyChatSupportState(state, fromMutation = false) {
    if (!['bot', 'waiting', 'human', 'closed'].includes(state)) return;
    const scope = guestScope();
    if (fromMutation) scope.stateVersion++;
    const changed = supportSnapshot?.scope !== scope || supportSnapshot.state !== state;
    supportSnapshot = { scope, state };
    window.staffIn = state === 'human';
    $('#chatFab').classList.toggle('live', window.staffIn);
    if (changed) {
      if (typeof window.setBotName === 'function') window.setBotName(state);
      if (typeof window.refreshChatHints === 'function') window.refreshChatHints();
    }
  }

  function addMsg(who, text) {
    const m = document.createElement('div');
    m.className = 'msg ' + who;
    const safe = esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" style="color:var(--flame)">$1</a>');
    m.innerHTML = `${safe}<time>${now()}</time>`;
    $('#chatMsgs').append(m);
    $('#chatMsgs').scrollTop = 1e6;
  }

  // This is a degraded, browser-only FAQ mode, not a server acknowledgement.
  // Never switch an authenticated or known staff conversation into this mode.
  function enableLocalGuestChat(scope) {
    if (scope !== guestScope() || !scope.key.startsWith('anon-') ||
        getChatSupportState() !== 'bot') return false;
    if (!scope.localOnly) {
      scope.localOnly = true;
      scope.stateVersion++;
      addMsg('sys','История временно не сохраняется. Ника отвечает только в этом окне; сообщения не отправляются сотруднику. Войдите в профиль, чтобы обратиться в поддержку.');
    }
    return true;
  }

  function showTyping() {
    const t = document.createElement('div');
    t.className = 'typing'; t.id = 'tp'; t.innerHTML = '<i></i><i></i><i></i>';
    $('#chatMsgs').append(t);
    $('#chatMsgs').scrollTop = 1e6;
  }
  function hideTyping() { const t = $('#tp'); t && t.remove(); }

  function renderChips() {
    const list = ['Как работает 10-й кофе?', 'Где вы?', 'Какие чаи есть?', 'Моти — какие вкусы?'];
    if (me) list.push(CALL_LABEL);
    $('#chatChips').innerHTML = list.map(t => `<button>${t}</button>`).join('');
  }

  function botReply(q) {
    q = q.toLowerCase();
   if(/привет|здравств|добр/.test(q))return'Здравствуйте! 👋 Это Ника из «…и кофе». Подскажу по меню, бонусам и чаю.';
 if(/инст|insta/.test(q))return'Мы в Инстаграм! 📸 https://www.instagram.com/and_coffee39/ — подписывайтесь.';
 if(/10|десят|штамп|бонус|лояльн|бесплат|накоп/.test(q))return'Работает так: покупаете кофе — кассир сканирует ваш QR и ставит штамп-зерно 🫘 Собрали 9 — десятый кофе бесплатно! Подарок появится в «Бонусах» и будет ждать, пока вы его не выпьете 😄';
 if(/ча[йи]|чаев|ассам|эрл|сенча|улун|ройбуш|каркаде|трав/.test(q))return'У нас семь чаёв: ассам, эрл грей, сенча, молочный улун, горные травы, ройбуш с малиной и каркаде с цукатами. 400 мл — 210 ₽. Какой под настроение?';
 if(/моти/.test(q))return'Моти — 4 вкуса: клубника-пломбир, финик-дорблю, манго-пломбир и вишня-латте. 275 ₽ за штучку счастья.';
 if(/во сколько|до скольк|время работы|часы работы|график|режим работы|когда открыт|работаете/.test(q))return'Ежедневно: май–сентябрь 8:00–21:00, октябрь–апрель 8:00–20:00. Мы в Янтарном, Советская 70г 🌊';
 if(/адрес|где вы|найти вас|на карте/.test(q))return'Мы у моря: п. Янтарный, Советская ул., 70г. Белый домик с вывеской «…и кофе» 🌊';
 if(/телеграм|связ|написать|контакт/.test(q))return'Пишите в Telegram: '+SOCIAL_URL+' — отвечаем быстро и с удовольствием.';
 if(/молоко|овсян|кокос|миндал|альтернатив|банан/.test(q))return'Альтернативное молоко (овсяное, кокосовое, миндальное, банановое) — +70 ₽. Банановое, кстати, слаще обычного!';
 if(/состав|капучино|из чего|входит/.test(q)){
  const hit=MENU.find(p=>p.name.toLowerCase().includes('капучино'));
  return hit&&hit.comp&&hit.comp.length?`Состав: ${hit.comp.join(', ')}. Полный состав любой позиции виден прямо в меню 📋`
   :'Состав каждой позиции указан в карточке меню 📋'}
 if(/меню|новинк|сезон/.test(q))return'Загляните в категорию «🌊 Сезонное»: Монблан, кофейный лимонад, «Я не на диете» и тропическая матча-тоник. Всё по 400–420 ₽ и очень фотогеничное ✨';
 if(/возврат|вернуть/.test(q))return'Возврат оформим на кассе по чеку — мгновенно. Деньги вернутся на карту за 3–5 дней.';
 if(/спасибо|благодар/.test(q))return'Всегда рады! Приходите ещё — море рядом, кофе горячий 💙';
 if(/отзыв|рейтинг|оценить|яндекс/.test(q))return'Будем рады вашему отзыву! 🌟 Ссылка: '+REVIEW_URL+' — это правда помогает маленькой кофейне у моря.';
 if(/позов|сотруд|человек|менедж|оператор|живой/.test(q))return'Приняла! Зову сотрудника — обычно отвечаем за 2–3 минуты 🙋';
 return'Приняла! Передаю человеку — обычно отвечаем за 2–3 минуты. А пока могу рассказать про: чаи, моти, бонусы, адрес и часы работы.'
  }

  function chatKey() {
    if (me) return me.id;
    let k = localStorage.getItem('zt_chatkey');
    if (!/^anon-[a-f0-9]{64}$/.test(k || '')) {
      const bytes = new Uint8Array(32);
      window.crypto.getRandomValues(bytes);
      const randomKey = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      k = 'anon-' + randomKey;
      localStorage.setItem('zt_chatkey', k);
    }
    return k;
  }

  // Use the chat-core wrapper so every history/poll/storage key is scoped to the active brand.
  function activeChatKey() {
    return typeof window.chatKey === 'function' && window.chatKey !== chatKey
      ? window.chatKey()
      : chatKey();
  }

function sendChat(text) {
  if (!text || !text.trim()) return;
  if (typeof window.sendChat === 'function' && window.sendChat !== sendChat) {
    return window.sendChat(text);
  }
  addMsg('me', text);
  $('#chatInput').value = '';
  const key = activeChatKey();
  if (staffIn) {
    fetch(API_BASE + '/api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, text, human: 0 }) }).catch(() => {});
    return;
  }
  const reply = botReply(text);
  const isFallback = reply.startsWith('Приняла!');
  const isExplicitHuman = /позов|позови|сотруд|человек|менедж|оператор|диспетчер|живой/i.test(text);
  const human = isExplicitHuman && me ? 1 : 0;
  let out;
  if (isFallback && !isExplicitHuman) {
    const isDel = (typeof brand !== 'undefined' && brand === 'delivery') || document.documentElement.getAttribute('data-brand') === 'delivery';
    out = isDel
      ? 'Я могу подсказать по зонам и стоимости доставки, времени ожидания, акциям и промокодам 🍕 Выберите подсказку ниже или нажмите «💬 Позвать сотрудника», если нужен диспетчер.'
      : 'Я могу подсказать по меню кофейни, штампам за 10-й кофе, чаям и режиму работы ☕ Выберите подсказку ниже или нажмите «💬 Позвать сотрудника», если нужен сотрудник.';
  } else if (isExplicitHuman && !me) {
    out = 'Передала бы вопрос сотруднику, но они отвечают только гостям с профилем 🙂 Создайте его за 10 секунд — тапните на аватарку сверху. А я подскажу по меню, бонусам и чаю!';
  } else {
    out = reply;
  }
  fetch(API_BASE + '/api/chat/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, text, human }) }).catch(() => {});
  showTyping();
  setTimeout(() => {
    hideTyping();
    addMsg('bot', out);
    fetch(API_BASE + '/api/chat/botlog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, text: out }) }).catch(() => {});
    if (!$('#chatPanel').classList.contains('open')) {
      unread++;
      const b = $('#chatBadge');
      b.hidden = false;
      b.textContent = unread;
    }
  }, 450);
}
window.addMsg = addMsg;
window.loadHistory = loadHistory;

function showBadge() {
    const u = +localStorage.getItem(unreadKey()) || 0;
    const b = $('#chatBadge'); b.hidden = !u; b.textContent = u || '';
  }
  async function readGuestPage(scope, after) {
    const response = await fetch(API_BASE + '/api/chat/thread?key=' + encodeURIComponent(scope.key) + '&after=' + after);
    if (!response.ok) throw new Error('Chat history request failed');
    const result = await response.json();
    if (!Array.isArray(result.msgs)) throw new Error('Invalid chat history');
    return result;
  }

  function recordChatMessage(id, who, text) {
    const scope = guestScope();
    if (Number.isSafeInteger(id) && id > 0) {
      if (scope.displayedIds.has(id)) return false;
      scope.displayedIds.add(id);
    }
    addMsg(who, text);
    return true;
  }

  function renderGuestMessage(m) {
    if (m.who === 'system') {
      window.staffIn = m.text.includes('подключился');
      $('#chatFab').classList.toggle('live', window.staffIn);
    }
    const role = m.who === 'guest' ? 'me' : m.who === 'system' ? 'sys' : m.who === 'guest_bot' ? 'bot' : m.who;
    return recordChatMessage(m.id, role, m.text);
  }

  function markGuestRead(scope) {
    localStorage.setItem('zt_read_' + scope.key, String(lastChatId));
    localStorage.setItem('zt_unread_' + scope.key, '0');
    showBadge();
  }

  async function initChatPointer() {
    return loadHistory();
  }

  function loadHistory() {
    const scope = guestScope();
    if (scope.localOnly) return Promise.resolve(false);
    if (guestHistoryRequest?.scope === scope) return guestHistoryRequest.promise;
    if (historyLoaded) return Promise.resolve(true);
    const request = { scope, promise: null };
    guestHistoryRequest = request;
    request.promise = (async () => {
      try {
        const version = scope.stateVersion;
        const messages = [];
        let state, cursor = 0;
        // The server retains at most 500 messages and serves 100 per page.
        for (let page = 0; page < 5; page++) {
          const result = await readGuestPage(scope, cursor);
          if (scope !== guestScope() || scope.localOnly) return false;
          state = result.state;
          messages.push(...result.msgs);
          const next = result.msgs.reduce((max, m) => Math.max(max, Number(m.id) || 0), cursor);
          if (result.msgs.length < 100 || next === cursor) break;
          cursor = next;
        }
        if (scope !== guestScope() || scope.localOnly) return false;
        $('#chatMsgs').innerHTML = "";
        scope.displayedIds.clear();
        window.lastChatId = 0;
        window.staffIn = false;
        for (const m of messages) {
          window.lastChatId = Math.max(lastChatId, m.id);
          renderGuestMessage(m);
        }
        if (scope.stateVersion === version) {
          applyChatSupportState(state || (staffIn ? 'human' : 'bot'));
        }
        window.historyLoaded = true;
        const rk = 'zt_read_' + scope.key;
        if ($('#chatPanel').classList.contains('open') || localStorage.getItem(rk) === null) {
          markGuestRead(scope);
        } else {
          const readId = +localStorage.getItem(rk) || 0;
          localStorage.setItem('zt_unread_' + scope.key,
            messages.filter(m => m.who === 'staff' && m.id > readId).length);
          showBadge();
        }
        return true;
      } catch (e) {
        if (scope === guestScope()) window.historyLoaded = false;
        return false;
      } finally {
        if (guestHistoryRequest === request) guestHistoryRequest = null;
      }
    })();
    return request.promise;
  }
  /* ── стафф: чаты гостей ── */
function openStaffChat(forceCtx) {
  const staffChatModal = $('#staffChatModal');
  if (!staffChatModal.classList.contains('show')) {
    const activeElement = document.activeElement;
    staffChatOpener = activeElement && activeElement !== document.body &&
      typeof activeElement.focus === 'function' ? activeElement : null;
  }
  window.__staffChatFilter = (typeof forceCtx === 'string' && (forceCtx === 'delivery' || forceCtx === 'coffee'))
    ? forceCtx
    : (typeof mode !== 'undefined' && mode === 'orders' ? 'delivery' : (typeof mode !== 'undefined' && mode === 'cashier' ? 'coffee' : null));
  if (me && 'Notification' in window) {
    if (Notification.permission !== 'granted')
      toast('Включите уведомления в профиле — иначе не узнаете о вопросах гостей', '🔔');
    else
      navigator.serviceWorker.ready
        .then(r => r.pushManager.getSubscription())
        .then(s => {
          if (!s) toast('Включите уведомления в профиле (🔔), чтобы получать вопросы гостей', '🔔');
        });
  }
  staffChatModal.classList.add('show');
  syncOverlay();
  const closeButton = staffChatModal.querySelector('#scClose');
  if (closeButton) closeButton.focus({ preventScroll: true });
  resetScDialog();
  $('#scList').innerHTML = "";
  if (typeof window.loadScList === 'function') window.loadScList();
}

function openStaffChatThread(key) {
  if (!key) return;
  openStaffChat(key.endsWith(':d') ? 'delivery' : 'coffee');
  scKey = key;
  openScDialog();
}
  function closeStaffChat() {
    const modal = $("#staffChatModal");
    const wasOpen = modal.classList.contains("show");
    modal.classList.remove("show");
    resetScDialog();
    syncOverlay();

    const opener = staffChatOpener;
    staffChatOpener = null;
    if (wasOpen && opener && opener.isConnected && !opener.disabled &&
        opener.getClientRects().length && typeof opener.focus === 'function') {
      opener.focus({ preventScroll: true });
    }
    if (typeof window.updateStaffBadge === 'function') window.updateStaffBadge();
  }

  async function loadScList() {
    try {
      const closed = scClosedView;
      const session = currentScSession();
      const list = typeof window.loadStaffChatPages === "function"
        ? await window.loadStaffChatPages(closed)
        : (await api("/chat/list" + (closed ? "?closed=1" : ""))).threads;
      if (!list || session !== currentScSession() || closed !== scClosedView || !$("#staffChatModal").classList.contains("show")) return;
      $("#scShowClosed").textContent = scClosedView
        ? "← Активные чаты"
        : "Показать закрытые";
      $("#scList").innerHTML =
        list
          .map(
            (
              t,
            ) => `<div class="hmini" style="cursor:pointer" data-sck="${esc(t.key)}">
  <b>${esc(t.name)}</b>${t.human && !scClosedView ? '<span class="tag hit" style="position:static;margin-left:6px">нужен ответ</span>' : ""}
  <span style="float:right">${t.unread ? "новое: " + t.unread : ""}</span></div>`,
          )
          .join("") ||
        `<div class="hmini">${scClosedView ? "Закрытых чатов нет" : "Пока тихо"}</div>`;
    } catch (e) {}
  }
  function setScActionsEnabled(enabled) {
    $("#scInput").disabled = !enabled || scThreadClosed;
    $("#scSend").disabled = !enabled || scThreadClosed;
    $("#scCloseThread").disabled = !enabled;
  }

  function resetScDialog() {
    scDialogRevision++;
    scKey = null;
    scLoadedKey = null;
    scLoadedSession = null;
    scActionPending = false;
    scRefreshPending = null;
    scThreadClosed = false;
    $("#scDialogWrap").hidden = true;
    $("#scDialog").innerHTML = "";
    $("#scInput").value = "";
    setScActionsEnabled(false);
  }

  function currentScSession() {
    return Number(window.__authSessionRevision) || 0;
  }

  function isCurrentScDialog(key, revision, session) {
    return key === scKey && revision === scDialogRevision &&
      session === currentScSession() && $("#staffChatModal").classList.contains("show");
  }

  function canActOnScDialog() {
    return !!scKey && !scActionPending && scLoadedKey === scKey &&
      scLoadedSession === currentScSession() && $("#staffChatModal").classList.contains("show");
  }

  function renderScMessages(messages, forceBottom) {
    const host = $("#scDialog");
    const nearBottom = host.scrollHeight - host.clientHeight - host.scrollTop <= 48;
    const previousTop = host.scrollTop;
    const html = messages.map(m => {
      const local = m.who === "guest_bot" || m.who === "bot";
      const role = m.who === "staff" ? "staff" : m.who === "system" ? "sys" : "me";
      const text = local ? "Клиентская подсказка (не проверено): " + m.text : m.text;
      return `<div class="msg ${role}" style="max-width:92%">${esc(text)}</div>`;
    }).join("");
    if (host.innerHTML !== html) {
      host.innerHTML = html;
      host.scrollTop = forceBottom || nearBottom ? 1e6 : previousTop;
    }
  }

  function applyScState(result) {
    scThreadClosed = result.state ? result.state === 'closed' : scClosedView;
    $("#scCloseThread").textContent = scThreadClosed ? "↺ Открыть чат" : "✓ Закрыть чат";
  }

  async function refreshScDialog() {
    if (!canActOnScDialog() || scThreadClosed || scRefreshPending) return;
    const key = scKey, revision = scDialogRevision, session = currentScSession();
    const pending = { key, revision, session };
    scRefreshPending = pending;
    try {
      const r = await api("/chat/dialog?key=" + encodeURIComponent(key) + "&observe=1");
      if (!isCurrentScDialog(key, revision, session) || scActionPending) return;
      if (r.state === 'bot' || r.state === 'waiting') {
        // The old human conversation ended. Do not reconnect from a poll.
        scLoadedKey = null;
        setScActionsEnabled(false);
        toast("Обращение изменилось. Выберите его заново.", "ℹ️");
        return;
      }
      renderScMessages(r.msgs, false);
      applyScState(r);
      setScActionsEnabled(true);
    } catch (e) {
      // A transient poll failure must not discard the current transcript or draft.
    } finally {
      if (scRefreshPending === pending) scRefreshPending = null;
    }
  }

  async function openScDialog() {
    if (!scKey) return;
    const key = scKey, revision = ++scDialogRevision, session = currentScSession();
    if (scLoadedKey !== key || scLoadedSession !== session) $("#scInput").value = "";
    scLoadedKey = null;
    scLoadedSession = null;
    scActionPending = false;
    scRefreshPending = null;
    scThreadClosed = scClosedView;
    setScActionsEnabled(false);
    $("#scDialogWrap").hidden = false;
    $("#scDialog").innerHTML = '<div class="hmini">Загрузка обращения…</div>';
    $("#scCloseThread").textContent = scClosedView
      ? "↺ Открыть чат"
      : "✓ Закрыть чат";
    try {
      const r = await api("/chat/dialog?key=" + encodeURIComponent(key));
      if (!isCurrentScDialog(key, revision, session)) return;
      renderScMessages(r.msgs, true);
      applyScState(r);
      scLoadedKey = key;
      scLoadedSession = session;
      setScActionsEnabled(true);
    } catch (e) {
      if (!isCurrentScDialog(key, revision, session)) return;
      $("#scDialog").innerHTML = '<div class="hmini">Не удалось загрузить обращение. Выберите его ещё раз.</div>';
    }
    updateStaffBadge();
  }

  async function scSend() {
    const input = $("#scInput");
    const draft = input.value;
    const t = draft.trim();
    if (!t || scThreadClosed || !canActOnScDialog()) return;
    const key = scKey, revision = scDialogRevision, session = currentScSession();
    if (scRetrySession !== session) {
      scRetryIntents.clear();
      scRetrySession = session;
    }
    const fingerprint = JSON.stringify([key, t]);
    let intent = scRetryIntents.get(fingerprint);
    if (!intent) {
      if (scRetryIntents.size >= 100) {
        toast('Слишком много неподтверждённых отправок. Проверьте историю чатов.', '⚠️');
        return;
      }
      intent = { startedAt: Date.now(), id: Array.from(window.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('') };
      scRetryIntents.set(fingerprint, intent);
    }
    if (Date.now() - intent.startedAt >= 24 * 60 * 60_000) {
      if (intent.checkedRevision !== revision) {
        scActionPending = true;
        setScActionsEnabled(false);
        try {
          const history = await api('/chat/dialog?key=' + encodeURIComponent(key) + '&observe=1');
          if (!isCurrentScDialog(key, revision, session) || input.value !== draft) return;
          if (!Array.isArray(history.msgs)) throw new Error('Invalid chat history');
          renderScMessages(history.msgs, true);
          applyScState(history);
          if (history.state === 'bot' || history.state === 'waiting' || scThreadClosed) {
            scLoadedKey = null;
            toast('Обращение изменилось. Выберите его заново.', '⚠️');
            return;
          }
          intent.checkedRevision = revision;
          toast('История обновлена. Проверьте сообщения и нажмите отправку ещё раз для новой операции.', 'ℹ️');
        } catch {
          if (isCurrentScDialog(key, revision, session)) toast('Не удалось обновить историю. Новая отправка пока недоступна.', '⚠️');
        } finally {
          if (isCurrentScDialog(key, revision, session)) {
            scActionPending = false;
            setScActionsEnabled(scLoadedKey === key);
          }
        }
        return;
      }
      if (!window.confirm('Срок безопасного повтора истёк. Вы проверили историю? Отправить это как новое сообщение? Если прежняя отправка состоялась, появится ещё одно сообщение.')) return;
      if (!isCurrentScDialog(key, revision, session) || input.value !== draft) return;
      intent = { startedAt: Date.now(), id: Array.from(window.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('') };
      scRetryIntents.set(fingerprint, intent);
    }
    scActionPending = true;
    setScActionsEnabled(false);
    try {
      const result = await api("/chat/reply", {
        method: "POST",
        body: { key, text: t, client_message_id: intent.id },
      });
      if (result?.ok !== true) throw new Error('Ответ не подтверждён');
      if (scRetryIntents.get(fingerprint) === intent) scRetryIntents.delete(fingerprint);
      if (!isCurrentScDialog(key, revision, session)) return;
      if (input.value === draft) input.value = "";
      openScDialog();
    } catch (e) {
      if (isCurrentScDialog(key, revision, session)) toast(e.message + ' · повторите без изменения текста или проверьте историю', "⚠️");
    } finally {
      if (isCurrentScDialog(key, revision, session)) {
        scActionPending = false;
        setScActionsEnabled(true);
      }
    }
  }

async function updateStaffBadge() {
  if (!me || window.__ztAuthDead || (me.role !== "admin" && me.role !== "cashier" && me.role !== "dispatch")) return;
    try {
      const session = currentScSession();
      const list = typeof window.loadStaffChatPages === "function" ? await window.loadStaffChatPages(false) : (await api("/chat/list")).threads;
      if (!list || session !== currentScSession()) return;
      const un = list.reduce((a, t) => a + (+t.unread || 0), 0);
      $("#chatsToggle").textContent = un
        ? `💬 Чаты гостей · ${un}`
        : "💬 Чаты гостей";
      $("#chatsToggle2").textContent = un ? `💬 Чаты гостей · ${un}` : "💬 Чаты гостей";
    } catch (e) {}
  }

  /* ── инициализация (то, что сейчас выполняется при парсинге inline) ── */
  renderChips();
  $('#chatChips').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.armed === '1') {
      clearTimeout(callTimer); b.dataset.armed = ''; b.textContent = CALL_LABEL;
      return sendChat('🙋 Позовите, пожалуйста, сотрудника');
    }
    if (b.textContent === CALL_LABEL) {
      b.dataset.armed = '1'; b.textContent = '❗ Точно позвать? Нажмите ещё раз';
      callTimer = setTimeout(() => { b.dataset.armed = ''; b.textContent = CALL_LABEL; }, 4000);
      return;
    }
    sendChat(b.textContent);
  });
  $('#chatSend').onclick = () => sendChat($('#chatInput').value);
  $('#chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat($('#chatInput').value); });
  setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    const scope = guestScope();
    if (scope.localOnly) return;
    if (!historyLoaded) { await loadHistory(); return; }
    if (guestPollRequest?.scope === scope) return;
    const request = { scope };
    guestPollRequest = request;
    try {
      const version = scope.stateVersion;
      const r = await readGuestPage(scope, lastChatId);
      if (scope !== guestScope() || scope.localOnly) return;
      let newlyUnread = 0;
      for (const m of r.msgs) {
        if (m.id <= lastChatId) continue;
        lastChatId = Math.max(lastChatId, m.id);
        const rendered = renderGuestMessage(m);
        if (rendered && m.who === 'staff') newlyUnread++;
      }
      if (scope.stateVersion === version && r.state) applyChatSupportState(r.state);
      if ($('#chatPanel').classList.contains('open')) markGuestRead(scope);
      else if (newlyUnread) {
        const k = 'zt_unread_' + scope.key;
        localStorage.setItem(k, (+localStorage.getItem(k) || 0) + newlyUnread);
        showBadge();
      }
    } catch (e) {} finally {
      if (guestPollRequest === request) guestPollRequest = null;
    }
  }, 7000);
  $('#chatFab').onclick = async () => {
    const p = $('#chatPanel'); p.classList.toggle('open');
    $('#chatFab').classList.toggle('open', p.classList.contains('open'));
    if (typeof window.sv === 'function') window.sv(); /* <── ДОБАВЛЕНО */
    if (p.classList.contains('open')) {
      const scope = guestScope();
      const loaded = await loadHistory();
      if (scope !== guestScope() || !p.classList.contains('open')) return;
      if (loaded) markGuestRead(scope);
      if (!chatOpened && loaded) {
        chatOpened = true;
        if (!$('#chatMsgs').children.length) {
          const greet = scope.key.endsWith(':d')
            ? window.chatState?.GREET_D || 'Привет! Я Ника, поддержка доставки «Пятница».'
            : window.chatState?.GREET_C || 'Привет! Я Ника, поддержка «…и кофе».';
          if (!window.chatState?.getSupportPending()) addMsg('bot', greet);
        }
      }
    }
  };
  $('#chatClose').onclick = () => {
    $('#chatPanel').classList.remove('open');
    $('#chatFab').classList.remove('open');
    if (typeof window.sv === 'function') window.sv(); /* <── ДОБАВЛЕНО */
  };

/* ── стафф: подписки ── */
  window.scClosedView = false;
  $('#chatsToggle').onclick = () => openStaffChat('coffee');
  $('#chatsToggle2').onclick = () => openStaffChat(null);
  if ($('#chatsToggleD')) $('#chatsToggleD').onclick = () => openStaffChat('delivery');
  $('#scClose').onclick = closeStaffChat;
  $('#scShowClosed').onclick = () => {
    resetScDialog();
    scClosedView = !scClosedView;
    window.scClosedView = scClosedView;
    $('#scList').innerHTML = "";
    if (typeof window.loadScList === 'function') window.loadScList();
  };
  $('#scCloseThread').onclick = async () => {
    if (!canActOnScDialog()) return;
    const key = scKey, revision = scDialogRevision, session = currentScSession();
    const reopening = scThreadClosed;
    scActionPending = true;
    setScActionsEnabled(false);
    try {
      await api(reopening ? '/chat/open' : '/chat/close', { method: 'POST', body: { key } });
      if (!isCurrentScDialog(key, revision, session)) return;
      toast(reopening ? 'Чат снова активен' : 'Чат закрыт', reopening ? '↺' : '✅');
      resetScDialog();
      if (typeof window.loadScList === 'function') window.loadScList();
      if (typeof window.updateStaffBadge === 'function') window.updateStaffBadge();
    } catch (e) {
      if (isCurrentScDialog(key, revision, session)) toast(e.message, '⚠️');
    } finally {
      if (isCurrentScDialog(key, revision, session)) {
        scActionPending = false;
        setScActionsEnabled(true);
      }
    }
  };
  $('#scList').addEventListener('click', e => { const el = e.target.closest('[data-sck]'); if (!el) return; scKey = el.dataset.sck; openScDialog(); });
  $('#scBack').onclick = () => {
    resetScDialog();
    if (typeof window.loadScList === 'function') window.loadScList();
    if (typeof window.updateStaffBadge === 'function') window.updateStaffBadge();
  };
  // Same-user profile refreshes emit the same event; invalidate only on identity change.
  let observedScSession = currentScSession();
  if (window.ztBus) window.ztBus.on('brand:selected', () => {
    guestScope();
    if ($('#chatPanel').classList.contains('open') && typeof window.reloadChatThread === 'function') window.reloadChatThread();
  });
  if (window.ztBus) window.ztBus.on('auth:user-changed', () => {
    const nextSession = currentScSession();
    if (nextSession === observedScSession) return;
    observedScSession = nextSession;
    scRetryIntents.clear();
    scRetrySession = nextSession;
    guestScope();
    $('#scList').innerHTML = "";
    if ($('#staffChatModal').classList.contains('show')) closeStaffChat();
    else resetScDialog();
  });
  $('#scSend').onclick = scSend;
  $('#scInput').addEventListener('keydown', e => { if (e.key === 'Enter') scSend(); });
  setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    if ($("#staffChatModal").classList.contains("show")) {
      await refreshScDialog();
      if ($("#staffChatModal").classList.contains("show") && typeof window.loadScList === 'function') window.loadScList();
    }
    if (typeof window.updateStaffBadge === 'function') window.updateStaffBadge();
  }, 10000);

  /* ── shim в window — контракт F1.3 ── */
  Object.assign(window, {
    addMsg, showTyping, hideTyping, renderChips, botReply, chatKey, sendChat,
    showBadge, initChatPointer, loadHistory, getChatScope: guestScope, enableLocalGuestChat, recordChatMessage, getChatSupportState, applyChatSupportState,
    openStaffChat, openStaffChatThread, closeStaffChat, loadScList, openScDialog, scSend, updateStaffBadge,
  });
    /* ── открыть конкретное обращение из кнопки в Telegram: ?chat=<key> ── */
  (function openChatFromTg() {
const key = new URLSearchParams(window.__initialSearch || location.search).get('staffChat');
    if (!key) return;
    let tries = 0;
    const t = setInterval(() => {
      if (++tries > 40) return clearInterval(t);
      if (!me || !['cashier', 'admin', 'dispatch'].includes(me.role)) return;
      clearInterval(t);
      openStaffChatThread(key);
    }, 250);
  })();
})();