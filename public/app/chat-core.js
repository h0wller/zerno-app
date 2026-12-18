/* public/app/chat-core.js — Ф3.11: ядро чата (chatKey, kbAnswer, mySend, hints).
Зависит от chat-state.js, cart.js, delivery.js, views.js. */
(function () {
  "use strict";

  var CS = window.chatState;

  function activeCtxNow() {
    // Если тема выбрана явно через диплинк ?support=choose — используем её
    var chosen = CS.getChosenSupportCtx && CS.getChosenSupportCtx();
    if (chosen === "delivery" || chosen === "coffee") return chosen;
    // Во всех остальных случаях контекст чата строго следует за текущим брендом витрины!
    if (typeof brand !== "undefined" && (brand === "delivery" || brand === "coffee")) {
      if (CS.getChatCtx() !== brand) CS.setChatCtx(brand);
      return brand;
    }
    var domBrand = document.documentElement.getAttribute("data-brand");
    if (domBrand === "delivery" || domBrand === "coffee") return domBrand;
    var c = CS.getChatCtx();
    return c === "delivery" ? "delivery" : "coffee";
  }

  /* ── chatKey: обёртка над базовой chatKey() из index.html ── */
  window.chatKey = (function (_ck) {
    return function () {
      return _ck() + (activeCtxNow() === "delivery" ? ":d" : ":c");
    };
  })(window.chatKey);

  /* ── fetch-патчи: чат credentials + push feedback ── */
  (function () {
    var origFetch = window.fetch;

    function anonymousChatAccessToken() {
      var token = localStorage.getItem("zt_chat_access");
      if (!/^[a-f0-9]{64}$/.test(token || "")) {
        var bytes = new Uint8Array(32);
        window.crypto.getRandomValues(bytes);
        token = Array.from(bytes, function (byte) {
          return byte.toString(16).padStart(2, "0");
        }).join("");
        localStorage.setItem("zt_chat_access", token);
      }
      return token;
    }

    window.fetch = function (urlArg, optsArg) {
      var nextOpts = optsArg || {};
      var parsedUrl = null;
      try {
        parsedUrl = new URL(String(urlArg), window.location.origin);
      } catch (_) {}

      var chatPath = parsedUrl && parsedUrl.pathname;
      if (chatPath === "/api/chat/send" || chatPath === "/api/chat/botlog" || chatPath === "/api/chat/thread") {
        var payload = null;
        if (typeof nextOpts.body === "string") {
          try {
            payload = JSON.parse(nextOpts.body);
            if (parsedUrl.pathname.endsWith("/send")) {
              payload.ctx = activeCtxNow();
              nextOpts = { ...nextOpts, body: JSON.stringify(payload) };
            }
          } catch (_) {
            payload = null;
          }
        }

        var key = parsedUrl.searchParams.get("key") || (payload && payload.key) || "";
        var headers = new Headers(nextOpts.headers || {});
        if (/^anon-[a-f0-9]{64}:[cd]$/.test(key)) {
          headers.set("X-Chat-Access-Token", anonymousChatAccessToken());
          headers.delete("Authorization");
        } else if (/^u[a-f0-9]{10}:[cd]$/.test(key)) {
          var bearer = window.USER_TOKEN || localStorage.getItem("zt_user");
          headers.delete("X-Chat-Access-Token");
          if (bearer) headers.set("Authorization", "Bearer " + bearer);
        }
        nextOpts = { ...nextOpts, headers: headers };
      }

      var pr = origFetch.call(this, urlArg, nextOpts);
      try {
        if (
          nextOpts &&
          nextOpts.method === "POST" &&
          String(urlArg).indexOf("/api/push/send") > -1
        ) {
          pr.then(function (r) {
            return r.clone().json();
          })
            .then(function (j) {
              setTimeout(function () {
                toast(
                  "Доставлено: " +
                    j.delivered +
                    " · Ошибок: " +
                    j.failed +
                    (j.errors && j.errors.length
                      ? " (" + j.errors.join(", ") + ")"
                      : ""),
                  "📬"
                );
              }, 300);
            })
            .catch(function () {});
        }
      } catch (e) {}
      return pr;
    };
  })();

  /* ── toast-патч: дедупликация пуш-уведомлений ── */
  (function () {
    var _t = window.toast;
    var last = 0;
    window.toast = function (msg, icon) {
      if (typeof msg === "string" && /Доставлено:/.test(msg)) {
        var n = Date.now();
        if (n - last < 1500) return;
        last = n;
      }
      return _t(msg, icon);
    };
  })();

  /* ── setBotName ── */
  window.setBotName = function (knownState) {
    var ctx = activeCtxNow();
    var pending = CS.getSupportPending();
    var state = ['bot', 'waiting', 'human', 'closed'].includes(knownState)
      ? knownState
      : (window.getChatSupportState ? window.getChatSupportState() : 'bot');
    var topic = ctx === 'delivery' ? 'доставка' : 'кофейня';
    var name = pending ? 'Ника · поддержка'
      : state === 'human' ? 'Сотрудник · ' + topic
      : state === 'waiting' ? 'Поддержка · ' + topic
      : 'Ника · ' + (ctx === 'delivery' ? '🍕 доставка' : '☕ кофейня');
    var status = pending ? 'Выберите тему обращения'
      : state === 'human' ? 'Сотрудник подключён'
      : state === 'waiting' ? 'Ожидаем сотрудника'
      : state === 'closed' ? 'Снова на связи'
      : 'Автоматический помощник';
    var title = document.querySelector('#chatPanel .chName');
    var detail = document.getElementById('chatSupportStatus');
    if (title && title.textContent !== name) title.textContent = name;
    if (detail && detail.textContent !== status) detail.textContent = status;
    var b = document.getElementById('ctxSwitch');
    if (b) b.textContent = (ctx === 'delivery' ? '🍕' : '') + ' ▾';
  };

  /* ── dinfoP: кэширование /api/delivery/info ── */
  function dinfoP() {
    if (window.__dinfo) return Promise.resolve(window.__dinfo);
    window.__dinfoP =
      window.__dinfoP ||
      fetch(API_BASE + "/api/delivery/info")
        .then(function (r) {
          return r.json();
        })
        .then(function (x) {
          window.__dinfo = x;
          return x;
        });
    return window.__dinfoP;
  }

  /* ── kbAnswer: база знаний ── */
  async function kbAnswer(q, ctx) {
    q = (q || "").toLowerCase();
    if (ctx === "delivery") {
      var d = null;
      try {
        d = await dinfoP();
      } catch (e) {}
      if (/зон|стоимость достав|сколько стоит достав/.test(q) && d)
        return (
          "Доставка: " +
          d.zones
            .map(function (z) {
              return z.places.join(", ") + " — " + z.fee + " ₽";
            })
            .join("; ") +
          ". Самовывоз — бесплатно и −10%."
        );
      if (/самовывоз/.test(q))
        return "Самовывоз: пгт Янтарный, ул. Советская, 38А — и скидка −10% на весь заказ.";
      if (/сколько ждать|время достав|когда привез|часы|до скольки/.test(q))
        return "Май–сентябрь: ежедневно 11:00–22:00. Октябрь–апрель: пн–чт 11:00–21:00, пт–вс 11:00–22:00. Доставка в среднем ~45 минут; при оформлении можно выбрать слот «ко времени».";
      if (/акци|подарок|пив|маргарит|бесплатн/.test(q) && d) {
        var s = [];
        if (d.weekPromo) s.push(d.weekPromo.text);
        if (d.pizzaMonth)
          s.push("При заказе двух пицц по 35 см — «" + d.pizzaMonth.name + "» 30 см в подарок");
        return s.length
          ? "Сейчас у нас: " + s.join("; ")
          : "Акции обновляются по пятницам — следите за баннером 🍕";
      }
      if (/оплат|карт|наличн/.test(q))
        return "Оплата при получении: наличными или картой. Предоплаты нет.";
      if (/где.*заказ|статус.*заказ|мой заказ/.test(q))
        return "Статус заказа виден в профиле → «Мои заказы». Если срочное — напишите «позвать сотрудника».";
      if (/промокод/.test(q))
        return "Промокод доставки вводится в корзине в поле «Промокод» — скидка применится сразу.";
      return null;
    }
    if (/где вы|адрес|до скольки|часы работы|во сколько/.test(q))
      return "Мы у моря: п. Янтарный, Советская ул., 70г. Ежедневно май–сен 8:00–21:00, окт–апр 8:00–20:00 🌊";
    if (/штамп|бонус|карта гостя|10-й|десят/.test(q))
      return "Каждый 10-й кофе — бесплатно: за первые 9 покупок кассир начисляет штампы по QR. После 9-го штампа бесплатный кофе появится в профиле — покажите QR кассиру 🎁";
    if (/промокод/.test(q))
      return "Промокод вводится в «Бонусах» → «Есть промокод?» — штампы или подарок начислятся сразу.";
    return null;
  }

  if (typeof botReply === "function") {
    var _br = botReply;
    botReply = async function (q) {
      var a = await kbAnswer(q, CS.getChatCtx() || "coffee");
      return a || _br(q);
    };
  }

  /* Кнопка «Позвать сотрудника» скрыта по умолчанию и появляется ТОЛЬКО:
     1) когда гость сам попросил в чате (сотрудник, позовите, оператор...)
     2) когда гость написал непонятный боту текст (fallback)
     После подтверждённого нажатия кнопка пропадает до следующего такого вызова. */
  var callAllowed = false;
  var pendingChatSends = new Set();
  var guestRetryIntents = new Map();
  var guestRetryRevision = null;
  if (window.ztBus) window.ztBus.on('auth:user-changed', function () {
    var next = Number(window.__authSessionRevision) || 0;
    if (next !== guestRetryRevision) {
      guestRetryIntents.clear();
      guestRetryRevision = next;
    }
  });

  /* An anonymous capability can send messages but cannot request staff escalation. */
  function canCallStaff() {
    return !!(window.USER_TOKEN && window.me &&
      (Number(window.me.verified) === 1 || ['cashier','dispatch','admin'].includes(window.me.role)));
  }

  function staffCallRequirement() {
    return window.USER_TOKEN && window.me
      ? "Чтобы подключить сотрудника, подтвердите профиль через Telegram или сотрудника."
      : "Чтобы подключить сотрудника, войдите в профиль.";
  }

  /* ── showHints ── */
  function showHints() {
    if (CS.getSupportPending()) return;
    var msgs = document.getElementById("chatMsgs");
    if (!msgs) return;
    var old = msgs.querySelector(".hintsWrap");
    if (old) old.remove();
    var bar = document.getElementById("chatHintsBar");
    if (!bar) {
      var inp = document.getElementById("chatInput");
      var foot = inp && (inp.closest(".chatFoot") || inp.parentElement);
      if (!foot) return;
      bar = document.createElement("div");
      bar.id = "chatHintsBar";
      foot.parentNode.insertBefore(bar, foot);
    }
    bar.innerHTML = "";
    var state = window.getChatSupportState && window.getChatSupportState();
    if (state === 'waiting' || state === 'human') return;
    var list = (CS.getChatCtx() === "delivery" ? CS.DHINTS : CS.CHINTS).slice();
    if (callAllowed && canCallStaff() && !(typeof staffIn !== "undefined" && staffIn)) {
      list.unshift(CS.CALL_HINT);
    }
    list.forEach(function (h) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "chatHint";
      b.textContent = h;
      b.dataset.hint = h;
      bar.appendChild(b);
    });
    msgs.scrollTop = 1e6;
  }

  window.refreshChatHints = showHints;

  /* ── addMsg: обёртка ── */
  window.addMsg = (function (_am) {
    return function (who, text) {
      if (CS.getSupportPending() && who === "bot") return;
      var activeCtx =
        CS.getChatCtx() ||
        (typeof brand !== "undefined" && brand === "delivery" ? "delivery" : "coffee");
      if (who === "bot" && typeof text === "string") {
        if (activeCtx === "delivery" && /поддержка.*кофе/i.test(text))
          text = CS.GREET_D;
        if (activeCtx === "coffee" && /поддержка.*доставк|Пятница/i.test(text))
          text = CS.GREET_C;
      }
      var r = _am(who, text);
      if (who === "system" && !CS.getSupportPending()) setTimeout(showHints, 60);
      return r;
    };
  })(window.addMsg);

  async function sendToChatApi(key, textVal, humanFlag, ctxVal, operationId) {
    var response = await fetch(API_BASE + "/api/chat/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: key,
        text: textVal,
        human: humanFlag ? 1 : 0,
        ctx: ctxVal,
        client_message_id: operationId,
      }),
    });
    var result = await response.json();
    if (!response.ok || (result?.localOnly===true && result.persisted===false)) {
      var error = new Error(result?.error || "Chat send rejected");
      error.code = result?.code;
      throw error;
    }
    if (!result || result.ok !== true) throw new Error("Chat send not acknowledged");
    return result;
  }

  function capacityRefusal(code) {
    return ['CHAT_RATE_LIMIT','CHAT_RATE_LIMIT_STORAGE_FULL','CHAT_ANONYMOUS_CAPACITY_FULL','CHAT_CLIENT_CAPACITY'].includes(code);
  }

  // A server-backed answer is displayed only after storage acknowledgement.
  // Anonymous FAQ mode is explicitly labelled as local, never acknowledged.
  async function publishBotReply(key, text, isCurrent, operationId) {
    if (!isCurrent() || ['waiting', 'human'].includes(window.getChatSupportState && window.getChatSupportState())) return;
    const scope = window.getChatScope && window.getChatScope();
    if (scope?.localOnly) { window.addMsg('bot',text); return; }
    try {
      const response = await fetch(API_BASE + "/api/chat/botlog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, text, client_message_id: operationId })
      });
      const result = await response.json();
      if (!isCurrent()) return;
      if (response.status === 409) {
        if (result.state && window.applyChatSupportState) window.applyChatSupportState(result.state, true);
        if (result.code === 'CHAT_MESSAGE_CONFLICT' && typeof window.reloadChatThread === 'function') window.reloadChatThread();
        return;
      }
      if ((!response.ok || (result.localOnly===true && result.persisted===false)) &&
          capacityRefusal(result.code) && window.enableLocalGuestChat?.(scope)) {
        window.addMsg('bot',text);
        return;
      }
      if (!response.ok || result.ok !== true) throw new Error("Bot answer not acknowledged");
      if (['waiting', 'human'].includes(window.getChatSupportState && window.getChatSupportState())) return;
      if (window.recordChatMessage) window.recordChatMessage(result.messageId, "bot", text);
      else window.addMsg("bot", text);
    } catch (e) {
      if (isCurrent()) window.toast("Не удалось подтвердить сохранение ответа Ники. Проверьте историю чата.", "⚠️");
    }
  }

  /* ── mySend ── */
  async function mySend(q, confirmedHumanCall) {
    q = String(q || "").trim();
    if (!q) return;
    var inp = document.getElementById("chatInput");
    var draft = inp && inp.value;
    var curCtx = activeCtxNow();
    CS.setChatCtx(curCtx);
    var key = window.chatKey();
    var revision = Number(window.__authSessionRevision) || 0;
    var scope = window.getChatScope && window.getChatScope();
    var attempt = scope || JSON.stringify([key, revision]);
    var isCurrent = function () {
      return (Number(window.__authSessionRevision) || 0) === revision && window.chatKey() === key &&
        (!scope || scope === window.getChatScope());
    };

    if (pendingChatSends.has(attempt)) return;
    if (confirmedHumanCall && !canCallStaff()) {
      callAllowed = false;
      window.addMsg("bot", staffCallRequirement() + " Пока можно продолжить переписку с ботом.");
      showHints();
      return;
    }

    pendingChatSends.add(attempt);
    try {
      var result;
      try {
        if (scope?.localOnly && !confirmedHumanCall) result = {state:'bot',localOnly:true};
        else {
          if (!window.historyLoaded && typeof window.loadHistory === "function") await window.loadHistory();
          if (!isCurrent()) return;
          var fingerprint = JSON.stringify([key, revision, q, Boolean(confirmedHumanCall), curCtx]);
          if (guestRetryRevision !== revision) {
            guestRetryIntents.clear();
            guestRetryRevision = revision;
          }
          var intent = guestRetryIntents.get(fingerprint);
          if (!intent) {
            if (guestRetryIntents.size >= 100) {
              window.toast('Слишком много неподтверждённых отправок. Проверьте историю чата.', '⚠️');
              return;
            }
            intent = { startedAt: Date.now(), id: Array.from(window.crypto.getRandomValues(new Uint8Array(16)), function (b) { return b.toString(16).padStart(2, '0'); }).join('') };
            guestRetryIntents.set(fingerprint, intent);
          }
          if (Date.now() - intent.startedAt >= 24 * 60 * 60_000) {
            if (intent.checkedScope !== attempt) {
              // Force a new history read, not the cached historyLoaded result.
              window.historyLoaded = false;
              var refreshed = typeof window.loadHistory === 'function' && await window.loadHistory();
              if (!isCurrent() || (inp && inp.value !== draft)) return;
              if (!refreshed) {
                window.toast('Не удалось обновить историю. Новая отправка пока недоступна.', '⚠️');
                return;
              }
              intent.checkedScope = attempt;
              window.toast('История обновлена. Проверьте сообщения и нажмите отправку ещё раз для новой операции.', 'ℹ️');
              showHints();
              return;
            }
            if (!window.confirm('Срок безопасного повтора истёк. Вы проверили историю? Отправить это как новое сообщение? Если прежняя отправка состоялась, появится ещё одно сообщение.')) return;
            if (!isCurrent() || (inp && inp.value !== draft)) return;
            intent = { startedAt: Date.now(), id: Array.from(window.crypto.getRandomValues(new Uint8Array(16)), function (b) { return b.toString(16).padStart(2, '0'); }).join('') };
            guestRetryIntents.set(fingerprint, intent);
          }
          result = await sendToChatApi(key, q, confirmedHumanCall, curCtx, intent.id);
          if (guestRetryIntents.get(fingerprint) === intent) guestRetryIntents.delete(fingerprint);
        }
      } catch (e) {
        if (!isCurrent()) return;
        if (!confirmedHumanCall && capacityRefusal(e?.code) && window.enableLocalGuestChat?.(scope)) {
          result = {state:'bot',localOnly:true};
        } else {
          // A lost response is ambiguous: do not automatically retry or promise delivery.
          var refused = capacityRefusal(e?.code) || ['CHAT_VERIFICATION_REQUIRED','CHAT_QUEUE_FULL'].includes(e?.code);
          window.toast(refused ? e.message : "Не удалось подтвердить отправку. Проверьте историю чата перед повтором.", "⚠️");
          if (confirmedHumanCall) callAllowed = canCallStaff();
          showHints();
          return;
        }
      }
      if (!isCurrent()) return;

      if (inp && inp.value === draft && String(draft || "").trim() === q) inp.value = "";
      var msgs = document.getElementById("chatMsgs");
      var hw = msgs && msgs.querySelector(".hintsWrap");
      if (hw) hw.remove();
      if (!result.localOnly && window.recordChatMessage) window.recordChatMessage(result.messageId, "me", q);
      else window.addMsg("me", q);
      var state = result.state || (confirmedHumanCall ? 'waiting' : null);
      if (state && window.applyChatSupportState) window.applyChatSupportState(state, true);
      if (result.replayed && (confirmedHumanCall || state !== 'bot')) {
        // A replay acknowledges the original write, not a new staff request.
        if (typeof window.reloadChatThread === 'function') window.reloadChatThread();
        showHints();
        return;
      }
      // A lost guest acknowledgement may have prevented the local answer from
      // being generated. Botlog uses the same ID in a separate actor namespace.

      if (confirmedHumanCall) {
        callAllowed = false;
        window.addMsg(
          "bot",
          curCtx === "delivery"
            ? "Запрос на подключение принят. Ответ диспетчера доставки появится здесь."
            : "Запрос на подключение принят. Ответ сотрудника кофейни появится здесь."
        );
        if (typeof window.updateStaffBadge === "function") window.updateStaffBadge();
        showHints();
        return;
      }

      if (state === 'waiting' || state === 'human' ||
          ['waiting', 'human'].includes(window.getChatSupportState && window.getChatSupportState())) {
        showHints();
        return;
      }

      // Случай 1: Гость явно попросил текстом позвать сотрудника/оператора/диспетчера
      var isExplicitRequest = /позов|позови|сотрудн|человек|менедж|оператор|диспетчер|живой/i.test(
        q
      );
      if (isExplicitRequest) {
        callAllowed = canCallStaff();
        if (!callAllowed) {
          await publishBotReply(key, staffCallRequirement() + " Пока можно продолжить переписку со мной.", isCurrent, intent?.id);
          if (!isCurrent()) return;
          showHints();
          return;
        }
        await publishBotReply(key,
          "Хотите подключить к чату сотрудника? Нажмите кнопку «" +
            CS.CALL_HINT +
            "» ниже и подтвердите вызов 👇", isCurrent, intent?.id);
        if (!isCurrent()) return;
        showHints();
        return;
      }

      // Ищем ответ в базе знаний
      var a = null;
      try {
        a = await kbAnswer(q, curCtx);
      } catch (e) {}
      if (!isCurrent()) return;
      if (!a && typeof _br === "function") {
        try {
          a = await _br(q);
        } catch (e) {}
      }

      if (!isCurrent()) return;
      if (['waiting', 'human'].includes(window.getChatSupportState && window.getChatSupportState())) return;
      // Случай 2: Гость написал белиберду (ответа в базе знаний нет)
      var isFallback = !a || /передаю человеку|Приняла!/i.test(a);
      if (isFallback) {
        callAllowed = canCallStaff();
        if (!callAllowed) {
          await publishBotReply(key, "Не удалось подобрать ответ. " + staffCallRequirement() + " Пока можно продолжить переписку со мной.", isCurrent, intent?.id);
          if (!isCurrent()) return;
          showHints();
          return;
        }
        await publishBotReply(key,
          "Хм, не уверена, что поняла 🤔 Хотите, позову сотрудника? Тапните «" +
            CS.CALL_HINT +
            "» ниже.", isCurrent, intent?.id);
        if (!isCurrent()) return;
        showHints();
        return;
      }

      // Обычный ответ из базы знаний — кнопка «Позвать сотрудника» не нужна
      callAllowed = false;
      await publishBotReply(key, a, isCurrent, intent?.id);
      if (isCurrent()) showHints();
    } finally {
      pendingChatSends.delete(attempt);
    }
  }

  window.sendChat = function (text, human) {
    return mySend(text, human);
  };

  /* ── reloadChatThread ── */
  window.reloadChatThread = async function () {
    var msgs = document.getElementById("chatMsgs");
    if (!msgs) return;
    var scope = window.getChatScope && window.getChatScope();
    callAllowed = false;
    var loaded = false;
    try {
      if (typeof loadHistory === "function") loaded = await loadHistory();
    } catch (e) {}
    if (scope && scope !== window.getChatScope()) return;
    if (loaded && !CS.getSupportPending() && !msgs.children.length &&
        !['waiting', 'human'].includes(window.getChatSupportState && window.getChatSupportState()))
      window.addMsg(
        "bot",
        CS.getChatCtx() === "delivery" ? CS.GREET_D : CS.GREET_C
      );
    showHints();
  };

  /* ── loadScList, updateStaffBadge ── */
  // Сколько гость ждёт сотрудника: «только что», «5 мин», «2 ч».
  function waitLabel(ts) {
    var t = Date.parse(ts);
    if (!t) return "";
    var m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return "только что";
    if (m < 60) return m + " мин";
    return Math.round(m / 60) + " ч";
  }

  // One active snapshot is shared by the inbox and badge poll. Each HTTP response
  // is bounded; never replace the displayed queue with a partial snapshot.
  var staffPageRequests = new Map();
  function staffPageSession() {
    return JSON.stringify([Number(window.__authSessionRevision) || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
  }
  async function loadStaffChatPages(closed) {
    var session = staffPageSession();
    var key = session + "|" + Boolean(closed);
    if (staffPageRequests.has(key)) return staffPageRequests.get(key);
    var request = (async function () {
      var list = [], seen = new Set(), cursor = null;
      do {
        if (session !== staffPageSession()) return null;
        var params = [];
        if (closed) params.push("closed=1");
        if (cursor !== null) params.push("beforeMid=" + encodeURIComponent(cursor));
        var page = await api("/chat/list" + (params.length ? "?" + params.join("&") : ""));
        if (session !== staffPageSession()) return null;
        if (!Array.isArray(page?.threads)) throw new Error("Некорректный ответ списка обращений");
        page.threads.forEach(function (thread) {
          if (!seen.has(thread.key)) { seen.add(thread.key); list.push(thread); }
        });
        // The archive UI intentionally keeps its existing latest-50 view.
        if (closed || page.nextBeforeMid == null) break;
        var next = page.nextBeforeMid;
        if (!Number.isSafeInteger(next) || next <= 0 || (cursor !== null && next >= cursor) || !page.threads.length) {
          throw new Error("Некорректный курсор списка обращений");
        }
        cursor = next;
      } while (cursor !== null);
      return list.sort(function (a,b) {
        if (a.human !== b.human) return b.human - a.human;
        if (a.human) return String(a.callTs || "").localeCompare(String(b.callTs || ""));
        return String(b.lastTs || "").localeCompare(String(a.lastTs || ""));
      });
    })();
    staffPageRequests.set(key, request);
    try { return await request; }
    finally { if (staffPageRequests.get(key) === request) staffPageRequests.delete(key); }
  }
  window.loadStaffChatPages = loadStaffChatPages;

  var staffListRevision = 0;
  window.loadScList = async function () {
    var revision = ++staffListRevision;
    try {
      var closedMode = !!window.scClosedView;
      var filterCtx = window.__staffChatFilter || null;
      var session = Number(window.__authSessionRevision) || 0;
      var list = await loadStaffChatPages(closedMode);
      if (!list || revision !== staffListRevision || session !== (Number(window.__authSessionRevision) || 0) ||
          closedMode !== !!window.scClosedView || filterCtx !== (window.__staffChatFilter || null) ||
          !document.getElementById("staffChatModal")?.classList.contains("show")) return;
      var btnClosed = document.getElementById("scShowClosed");
      if (btnClosed) {
        btnClosed.textContent = closedMode ? "← Активные чаты" : "Показать закрытые";
      }
      var threads = list.filter(function (t) {
        var tCtx = t.ctx || (/:d$/.test(t.key || "") ? "delivery" : "coffee");
        if (filterCtx === "coffee") return tCtx === "coffee";
        if (filterCtx === "delivery") return tCtx === "delivery";
        return true;
      });
      var listEl = document.getElementById("scList");
      if (!listEl) return;
      var html =
        threads
          .map(function (t) {
            var tCtx = t.ctx || (/:d$/.test(t.key || "") ? "delivery" : "coffee");
            var shortId = String(t.key || "").replace(/:[cd]$/, "").slice(-4);
            var waiting = t.human && !closedMode && t.callTs;
            return (
              '<div class="hmini" style="cursor:pointer;padding:8px 0;border-bottom:1px solid rgba(0,0,0,.06)" data-sck="' +
              esc(t.key) +
              '">' +
              '<div><b>' +
              esc(t.name) +
              '</b> <span style="opacity:.55;font-size:12px">#' +
              esc(shortId) +
              "</span> " +
              (tCtx === "delivery" ? "🍕" : "☕") +
              (t.human && !closedMode
                ? '<span class="tag hit" style="position:static;margin-left:6px">нужен ответ</span>'
                : "") +
              '<span style="float:right">' +
              (t.unread ? "новое: " + t.unread : "") +
              "</span></div>" +
              (t.lastGuest
                ? '<div style="opacity:.8;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">💬 «' +
                  esc(t.lastGuest) +
                  "»</div>"
                : "") +
              (waiting
                ? '<div style="opacity:.6;font-size:12px;margin-top:2px">ждёт ' + esc(waitLabel(t.callTs)) + "</div>"
                : "") +
              "</div>"
            );
          })
          .join("") ||
        '<div class="hmini">' +
          (closedMode ? "Закрытых чатов нет" : "Пока тихо") +
          "</div>";
      if (listEl.innerHTML !== html) listEl.innerHTML = html;
    } catch (e) {
      console.error("[chat] loadScList error:", e);
    }
  };

  var staffChatSeen = new Map();
  var staffChatUnreadBaselineReady = false;
  var staffChatAudioContext = null;
  var staffChatPendingTone = null;

  function playStaffChatTone(context) {
    if (document.hidden || me?.role !== 'dispatch' || context !== 'delivery') return;
    if (!staffChatAudioContext || staffChatAudioContext.state !== "running") {
      staffChatPendingTone = context;
      return;
    }
    try {
      var now = staffChatAudioContext.currentTime;
      var notes = context === "delivery"
        ? [{ hz: 620, at: 0 }, { hz: 930, at: 0.16 }, { hz: 1240, at: 0.32 }]
        : [{ hz: 740, at: 0 }, { hz: 988, at: 0.18 }];
      notes.forEach(function (note) {
        var oscillator = staffChatAudioContext.createOscillator();
        var gain = staffChatAudioContext.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = note.hz;
        gain.gain.setValueAtTime(0.0001, now + note.at);
        gain.gain.linearRampToValueAtTime(0.2, now + note.at + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + 0.2);
        oscillator.connect(gain);
        gain.connect(staffChatAudioContext.destination);
        oscillator.start(now + note.at);
        oscillator.stop(now + note.at + 0.22);
      });
    } catch (e) {}
  }

  async function unlockStaffChatAudio() {
    if (me?.role !== 'dispatch') return;
    var AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    try {
      if (!staffChatAudioContext) staffChatAudioContext = new AudioCtor();
      if (staffChatAudioContext.state === "suspended") await staffChatAudioContext.resume();
      if (staffChatAudioContext.state === "running" && staffChatPendingTone) {
        var pending = staffChatPendingTone;
        staffChatPendingTone = null;
        playStaffChatTone(pending);
      }
    } catch (e) {}
  }

  document.addEventListener("pointerdown", unlockStaffChatAudio, true);
  document.addEventListener("keydown", unlockStaffChatAudio, true);

  function signalIncomingStaffChat(context, count) {
    if (me?.role !== "dispatch" || context !== "delivery") return;
    var brandName = "Пятница";
    var button = document.getElementById("chatsToggleD");
    if (button) {
      button.dataset.chatBrand = context;
      button.setAttribute("aria-live", "assertive");
      button.setAttribute("aria-label", "Новое сообщение от гостя · " + brandName);
      button.classList.add("chat-needs-attention");
      button.classList.remove("chat-new-signal");
      void button.offsetWidth;
      button.classList.add("chat-new-signal");
      window.setTimeout(function () { button.classList.remove("chat-new-signal"); }, 1600);
    }
    if (typeof window.toast === "function") {
      window.toast("Новое сообщение · " + brandName + (count > 1 ? " · " + count : ""), "🍕");
    }
    playStaffChatTone(context);
  }

  var badgeSession = null;
  var badgeRequest = 0;
  window.updateStaffBadge = async function () {
    if (!me || !["admin", "cashier", "dispatch"].includes(me.role)) return;
    var session = Number(window.__authSessionRevision) || 0;
    var role = me.role;
    var request = ++badgeRequest;
    if (badgeSession !== session) {
      badgeSession = session;
      staffChatSeen.clear();
      staffChatUnreadBaselineReady = false;
    }
    try {
      var list = await loadStaffChatPages(false);
      if (!list || request !== badgeRequest || session !== (Number(window.__authSessionRevision) || 0) || !me || me.role !== role) return;
      var cntCoffee = 0;
      var cntDelivery = 0;
      var newDelivery = 0;
      var currentKeys = new Set();

      list.forEach(function (t) {
        var context = t.ctx || (/:d$/.test(t.key || "") ? "delivery" : "coffee");
        var key = String(t.key || "");
        var unread = Math.max(0, Number(t.unread) || 0);
        var guestId = Number.isSafeInteger(t.latestGuestMessageId) && t.latestGuestMessageId > 0
          ? t.latestGuestMessageId : null;
        var previous = staffChatSeen.get(key);
        currentKeys.add(key);
        if (staffChatUnreadBaselineReady && role === "dispatch" && context === "delivery" && unread > 0) {
          var increase = Math.max(0, unread - (previous?.unread || 0));
          // The unread count can stay flat when an old message is read before a new one arrives.
          newDelivery += guestId !== null && previous?.guestId != null
            ? (guestId > previous.guestId ? Math.max(1, increase) : 0)
            : increase; // Old server responses do not include the guest ID.
        }
        staffChatSeen.set(key, { unread, guestId });
        var weight = unread > 0 ? unread : (t.human ? 1 : 0);
        if (context === "delivery") cntDelivery += weight;
        else cntCoffee += weight;
      });

      staffChatSeen.forEach(function (_value, key) {
        if (!currentKeys.has(key)) staffChatSeen.delete(key);
      });

      var cntAll = cntCoffee + cntDelivery;
      var c1 = document.getElementById("chatsToggle");
      var c2 = document.getElementById("chatsToggle2");
      var c3 = document.getElementById("chatsToggleD");
      if (c1) {
        c1.textContent = cntCoffee ? "☕ Чаты гостей · " + cntCoffee : "☕ Чаты гостей";
        c1.dataset.chatBrand = "coffee";
        c1.classList.remove("chat-needs-attention", "chat-new-signal");
        c1.setAttribute("aria-label", cntCoffee ? "Непрочитанные сообщения кофейни · " + cntCoffee : "Чаты гостей кофейни");
      }
      if (c2) {
        c2.textContent = cntAll ? "💬 Чаты гостей · " + cntAll : "💬 Чаты гостей";
        c2.dataset.chatBrand = cntDelivery && !cntCoffee ? "delivery" : cntCoffee && !cntDelivery ? "coffee" : "all";
        c2.classList.toggle("chat-needs-attention", me.role === "dispatch" && cntDelivery > 0);
        c2.setAttribute("aria-label", cntAll ? "Непрочитанные сообщения · " + cntAll : "Все чаты гостей");
      }
      if (c3) {
        c3.textContent = cntDelivery ? "🍕 Пятница · " + cntDelivery : "🍕 Пятница · чаты";
        c3.dataset.chatBrand = "delivery";
        c3.classList.toggle("chat-needs-attention", me.role === "dispatch" && cntDelivery > 0);
        c3.setAttribute("aria-label", cntDelivery ? "Непрочитанные сообщения доставки · " + cntDelivery : "Чаты доставки Пятница");
      }

      if (staffChatUnreadBaselineReady && me.role === "dispatch" && newDelivery > 0) {
        signalIncomingStaffChat("delivery", newDelivery);
      }
      staffChatUnreadBaselineReady = true;
    } catch (e) {}
  };

  /* клики по подсказкам + двухшаговое подтверждение вызова сотрудника */
  document.addEventListener(
    "click",
    function (e) {
      var h = e.target.closest(".chatHint");
      if (!h) return;
      if (window.__hintDragUntil && Date.now() < window.__hintDragUntil) return;
      e.stopPropagation();
      e.preventDefault();
      var isCall =
        (h.dataset.hint || "").indexOf("Позвать") > -1 ||
        h.dataset.hint === CS.CALL_HINT;
      if (isCall || h.dataset.arm === "1") {
        if (!canCallStaff()) {
          callAllowed = false;
          h.remove();
          window.addMsg("bot", staffCallRequirement());
          showHints();
          return;
        }
        if (h.dataset.arm === "1") {
          // 2-е нажатие (подтверждение): отправляем вызов и скрываем кнопку до следующего раза!
          h.dataset.arm = "";
          h.classList.remove("armed");
          callAllowed = false;
          h.remove();
          mySend(CS.CALL_HINT, true);
        } else {
          // 1-е нажатие: показываем предупреждение
          h.dataset.arm = "1";
          h.classList.add("armed");
          var bar2 = h.parentElement;
          if (bar2 && bar2.firstChild !== h) bar2.insertBefore(h, bar2.firstChild);
          h.textContent = "✅ Точно позвать? Нажмите ещё раз";
          setTimeout(function () {
            if (h.dataset.arm === "1") {
              h.dataset.arm = "";
              h.classList.remove("armed");
              h.textContent = CS.CALL_HINT;
            }
          }, 4000);
        }
        return;
      }
      mySend(h.dataset.hint || h.textContent, false);
    },
    true
  );

  /* синхронизация контекста при смене бренда в шапке */
  var topBrandSeg = document.getElementById("brandSeg");
  if (topBrandSeg) {
    topBrandSeg.addEventListener("click", function () {
      setTimeout(function () {
        if (typeof brand !== "undefined" && CS.getChatCtx() !== brand) {
          CS.setChatCtx(brand);
          callAllowed = false;
          window.setBotName();
          window.reloadChatThread();
        }
      }, 60);
    });
  }

  /* открытие чата: контекст следует за брендом, если не ждём выбор темы */
  (function () {
    var f = document.getElementById("chatFab");
    if (!f || f.__fvWrap) return;
    var old = f.onclick;
    f.__fvWrap = 1;
    f.onclick = async function (e) {
      if (typeof old === "function") {
        try {
          await old.call(this, e);
        } catch (err) {}
      }
      var p = document.getElementById("chatPanel");
      if (!p || !p.classList.contains("open")) return;
      if (CS.getSupportPending()) {
        window.setBotName();
        window.showSupportOverlay();
        return;
      }
      if (CS.getChatCtx() !== brand) {
        CS.setChatCtx(brand);
      }
      window.setBotName();
      if (!document.querySelector("#chatMsgs .hintsWrap")) showHints();
    };
  })();

  /* ── Ф3.12: оверлей выбора темы поддержки ── */
  function showSupportOverlay() {
    if (document.getElementById("supportChooseOverlay")) return;
    var d = document.createElement("div");
    d.id = "supportChooseOverlay";
    d.innerHTML =
      '<div class="scTitle">У вас вопрос по кофе или доставке?</div>' +
      '<div class="scSub">Выберите тему — откроется нужная Ника, а вызов сотрудника уйдёт правильной команде.</div>' +
      '<div class="ctxPick scBtns">' +
      '<button type="button" class="cpD" data-support-topic="delivery">🍕<br>Доставка<br><small>Пятница</small></button>' +
      '<button type="button" class="cpC" data-support-topic="coffee">☕<br>Кофейня<br><small>…и кофе</small></button></div>';
    document.body.appendChild(d);
    window.setBotName();
  }
  function hideSupportOverlay() {
    var o = document.getElementById("supportChooseOverlay");
    if (o) o.remove();
  }
  window.showSupportOverlay = showSupportOverlay;
  window.hideSupportOverlay = hideSupportOverlay;

  var QS12 = new URLSearchParams(location.search);
  var SUPPORT_ENTRY12 =
    QS12.get("tab") === "chat" || QS12.get("support") === "choose";
  if (SUPPORT_ENTRY12 && !CS.getChosenSupportCtx()) {
    document.body.classList.add("support-pending");
    var supTries = 0;
    var supIv = setInterval(function () {
      try {
        supTries++;
        var am = document.getElementById("authModal");
        if (am && am.classList.contains("show")) {
          am.classList.remove("show");
          try {
            window.syncOverlay();
          } catch (e) {}
        }
        var p = document.getElementById("chatPanel");
        if (p && !p.classList.contains("open")) {
          var f = document.getElementById("chatFab");
          if (f) f.click();
        } else if (p && p.classList.contains("open")) {
          showSupportOverlay();
        }
      } finally {
        if (
          CS.getChosenSupportCtx() ||
          document.getElementById("supportChooseOverlay") ||
          supTries > 40
        )
          clearInterval(supIv);
      }
    }, 250);
  }
  document.addEventListener(
    "click",
    function (e) {
      var b = e.target.closest("[data-support-topic]");
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      var ctx =
        b.getAttribute("data-support-topic") === "delivery"
          ? "delivery"
          : "coffee";
      CS.setChosenSupportCtx(ctx);
      CS.setSupportPending(false);
      document.body.classList.remove("support-pending");
      CS.setChatCtx(ctx);
      hideSupportOverlay();
      window.setBotName();
      setTimeout(window.setBotName, 50);
      setTimeout(window.setBotName, 300);
      setTimeout(window.setBotName, 900);
      var cp = document.getElementById("chatPanel");
      if (cp) cp.classList.add("open");
      var fb2 = document.getElementById("chatFab");
      if (fb2) fb2.classList.add("open");
      if (typeof window.syncOverlay === "function") window.syncOverlay();
      window.reloadChatThread();
    },
    true
  );
})();

/* ── Ф5.1c: drag-скролл бара подсказок мышью (зажал и потянул) ── */
(function () {
  var bar = null,
    down = false,
    sx = 0,
    sl = 0,
    moved = 0;
  document.addEventListener("pointerdown", function (e) {
    bar = (e.target.closest && e.target.closest("#chatHintsBar")) || null;
    if (!bar || e.pointerType !== "mouse") return;
    down = true;
    moved = 0;
    sx = e.clientX;
    sl = bar.scrollLeft;
  });
  document.addEventListener("pointermove", function (e) {
    if (!down || !bar) return;
    var dx = e.clientX - sx;
    moved = Math.max(moved, Math.abs(dx));
    if (moved > 8) {
      bar.scrollLeft = sl - dx;
      if (e.cancelable) e.preventDefault();
    }
  });
  function end() {
    if (down && bar && moved > 8) window.__hintDragUntil = Date.now() + 80;
    down = false;
    bar = null;
  }
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
})();