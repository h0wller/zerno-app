/* public/app/core/catalog.js — Ф5.7: кластер "catalog" из legacy-core.js (вербатим, порядок сохранён). Top-level = global. */
"use strict";

      /* Stop-list writes own only availability, never a full catalog snapshot. */
      const stopListPending = new Map();
      const catalogSession = () => JSON.stringify([window.__authSessionRevision || 0, window.USER_TOKEN || null, window.me?.id ?? null, window.me?.role ?? null]);
      function isStopListPending(id) {
        return stopListPending.get(String(id))?.session === catalogSession();
      }
      async function changeStopList(product, control, section) {
        const id = String(product.id);
        const existing = stopListPending.get(id);
        if (!window.canToggleStopList?.(section) || existing?.session === catalogSession()) {
          control.checked = existing?.session === catalogSession() ? !!existing.on : !!product.on;
          control.disabled = !!existing && existing.session === catalogSession();
          return;
        }
        const operation = { session: catalogSession(), on: control.checked ? 1 : 0 };
        const isCurrent = () => stopListPending.get(id) === operation && operation.session === catalogSession();
        stopListPending.set(id, operation);
        control.disabled = true;
        const render = () => {
          if (window.brand !== section) return;
          if (section === 'coffee') window.renderMenu?.();
          else window.renderDeliveryMenu?.();
        };
        try {
          const result = await api('/menu/' + encodeURIComponent(id), { method: 'PUT', body: { on: operation.on } });
          if (!isCurrent()) return;
          if (result?.ok !== true || String(result.id) !== id || ![0, 1].includes(result.on)) throw new Error('Некорректный ответ стоп-листа');
          for (const pool of [window.MENU, window.DMENU]) {
            if (!Array.isArray(pool)) continue;
            const item = pool.find(entry => String(entry.id) === id);
            if (item) item.on = result.on;
          }
          toast(result.on ? '«' + esc(product.name) + '» снова в меню' : '«' + esc(product.name) + '» → стоп-лист', result.on ? '✅' : '⛔');
        } catch (error) {
          if (!isCurrent()) return;
          toast('Не удалось подтвердить стоп-лист: ' + error.message + ' · сверяем меню', '⚠️');
          if (section === 'coffee') await window.loadMenu?.();
          else await window.loadDelivery?.();
        } finally {
          if (stopListPending.get(id) === operation) {
            stopListPending.delete(id);
            if (operation.session === catalogSession()) {
              const pool = section === 'coffee' ? window.MENU : window.DMENU;
              const item = Array.isArray(pool) && pool.find(entry => String(entry.id) === id);
              control.checked = !!(item || product).on;
              control.disabled = false;
              render();
            }
          }
        }
      }
      window.isStopListPending = isStopListPending;
      window.changeStopList = changeStopList;

      /* ── меню ── */
      async function loadMenu(options) {
        var requestedBrand = options && options.expectedBrand;
        var requestedRole = options && options.expectedRole;
        const session = catalogSession();
        try {
          const isStaffRequest = !!(me && ["admin", "cashier", "dispatch"].indexOf(me.role) !== -1);
          const r = await api(isStaffRequest ? "/menu/all" : "/menu");
          if (session !== catalogSession() || (requestedBrand && window.brand !== requestedBrand) ||
              (requestedRole && (!me || me.role !== requestedRole)) ||
              (!isStaffRequest && me && ["admin", "cashier", "dispatch"].indexOf(me.role) !== -1)) return false;
          MENU = r.items;
          meta.updatedAt = r.updatedAt;
          renderUpd();
          if (!options || options.render !== false) renderMenu();
          return true;
        } catch (e) {
          if (session === catalogSession()) toast(e.message, "⚠️");
          return false;
        }
      }

      let modeSegBound = false;
      function renderModes() {
        const role = me ? me.role : "guest";
        const btns = [{ m: "guest", l: "Гость" }];
        if (role === "cashier" || role === "admin")
          btns.push({ m: "cashier", l: "Кассир" });
        if (role === "dispatch" || role === "cashier" || role === "admin")
          btns.push({ m: "orders", l: "Заказы" });
        if (role === "admin") btns.push({ m: "admin", l: "Админ" });
        const seg = $("#modeSeg");
        seg.innerHTML = btns
          .map(
            (b) =>
              `<button data-mode="${b.m}" class="${mode === b.m ? "on" : ""}">${b.l}</button>`,
          )
          .join("");
        seg.hidden = btns.length < 2;
        if (!modeSegBound) {
          modeSegBound = true;
          seg.addEventListener("click", (e) => {
            const b = e.target.closest("[data-mode]");
            if (b) window.setMode(b.dataset.mode);
          });
        }
      }
      
/* ── Ф5.6.2b: ESM-шим: явные window-экспорты для классик-потребителей ── */
window.loadMenu = loadMenu;
window.renderModes = renderModes;
