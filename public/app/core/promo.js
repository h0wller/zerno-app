/* public/app/core/promo.js — Ф5.7: кластер "promo" из legacy-core.js (вербатим, порядок сохранён). Top-level = global. */
/* ── промокоды ── */
      $("#promoBtn").onclick = async () => {
        const code = $("#promoInput").value.trim();
        if (!code) return toast("Введите промокод", "🎟");
        try {
          const r = await api("/promo/redeem", {
            method: "POST",
            body: { code },
          });
          me = r.customer;
          renderBonus();
          renderProfile();
          confetti();
          toast(r.msg, "🎉");
          $("#promoInput").value = "";
        } catch (e) {
          toast(e.message, "⚠️");
        }
      };

      $("#promoToggle").onclick = () => {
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
      async function loadBonuses() {
        if (!bonusButton || bonusSaving) return;
        const revision = ++bonusRevision, session = promoSession();
        bonusReady = false;
        syncBonusSave();
        try {
          const d = await api("/admin/bonuses");
          if (revision !== bonusRevision || session !== promoSession()) return;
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
            await api("/admin/bonuses", {
              method: "PUT",
              body: { kinds: kinds, days: +$("#bzDays").value || 30 },
            });
            if (session === promoSession() && revision === bonusRevision) toast("Бонусы сохранены", "🎁");
          } catch (e) {
            if (session === promoSession() && revision === bonusRevision) {
              bonusReady = false;
              toast(e.message + ' · откройте настройки заново перед сохранением', "⚠️");
            }
          } finally {
            bonusSaving = false;
            syncBonusSave();
          }
        };
      }
      function closePromo() {
        bonusRevision++;
        bonusReady = false;
        syncBonusSave();
        $("#promoModal").classList.remove("show");
        syncOverlay();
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

      $("#pmCreate").onclick = async () => {
        const body = {
          code: $("#pmCode").value,
          kind: $("#pmKind").value,
          value: +$("#pmValue").value || 1,
          days: +$("#pmDays").value || 0,
          maxuses: +$("#pmMax").value || 0,
        };
        try {
          await api("/promos", { method: "POST", body });
          $("#pmCode").value = "";
          loadPromos();
          toast("Промокод создан — делитесь кодом!", "🎟");
        } catch (e) {
          toast(e.message, "⚠️");
        }
      };

      async function loadWeekPromo() {
        try {
          const d = await fetch(API_BASE + "/api/delivery/info").then((r) =>
            r.json(),
          );
          const w = d.weekPromo || {};
          $("#wpText").value = w.text || "";
          $("#wpThreshold").value = w.threshold || 0;
          $("#wpGift").value = w.gift || "";
          $("#wpUntil").value = w.until ? w.until.slice(0, 10) : "";
          $("#pmName").value = (d.pizzaMonth && d.pizzaMonth.name) || "";
          $("#pmOn").checked = !!d.pizzaMonth;
        } catch (e) {}
      }

      $("#wpSave").onclick = async () => {
        try {
          await api("/admin/weekpromo", {
            method: "PUT",
            body: {
              text: $("#wpText").value.trim(),
              threshold: +$("#wpThreshold").value || 0,
              gift: $("#wpGift").value.trim(),
              until: $("#wpUntil").value
                ? new Date($("#wpUntil").value + "T23:59:59").toISOString()
                : null,
              push: $("#wpPush").checked,
            },
          });
          $("#wpPush").checked = false;
          toast("Пятничный подарок сохранён", "🍕");
          loadDelivery();
        } catch (e) {
          toast(e.message, "⚠️");
        }
      };

      $("#pmSave").onclick = async () => {
        try {
          await api("/admin/weekpromo", {
            method: "PUT",
            body: {
              pmName: $("#pmName").value.trim(),
              pmOn: $("#pmOn").checked,
            },
          });
          toast("Пицца месяца сохранена", "🍕");
          loadDelivery();
        } catch (e) {
          toast(e.message, "⚠️");
        }
      };

      
/* ── Ф5.6.2c: ESM-шим: явные window-экспорты для классик-потребителей ── */
let lastPromoSession = promoSession();
window.ztBus?.on('auth:user-changed', () => {
  if (lastPromoSession === promoSession()) return;
  lastPromoSession = promoSession();
  closePromo();
});
window.closePromo = closePromo;
window.loadWeekPromo = loadWeekPromo;
