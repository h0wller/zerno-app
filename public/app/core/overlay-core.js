/* public/app/core/overlay-core.js — Ф5.7: кластер "overlay-core" из legacy-core.js. Top-level = global. */
let histPushed = false;
let histBackPending = false;

function syncOverlay() {
  const ov = document.getElementById("overlay");
  const panel = document.getElementById("panel");
  const cartPanel = document.getElementById("cartPanel");
  if (!ov) return;

  if (window.TgUx && typeof window.TgUx.updateMainButton === "function") {
    window.TgUx.updateMainButton();
  }

  const addrSheet = document.getElementById("addrBookSheet");
  const isCartOpen = !!(cartPanel && cartPanel.classList.contains("open"));
  const isAddrOpen = !!(addrSheet && !addrSheet.hidden && addrSheet.classList.contains("open"));
  const on =
    !!document.querySelector(".modal.show, #ordersModal.show, #redeemPick.show, #orderTrackModal.show") ||
    !!(panel && panel.classList.contains("open")) ||
    isAddrOpen ||
    isCartOpen;
  ov.classList.toggle("show", on);
  document.body.classList.toggle("cart-open", isCartOpen);

  const isMiniApp =
    window.TgUx && typeof window.TgUx.isTg === "function"
      ? window.TgUx.isTg()
      : false;

  try {
    const tg = window.Telegram && window.Telegram.WebApp;
    if (isMiniApp) {
      document.documentElement.classList.toggle("tg-native-back", on);
      window.__tgEvents = window.__tgEvents || {};
      window.__tgEvents.backButtonVisible = on;
      window.__backBtnVisible = on;
    }
    if (tg && tg.BackButton && isMiniApp) {
      if (!tg.BackButton.__zernoBound && window.TgUx && typeof window.TgUx.bindBackButton === "function") {
        window.TgUx.bindBackButton();
      }
      if (on) {
        tg.BackButton.isVisible = true;
        tg.BackButton.show();
      } else {
        tg.BackButton.isVisible = false;
        tg.BackButton.hide();
      }
    }
  } catch (_) {}

  ov.style.pointerEvents = on ? "auto" : "none";
  ov.setAttribute("aria-hidden", on ? "false" : "true");

  // Управление history pushState/back вызывается ТОЛЬКО внутри Telegram Mini App
  if (isMiniApp) {
    if (on && !histPushed && !histBackPending) {
      histPushed = true;
      try {
        history.pushState({ zerno: 1 }, "");
      } catch (e) {
        histPushed = false;
      }
    } else if (!on && histPushed) {
      histPushed = false;
      histBackPending = true;
      try {
        history.back();
      } catch (e) {
        histBackPending = false;
      }
    }
  }
}

addEventListener("popstate", () => {
  // Closing one overlay schedules history.back(). A different overlay can open
  // before popstate fires (e.g. auth -> profile); that delayed event belongs
  // to the previous overlay and must not close the newly opened surface.
  if (histBackPending) {
    histBackPending = false;
    syncOverlay();
    return;
  }
  if (!histPushed) return;
  histPushed = false;
  if (typeof window.TgUx?.closeTop === "function") window.TgUx.closeTop();
});

$("#overlay").onclick = () => {
  closePanel();
  closeEditor();
  closePin();
  closeSetPin();
  closeQRFull();
  closePromo();
  closeDash();
  const cartPanel = document.getElementById("cartPanel");
  if (cartPanel) cartPanel.classList.remove("open");
  if (onboarded || me) closeAuth();
};

addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closePanel();
    closeEditor();
    closePin();
    closeSetPin();
    closeQRFull();
    closePromo();
    closeDash();
    const staffChatModal = document.getElementById("staffChatModal");
    if (staffChatModal && staffChatModal.classList.contains("show") &&
        typeof window.closeStaffChat === "function") {
      window.closeStaffChat();
    }
    $("#chatPanel").classList.remove("open");
    const cartPanel = document.getElementById("cartPanel");
    if (cartPanel) cartPanel.classList.remove("open");
    if (onboarded || me) closeAuth();
  }
});

window.syncOverlay = syncOverlay;

/* TG-UX-OBJECT-PATCH v2 */
(function () {
  const getTg = () =>
    (typeof window !== "undefined" &&
      window.Telegram &&
      window.Telegram.WebApp) ||
    null;

  function isTg() {
    const tg = getTg();
    if (!tg || tg.isStub) return false;
    if (window.__isTgMiniApp) return true;
    return !!(
      (tg.initData && tg.initData.length > 0) ||
      (tg.initDataUnsafe && (tg.initDataUnsafe.query_id || tg.initDataUnsafe.user)) || 
      /tgWebAppData=/.test(location.hash)
    );
  }

function ensureTgEnvironment() {
    if (!isTg()) return;
    const tg = getTg();
    if (tg) {
      try {
        if (typeof tg.ready === "function") tg.ready();
        if (typeof tg.expand === "function") tg.expand();
        if (typeof tg.enableClosingConfirmation === "function") tg.enableClosingConfirmation();
        if (typeof tg.disableVerticalSwipes === "function") tg.disableVerticalSwipes();
      } catch (_) {}
    }

    if (!document.getElementById("tgUxNativeCss")) {
      const st = document.createElement("style");
      st.id = "tgUxNativeCss";
      st.textContent = `
        html.tg-native-main #checkoutBtn { display: none !important; }
      `;
      document.head.appendChild(st);
    }
  }

  function haptic(style = "light") {
    if (!isTg()) return;

    try {
      window.__tgEvents = window.__tgEvents || {};
      if (!Array.isArray(window.__tgEvents.hapticCalls))
        window.__tgEvents.hapticCalls = [];
      window.__tgEvents.hapticCalls.push(style);
    } catch (_) {}

    const tg = getTg();
    if (!tg || !tg.HapticFeedback) return;

    try {
      if (style === "success" || style === "error" || style === "warning") {
        tg.HapticFeedback.notificationOccurred(style);
      } else if (style === "selection") {
        tg.HapticFeedback.selectionChanged();
      } else {
        const allowed = ["light", "medium", "heavy", "rigid", "soft"];
        tg.HapticFeedback.impactOccurred(
          allowed.includes(style) ? style : "light"
        );
      }
    } catch (_) {}
  }

  function getCartSummary() {
    const list =
      typeof window.cart !== "undefined" && Array.isArray(window.cart)
        ? window.cart
        : [];
    const count = list.reduce((acc, c) => acc + (Number(c.qty) || 1), 0);

    let total = 0;
    if (typeof window.totalsNow === "function") {
      try {
        const t = window.totalsNow();
        if (t && Number(t.total) > 0) total = Number(t.total);
      } catch (_) {}
    }
    if (!total) {
      const el = document.getElementById("cartTotal");
      if (el) {
        total = Number(String(el.textContent || "").replace(/\D/g, "")) || 0;
      }
    }
    if (!total) {
      total = list.reduce(
        (acc, c) => acc + (Number(c.price) || 0) * (Number(c.qty) || 1),
        0
      );
    }
    return { count, total };
  }

  function updateMainButton() {
    const root = document.documentElement;
    if (!isTg()) {
      root.classList.remove("tg-cart-open", "tg-native-main");
      return;
    }
    const cartPanel = document.getElementById("cartPanel");
    const isCartOpen = !!(cartPanel && cartPanel.classList.contains("open"));
    root.classList.toggle("tg-cart-open", isCartOpen);

    const tg = getTg();
    const mb = tg && tg.MainButton;
    if (!mb) {
      root.classList.remove("tg-native-main");
      return;
    }
    const { count, total } = getCartSummary();
    const shouldShow = isCartOpen && count > 0 && total > 0;

    bindMainButton();
    if (shouldShow) {
      root.classList.add("tg-native-main");
      const isDeliv =
        typeof window.brand !== "undefined" && window.brand === "delivery";
      const btnColor = isDeliv ? "#C03B2A" : "#123A6B";
      const text = `Оформить заказ · ${total.toLocaleString("ru-RU")} ₽`;

      try {
        if (typeof mb.setParams === "function") {
          mb.setParams({
            text: text,
            color: btnColor,
            text_color: "#FFFFFF",
            is_active: true,
            is_visible: true,
          });
        } else {
          mb.setText(text);
          mb.show();
        }
      } catch (_) {}
    } else {
      root.classList.remove("tg-native-main");
      try {
        mb.hide();
      } catch (_) {}
    }
  }

  function closeTop() {
    haptic("light");

    // Native dialogs are in the browser's top layer, above CSS z-index.
    const dialogs = document.querySelectorAll("dialog[open]");
    if (dialogs.length) {
      dialogs[dialogs.length - 1].close();
      syncOverlay();
      return;
    }

    const addrSheet = document.getElementById("addrBookSheet");
    if (addrSheet && !addrSheet.hidden && addrSheet.classList.contains("open")) {
      window.AddressBook?.close();
      syncOverlay();
      return;
    }

    // Selector-list order is not paint order. For body-level modals use the
    // computed stacking level, with later DOM siblings winning equal levels.
    let top = null;
    let topZ = -Infinity;
    for (const modal of document.querySelectorAll(".modal.show, #ordersModal.show, #redeemPick.show")) {
      const z = Number.parseInt(getComputedStyle(modal).zIndex, 10) || 0;
      if (z >= topZ) { top = modal; topZ = z; }
    }
    if (top) {
      const closeById = {
        authModal: window.closeAuth,
        emModal: window.closeEditor,
        pinModal: window.closePin,
        setPinModal: window.closeSetPin,
        qrModal: window.closeQRFull,
        promoModal: window.closePromo,
        dashModal: window.closeDash,
        staffChatModal: window.closeStaffChat,
        settingsModal: window.closeProfileSettings,
        ordersModal: window.closeOrdersModal,
        orderTrackModal: window.closeOrderTrackModal,
        redeemPick: window.closeRedeemPicker,
      };
      const close = closeById[top.id];
      if (typeof close === "function") close();
      return;
    }

    if (document.getElementById("cartPanel")?.classList.contains("open")) {
      window.closeCartPanel();
    } else if (document.getElementById("panel")?.classList.contains("open")) {
      window.closePanel();
    } else if (document.getElementById("chatPanel")?.classList.contains("open")) {
      document.getElementById("chatClose")?.click();
      syncOverlay();
    } else {
      syncOverlay();
    }
  }

  function bindBackButton() {
    try {
      const tg = getTg();
      if (tg && tg.BackButton && !tg.BackButton.__zernoBound) {
        tg.BackButton.__zernoBound = true;
        const onBackClick = function () {
          closeTop();
        };
        if (typeof tg.BackButton.onClick === "function") {
          tg.BackButton.onClick(onBackClick);
        } else if (typeof tg.BackButton.onEvent === "function") {
          tg.BackButton.onEvent("clicked", onBackClick);
        }
      }
    } catch (_) {}
  }

  const TgUx = {
    isTg: isTg,
    closeTop: closeTop,
    bindBackButton: bindBackButton,
    success: () => haptic("success"),
    impact: (style = "light") => haptic(style),
    haptic: (style = "light") => haptic(style),
    notify: (type = "success") => haptic(type),
    syncMainButton: updateMainButton,
    updateMainButton: updateMainButton,
    sync: function () {
      if (typeof window.syncOverlay === "function") window.syncOverlay();
      updateMainButton();
    },
  };

  window.TgUx = TgUx;

  function bindMainButton() {
    try {
      const tg = getTg();
      if (tg && !tg.isStub && tg.MainButton && !tg.MainButton.__zernoBound) {
        tg.MainButton.__zernoBound = true;
        const onMainClick = function () {
          haptic("medium");
          const btn = document.getElementById("checkoutBtn");
          if (btn) btn.click();
        };
        if (typeof tg.MainButton.onClick === "function") {
          tg.MainButton.onClick(onMainClick);
        } else if (typeof tg.MainButton.onEvent === "function") {
          tg.MainButton.onEvent("clicked", onMainClick);
        }
      }
    } catch (_) {}
  }
  bindMainButton();

  document.addEventListener(
    "click",
    function (e) {
      if (!isTg()) return;
      const t = e.target;
      if (!t || typeof t.closest !== "function") return;

      if (
        t.closest(
          ".qty button, [data-step], .step, [data-act], [data-ci], .ac-step, #deliveryRail button, #brandSeg button, .rail button, .tabs button, [data-brand]"
        )
      ) {
        haptic("light");
        return;
      }

      if (
        t.closest(
          "[data-add], .addBtn, .cta, [data-addon], [data-addon-id], #deliveryGrid .card .cta, #deliveryGrid .opts .opt-btn, .cfoot button"
        )
      ) {
        haptic("medium");
        return;
      }
    },
    true
  );

  if (typeof window.toast === "function") {
    const rawToast = window.toast;
    window.toast = function (msg, icon) {
      if (isTg()) {
        if (
          icon === "🎉" ||
          icon === "✅" ||
          (msg && /оформлен|успешно|принят|сохранен/i.test(msg))
        ) {
          haptic("success");
        } else if (
          icon === "⚠️" ||
          icon === "⛔" ||
          (msg && /ошибка|не удалось/i.test(msg))
        ) {
          haptic("warning");
        }
      }
      return rawToast.apply(this, arguments);
    };
  }

  function initTgEnvironment() {
    ensureTgEnvironment();
    updateMainButton();

    const obsTarget = document.getElementById("cartPanel");
    if (obsTarget && typeof MutationObserver !== "undefined") {
      const obs = new MutationObserver(() => {
        if (typeof window.syncOverlay === "function") window.syncOverlay();
        updateMainButton();
      });
      obs.observe(obsTarget, {
        attributes: true,
        attributeFilter: ["class"],
        childList: true,
        subtree: true,
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initTgEnvironment);
  } else {
    initTgEnvironment();
  }
})();

(function () {
  var NEED = [
    "haptic",
    "success",
    "notify",
    "sync",
    "updateMainButton",
    "syncMainButton",
    "closeTop",
    "isTg",
  ];
  function noop() {}
  function ensure() {
    window.TgUx = window.TgUx || {};
    NEED.forEach(function (k) {
      if (typeof window.TgUx[k] !== "function") window.TgUx[k] = noop;
    });
  }
  ensure();
  document.addEventListener("DOMContentLoaded", ensure);
  window.addEventListener("load", ensure);
})();
