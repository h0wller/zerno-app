/* public/app/core/promo.js — Ф5.7: кластер "promo" из legacy-core.js (вербатим, порядок сохранён). Top-level = global. */
/* ── промокоды ── */
      let guestPromo = null;
      $("#promoBtn").onclick = async () => {
        if (guestPromo || !window.me || !window.USER_TOKEN) return;
        const code = $("#promoInput").value.trim();
        if (!code) return toast("Введите промокод", "🎟");
        const operation = { session: promoSession() };
        guestPromo = operation;
        const isCurrent = () => guestPromo === operation && operation.session === promoSession();
        $("#promoBtn").disabled = true;
        try {
          const r = await api("/promo/redeem", { method: "POST", body: { code } });
          if (!isCurrent()) return;
          if (String(r?.customer?.id) !== String(window.me.id)) throw new Error('Некорректный ответ профиля');
          // Only the fields affected by redemption are copied; concurrent name
          // and notification edits keep their own confirmed values.
          for (const field of ['stamps','free','history']) window.me[field] = r.customer[field];
          renderBonus();
          renderProfile();
          confetti();
          toast(r.msg, "🎉");
          if ($("#promoInput").value.trim() === code) $("#promoInput").value = "";
        } catch (e) {
          if (!isCurrent()) return;
          if (e.status === 409 || !e.status || e.status >= 500) {
            try {
              const r = await api('/me', { headers: {} });
              if (!isCurrent()) return;
              if (String(r?.customer?.id) === String(window.me.id)) {
                for (const field of ['stamps','free','history']) window.me[field] = r.customer[field];
                renderBonus();
                renderProfile();
              }
            } catch (_) {}
          }
          if (isCurrent()) toast(e.status === 409 ? e.message + ' · проверьте историю бонусов' : e.message, "⚠️");
        } finally {
          if (guestPromo === operation) { guestPromo = null; $("#promoBtn").disabled = false; }
        }
      };

      $("#promoToggle").onclick = () => {
        if (window.me?.role !== 'admin' || !window.USER_TOKEN) return;
        $("#promoModal").classList.add("show");
        syncOverlay();
        loadPromos();
        window.loadWeekPromo();
        loadBonuses();
      };

      /* Бонусы (админ): каждое событие отдельно для кофейни (штампы) и доставки (скидка ₽). 0 = выключено. */
      let bonusRevision = 0, bonusReady = false, bonusSaving = false;
      const promoSession = () => JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
      const bonusButton = $('#bzSave');
      function syncBonusSave() { if (bonusButton) bonusButton.disabled = !bonusReady || bonusSaving; }
      syncBonusSave();
      function renderBonusConfig(d) {
        if (!d || typeof d.kinds !== 'object' || !d.kinds || !Number.isFinite(Number(d.days))) throw new Error('Некорректный ответ настроек бонусов');
        document.querySelectorAll("[data-bz]").forEach((el) => {
          const [kind, brand] = el.dataset.bz.split(":");
          el.value = (d.kinds && d.kinds[kind] && d.kinds[kind][brand]) || 0;
        });
        document.querySelectorAll("[data-bzf]").forEach((el) => {
          const k = d.kinds && d.kinds[el.dataset.bzf];
          el.checked = !!(k && k.freeFirstDelivery);
        });
        $("#bzDays").value = d.days || 30;
      }
      async function loadBonuses() {
        if (!bonusButton || bonusSaving || window.me?.role !== 'admin' || !window.USER_TOKEN) return;
        const revision = ++bonusRevision, session = promoSession();
        bonusReady = false;
        syncBonusSave();
        try {
          const d = await api("/admin/bonuses");
          if (revision !== bonusRevision || session !== promoSession()) return;
          renderBonusConfig(d);
          bonusReady = true;
        } catch (e) {
          if (revision === bonusRevision && session === promoSession()) toast('Не удалось загрузить бонусы: ' + e.message, '⚠️');
        } finally {
          if (revision === bonusRevision) syncBonusSave();
        }
      }
      if ($("#bzSave")) {
        $("#bzSave").onclick = async () => {
          if (!bonusReady || bonusSaving || window.me?.role !== 'admin') return;
          const revision = bonusRevision, session = promoSession();
          bonusSaving = true;
          syncBonusSave();
          const kinds = {};
          document.querySelectorAll("[data-bz]").forEach((el) => {
            const [kind, brand] = el.dataset.bz.split(":");
            kinds[kind] = kinds[kind] || {};
            kinds[kind][brand] = +el.value || 0;
          });
          document.querySelectorAll("[data-bzf]").forEach((el) => {
            kinds[el.dataset.bzf] = kinds[el.dataset.bzf] || {};
            kinds[el.dataset.bzf].freeFirstDelivery = el.checked ? 1 : 0;
          });
          try {
            const saved = await api("/admin/bonuses", {
              method: "PUT",
              body: { kinds: kinds, days: +$("#bzDays").value || 30 },
            });
            if (session === promoSession() && revision === bonusRevision) {
              renderBonusConfig(saved);
              toast("Бонусы сохранены", "🎁");
            }
          } catch (e) {
            if (session === promoSession() && revision === bonusRevision) {
              bonusReady = false;
              toast(e.message + ' · откройте настройки заново перед сохранением', "⚠️");
            }
          } finally {
            bonusSaving = false;
            syncBonusSave();
            // A reopened modal skipped its read while this write was in flight.
            if ((revision !== bonusRevision || session !== promoSession()) &&
                window.me?.role === 'admin' && $('#promoModal').classList.contains('show')) {
              void loadBonuses();
            }
          }
        };
      }
      function closePromo() {
        bonusRevision++;
        bonusReady = false;
        syncBonusSave();
        weekRevision++;
        weekReady = false;
        setWeekStatus('');
        syncWeekControls();
        $("#promoModal").classList.remove("show");
        syncOverlay();
        window.ztBus?.emit('promo:closed');
      }
      $("#promoClose").onclick = closePromo;

      const promoMutations = new Set();
      $("#pmList").addEventListener("click", async (e) => {
        const t = e.target.closest("[data-pt]"), d = e.target.closest("[data-pd]");
        const button = t || d, id = t?.dataset.pt || d?.dataset.pd;
        if (!button || !id || promoMutations.has(id) || window.me?.role !== 'admin') return;
        if (!t && !confirm("Удалить промокод?")) return;
        const session = promoSession();
        promoMutations.add(id);
        button.disabled = true;
        try {
          await api("/promos/" + encodeURIComponent(id) + (t ? "/toggle" : ""), { method: t ? "POST" : "DELETE" });
          if (session === promoSession()) await loadPromos();
        } catch (e) {
          if (session === promoSession()) {
            toast(e.message, "⚠️");
            await loadPromos();
          }
        } finally {
          promoMutations.delete(id);
          button.disabled = false;
        }
      });

      let promoCreate = null;
      $("#pmCreate").onclick = async () => {
        if (promoCreate || window.me?.role !== 'admin' || !window.USER_TOKEN ||
            !$("#promoModal").classList.contains('show')) return;
        const body = {
          code: $("#pmCode").value,
          kind: $("#pmKind").value,
          value: +$("#pmValue").value || 1,
          days: +$("#pmDays").value || 0,
          maxuses: +$("#pmMax").value || 0,
        };
        const operation = { session: promoSession() };
        promoCreate = operation;
        $("#pmCreate").disabled = true;
        const isCurrent = () => promoCreate === operation && operation.session === promoSession() &&
          $("#promoModal").classList.contains('show');
        try {
          await api("/promos", { method: "POST", body });
          if (!isCurrent()) return;
          if ($("#pmCode").value === body.code) $("#pmCode").value = "";
          loadPromos();
          toast("Промокод создан — делитесь кодом!", "🎟");
        } catch (e) {
          if (isCurrent()) toast(e.message, "⚠️");
        } finally {
          if (promoCreate === operation) {
            promoCreate = null;
            $("#pmCreate").disabled = false;
          }
        }
      };

      let weekRevision = 0, weekReady = false, weekSaving = false;
      let weekSavingTarget = false;
      function setWeekStatus(message, pizzaMonth) {
        for (const [id, monthly] of [['#wpStatus', false], ['#pmStatus', true]]) {
          const node = $(id);
          if (!node) continue;
          const value = pizzaMonth === undefined || pizzaMonth === monthly ? message : '';
          node.textContent = value;
          node.hidden = !value;
        }
      }
      function weekSuccessText(pizzaMonth) {
        return pizzaMonth ? 'Пицца месяца сохранена' : 'Пятничный подарок сохранён';
      }
      function weekIntent() {
        try { return window.adminIntent.read('week-promo'); }
        catch (error) { toast(error.message, '⚠️'); return null; }
      }
      function previewPizza() {
        const name = $('#pmName').value.trim();
        $('#pmPreview').textContent = !$('#pmOn').checked ? 'Акция выключена' :
          name ? '🍕 При заказе двух пицц по 35 см — «' + name + '» 30 см в подарок' : 'Укажите название пиццы';
      }
      $('#pmName').oninput = previewPizza;
      $('#pmOn').onchange = previewPizza;
      function syncWeekControls() {
        const disabled = !weekReady || weekSaving || window.me?.role !== 'admin';
        const pending = weekIntent();
        const monthly = pending && Object.hasOwn(pending.payload, 'pmName');
        for (const id of ['wpText', 'wpThreshold', 'wpGift', 'wpUntil', 'wpPush', 'pmName', 'pmOn']) {
          $('#' + id).disabled = disabled || !!pending;
        }
        $('#pmPreview').hidden = !weekReady;
        $("#wpSave").disabled = disabled || !!monthly;
        $("#pmSave").disabled = disabled || (!!pending && !monthly);
        $("#wpSave").textContent = pending && !monthly ? 'Повторить сохранение акции' : 'Сохранить акцию';
        $("#pmSave").textContent = monthly ? 'Повторить сохранение пиццы' : 'Сохранить пиццу месяца';
      }
      syncWeekControls();
      async function loadWeekPromo(confirmedTarget, replayed = false) {
        if (window.me?.role !== 'admin') return;
        if (weekSaving) {
          setWeekStatus('Сохраняем…', weekSavingTarget);
          return;
        }
        const revision = ++weekRevision, session = promoSession();
        const isCurrent = () => revision === weekRevision && session === promoSession();
        weekReady = false;
        setWeekStatus('');
        syncWeekControls();
        try {
          const d = await api('/admin/weekpromo', { headers: {} });
          if (!isCurrent()) return;
          if (!d || !Object.hasOwn(d, 'weekPromo') || !Object.hasOwn(d, 'pizzaMonth') ||
              (d.weekPromo !== null && typeof d.weekPromo !== 'object') ||
              (d.pizzaMonth !== null && typeof d.pizzaMonth !== 'object')) throw new Error('Некорректная конфигурация акций');
          const pending = weekIntent()?.payload;
          const w = pending && Object.hasOwn(pending, 'text') ? pending : d.weekPromo || {};
          const month = pending && Object.hasOwn(pending, 'pmName') ? { name: pending.pmName, on: pending.pmOn } : d.pizzaMonth || {};
          $("#wpText").value = w.text || "";
          $("#wpThreshold").value = w.threshold || 0;
          $("#wpGift").value = w.gift || "";
          const until = w.until ? new Date(w.until) : null;
          $("#wpUntil").value = until && !Number.isNaN(until.getTime())
            ? [until.getFullYear(), String(until.getMonth()+1).padStart(2,'0'), String(until.getDate()).padStart(2,'0')].join('-') : "";
          $("#pmName").value = month.name || "";
          $("#pmOn").checked = !!month.on;
          previewPizza();
          $("#wpPush").checked = !!(pending && Object.hasOwn(pending, 'text') && pending.push);
          weekReady = true;
          if (pending) {
            setWeekStatus('Повторите исходную операцию без изменений.', Object.hasOwn(pending, 'pmName'));
          } else if (typeof confirmedTarget === 'boolean') {
            setWeekStatus(replayed ? 'Операция подтверждена. Показаны актуальные настройки.' : weekSuccessText(confirmedTarget), confirmedTarget);
          }
        } catch (e) {
          if (isCurrent()) setWeekStatus('Не удалось загрузить акции: ' + e.message);
        } finally {
          if (isCurrent()) syncWeekControls();
        }
      }
      async function saveWeekConfig(pizzaMonth) {
        if (!weekReady || weekSaving || window.me?.role !== 'admin' || $(pizzaMonth ? '#pmSave' : '#wpSave').disabled) return;
        const revision = weekRevision, session = promoSession();
        const isCurrent = () => revision === weekRevision && session === promoSession();
        if (pizzaMonth && $('#pmOn').checked && !$('#pmName').value.trim()) {
          setWeekStatus('Укажите название подарочной пиццы', true);
          $('#pmName').focus();
          return;
        }
        weekSaving = true;
        weekSavingTarget = pizzaMonth;
        let confirmed = false, replayed = false;
        setWeekStatus('Сохраняем…', pizzaMonth);
        syncWeekControls();
        try {
          const body = pizzaMonth ? {
            pmName: $("#pmName").value.trim(), pmOn: $("#pmOn").checked,
          } : {
            text: $("#wpText").value.trim(),
            threshold: +$("#wpThreshold").value || 0,
            gift: $("#wpGift").value.trim(),
            until: $("#wpUntil").value ? new Date($("#wpUntil").value + "T23:59:59").toISOString() : null,
            push: $("#wpPush").checked,
          };
          const result = await window.adminIntent.send('week-promo', '/admin/weekpromo', 'PUT', body);
          confirmed = true;
          replayed = result.replayed === true;
          if (!isCurrent()) return;
          if (!pizzaMonth) $("#wpPush").checked = false;
          if (replayed) {
            // A receipt confirms the old write, not the current configuration.
            weekReady = false;
            setWeekStatus('Обновляем настройки…', pizzaMonth);
          } else {
            setWeekStatus(weekSuccessText(pizzaMonth), pizzaMonth);
          }
          window.refreshDeliveryInfo?.(true).catch(() => {
            if (isCurrent()) setWeekStatus('Сохранено. Не удалось обновить строку, перезагрузите страницу.', pizzaMonth);
          });
        } catch (e) {
          if (isCurrent()) {
            weekReady = false;
            $("#wpPush").checked = false;
            setWeekStatus(e.message + ' · откройте акции заново для сверки и повтора', pizzaMonth);
          }
        } finally {
          weekSaving = false;
          syncWeekControls();
          // Reconcile a replay or a reopened form once the write has settled.
          if ((replayed || !isCurrent()) && window.me?.role === 'admin' &&
              $('#promoModal').classList.contains('show')) {
            const sameSession = session === promoSession();
            void loadWeekPromo(confirmed && sameSession ? pizzaMonth : undefined, replayed && sameSession);
          }
        }
      }
      $("#wpSave").onclick = () => saveWeekConfig(false);
      $("#pmSave").onclick = () => saveWeekConfig(true);

/* ── Ф5.6.2c: ESM-шим: явные window-экспорты для классик-потребителей ── */
let lastPromoSession = promoSession();
window.ztBus?.on('auth:user-changed', () => {
  if (lastPromoSession === promoSession()) return;
  lastPromoSession = promoSession();
  promoCreate = null;
  $('#pmCreate').disabled = false;
  // Hide and invalidate previous reads before resetting the administrative form.
  // Pending operation UUIDs remain account-scoped in adminIntent.
  closePromo();
  for (const [id, value] of Object.entries({
    pmCode: '', pmKind: 'stamp', pmValue: '1', pmDays: '0', pmMax: '0',
    wpText: '', wpThreshold: '0', wpGift: '', wpUntil: '', pmName: '', bzDays: '30'
  })) $('#' + id).value = value;
  $('#wpPush').checked = false;
  $('#pmOn').checked = false;
  $('#pmPreview').textContent = '';
  document.querySelectorAll('[data-bz]').forEach(el => { el.value = '0'; });
  document.querySelectorAll('[data-bzf]').forEach(el => { el.checked = false; });
  guestPromo = null;
  $('#promoBtn').disabled = false;
  $('#promoInput').value = '';
});
window.closePromo = closePromo;
window.loadWeekPromo = loadWeekPromo;
