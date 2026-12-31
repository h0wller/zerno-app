# Карта владения модулями («…и кофе × Пятница»)

Каноническая карта «модуль → часть сайта». Единственный источник правды о том,
какой модуль владеет какими DOM-узлами и поведением.
Правило-инцидент: один DOM-узел — ровно один модуль-владелец; остальные читают
состояние через window.*-контракты.
Обновляется тем же PR, что и создание/переименование/удаление модуля
(см. docs/frontend-todo.md, разд. 5, п. 7).

Колонка «Контракты» — window.*-функции, которые модуль публикует для других.

## 0. Точка входа, жизненный цикл, кэш

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `public/app/main.js` | Единственная ESM-точка входа; порядок импортов = порядок инициализации; `boot.js` строго последним | — |
| `public/app/core/boot.js` | `renderAll()`, `boot()`; подтверждение сессии и синхронизация проверенной staff-роли (`applyStaffRoleState`); ранняя загрузка публичного каталога выбранного бренда параллельно проверке `/api/me`, с последующим upgrade до полного staff-каталога только после подтверждения роли; ЕДИНСТВЕННАЯ регистрация SW; предложение обновления с коротким описанием от конкретного ожидающего SW и подтверждение перезапуска только в установленной PWA (обычные вкладки не прерываются); откладывает update-dialog на время выбора бренда и повторно проверяет обновление по `ztBus` event `brand:selected`; install-баннер; iOS-хинт; IMG-FB v1 (фолбэк webp→svg при ошибке загрузки) | `window.renderAll`, `window.boot`, `window.applyStaffRoleState` |
| `public/sw.js` | App Shell Network-First с offline fallback; `MEDIA_CACHE` — svg network-first, raster SWR; `API_CACHE` — только публичные `/api/menu` и `/api/dmenu`, SWR 5 мин, остальные API обходят Cache Storage; activation очищает legacy private entries; входящие `push`/`notificationclick`, same-origin navigation и сообщение `zpush` для live refresh | События `push`, `notificationclick`, `message` от окна; новые версии ждут явного подтверждения пользователя перед активацией; `GET_UPDATE_DETAILS` отвечает версией и необязательным описанием только через переданный MessagePort |
| `public/index.html` (инлайн, СЛОЙ 4) | early-brand-guard; critical-fouc-guard; perf-bridge (Lighthouse); TgUx-стаб; C8 guest-only prediction while splash is pending: only when `zt_user` is empty and `zt_brand` is exactly `coffee` or `delivery`; requests the saved-brand catalog and preloads the first active image in its initial visible category; matching selection reuses the promise, failed prediction falls back to the selected-brand request, and a late mismatched response cannot preload the hidden brand or activate its delivery hero; `window.__ztPrimeMenuLcp` bridges the selected catalog fetch; `window.__ztApplyDeliveryHero` applies only the matching delivery hero before/after hydration; owns splash selection and early-chrome/FOUC guards; creates the initial `#brandLogoImg`, preloads the logo selected by the early brand decision, and sets its first-frame attributes before ESM hydration; emits `ztBus` event `brand:selected` after removing the splash and applying the chosen brand. Catalog and catalog DOM remain owned by `core/catalog.js`, `menu.js` and `delivery.js` | `window.__ztPrimeMenuLcp`, `window.__ztApplyDeliveryHero` (early bootstrap contracts) |

## 1. Глобальное состояние, сеть, утилиты

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `core/state.js` | window-глобалы: USER_TOKEN, onboarded, MENU, meta, me, mode, editMode, brand; CATS/TINT; сохраняет исходные pathname/search/hash до очистки диплинка; iOS gesture-guard; детект TG Mini App | `window.CATS`, `window.TINT`, `window.__isTgMiniApp`, `window.__initialPathname`, `window.__initialSearch`, `window.__initialHash` |
| `core/utils.js` | Чистые утилиты форматирования/DOM | `$`, `clone`, `esc`, `fmt`, `fmtTs`, `ph10`, `fmtPhone`, `bindMask`, `fmtMulti` |
| `core/api.js` | Определяет базовый URL API для app-origin и локальных frontend-серверов | `window.API_BASE` |
| `core/ui.js` | `api()` с обработкой 401 только для актуальной сессии и 20-секундным timeout; дедуп безопасных GET без caller AbortSignal по токену и ревизии сессии; ARIA live toasts с адаптивной длительностью | `window.api`, `window.toast`, `window.renderUpd` |
| `core/config.js` | Bootstrap /api/config (имя TG-бота и состояние opt-in-функций), триггеры relink/verifyNote | `window.TG_USERNAME`, `window.SMS_AUTH_ENABLED`; событие `app:config-loaded` |
| `core/web-vitals.js` | Guest-only LCP/INP/CLS via `web-vitals`; snapshots the brand for the initial document view (or captures the first splash selection once), so delayed callbacks and later SPA brand switches cannot rewrite attribution; excludes explicit Lighthouse/audit markers and browser automation; owns no DOM nodes | — |

## 2. Бренд, виды, шапка

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `core/views.js` | CSS-инъекция layout/media и `[data-brand]` правил; `sv()`/`setMode`/`syncBrandViews` — финальные владельцы; динамическая финальная геометрия `.bean` в `#brandTitle`; DOM-переезды заголовка и timestamp в `.menu-controls-row`, `#iosHint` после ticker и `#modeSeg` между HTML-shell, меню и topbar; `#venueToggle`/`#brandSeg`, пуш-бабл, `fitSearch`, размеры марки и header cluster. Не reparent-ит `#rail`/`#deliveryRail`: они остаются статическими direct children `.wrap`; мобильную fixed-геометрию владеет `150-rail.css`, runtime lifecycle — `ui/category-rail.js`; после переключения видимости view `sv()` вызывает `window.alignRailWithCard()` для guest и staff без DOM reparenting. Critical CSS `index.html` зеркалит first-frame geometry `.wrap` (1480px на 1181–1480px, 2560px с центрированием от 1481px) и постоянное место под scrollbar без дополнительного пустого gutter | `window.syncBrandViews`, `window.setMode`, `window.stripLogoInlineStyles`, `window.__fitSearch`, `window.__syncHeaderCluster` |
| `admin-extra.js` | `applyBrandChrome()`: содержимое `#tickerTrack`, измерение и дублирование `.tickerGroup` для непрерывного цикла на любой ширине, невидимые click/keyboard pause-play и reduced-motion state; final synchronization of attributes on the existing `#brandLogoImg` and load-error fallback without replacing the `#brandMark` subtree; `.mark` (official SVG/img; F5.39: Friday — horizontal SVG 160×40 without webp raster); `loadPromos` (модалка админа, generation/session fence, очистка при закрытии и смене аккаунта); guard'ы кофейного меню до загрузки MENU | `window.applyBrandChrome`, `window.loadPromos` |
| `core/catalog.js` | `loadMenu`, `renderModes`; обработчик переключателя режима делегирует вызов `window.setMode` (реализация находится в `core/views.js`); session-scoped stop-list writes with narrow payload and shared pending lock | `window.isStopListPending`, `window.changeStopList`, `window.loadMenu`, `window.renderModes` |
| `core/splash.js` | Динамический сплэш `#brandSplash`, выбор бренда `finish()` | — |
| `profile-brand.js` | Брендовые правила профиля (fridayInfo, myOrders, placebox), `renderVerifyNote`, relink; module-state pending activation status (`idle/requesting/waiting/confirmed/error/expired`), видимый Telegram CTA и единственная disclosure для кода кассира | `window.applyProfileBrand`, `window.renderVerifyNote` |
| `core/auth.js` | `applyAuthBrand` — логотип и подзаголовок модалки авторизации | `window.applyAuthBrand` |
| `brands/registry.js` | — манифест (window.BRANDS, brandConfig()); | `ui/brand-tokens.css` | — токены брендов

## 3. Меню (кофейня и доставка)

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `core/menu-content.js` | Общее чистое правило отображения состава: описание пиццы доставки служит текстовым составом, структурированный `comp` остаётся в данных | `getVisibleComposition` |
| `core/nutrition.js` + `core/nutrition-data.js` | Оценочный расчёт КБЖУ по ТТК, справочнику ингредиентов и вложенным заготовкам | `window.INGREDIENTS_DB`, `window.TECH_CARDS`, `window.calculateDishKbju` |
| `menu.js` | `#rail` (категории, accessible names, selected-state `aria-pressed`), `#searchInput`, рендер `#grid`; определяет общий `window.scrollMenuContentToStart` и вызывает его после смены категории в horizontal-rail viewport: верх контента под sticky topbar (+12px), `behavior: 'auto'` при reduced motion, без привязки к нижней капсуле; повторный тап активной категории сохраняет #269 scroll-to-top; зум фото (`openZoom`); модалка модификаторов; LCP-картинка eager | `window.renderMenu`, `window.renderRail`, `window.scrollMenuContentToStart`, `window.openZoom` |
| `core/admin-intent.js` | UUID/payload pending admin writes (menu creation per brand and promotion configuration), scoped to account and current tab; retry requires identical payload, no automatic dispatch | `window.adminIntent.read`, `window.adminIntent.send` |
| `menu-editor.js` | `openEditor`/`exitEdit`, сохранение emModal (single flight, snapshot payload, UUID retry через admin-intent.js), editToggle | `window.openEditor`, `window.exitEdit` |
| `core/editor.js` | Делегирование кликов `#grid`; фотозона редактора (`renderZone`/`loadImg`/`closeEditor`); имя гостя | `window.renderZone`, `window.closeEditor`, `window.loadImg` |
| `delivery.js` | `window.DMENU`; `#deliveryRail` (категории, short label «Добавки», accessible names, selected-state `aria-pressed` и `aria-current="location"` для видимой scroll spy категории); при смене категории вызывает общий `window.scrollMenuContentToStart` для активного subfilter или `#deliveryGrid`, выравнивая верх контента под sticky topbar (+12px) только в horizontal-rail viewport; повторный тап активной категории сохраняет #269 scroll-to-top; рендер `#deliverySubFilter` внутри статически зарезервированного `#deliverySubFilterViewport`; рендер `#deliveryGrid` + скелетоны; владеет query state и рендерит результаты поиска по всему `DMENU`, при пустом запросе возвращается к выбранной категории и её субфильтрам; ранний preloader-контракт из `index.html` выбирает первую активную карточку стартовой категории `pizza` (не первую строку всего `/api/dmenu`, где раньше могли идти соусы/добавки); использует `window.__ztApplyDeliveryHero` для сверки/переактивации hero после рендера той же видимой категории, сохраняя исходный image owner-контракт; стоп-лист (узкий PUT {on}, shared pending в core/catalog.js) и редактор; слоты; режимы предзаказа; видимый CTA `В корзине · N` и стили steprow. Состояние корзины делегируется в `cart.js` | `window.loadDelivery`, `window.renderDeliveryMenu`; слушает `delivery:search-changed`, публикует `delivery:menu-rendered`; `window.preorderMode`, `window.populateSlots` |
| `ui/delivery-search.js` | Поле поиска Пятницы (`#dSearch` внутри `.mh-right`); отправляет `delivery:search-changed`, не владеет `#deliveryGrid` и не фильтрует карточки напрямую | публикует `delivery:search-changed` (обрабатывает `delivery.js`) |

## 4. Корзина и чекаут

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `cart.js` | Единственный владелец состояния, инициализации, мутаций, сохранения и открытия корзины; `#cartItems`, аддоны, итоги, подарки, cartFab; синхронизация цен доставки; состояние раскрытых модификаторов синхронизируется с индексами строк при удалении; сборка и отправка заказа, проверка идентичности сессии после асинхронной валидации и ответа сервера | `window.renderCart`, `window.totalsNow`, `window.updateCartFab`, `window.cartFabShow`, `window.clearPromo`, `window.addDeliveryCartItem`, `window.adjustDeliveryCartItem`, `window.syncDeliveryCartPrices`, `window.replaceCartItems`, `window.closeCartPanel` |
| `checkout-validation.js` | Проверка адреса и времени доставки перед оформлением; подсветка ошибочного поля и переключатель «сейчас / ко времени» | `window.CheckoutValidation` |
| `address.js` | Единственный владелец `window.AddressModule` и datalist `#streetSuggestions`; сгенерированный справочник улиц, нормализация и валидация | `window.AddressModule` |
| `core/address-autocomplete.js` | Дропдаун подсказок `#checkoutStreet` | — |
| `core/address-book.js` | Шторка «Мои адреса» (`#addrBookSheet`), кнопка в чекауте; владеет close lifecycle через `.open`, transitionend/таймер и `hidden`; тариф адреса читает из `window.deliveryInfo.zones` | `window.AddressBook` |

Примечание: `delivery.js` исторически содержал второй рендерер и писатели корзины; они удалены. Все изменения состояния корзины проходят через контракты `cart.js`.

## 5. Заказы, диспетчер, живые обновления

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `order-tracking.js` | Модалка `#orderTrackModal`, пять этапов доставки, четыре этапа самовывоза, отдельная отмена; items/modifiers/gifts/fees/discounts/eta; перерисовка с сохранением фокуса; polling с поколением запроса и точным lookup при отсутствии заказа в recent list; очистка при смене сессии, возврат фокуса | `window.openOrderTrackModal`, `window.closeOrderTrackModal` |
| `core/order-reorder.js` | Чистое восстановление позиций заказа: выбранные варианты, модификаторы и ключи корзины; общий helper для deep link и tracking | `restoreOrderItems` (ESM export) |
| `orders.js` | `#ordersList` (полная активная очередь диспетчера без отсечения по возрасту, последовательные страницы по 50, единый session-scoped refresh для live.js), `#ordersHistoryModal`, `#dispatchAttentionBar` (срочность, звуковые настройки и возраст этапов только для роли dispatch), пятиминутный deadline принятия, повторная сирена и анимация следующей кнопки статуса; подключение `ui/dispatch-orders.css`; статусы/задержки: session-scoped single flight по заказу (массовая задержка исключает остальные операции), принудительная сверка после завершения или ошибки, `#ordersQueueStatus`, `.ocActionState` внутри карточки и блокировка действий при неактуальной очереди; «Активация гостей» (`loadPending`), удаление пустой ошибочной регистрации только администратором с подтверждением номера, защита от устаревшего списка; inject redeems в дашборд | `window.renderOrders`, `window.loadPending` |
| `core/order-queue.js` | Чистая загрузка всех страниц активной очереди, защита от повторного курсора и смены сессии, отказ от публикации частичной выдачи | `loadActiveOrderQueue` (ESM export) |
| `core/order-reminder-policy.js` | Чистая браузерная политика сроков этапов, workload-based cooking estimate, минутного repeat cadence сирены и исключения будущих предзаказов; runtime-потребитель — только `orders.js` | `getOrderReminderState`, `getOrderCookingThresholdMs`, `shouldRepeatOrderSiren`, `ORDER_REMINDER_THRESHOLDS_MS`, `ORDER_REMINDER_SIREN_REPEAT_MS` |
| `live.js` | Fallback polling заказов (15 с) и профиля (45 с), проверка идентичности сессии перед применением ответов, быстрый refresh по `zpush`, pageshow/visibilitychange/focus | — |

## 6. Профиль, бонусы, QR, отзывы

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `profile.js` | Готовность `me`, единый рендер карточки лояльности внутри `#profileCoffeeSection`, `updateMbonusBadge`, `renderProfile`, редактирование имени (single flight, session-scoped, обновляет только name) и раскрытие истории | `window.renderBonus`, `window.renderProfile` |
| `profile-orders.js` | Последний заказ и полный список заказов; общий кэш/запрос для карточки и модалки; обработка «Отследить» | `window.loadMyOrders`, `window.renderOrdersModal`, `window.closeOrdersModal`, `window.updateMyOrdersCache`, `window.invalidateMyOrders` |
| `profile-brand.js` | Включение брендовых секций профиля, блок «Пятница», единый `renderVerifyNote`; module-state Telegram activation (`idle/requesting/waiting/confirmed/error/expired`) persists through rerender; visible Telegram CTA, cashier-code-only disclosure | `window.applyProfileBrand`, `window.renderVerifyNote` |
| `core/qr.js` | `drawQR`, единственная полноэкранная QR-модалка `#qrModal`, открытие QR из профиля, wake lock | `window.drawQR`, `window.openQRFull`, `window.closeQRFull` |
| `core/review.js` | `#reviewBtn`, `maybeAskReview` для публичного отзыва на Картах; это не хранилище отзывов по заказам | `window.maybeAskReview` |
| `core/preorder-timer.js` | Таймеры «Предзаказ» в карточках заказов профиля | `window.PreorderTimer` |
| `core/notify.js` | Единое состояние каналов уведомлений в настройках профиля: блокировка во время записи, сверка при неизвестном результате, `#notifySettingsStatus` и `#notifySettingsRetry`, привязка к сессии | `window.syncNotifyAll`, `window.applyNotify`, `window.syncNotifyUI`, `window.refreshNotifySettings`, `window.getNotifyRevision` (live.js rejects profile responses that crossed a settings write) |

## 7. Авторизация и доступ

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `core/auth-session.js` | Установка/сброс клиентской сессии, монотонная ревизия `window.__authSessionRevision` для защиты асинхронных auth-flow от устаревших ответов, сброс `__ztAuthDead`, безопасная запись localStorage, повторная привязка сохранённого FCM token после входа | `window.setUser`; `window.__authSessionRevision`; `ztBus` event `auth:user-changed` |
| `core/auth.js` | Единственный владелец `#authModal` (open/close/swap и сброс временного состояния), вход по PIN/OTP; Telegram launch только определяет следующий шаг, без установки сессии, `#profileTopBtn`, выход и удаление аккаунта; отдельный входной OTP не связан с регистрационным SMS UI | `window.openAuth`, `window.closeAuth`, `window.authSwap` |
| `core/auth-pin.js` | Единственный владелец `#setPinModal`: задание PIN для старого профиля и смена PIN | `window.openSetPin`, `window.closeSetPin` |
| `core/telegram-link.js` | Общий helper внешних Telegram deep links: синхронный popup в обычном браузере, нативный `openTelegramLink` только в Mini App, blocked-popup fallback возвращается вызывающему модулю; DOM status принадлежат registration/profile owners | `isTelegramMiniApp`, `openTelegramLink` |
| `core/registration.js` | Создание профиля и согласие; web/PWA имеет «Зарегистрироваться через Telegram» с одноразовым `check-reg` polling статуса без токена, переходом к отдельному входу по OTP, TTL, resume, отменой предыдущей попытки и защитой `__authSessionRevision`; обычное «Создать профиль» оставляет pending-активацию; регистрацию и профиль обслуживает общий helper `core/telegram-link.js`; регистрационный SMS UI отсутствует | — |
| `core/telegram-oidc.js` | Owns optional OIDC controls, explicit consent, the voluntary existing-login association checkbox, same-origin start/completion and harmless callback marker. Existing auth modal/session ownership unchanged; boot checks current session before accepting completion. | `window.refreshTelegramOidcControls`, `window.resumeTelegramOidc`; `auth:staff-intent` dismisses the owned success notice before staff access opens. |
| `core/staffpin.js` | `#pinModal` (код сотрудника), `tryActivate`, делегирование submit форм | `window.openPin`, `window.closePin`, `window.tryActivate` |

## 8. Персонал: кассир и сканер

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `cashier.js` | cashierView: поиск гостя, штамп/списание, «Новый гость», журнал кассира (`renderLog`); карточка выбранного гостя обновляется через точечный lookup и контролируемое обновление; единая модалка `#redeemPick` для выбора напитка перед любым кассовым списанием | `window.renderLog`, `window.showCust`, `window.clearCustomerCard`, `window.staffLoyaltyPending(id)`, `window.performStaffLoyaltyAction(kind,id,item)`, `window.closeRedeemPicker`, `window.openRedeemPicker(customer, onCustomerUpdate, returnFocus, selectionCurrent)` — асинхронно перечитывает гостя по ID перед открытием picker; запрос `POST /api/staff/redeem` отправляется только после выбора напитка; callback получает актуального гостя перед выбором и обновлённого после списания; не подтверждённая операция хранит UUID и payload в sessionStorage текущей вкладки, общие для поиска и QR, повтор использует тот же ключ |
| `scanner.js` | `#scanModal`, камера/ручной ввод QR, `#guestCard` и штамп гостя; списание подарка делегирует в picker кассира | вызывает `window.openRedeemPicker(customer, onSuccess, returnFocus, selectionCurrent)`; не отправляет `POST /api/staff/redeem` напрямую |
| `ui/cashier-card.js` | Кнопка «Закрыть карточку» гостя, делегирует очистку владельцу cashier.js | `window.clearCustomerCard()` |
| `ui/cashier-log.js` | Фильтр кофейных событий в `#cashLog`, unhide карточки журнала | — |

## 9. Чат и поддержка

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `chat.js` | Гостевой чат с ботом (`#chatPanel`), стафф-чат (`#staffChatModal`), привязка просмотра/ответа/закрытия к ключу обращения и ревизии сессии, список обращений, серверное состояние поддержки, история и курсор по поколению ключа/сессии, начальная загрузка до 500 сообщений (100 для анонимного bot-only), единый in-flight запрос; локальные guest_bot/legacy bot ответы отображаются персоналу как непроверенный клиентский текст, 10-секундный таймер обновления счётчиков и открытого диалога без сброса черновика | `window.addMsg`, `window.sendChat`, `window.openStaffChat`, `window.openStaffChatThread`, `window.getChatSupportState`, `window.applyChatSupportState`, `window.getChatScope`, `window.enableLocalGuestChat`, `window.recordChatMessage` |
| `chat-core.js` | Контекстные суффиксы chatKey, база знаний (kbAnswer), заголовок и статус поддержки по серверному состоянию (`.chName`, `#chatSupportStatus`), `#chatHintsBar`, `#supportChooseOverlay`, fetch-контракт чата, вызов сотрудника только после подтверждения профиля и понятный отказ при заполненной очереди, подтверждение отправки и сохранения ответа Ники только после успешного ответа сервера, дедупликация по messageId, защита от параллельной отправки в одном поколении треда, брендовые счётчики непрочитанных обращений и визуально-звуковые сигналы для кассы/диспетчера; общий session-scoped запрос активной очереди по страницам 50, полная выдача либо сохранение прежнего списка при ошибке; архив последние 50 | `window.setBotName`, `window.reloadChatThread`, `window.showSupportOverlay`, `window.updateStaffBadge`, `window.refreshChatHints` |
| `core/chat-head.js` | Стабильные классы шапки чата (`.chatHead`/`.chName`) | — |
| `core/chat-state.js` | Мост контекста чата (`window.chatState`); views.js держит дубль `__fvChatState` для легаси | `window.chatState` |

## 10. Пуш-уведомления

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `core/push.js` | `ensurePush`, VAPID-утилиты, самовосстановление подписки | `window.ensurePush` |
| `core/push-ui.js` | `enablePush`, VAPID подписка и подтверждающий `/push/test`, видимость `#pushBtn`, `#pushHint`, FCM/Capacitor; сверка подтверждения отправки, защита от устаревшей сессии при Web Push, single flight двух кнопок массовой рассылки, предпросмотр и ввод по шаренному чистому контракту shared/broadcast-message.js | `window.enablePush`, `window.refreshPushBtn`, `window.togglePushHint` |

Серверный контракт отправки, диагностика ошибок и расследование бонусных уведомлений: [docs/telegram-notification-investigation-2026-10-29.md](telegram-notification-investigation-2026-10-29.md).

## 11. Оверлеи, панели, системный UX

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `core/overlay-core.js` | `syncOverlay` (модалки/шторки/корзина), popstate/Escape/клик по оверлею; TgUx (MainButton, BackButton, haptics); Telegram BackButton/popstate/общий backdrop/необработанный Escape закрывают верхний слой через контракт DOM-владельца | `window.syncOverlay`, `window.TgUx` |
| `core/panel.js` | Единая шторка профиля `#panel`, фокус возврата и действия «Назад»; старый вызов `openPanel('bonus')` открывает тот же профиль | `window.openPanel`, `window.closePanel`, `window.setTab`; событие `profile-panel:closed` перед синхронизацией оверлея |
| `core/swipe.js` | iOS-свайп закрытия `#panel`; отмена жеста и штатное закрытие профиля очищают временные transform/opacity и таймер | слушает `profile-panel:closed` |
| `ui/category-rail.js` | Runtime lifecycle category rail: очищает legacy inline sticky geometry на mobile/compact-landscape, сохраняет desktop alignment, синхронно управляет временным fade primary rail и видимого `#cartFab` при обычном scroll, исключает fade на время любого программного скролла (возврат наверх, смена категории) и публикует viewport predicate для horizontal rail. Не владеет DOM категорий, selected state или корзиной | `window.alignRailWithCard`, `window.usesHorizontalCategoryRailViewport`, `window.scrollToTopWithoutRailFade`, `window.scrollToWithoutRailFade` |
| `ui/settings.js` | `#settingsModal` (PIN, каналы уведомлений, выход, typed-confirmation удаления); шестерёнка и управление фокусом | `window.openProfileSettings`, `window.closeProfileSettings` |
| `core/fx.js` | Канвас конфетти `#fx` | `window.confetti` |
| `core/a11y.js` | loading=lazy для небрендовых изображений; общий алгоритм удержания Tab-фокуса в границах модалки без владения самими модалками | `window.trapModalFocus` |
| `core/deeplink.js` | Диплинки: brand/tab/no/reorder; legacy auth_token удаляется из URL без входа; Telegram авторизуется по подписанному initData в auth.js; формирует безопасный относительный URL возврата на исходный экран из сохранённых entry pathname/search/hash без auth/poll/Telegram launch secrets и QR-trigger; legacy `staff_chat` делегирует в `chat.js` | `window.getAppReturnPath` |
| `ui/styles.js` | Глобальные инжекции СЛОЯ 3: z-index, body.panel-open, пульсы чата, футер, cartPanel ≥900px, бар подсказок | — |

## 12. Промокоды и дашборд владельца

| Модуль | Владеет | Контракты |
| --- | --- | --- |
| `core/promo.js` | `#promoModal`: CRUD кодов (single flight per code), недельная акция и пицца месяца (полный admin GET, общий single flight, load gate, session fencing, UUID retry через admin-intent.js), загрузка бонусной конфигурации перед разрешением записи; применение промокода гостем с session fencing и сверкой при неопределённом результате | `window.closePromo`, `window.loadWeekPromo` |
| `core/dash.js` | `#dashModal` и `#dashCoffee`: вкладки брендов, Bento-отчёт кофейни за календарный месяц (списания по напиткам и дням, кассовых начислений штампов), подписчики пушей; session-scoped report cache, generation fences, очистка при смене аккаунта, `dash:closed` | `window.loadSubs`, `window.closeDash` |
| `core/dash-orders.js` | вкладка «Пятница» в `#dashModal`: Bento-плитки заказов, график 14 дней, топ-5 позиций и блок «свои», session-scoped request, сброс при `dash:closed` | `window.loadOrdersStats` |
| `core/dash-reviews.js` | вкладка «Отзывы» в `#dashModal`: подключение `ui/dash-reviews.css`, фильтры периода/оценки/бренда, агрегаты, список отзывов, курсорная пагинация с привязкой к фильтрам и диалог деталей заказа; генерации запросов и сессия защищают от устаревших ответов; API требует adminGuard | `window.loadOrderReviews` |

## 13. CSS по слоям (подробнее — docs/css-architecture.md)

- СЛОЙ 1 (база): `ui/theme/*.css`, `ui/fonts.css`.
- СЛОЙ 2 (layout + бренд): `core/views.js` (массив rules).
- СЛОЙ 3 (компонентный): инжекции внутри модулей (delivery.js steprow, ui/styles.js, пульсы чата).
- СЛОЙ 4 (critical): инлайн-`<style>` в `index.html`.
- Брендовые растры (Ф5.39): горизонтальные логотипы — только SVG; квадратные марки — `<picture>` webp+svg разрешён. Владелец содержимого марки — `admin-extra.js`.

## 14. Сервер (кратко)

| Модуль | Зона ответственности |
| --- | --- |
| `server.js` | Express application, static assets and menu routes; for `GET /` with an explicit `brand=coffee` / `brand=delivery` or deterministic `lighthouse=1` / `clean=1` audit input, emits a document-level `Link` preload for the first active image in the initial visible category (coffee / pizza); only local `/media/dishes/` assets, with responsive image parameters when available |
| `server/routes/*` | auth, staff, promos, orders, chat, tg (webhook-бот), push, stats |
| `server/domain/customer-phone-lookup.js` | Read-only exact-phone customer matching for cashier guest reuse; indexed `phone10` rows plus canonicalized legacy `NULL` fallback, preserves duplicate detection and row order | `findCustomerPhoneMatches(database, phoneDigits)` |
| `server/domain/*` | customers, loyalty (штампы/подарки; кассовые операции с optional UUID атомарны в staff.js, уведомления после commit), `coffee-stats.js` (агрегация месячных списаний по часовому поясу кофейни), helpers, валидация адреса |
| `server/domain/chat-message-operations.js` | Ограниченный транзакционный журнал повторов сообщений по треду и авторизованному отправителю, 24 часа, без текста сообщений | `initChatMessageOperations`, `validChatOperationId`, `beginChatMessageOperation`, `commitChatMessageOperation` |
| `server/utils/session-policy.js` | Единая политика абсолютного TTL пользовательских bearer-сессий; используется выпуском токенов и миграцией SQLite | `USER_SESSION_TTL_MS` |
| `server/utils/registration-fallback.js` | Stateless encrypted short Telegram registration invitation for launch-cache pressure; binds phone, optional Telegram identity, source and expiry | `issueRegistrationFallback`, `readRegistrationFallback` |
| `server/utils/client-network.js` | Canonical IPv4 / IPv6 /64 network admission identity; uses Express trust proxy policy | `clientNetwork(req)` |
| `server/utils/auth-rate-limits.js` + `server/utils/otp.js` | Persisted OTP send limits/cooldowns, rate-limit state and bounded in-memory OTP store; `server/routes/auth.js` owns request/verify endpoints | `getOtpSendState`, `recordOtpSend`, `otpStore`, `consumeOtp` |
| `server/services/push.js` | Единый fan-out: Telegram HTML отдельно от plain text Web Push/FCM; канал статусы `accepted`/`partial`/`failed`/`unavailable`/`skipped`, безопасные коды ошибок, точечное удаление повреждённых/истёкших Web Push subscriptions | `sendPush(cid, { title, text, html }, markup?)`; `createPushSender` — dependency seam для unit tests; legacy positional поддерживается временно |
| `server/services/telegram.js` | Telegram Bot API; HTML escaping и plain-text fallback при ошибках parse entities/лимите длины | `tgSend`, `escapeTelegramHtml`, `telegramHtmlToPlainText` |
| `server/services/order-review-outbox.js` | Персистентная доставка Telegram-опросов по `order_reviews`: lease, retries, журнал попыток, проверка opt-in перед отправкой | `startOrderReviewOutbox`, `stopOrderReviewOutbox`, `processOrderReviewOutboxOnce` |
| `server/services/order-status-outbox.js` | Персистентные события смены статуса заказа, атомарный enqueue, lease/retry, пропуск устаревших статусов и удаление завершённых записей через 7 дней | `enqueueOrderStatus`, `startOrderStatusOutbox`, `stopOrderStatusOutbox`, `processOrderStatusOutboxOnce` |
| `server/services/order-creation-outbox.js` | Персистентные квитанции гостя и уведомления кухни по получателям; проверка владельца, активного заказа и роли перед отправкой | `enqueueOrderCreation`, `startOrderCreationOutbox`, `stopOrderCreationOutbox`, `processOrderCreationOutboxOnce` |
| `server/services/order-eta-outbox.js` | Персистентные ревизии ETA, пропуск устаревших событий и повторная проверка владельца/активности перед доставкой | `enqueueOrderEta`, `startOrderEtaOutbox`, `stopOrderEtaOutbox`, `processOrderEtaOutboxOnce` |
| `server/services/order-notification-worker.js` | Общий lifecycle очередей заказов: lease, backoff, завершение и очистка | `processOrderNotificationOnce`, `createOrderNotificationWorker` |
| `server/services/bounded-order-push.js` + `order-push-child.js` | Изоляция попытки доставки уведомления заказа в дочернем процессе, жёсткий deadline 60 с с завершением процесса и ожиданием закрытия IPC; VAPID настраивается в дочернем процессе | `sendBoundedOrderPush`, `createBoundedPushSender` |
| `server/services/web-vitals-maintenance.js` | Очистка `web_vitals` при старте, раз в минуту и при приёме метрик; строгое окно хранения 28 дней и предел 50 000 строк | `maintainWebVitalsStorage`, `startWebVitalsMaintenance` |
| `server/domain/order-reviews.js` | Отбор подходящих заказов, создание идемпотентного опроса, проверка Telegram identity, запись оценки и комментария | `createOrderReviewRequest`, `applyOrderReviewRating`, `beginOrderReviewComment`, `skipOrderReviewComment`, `saveOrderReviewComment` |
| `server/routes/reviews.js` | Административный API списка отзывов, фильтров, статистики, пагинации и сведений связанного заказа | `GET /api/admin/reviews*` |
| `server/services/fcm.js` | FCM отправка, безопасная классификация ошибок и удаление только однозначно недействительных registration tokens | `sendFcm(cid, title, body)`; `createFcmSender` — dependency seam для unit tests |
| `server/middleware/*` | Role guards, security headers, CORS, Zod validation and `api-error-handler.js` (stable JSON 400/413/500 API error envelope) |
| `server/db/*` | SQLite-коннект, схема+миграции, сид (меню/dmenu, VAPID) |

## Регламент изменений

1. Новый модуль или смена владельца → правка этой карты в том же PR.
2. Запрещено создавать второго писателя в DOM-узел «намеренно»: вспомнить Ф5.21c (дубль мутаций корзины), Ф3.25 (марка), Ф5.60/F5.62 (рейл и mbonus в CSS).
3. Контракты window.* перечислены в колонке «Контракты»; удалять только вместе с потребителями (помогает knip).
