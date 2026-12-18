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
        return pizzaMonth ? 'Настройки подарка сохранены' : 'Объявление сохранено';
      }
      function weekIntent() {
        try { return window.adminIntent.read('week-promo'); }
        catch (error) { toast(error.message, '⚠️'); return null; }
      }
      let publishedPizza = null, publishedNotice = null, showPublished = false;
      function pizzaDraft() {
        return { name: $('#pmName').value.trim(), on: !!$('#pmOn').checked };
      }
      const thresholdInput = $('#wpThreshold');
      function noticeDraft() {
        const date = $('#wpUntil').value;
        return {
          text: $('#wpText').value.trim(), gift: $('#wpGift').value.trim(),
          threshold: Number(thresholdInput.value) || 0,
          until: date ? new Date(date + 'T23:59:59').toISOString() : null,
        };
      }
      function noticeDate(until) {
        const d = new Date(until);
        return until && !Number.isNaN(d.getTime())
          ? [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-') : '';
      }
      function fillNotice(w, push = false) {
        $('#wpText').value = w.text || '';
        $('#wpGift').value = w.gift || '';
        thresholdInput.value = w.threshold || 0;
        $('#wpUntil').value = noticeDate(w.until);
        $('#wpPush').checked = push;
        $('#wpOptions').open = !!(w.gift || w.until || w.threshold);
      }
      function fillPizza(m) {
        $('#pmName').value = m.name || '';
        $('#pmOn').checked = !!m.on;
      }
      function activeNotice(w) {
        return !!w.text && (!w.until || new Date(w.until).getTime() >= Date.now());
      }
      function offerState(id, label, active) {
        const node = $(id);
        node.textContent = label;
        node.dataset.live = active ? 'yes' : 'no';
      }
      function previewOffers() {
        if (!weekReady) {
          $('#pmPreview').textContent = '';
          $('#previewLabel').textContent = 'Бегущая строка';
          for (const id of ['#pmState','#wpState','#pmUndo','#wpUndo','#wpClear','#previewSwitch']) $(id).hidden = true;
          return;
        }
        const pizza = pizzaDraft(), notice = noticeDraft();
        const pizzaChanged = pizza.name !== publishedPizza.name || pizza.on !== publishedPizza.on;
        const noticeChanged = notice.text !== publishedNotice.text || notice.gift !== publishedNotice.gift ||
          notice.threshold !== publishedNotice.threshold || noticeDate(notice.until) !== noticeDate(publishedNotice.until);
        const changed = pizzaChanged || noticeChanged;
        if (!changed) showPublished = false;
        const locked = weekSaving || !!weekIntent();
        $('#pmState').hidden = $('#wpState').hidden = false;
        const pizzaLive = publishedPizza.on && !!publishedPizza.name;
        const noticeLive = activeNotice(publishedNotice);
        offerState('#pmState', pizzaChanged ? 'Изменено' : pizzaLive ? 'Активна' : 'Выключена', !pizzaChanged && pizzaLive);
        offerState('#wpState', noticeChanged ? 'Изменено' : noticeLive ? 'В эфире' : publishedNotice.text ? 'Истекло' : 'Скрыто', !noticeChanged && noticeLive);
        $('#pmUndo').hidden = locked || !pizzaChanged;
        $('#wpClear').hidden = locked || !notice.text;
        $('#wpPush').disabled = locked || !activeNotice(notice);
        if (!locked && !activeNotice(notice)) $('#wpPush').checked = false;
        $('#wpUndo').hidden = locked || !(noticeChanged || $('#wpPush').checked);
        $('#previewSwitch').hidden = !changed;
        $('#previewSwitch').textContent = showPublished ? 'Черновик' : 'На сайте';
        $('#previewLabel').textContent = changed && !showPublished ? 'Черновик строки' : 'Сейчас в строке';
        const m = showPublished ? publishedPizza : pizza;
        const w = showPublished || !noticeChanged ? publishedNotice : notice;
        renderOfferText(m, w);
      }
      function renderOfferText(m, w) {
        const messages = [];
        if (activeNotice(w)) messages.push('🎁 ' + w.text);
        if (m.on && m.name) messages.push('🍕 При заказе двух пицц по 35 см — «' + m.name + '» 30 см в подарок');
        $('#pmPreview').textContent = messages.join('  •  ') || 'В строке только информация о доставке';
      }
      function edited(monthly) {
        if (!weekReady || weekSaving || weekIntent()) return;
        showPublished = false;
        const status = $(monthly ? '#pmStatus' : '#wpStatus');
        status.textContent = '';
        status.hidden = true;
        previewOffers();
      }
      $('#previewSwitch').onclick = () => { showPublished = !showPublished; previewOffers(); };
      $('#pmName').oninput = $('#pmOn').onchange = () => edited(true);
      for (const id of ['#wpText','#wpGift','#wpThreshold','#wpUntil','#wpPush']) $(id).oninput = () => edited(false);
      $('#pmUndo').onclick = () => { fillPizza(publishedPizza); edited(true); $('#pmName').focus(); };
      $('#wpUndo').onclick = () => { fillNotice(publishedNotice); edited(false); $('#wpText').focus(); };
      $('#wpClear').onclick = () => {
        fillNotice({});
        edited(false);
        $('#wpText').focus();
        setWeekStatus('Сохраните, чтобы убрать объявление и связанный подарок.', false);
      };
      function syncWeekControls() {
        const disabled = !weekReady || weekSaving || window.me?.role !== 'admin';
        const pending = weekIntent();
        const monthly = pending && Object.hasOwn(pending.payload, 'pmName');
        for (const id of ['wpText', 'wpThreshold', 'wpGift', 'wpUntil', 'wpPush', 'pmName', 'pmOn']) {
          $('#' + id).disabled = disabled || !!pending;
        }
        previewOffers();
        $("#wpSave").disabled = disabled || !!monthly;
        $("#pmSave").disabled = disabled || (!!pending && !monthly);
        $("#wpSave").textContent = pending && !monthly ? 'Повторить сохранение акции' : 'Сохранить объявление';
        $("#pmSave").textContent = monthly ? 'Повторить сохранение пиццы' : 'Сохранить подарок';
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
          const current = d.weekPromo || {};
          publishedPizza = { name: d.pizzaMonth?.name || '', on: !!d.pizzaMonth?.on };
          publishedNotice = { text: current.text || '', gift: current.gift || '', threshold: Number(current.threshold) || 0, until: current.until || null };
          showPublished = false;
          fillNotice(w, !!(pending && Object.hasOwn(pending, 'text') && pending.push));
          fillPizza(month);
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
        if (!pizzaMonth && !weekIntent() && Number(thresholdInput.value) < 0) {
          $('#wpOptions').open = true;
          setWeekStatus('Порог не может быть отрицательным.', false);
          thresholdInput.focus();
          return;
        }
        if (!pizzaMonth && !weekIntent() && $('#wpText').value.trim() && !activeNotice(noticeDraft())) {
          $('#wpOptions').open = true;
          setWeekStatus('Выберите сегодняшнюю или более позднюю дату.', false);
          $('#wpUntil').focus();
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
          } : { ...noticeDraft(), push: $("#wpPush").checked };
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
            if (pizzaMonth) publishedPizza = { name: body.pmName, on: body.pmOn };
            else publishedNotice = body;
            showPublished = false;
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
  publishedPizza = publishedNotice = null;
  document.querySelectorAll('[data-bz]').forEach(el => { el.value = '0'; });
  document.querySelectorAll('[data-bzf]').forEach(el => { el.checked = false; });
  guestPromo = null;
  $('#promoBtn').disabled = false;
  $('#promoInput').value = '';
});
window.closePromo = closePromo;
window.loadWeekPromo = loadWeekPromo;
