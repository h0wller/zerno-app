# Контракт оверлея (актуальный ESM)

Каноническая карта владельцев: [docs/module-map.md](../../../docs/module-map.md), инженерные правила: [PROJECT_RULES.md](../../../PROJECT_RULES.md).

- `core/overlay-core.js` владеет общим `#overlay`, `syncOverlay()`, классом `cart-open`, Telegram MainButton/BackButton и history-переходами.
- Каждый компонент владеет своим состоянием открытия, закрытия, очисткой таймеров и возвратом фокуса. После изменения состояния вызывает `window.syncOverlay()` (адресная книга сохраняет собственную анимацию скрытия).
- `TgUx.closeTop()` обслуживает нативный Telegram BackButton, popstate, общий backdrop и необработанный владельцем Escape. Нативный dialog закрывается первым; далее адресная книга; среди body-level модалок учитываются фактический z-index и DOM-порядок при равных уровнях. Известные модалки закрываются только через публичные функции их владельцев. Корзина, профиль и чат используют свои обработчики.
- `core/swipe.js` управляет временным transform профиля и opacity оверлея во время жеста; touchcancel очищает эти inline-значения без закрытия профиля.
- Старые описания fix-views.js/v66/v67 и MutationObserver на body не относятся к текущей реализации. Не добавлять глобальные observers или monkey-patching.
- Escape, уже обработанный владельцем на document, не закрывает второй слой; нативные dialog сохраняют браузерный cancel. Общий backdrop сохраняет прежнюю защиту от случайного закрытия первичной авторизации. Независимые сценарии вложенности и нативная iOS/TMA приёмка требуют отдельных проверок.

Регрессии: `tests/profile-orders.spec.js`, `tests/swipe-panel-close.spec.js`, `tests/order-tracking-contact.spec.js`, `tests/pwa-responsive.spec.js`. Скриншоты до/после и визуальная приёмка обязательны по PROJECT_RULES §10.
