/* public/app/order-tracking.js — подтверждение и live tracking гостевого заказа */
import { restoreOrderItems } from './core/order-reorder.js';
(function () {
  "use strict";

  /* ── Спринт 3, Задача 3: Модалка подтверждения и Live Tracking заказа ── */
  var trackPollTimer = null;
  var activeTrackOrder = null;
  var trackGeneration = 0;
  var trackReturnFocus = null;
  var lastTrackRefreshAt = null;

  function updateTrackFreshness(stale) {
    var modal = document.getElementById("orderTrackModal");
    var notice = modal && modal.querySelector("[data-ot-freshness]");
    if (!notice) return;
    if (!stale) {
      notice.hidden = true;
      notice.textContent = "";
      return;
    }
    var last = lastTrackRefreshAt === null ? "" : " Последнее обновление: " +
      new Date(lastTrackRefreshAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) + ".";
    var message = "Не удалось обновить статус. Показаны последние известные данные." + last;
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = false;
  }

  // Layer 3: order-tracking owns the layout of its item/modifier/price rows.
  // Keep the text column shrinkable and the amount in a dedicated no-wrap column.
  function installOrderTrackingStyles() {
    var styleId = "orderTrackingLayoutStyles";
    if (document.getElementById(styleId)) return;

    var style = document.createElement("style");
    style.id = styleId;
    style.textContent = `
      #orderTrackModal .ot-item-row {
        align-items: flex-start;
        gap: 12px;
        min-width: 0;
      }

      #orderTrackModal .ot-item-row > span {
        flex: 1 1 0%;
        min-width: 0;
        overflow-wrap: anywhere;
        line-height: 1.4;
      }

      #orderTrackModal .ot-item-row > b {
        flex: 0 0 auto;
        margin-left: auto;
        white-space: nowrap;
        line-height: 1.4;
        font-variant-numeric: tabular-nums;
      }

      #orderTrackModal .ot-item-modifier {
        display: block;
        margin-top: 3px;
        color: var(--soft, #586470);
        font-size: 11.5px;
        line-height: 1.35;
      }
    `;
    document.head.appendChild(style);
  }

  installOrderTrackingStyles();

  function statusStepIndex(status, isPickup) {
    if (status === "cancel") return -1;
    if (status === "done") return isPickup ? 3 : 4;
    if (status === "cook") return 2;
    if (status === "accept") return 1;
    if (!isPickup && status === "way") return 3;
    return 0;
  }

  function trackingSignature(order) {
    return JSON.stringify({
      id: order.id,
      no: order.no,
      status: order.status,
      eta: order.eta,
      slot: order.slot,
      is_preorder: order.is_preorder,
      method: order.method,
      place: order.place,
      addr: order.addr,
      items: order.items,
      gifts: order.gifts,
      discount: order.discount,
      discount_label: order.discount_label,
      fee: order.fee,
      total: order.total,
      pay: order.pay
    });
  }


  function openDeliveryChat() {
    var chatState = window.chatState;
    if (chatState) {
      if (typeof chatState.setChosenSupportCtx === "function") chatState.setChosenSupportCtx("delivery");
      if (typeof chatState.setSupportPending === "function") chatState.setSupportPending(false);
      if (typeof chatState.setChatCtx === "function") chatState.setChatCtx("delivery");
    }
    document.body.classList.remove("support-pending");
    if (typeof window.hideSupportOverlay === "function") window.hideSupportOverlay();

    var chatPanel = document.getElementById("chatPanel");
    if (chatPanel) chatPanel.classList.add("open");
    var chatFab = document.getElementById("chatFab");
    if (chatFab) chatFab.classList.add("open");
    var orderNo = activeTrackOrder && (activeTrackOrder.no || activeTrackOrder.id);
    closeOrderTrackModal();

    if (typeof window.setBotName === "function") window.setBotName();
    if (typeof window.reloadChatThread === "function") window.reloadChatThread();

    var input = document.getElementById("chatInput");
    if (input) {
      input.value = "Здравствуйте! У меня вопрос по заказу" +
        (orderNo ? " №" + orderNo : "") + ".";
      input.focus();
    }
  }

  async function repeatTrackedOrder() {
    var order = activeTrackOrder;
    var generation = trackGeneration;
    var sessionRevision = window.__authSessionRevision;
    if (!order || !Array.isArray(order.items)) return;
    if ((!Array.isArray(window.DMENU) || !window.DMENU.length) &&
        order.items.some(function (item) { return item.opt && !Number.isInteger(item.oi); }) &&
        typeof window.loadDelivery === "function") {
      await window.loadDelivery();
    }
    if (generation !== trackGeneration || sessionRevision !== window.__authSessionRevision) return;
    var repeatedItems = restoreOrderItems(order.items, window.DMENU);
    if (repeatedItems.some(function (item) { return item.opt && item.oi < 0; })) {
      window.toast("Не удалось восстановить вариант одной из позиций. Проверьте меню и повторите заказ.", "⚠️");
      return;
    }
    if (typeof window.replaceCartItems !== "function") {
      window.toast("Корзина ещё загружается. Повторите попытку.", "⚠️");
      return;
    }
    window.replaceCartItems(repeatedItems);
    if (typeof window.cartFabShow === "function") window.cartFabShow();
    var cartPanel = document.getElementById("cartPanel");
    if (cartPanel) cartPanel.classList.add("open");
    closeOrderTrackModal();
    window.toast("Заказ добавлен в корзину", "🛒");
  }

  function handleTrackModalClick(event) {
    var target = event.target;
    if (target === event.currentTarget || target.closest("[data-ot-close]")) {
      closeOrderTrackModal();
    } else if (target.closest("[data-ot-chat]")) {
      openDeliveryChat();
    } else if (target.closest("[data-ot-repeat]")) {
      repeatTrackedOrder().catch(function () { window.toast('Не удалось повторить заказ. Попробуйте ещё раз.', '⚠️'); });
    }
  }

  var lastRenderedSignature = '';

  function renderTrackModalContent(order) {
    if (!order) return false;
    activeTrackOrder = order;
    var signature = trackingSignature(order);
    var modal = document.getElementById("orderTrackModal");
    if (modal && signature === lastRenderedSignature) return false;
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "orderTrackModal";
      modal.className = "modal";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-labelledby", "orderTrackTitle");
      document.body.appendChild(modal);
      modal.addEventListener("click", handleTrackModalClick);
      modal.addEventListener("keydown", function (event) {
        if (event.key === "Tab" && typeof window.trapModalFocus === "function") {
          window.trapModalFocus(event, modal, 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
        }
      });
    }
    var focusedAction = null;
    if (modal.classList.contains("show") && modal.contains(document.activeElement)) {
      focusedAction = ["data-ot-close", "data-ot-chat", "data-ot-repeat"].find(function (attr) {
        return document.activeElement.hasAttribute(attr);
      });
    }

    lastRenderedSignature = signature;
    var isPickup = order.method === "pickup";
    var status = order.status || "new";
    var canceled = status === "cancel";
    var stepIdx = statusStepIndex(status, isPickup);
    var steps = isPickup
      ? [
          { l: "Оформлен", ic: "📝" },
          { l: "Подтверждён", ic: "✅" },
          { l: "Готовится", ic: "🔥" },
          { l: "Выдан", ic: "🛍" }
        ]
      : [
          { l: "Оформлен", ic: "📝" },
          { l: "Принят", ic: "✅" },
          { l: "Готовится", ic: "🔥" },
          { l: "Курьер в пути", ic: "🛵" },
          { l: "Доставлен", ic: "✅" }
        ];

    var statusLabels = {
      new: "📝 Заказ оформлен, ожидает подтверждения",
      accept: "✅ Заказ подтверждён",
      cook: isPickup ? "🔥 Заказ готовится к самовывозу" : "🔥 Заказ готовится",
      way: "🛵 Курьер выехал",
      done: isPickup ? "✅ Заказ выдан" : "🏁 Заказ выполнен",
      cancel: "❌ Заказ отменён"
    };

    var stepsHtml = steps.map(function (step, index) {
      var cls = canceled ? "" : (index < stepIdx ? "done" : (index === stepIdx ? "active" : ""));
      return '<div class="ot-step ' + cls + '"' + (index === stepIdx ? ' aria-current="step"' : '') + '>' +
        '<div class="ot-dot">' + step.ic + "</div>" +
        '<span class="ot-lbl">' + step.l + "</span>" +
      "</div>";
    }).join("");

    var itemsList = Array.isArray(order.items) ? order.items : [];
    var itemsHtml = itemsList.map(function (item) {
      var qty = Math.max(1, Number(item.qty) || 1);
      var modifiers = Array.isArray(item.modifiers) ? item.modifiers : [];
      var modifiersSum = modifiers.reduce(function (sum, modifier) {
        return sum + (Number(modifier.price) || 0);
      }, 0);
      var itemTotal = ((Number(item.price) || 0) + modifiersSum) * qty;
      var details = (item.opt ? " (" + window.esc(item.opt) + ")" : "") + " × " + qty;
      var modifierHtml = modifiers.map(function (modifier) {
        return '<small class="ot-item-modifier">+ ' + window.esc(modifier.name || "Добавка") +
          ' · ' + window.fmt(Number(modifier.price) || 0) + "</small>";
      }).join("");
      return '<div class="ot-item-row"><span>' + window.esc(item.name || "Позиция") +
        details + modifierHtml + '</span><b>' + window.fmt(itemTotal) + "</b></div>";
    }).join("");

    var gifts = Array.isArray(order.gifts) ? order.gifts : [];
    var giftsHtml = gifts.map(function (gift) {
      var qty = Math.max(1, Number(gift.qty) || 1);
      return '<div class="ot-item-row ot-gift-row"><span>🎁 ' +
        window.esc(gift.name || "Подарок") + " × " + qty + '</span><b>0 ₽</b></div>';
    }).join("");

    var fee = Number(order.fee) || 0;
    var discount = Number(order.discount) || 0;
    var totalVal = Number(order.total ?? order.sum) || 0;
    var destination = isPickup
      ? "🛍 Самовывоз · Советская, 38А"
      : "🚗 Доставка" + (order.place ? " · " + window.esc(order.place) : "") +
        (order.addr ? ", " + window.esc(order.addr) : "");
    var schedule = order.is_preorder && order.slot && order.slot !== "asap"
      ? "⏰ Предзаказ · " + window.esc(order.slot)
      : (isPickup ? "⏰ Время самовывоза согласуется с заведением" : (status === "new" ? "⏰ Время уточним после подтверждения" : "⏰ Время доставки уточняется заведением"));
    var etaHtml = order.eta
      ? '<div class="ot-live-note">🕒 Обновлённое время: ' + window.esc(order.eta) + "</div>"
      : "";
    var cancelHtml = canceled
      ? '<div class="ot-cancel-note" role="status">Заказ отменён. Оплата и возврат средств уточняются у заведения.</div>'
      : "";

    modal.innerHTML =
      '<div class="modal-card ot-card">' +
        '<button type="button" class="mclose" data-ot-close aria-label="Закрыть">✕</button>' +
        '<div class="ot-head-badge">' + (statusLabels[status] || statusLabels.new) + "</div>" +
        '<h3 id="orderTrackTitle" class="ot-title">Заказ #' + window.esc(order.no || order.id || "—") + "</h3>" +
        '<div class="msub">' + destination + "<br>" + schedule + "</div>" +
        '<div class="msub" data-ot-freshness role="status" aria-live="polite" hidden></div>' +
        etaHtml + cancelHtml +
        (canceled ? "" : '<div class="ot-progress" data-method="' + (isPickup ? "pickup" : "delivery") + '" data-step-idx="' + stepIdx + '">' + stepsHtml + "</div>") +
        '<div class="ot-items-box">' +
          (itemsHtml || '<div class="ot-item-row"><span>Состав заказа сохранён</span></div>') +
          giftsHtml +
          (fee > 0 ? '<div class="ot-total-row"><span>Доставка:</span><b>' + window.fmt(fee) + "</b></div>" : "") +
          (discount > 0 ? '<div class="ot-total-row"><span>' + window.esc(order.discount_label || "Скидка") + ': −' + window.fmt(discount) + "</span></div>" : "") +
          '<div class="ot-total-row"><span>Оплата · ' + (order.pay === "cash" ? "наличные" : "картой при получении") + "</span></div>" +
          '<div class="ot-total-row"><span>Итого:</span><b>' + window.fmt(totalVal) + "</b></div>" +
        "</div>" +
        '<div class="ot-actions">' +
          '<button type="button" class="btn fire" data-ot-chat>💬 Связаться с заведением</button>' +
          '<button type="button" class="btn ghost" data-ot-repeat>🔁 Повторить заказ</button>' +
        "</div>" +
      "</div>";
    if (focusedAction) {
      var replacement = modal.querySelector("[" + focusedAction + "]");
      if (replacement) replacement.focus({ preventScroll: true });
    }
    return true;
  }

  function stopTrackingPoll() {
    trackGeneration += 1;
    if (trackPollTimer !== null) clearInterval(trackPollTimer);
    trackPollTimer = null;
  }

  function pollOrderStatus(order) {
    stopTrackingPoll();
    if (order.status === "done" || order.status === "cancel") return;
    var generation = trackGeneration;
    var sessionRevision = window.__authSessionRevision;
    var inFlight = false;
    function isCurrent() {
      var modal = document.getElementById("orderTrackModal");
      return generation === trackGeneration && modal && modal.classList.contains("show")
        && sessionRevision === window.__authSessionRevision;
    }
    trackPollTimer = setInterval(async function () {
      if (!isCurrent()) {
        if (generation === trackGeneration) stopTrackingPoll();
        return;
      }
      if (inFlight) return;
      inFlight = true;
      try {
        var res = await window.api("/orders/mine");
        if (!isCurrent()) return;
        var list = (res && res.orders) || [];
        var found = list.find(function (candidate) {
          return order.id != null
            ? String(candidate.id) === String(order.id)
            : String(candidate.no) === String(order.no);
        });
        if (!found && order.id != null) {
          // The exact-owner lookup also covers orders older than the recent list.
          var exact = await window.api("/orders/mine?id=" + encodeURIComponent(order.id));
          if (!isCurrent()) return;
          found = ((exact && exact.orders) || []).find(function (candidate) {
            return String(candidate.id) === String(order.id);
          });
        }
        if (found) {
          // A response belongs only to its own modal generation, never a later order.
          renderTrackModalContent(found);
          lastTrackRefreshAt = Date.now();
          updateTrackFreshness(false);
          if (found.status === "done" || found.status === "cancel") stopTrackingPoll();
        } else {
          updateTrackFreshness(true);
        }
      } catch (_) {
        if (isCurrent()) updateTrackFreshness(true);
      } finally {
        inFlight = false;
      }
    }, 5000);
  }

  function openOrderTrackModal(order) {
    if (!order) return;
    var modal = document.getElementById("orderTrackModal");
    if (!modal || !modal.classList.contains("show")) trackReturnFocus = document.activeElement;
    lastTrackRefreshAt = null;
    renderTrackModalContent(order);
    updateTrackFreshness(false);
    modal = document.getElementById("orderTrackModal");
    if (modal) {
      modal.classList.add("show");
      if (typeof window.syncOverlay === "function") window.syncOverlay();
      var closeButton = modal.querySelector("[data-ot-close]");
      if (closeButton) closeButton.focus({ preventScroll: true });
      pollOrderStatus(order);
    }
  }

  function closeOrderTrackModal() {
    stopTrackingPoll();
    var modal = document.getElementById("orderTrackModal");
    var wasOpen = modal && modal.classList.contains("show");
    if (modal) modal.classList.remove("show");
    lastRenderedSignature = '';
    activeTrackOrder = null;
    lastTrackRefreshAt = null;
    if (typeof window.syncOverlay === "function") window.syncOverlay();
    var returnTarget = trackReturnFocus;
    trackReturnFocus = null;
    if (wasOpen && returnTarget && returnTarget.isConnected && returnTarget.getClientRects().length) {
      returnTarget.focus({ preventScroll: true });
    }
  }

  var observedTrackSession = window.__authSessionRevision;
  if (window.ztBus) window.ztBus.on("auth:user-changed", function () {
    var revision = window.__authSessionRevision;
    if (revision === observedTrackSession) return;
    observedTrackSession = revision;
    var modal = document.getElementById("orderTrackModal");
    if (modal || activeTrackOrder) closeOrderTrackModal();
    if (modal) modal.innerHTML = "";
  });

  window.openOrderTrackModal = openOrderTrackModal;
  window.closeOrderTrackModal = closeOrderTrackModal;

})();
