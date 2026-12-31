import { broadcastMessage, BROADCAST_TITLE_MAX, BROADCAST_BODY_MAX } from '../../../shared/broadcast-message.js';
/* public/app/core/push-ui.js — Ф5.7: кластер "push-ui" из legacy-core.js (вербатим, порядок сохранён). Top-level = global. */
function urlBase64ToUint8Array(s) {
        const padding = "=".repeat((4 - (s.length % 4)) % 4);
        const b64 = (s + padding).replace(/-/g, "+").replace(/_/g, "/");
        const raw = atob(b64);
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; ++i) out[i] = raw.charCodeAt(i);
        return out;
      }

      let pushBusy = false;
      let pushRefreshRevision = 0;
      const pushSession = () => JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null]);
      function pushSessionCurrent(session) { return session === pushSession() && !!window.USER_TOKEN && !!window.me; }
      function setPushNeeded(needed) {
        const pb = $('#pushBtn'), av = $('#profileTopBtn');
        if (pb) pb.hidden = !needed;
        if (av) av.classList.toggle('pulse-hint', !!needed);
        window.togglePushHint?.(!!needed);
      }
      let nativeFcmWaiter = null;
      // Стабильный id браузера: одно устройство — одна подписка на сервере.
      function getDevId() {
        try {
          let id = localStorage.getItem("zt_dev");
          if (!id) {
            id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
            localStorage.setItem("zt_dev", id);
          }
          return id;
        } catch (e) {
          return "";
        }
      }
      async function enablePush() {
        if (pushBusy) return toast("Секунду, включаю…", "⏳");
        const session = pushSession();
        if (!pushSessionCurrent(session) || window.me.notify_web === 0 || window.__isTgMiniApp) return;
        const isCurrent = () => pushSessionCurrent(session) && window.me.notify_web !== 0;
        pushRefreshRevision++;
        pushBusy = true;
        $('#pushBtn').disabled = true;
        try {
          if (isCap) {
            const PN = Capacitor.Plugins.PushNotifications;
            const perm = await PN.requestPermissions();
            if (!isCurrent()) return;
            if (perm.receive !== "granted") {
              return toast("Уведомления не включены", "😔");
            }

            let nativeToken = '';
            try { nativeToken = localStorage.getItem("zt_fcm_token") || ''; } catch (_) {}
            if (!nativeToken) {
              const waitForRegistration = new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                  nativeFcmWaiter = null;
                  reject(new Error("Служба уведомлений не вернула токен устройства"));
                }, 12000);
                nativeFcmWaiter = {
                  resolve(value) {
                    clearTimeout(timer);
                    nativeFcmWaiter = null;
                    resolve(value);
                  },
                  cancel() {
                    clearTimeout(timer);
                    nativeFcmWaiter = null;
                  }
                };
              });
              try {
                await PN.register();
                nativeToken = await waitForRegistration;
              } catch (error) {
                if (nativeFcmWaiter) nativeFcmWaiter.cancel();
                throw error;
              }
            }

            if (!isCurrent()) return;
            await api("/push/fcm", { method: "POST", body: { token: nativeToken } });
            if (!isCurrent()) return;
            setPushNeeded(false);
            const testResult = await api("/push/test", { method: "POST", body: {} });
            if (!isCurrent()) return;
            if (testResult && testResult.ok && testResult.fcm?.ok) {
              return toast("FCM зарегистрирован. Проверочное уведомление передано устройству", "🔔");
            }
            return toast(testResult?.message || "FCM зарегистрирован, но отправка на устройство не подтверждена", "⚠️");
          }
          const isIOS =
            /iP(hone|ad|od)/.test(navigator.userAgent) ||
            (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
          const standalone =
            window.matchMedia("(display-mode: standalone)").matches ||
            navigator.standalone;
          if (isIOS && !standalone) {
            toast(
              'На iPhone пуши работают после установки: Поделиться → «На экран "Домой"», затем включите уведомления в профиле',
              "📲",
              null,
            );
            return;
          }
          if (!("Notification" in window) || !("PushManager" in window))
            return toast("Браузер не поддерживает уведомления", "⚠️");
          let perm = Notification.permission;
          if (perm === "default") perm = await Notification.requestPermission();
          if (!isCurrent()) return;
          if (perm !== "granted")
            return toast(
              "Разрешение не выдано — включи уведомления для сайта в настройках iPhone",
              "😔",
            );
          const reg = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise((_, rej) =>
              setTimeout(
                () => rej(new Error("SW не готов — обнови страницу")),
                8000,
              ),
            ),
          ]);
          if (!isCurrent()) return;
          const v = await (await fetch(API_BASE + "/api/vapid")).json();
          if (!isCurrent()) return;
          let sub = null;
          try {
            sub = await reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: window.urlBase64ToUint8Array(v.publicKey),
            });
          } catch (e) {
            sub = await reg.pushManager.getSubscription();
            if (!sub) throw e;
          }
          if (!isCurrent()) return;
          await api("/push/subscribe", {
            method: "POST",
            body: { sub: sub.toJSON(), dev: getDevId() },
          });
          if (!isCurrent()) return;
          setPushNeeded(false);
          const testResult = await api("/push/test", { method: "POST", body: {} });
          if (!isCurrent()) return;
          if (testResult && testResult.ok && (testResult.web?.ok || testResult.fcm?.ok)) {
            toast("Подписка готова. Проверочное уведомление отправлено", "🔔");
          } else {
            toast(testResult?.message || "Подписка сохранена, но доставка на устройство не подтверждена", "⚠️");
          }
        } catch (e) {
          if (!isCurrent()) return;
          toast(
            (e && e.message) ||
              "Не удалось включить пуши — обнови страницу и попробуй ещё раз",
            "⚠️",
          );
        } finally {
          pushBusy = false;
          $('#pushBtn').disabled = false;
        }
      }

      function togglePushHint(show) {
        const h = document.getElementById("pushHint");
        if (!show && h) {
          h.remove();
          return;
        }
        if (show && !h) {
          setTimeout(() => {
            if (document.getElementById("pushHint")) return;
            const pb2 = $("#pushBtn");
            if (pb2 && pb2.hidden) return;
            const nh = document.createElement("div");
            nh.id = "pushHint";
            nh.className = "pushHint";
            nh.innerHTML = "🔔 Включите пуши тут →";
            const av = $("#profileTopBtn");
            if (av) {
              nh.style.position = "fixed";
              nh.style.top = "58px";
              nh.style.right = "16px";
            }
            nh.onclick = () => {
              const a2 = $("#profileTopBtn");
              if (a2) a2.click();
              nh.remove();
              setTimeout(() => {
                const pb = $("#pushBtn");
                if (pb && !pb.hidden) {
                  pb.classList.add("glow");
                  setTimeout(() => {
                    pb.classList.remove("glow");
                  }, 6000);
                }
              }, 450);
            };
            document.body.appendChild(nh);
          }, 4000);
        }
      }

      function refreshPushBtn() {
        const pb = $("#pushBtn");
        const av = $("#profileTopBtn");
        const revision = ++pushRefreshRevision, session = pushSession();
        const isCurrent = () => revision === pushRefreshRevision && pushSessionCurrent(session) && window.me.notify_web !== 0;
        if (!pb) return;
        // [tg-mini-app-skip-push]
        // В Telegram Mini App пуши идут через нативного бота,
        // кнопка «Включить уведомления» не нужна.
        if (window.__isTgMiniApp) { // [tg-mini-app-detect]
          pb.hidden = true;
          if (av) av.classList.remove("pulse-hint");
          window.togglePushHint(false);
          return;
        }
        const hide = () => {
          pb.hidden = true;
          if (av) av.classList.remove("pulse-hint");
          window.togglePushHint(false);
        };
        if (!pushSessionCurrent(session) || window.me.notify_web === 0) return hide();
        if (pushBusy) return;
        if (isCap) {
          const needPush = me && localStorage.getItem("zt_fcm") !== "1";
          pb.hidden = !needPush;
          if (av) av.classList.toggle("pulse-hint", !!needPush);
          window.togglePushHint(!!needPush);
          return;
        }
        const ua = navigator.userAgent;
        const ios =
          /iP(hone|ad|od)/.test(ua) ||
          (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
        const standalone =
          window.matchMedia("(display-mode: standalone)").matches ||
          navigator.standalone;
        const inApp = /(Telegram|Instagram|FBAN|FBAV|VK|WhatsApp|Twitter)/.test(
          ua,
        );
        if (
          !me ||
          !("Notification" in window) ||
          !("PushManager" in window) ||
          !("serviceWorker" in navigator)
        )
          return hide();
        if ((ios && !standalone) || inApp) return hide();
        let done = false;
        const apply = (need) => {
          if (done || !isCurrent()) return;
          done = true;
          pb.hidden = !need;
          if (av) av.classList.toggle("pulse-hint", need);
          window.togglePushHint(need);
        };
        const t = setTimeout(() => apply(true), 3000);
        navigator.serviceWorker.ready
          .then(async (reg) => {
            try {
              let s = await reg.pushManager.getSubscription();
              if (!isCurrent() || done) { clearTimeout(t); return; }
              if (!s && Notification.permission === "granted") {
                const v = await (await fetch(API_BASE + "/api/vapid")).json();
                if (!isCurrent() || done) { clearTimeout(t); return; }
                s = await reg.pushManager.subscribe({
                  userVisibleOnly: true,
                  applicationServerKey: window.urlBase64ToUint8Array(v.publicKey),
                });
              }
              if (!isCurrent() || done) { clearTimeout(t); return; }
              if (s && Notification.permission === "granted") {
                // Подписка есть на устройстве, но сервер мог её удалить (410/404): отправляем повторно, сервер сделает upsert.
                await api("/push/subscribe", {
                  method: "POST",
                  body: { sub: s.toJSON(), dev: getDevId() },
                });
              }
              clearTimeout(t);
              apply(!s || Notification.permission !== "granted");
            } catch (e) {
              clearTimeout(t);
              apply(true);
            }
          })
          .catch(() => {
            clearTimeout(t);
            apply(true);
          });
      }
      $("#pushBtn").onclick = enablePush;
      let lastPushSession = pushSession();
      window.ztBus?.on('auth:user-changed', () => {
        if (lastPushSession === pushSession()) return;
        lastPushSession = pushSession();
        pushRefreshRevision++;
        setPushNeeded(false);
      });

      const isCap = !!(
        window.Capacitor &&
        Capacitor.Plugins &&
        Capacitor.Plugins.PushNotifications
      );
      if (isCap) {
        const PN = Capacitor.Plugins.PushNotifications;
        PN.addListener("registration", async (registration) => {
          try {
            localStorage.setItem("zt_fcm", "1");
            localStorage.setItem("zt_fcm_token", registration.value);
          } catch (_) {}
          if (nativeFcmWaiter) {
            nativeFcmWaiter.resolve(registration.value);
          } else if (me) {
            api("/push/fcm", {
              method: "POST",
              body: { token: registration.value },
            }).catch(() => {});
          }
          window.refreshPushBtn();
        });
        try {
          PN.register();
        } catch (e) {}
      }

      function initBroadcastComposer() {
      const required = ['pushTitle','pushText','pushPreview','pushBudget','pushError','pushSend','pushHoursSend','pushSendStatus','pushSendUnlock'];
      if (required.some(id => !$('#' + id))) {
        // New bundle + stale HTML: do not send a message without its preview.
        for (const id of ['pushSend','pushHoursSend']) {
          const button = $('#' + id);
          if (button) { button.disabled = true; button.title = 'Обновите приложение перед рассылкой'; }
        }
        return;
      }
      let broadcastBusy = false;
      let broadcastUncertain = false;
      function updateBroadcastPreview() {
        const message = broadcastMessage($('#pushTitle').value, $('#pushText').value);
        $('#pushPreview').textContent = message.telegram;
        $('#pushBudget').textContent = `Заголовок: ${message.title.length} / ${BROADCAST_TITLE_MAX} · Текст: ${message.text.length} / ${BROADCAST_BODY_MAX}. Эмодзи могут считаться за два символа.`;
        const invalid = !!message.error && !!message.title && !!message.text;
        const titleOver = message.title.length > BROADCAST_TITLE_MAX;
        const bodyOver = message.text.length > BROADCAST_BODY_MAX;
        $('#pushTitle').setAttribute('aria-invalid', String(titleOver || (invalid && !bodyOver)));
        $('#pushText').setAttribute('aria-invalid', String(bodyOver || (invalid && !titleOver)));
        $('#pushError').textContent = message.error;
        $('#pushSend').disabled = broadcastBusy || broadcastUncertain || !!message.error;
        return message;
      }
      $('#pushTitle').oninput = updateBroadcastPreview;
      $('#pushText').oninput = updateBroadcastPreview;
      updateBroadcastPreview();
      function beginBroadcast() {
        if (broadcastBusy || broadcastUncertain || window.me?.role !== 'admin' || !window.USER_TOKEN) return null;
        broadcastBusy = true;
        $('#pushHoursSend').disabled = true;
        $('#pushSend').disabled = true;
        return pushSession();
      }
      function endBroadcast() {
        broadcastBusy = false;
        $('#pushHoursSend').disabled = broadcastUncertain;
        updateBroadcastPreview();
      }
      function markBroadcastUncertain() {
        broadcastUncertain = true;
        $('#pushSendStatus').textContent = 'Результат не подтверждён; рассылка могла продолжаться. Не повторяйте отправку. Сначала проверьте результат.';
        $('#pushSendUnlock').hidden = false;
      }
      $('#pushSendUnlock').onclick = () => {
        if (!broadcastUncertain || broadcastBusy || window.me?.role !== 'admin') return;
        if (!confirm('Вы проверили результат предыдущей рассылки? Новая отправка может повторно уведомить гостей.')) return;
        broadcastUncertain = false;
        $('#pushSendStatus').textContent = '';
        $('#pushSendUnlock').hidden = true;
        endBroadcast();
      };
      function handleBroadcastError(error) {
        if ([400,401,403,413,415].includes(error?.status)) toast(error.message, "⚠️");
        else markBroadcastUncertain();
      }
      $("#pushHoursSend").onclick = async () => {
        if (broadcastBusy || broadcastUncertain || window.me?.role !== 'admin') return;
        if (!confirm("Разослать гостям зимний график доставки?\n\nОктябрь–апрель: пн–чт 11:00–21:00, пт–вс 11:00–22:00.\n\nПолучат гости с включёнными каналами. Telegram, Web Push и FCM отправляются по настройкам профиля.")) return;
        const session = beginBroadcast();
        if (!session) return;
        try {
          const r = await api("/push/send-hours-update", { method: "POST", body: {}, timeoutMs: 60000 });
          if (!pushSessionCurrent(session)) return;
          if (typeof r.ok !== "boolean" || !Number.isInteger(r.recipients)) { markBroadcastUncertain(); return; }
          toast(`Получателей: ${r.recipients}, Telegram: ${r.telegramSent}, push: ${r.pushSent}, ошибок: ${r.failed}`, "🔔");
        } catch (e) {
          if (pushSessionCurrent(session)) handleBroadcastError(e);
        } finally { endBroadcast(); }
      };

      $("#pushSend").onclick = async () => {
        if (broadcastBusy || broadcastUncertain || window.me?.role !== 'admin') return;
        const message = updateBroadcastPreview();
        if (message.error) return toast(message.error, "✍️");
        if (!confirm("Отправить сообщение всем подписчикам?\n\n" + message.telegram)) return;
        const session = beginBroadcast();
        if (!session) return;
        try {
          const r = await api("/push/send", { method: "POST", body: { title: message.title, body: message.text }, timeoutMs: 60000 });
          if (!pushSessionCurrent(session)) return;
          if (typeof r.ok !== "boolean" || !Number.isInteger(r.recipients)) { markBroadcastUncertain(); return; }
          toast(`Получателей: ${r.recipients ?? r.sent}, принято каналами: ${r.delivered}, частично: ${r.partiallyDelivered ?? 0}, ошибок: ${r.failed}`, r.ok ? "🔔" : "⚠️");
          const current = updateBroadcastPreview();
          if (!r.ok) $('#pushSendStatus').textContent = "Не все каналы приняли рассылку. Повторная отправка может уведомить гостей повторно.";
          else $('#pushSendStatus').textContent = "";
          if (r.ok && current.text === message.text && current.title === message.title) $("#pushText").value = "";
        } catch (e) {
          if (pushSessionCurrent(session)) handleBroadcastError(e);
        } finally { endBroadcast(); }
      };

      
      }
      initBroadcastComposer();

      /* getDevId объявлен выше (стабильный id устройства: одно устройство — одна подписка).
         Дубликат из feat/F3.67 убран при слиянии: два top-level объявления ломают сборку бандла. */
/* ── Ф5.6.2g: ESM- shimy ── */
window.enablePush = enablePush;
window.togglePushHint = togglePushHint;
window.refreshPushBtn = refreshPushBtn;
window.urlBase64ToUint8Array = urlBase64ToUint8Array;
window.getDevId = getDevId;
