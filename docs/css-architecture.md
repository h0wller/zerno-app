# CSS-архитектура «…и кофе × Пятница»

**Статус:** нормативная карта логических владельцев CSS. Последнее обновление: 2026-11-15.
**Главный принцип:** логические слои ответственности не равны порядку подключения файлов или результату cascade.

## 1. Логические слои

### Слой 1 — базовый UI: `public/app/ui/theme/*.css`
Общие нейтральные стили, базовая геометрия, компоненты и общие состояния. Брендовые значения должны поступать из токенов. Не расширять селекторы бренда в базовом слое без отдельного архитектурного решения.

### Слой 2a — данные брендов: `public/app/ui/brand-tokens.css`
Только custom properties брендов. Не размещать здесь компонентную разметку, layout или состояния.

### Слой 2b — layout и брендовая синхронизация: `public/app/core/views.js`
Динамически подключаемые layout/media правила и брендовые поведенческие переопределения. Новые правила должны иметь обоснованный ownership, scope и responsive acceptance. Не дублировать здесь базовую геометрию без необходимости, но и не применять абсолютный запрет на layout: исключения принадлежат этому слою и должны быть явно объяснены.

### Слой 3 — локальные стили компонентов
Стили, создаваемые/подключаемые модулем-владельцем поведения (например, cart, delivery, chat). Их scope не должен захватывать чужие компоненты. Цвета используют токены.

### Слой 4 — critical CSS: `public/index.html`
Минимальная страховка первого кадра: фон, резервирование критической геометрии, ранние состояния splash/header и предотвращение FOUC/CLS. Полное состояние или полноценный стиль компонента здесь не дублируется.

## 2. Порядок подключения и каскад

- Логические слои выше описывают ownership, а не математический приоритет каскада.
- Файлы theme подключаются отдельными stylesheet links; точный список, порядок и загрузочные fallback сверяйте с актуальными `public/index.html`.
- Не указывайте фиксированное количество файлов/имён как бессрочную норму: при добавлении/удалении CSS обновляйте этот документ на основе фактических links и `sw.js`.
- `scripts/css-audit.mjs` проверяет ограниченный набор статических инвариантов; он не является полноценным CSS parser и не заменяет проверку computed styles.

### Общая геометрия desktop wrap и scrollbar

- `body > div.wrap` ограничен 1480px на desktop 1181–1480px; начиная с 1481px максимальная ширина повышается до 2560px и контейнер центрируется. Critical CSS первого кадра находится в `index.html` и задаёт тот же предел.
- Вертикальный scrollbar не должен менять доступную ширину layout при появлении overflow. `html { overflow-y: scroll; scrollbar-gutter: auto; }` в critical CSS постоянно выделяет место под сам scrollbar, но не создаёт дополнительный пустой gutter, который `scrollbar-gutter: stable` резервирует даже без прокрутки.

### Анимация карточек каталога и LCP

- `20-cards.css` владеет общей анимацией `card-enter` для карточек обеих витрин. Не отключать анимацию первой карточки отдельным селектором: это меняет утверждённый motion-контракт; приоритет LCP-изображения управляется отдельно в владельцах каталогов `menu.js` и `delivery.js`.

### CTA карточки доставки

- `delivery.js` владеет текстом кнопки `#deliveryGrid [data-add]`: в состоянии корзины видимо показывает `В корзине · N`, где `N` — текущее количество этой позиции. Доступное имя дополнительно объясняет действие «Добавить ещё».
- `20-cards.css` задаёт компактную типографику этого числового текста (11px), `white-space: nowrap`, ширину/гибкое заполнение строки, padding и высоту 44px. Не заменять видимый счётчик галочкой: количество должно оставаться доступным без наведения или открытия подсказки.

### Тикер объявлений

- `admin-extra.js` владеет содержимым `#tickerTrack`, измерением ширины и созданием двух одинаковых циклов из `.tickerGroup`. Число повторов рассчитывается от ширины viewport, поэтому движение продолжается и тогда, когда исходная строка короче экрана; скрытые копии исключены из accessibility tree.
- `70-ticker.css` владеет анимацией `zt-marquee`, скоростью через `--ticker-duration`, состоянием паузы и focus-visible. Клик по строке или клавиши Space/Enter переключают паузу без видимой кнопки/иконки. `prefers-reduced-motion` отключает автоматическое движение; явный пользовательский запуск разрешает его.

### AdminBar и category rail
- Мобильная геометрия `#adminBar` принадлежит `160-12-admin-bar-tail.css`; critical CSS в `index.html` только резервирует каркас первого кадра. Оба правила должны держать панель в ширине своей колонки: `width/max-width:100%`, обычный нижний margin, без компенсации ширины rail через отрицательный `margin-left`.
- Общая поверхность `#rail` / `#deliveryRail` не имеет CSS-border (`border-top-width` = 0). Брендовый контур мобильной капсулы задаётся токеном `--category-rail-shadow` (слой 2a): у «Пятницы» — кольцо 2px + жёсткая тень 4px как у карточек, у кофейни — мягкая тень по умолчанию. Контур не меняет раскладку; до визуальной приёмки (PROJECT_RULES §10) PR остаётся draft. Подпись категории — `clamp(10px, 2.56vw, var(--category-label-size))`: не мельче 10px.

### Временный зимний декор (24.12.2026)

- `175-winter-season.css` владеет только декоративными фоновыми SVG заголовка, chooser и меню, а также клиентских поверхностей профиля, QR, заказов, корзины и чата; ссылки на варианты брендов принадлежат `brand-tokens.css`. Псевдоэлементы пустые и не перехватывают события.
- Ранний date gate в `index.html` активен с 24 декабря до 15 января, 00:00 UTC+02:00. После истечения срока на следующем открытии/перезагрузке декор отсутствует. Гирлянда, фон и chooser доступны всем ролям; боковые украшения и орнамент меню исключены для staff, а боковые украшения также скрыты при открытом переключателе бренда или активных бонусах. Гирлянда использует существующий safe-area fallback iOS PWA; компактный landscape сохраняет рабочую геометрию.
- `tests/winter-decoration.spec.js` проверяет даты, идентичность геометрии и содержимого гостевого меню без и с декором на обоих брендах, portrait/landscape/desktop, доступность фокуса, настоящие синтетические staff-сессии в гостевом и операторском режимах, Telegram/standalone emulation, сохранение геометрии и forced-colors. Визуальный gate остаётся обязательным.

### Мобильный переключатель заведения

- `core/views.js` владеет DOM-переездом `#brandSeg`, обработчиками открытия/выбора и состоянием. Мобильная геометрия и общие состояния панели принадлежат `160-04-wrap-cls-sheets.css` (Слой 1), а значения оформления по брендам — только custom properties в `brand-tokens.css` (Слой 2a). Theme/critical CSS используют эти токены, не задавая брендовые цвета напрямую.
- Панель имеет content-sized ширину с минимумом `min(180px, calc(100vw - 24px))` и максимумом `min(232px, calc(100vw - 24px))`; высота ограничена с учётом safe-area. Обе кнопки растягиваются на одинаковую ширину панели, имеют hit area не менее 44px и используют активные brand-токены. Critical CSS `index.html` и тема `160-04-wrap-cls-sheets.css` должны сохранять одинаковую геометрию первого кадра.
- Появление панели может иметь короткую transform/opacity-анимацию; `prefers-reduced-motion` отключает её. Не задавать анимацию свойству `display`.
- Critical CSS `index.html` резервирует только закрытое/открытое раннее состояние и не должен становиться вторым владельцем размеров панели.

### Текущие исключения для category rail

- Разметка `#rail` и `#deliveryRail` остаётся статической: оба элемента — прямые дети `.wrap` в `index.html`. `core/views.js` не перемещает rail между view и sidebar и не создаёт для него отдельный host.
- `ui/category-rail.js` владеет runtime lifecycle: на mobile/compact-landscape очищает устаревшие inline sticky-стили, на desktop сохраняет выравнивание sidebar и применяет fade основной панели во время прокрутки. Повторное нажатие выбранной категории и scroll-to-top остаются в владельцах контента `menu.js` / `delivery.js`; не возвращать старую модель pin/spacer.
- Геометрия мобильной капсулы принадлежит только `150-rail.css`: fixed capsule, центрирование, inset 12px, bottom gap 10px плюс safe-area, радиус 26px и z-index. Portrait — 56px, compact landscape — 48px. Оба бренда показывают полный набор категорий без внутренней горизонтальной прокрутки; hit targets не меньше 44px, подписи скрываются только до 340px при сохранении accessible name.
- `--category-rail-bg` задаёт непрозрачную поверхность capsule по бренду; активная вкладка имеет отдельную контрастную поверхность. Проверять контраст не по прозрачному/смешанному слою, а по фактическому opaque token и отдельно по active control.
- `160-01-rail-fab-mobile.css` располагает cart FAB в отдельной lane над capsule. `20-cards.css` резервирует высоту capsule, edge gap и safe-area; дополнительная lane добавляется только при реально видимом `#cartFab.visible:not([hidden])`. При открытой корзине rail/FAB скрыты, нативная Telegram MainButton остаётся отдельным владельцем CTA.
- `index.html` зеркалит только минимальную first-frame геометрию capsule и scroll reserve. Не дублировать полную презентацию rail в critical CSS и не задавать mobile geometry из JS.
- Desktop sidebar остаётся в отдельной колонке `.wrap`; его ширина и раскладка карточек принадлежат desktop CSS. Не переносить в desktop rules mobile fixed-геометрию.
## 3. Критерии добавления и удаления CSS

Перед добавлением правила зафиксировать:
1. Какой компонент или базовый паттерн им владеет?
2. Почему существующий слой-владелец не подходит?
3. Какие бренды и breakpoints затрагиваются?
4. Есть ли похожие правила в других слоях и являются ли они реальным дублированием или намеренным fallback/override?
5. Какой тест или скриншот подтверждает сохранение геометрии?

Не удалять повторяющиеся selectors только по совпадению текста. Учитывать media-контекст, specificity, порядок подключения, inline styles, бренд, critical fallback и hydrated DOM.

## 4. First paint, fonts и CLS

### First-frame brand header contract (PR #327)

- `index.html` owns only the initial logo element, early brand selection/preload and the minimum critical `.bean` geometry needed before ESM hydration. It does not own later brand-switch rendering.
- `core/views.js` remains the canonical owner of hydrated `.bean` geometry. The matching critical rule in `index.html` is a first-frame mirror only; keep dimensions and vertical alignment in sync with `syncBrandTitle()`.
- `admin-extra.js` owns final logo attribute synchronization and load-error fallback on the existing `#brandLogoImg` node. It must not replace `#brandMark` contents during brand changes.
- Keep brand assets distinct: square coffee SVG and horizontal Friday SVG (160×40). Reserve intrinsic dimensions before image decode; do not force the Friday wordmark into a square presentation.
- Regression coverage: `tests/first-frame-brand-chrome.spec.js` checks first-frame attributes, image decode, node identity, real UI brand switching and bean geometry before/after hydration at 320×740, 390×844, 844×390 and 1440×900. This does not replace the visual acceptance gate in `PROJECT_RULES.md §10`.


Ранний HTML/CSS должен резервировать тот же внешний размер шапки, марки, поиска, медиа карточек и фиксированных контролов, который будет после загрузки CSS/шрифтов и гидратации. Проверять:
- first paint при throttled CSS/fonts;
- геометрию после hydration;
- CLS и horizontal overflow;
- 320–390 px, промежуточные mobile widths, tablet и desktop;
- staff role hydration отдельно от guest state.

Для delivery storefront существует отдельный regression contract: `docs/testing/slow-network-layout.md`. Его порог CLS и viewport breakpoints менять только при обоснованной смене UX-контракта.

## 5. Responsive визуальная приёмка

Минимальный набор состояний:
- guest · coffee;
- guest · delivery;
- cashier;
- dispatcher;
- admin;
- cart closed/open and checkout validation;
- brand switch in both directions;
- authenticated state and cold guest state.

Снимки должны быть изолированы по роли и бренду. Не считать scrape с неизвестной сессией или скрытыми staff-панелями эталоном гостевого интерфейса.

После стилей запускайте релевантные Playwright specs и полный CI. `npm run ui:baseline` использовать только при намеренном обновлении эталона после визуального review.

## 6. Логотипы и media

- Горизонтальная марка «Пятница» использует горизонтальный SVG; квадратный raster в широком боксе запрещён, если это приводит к сжатию марки.
- Для кофейни квадратный raster + SVG fallback допустим, когда форма media-box квадратная.
- Реальную загрузку/кэширование SVG и raster сверять с актуальным `public/sw.js` и тестами.

### Bento-дашборд владельца

- `#dashModal` остаётся общей модалкой двух брендов. `core/dash.js` владеет кофейной вкладкой `#dashCoffee`, её месячным фильтром и DOM отчёта; `core/dash-orders.js` отдельно владеет вкладкой «Пятница».
- Общие Bento-примитивы (сетка, плитки, подписи, график и списки) принадлежат `160-13-dashboard-bento.css` (слой 1) и scoped под `#dashModal`. Дополнительная геометрия месячного журнала scoped под `#dashCoffee`.
- Не смешивать подарочные списания и штампы с продажами напитков: история хранит выбранный вид только для бесплатного кофе; штамп фиксирует начисление, но не товарную позицию.

## 7. Ownership

Полная карта DOM/CSS владельцев: `docs/module-map.md`. При переносе владения или изменении точки входа обновлять карту в том же PR. В случае расхождения сверяться с фактическим кодом и фиксировать корректировку в отдельном diff.

## 8. Проверки

- `npm run pretest`
- `npx playwright test <relevant-spec>`
- `npm run audit`
- просмотр CI screenshots/report, если сценарий их прикладывает

Не ослаблять assertions для сокрытия layout regressions. Визуальное изменение принимается только после сравнения screenshot states и review фактического responsive поведения.


### Диспетчерские напоминания и отзывы заказов

- `orders.js` остаётся единственным владельцем очереди `#ordersList` и панели `#dispatchAttentionBar`; модуль подключает только scoped-файл `ui/dispatch-orders.css`. `core/dash-reviews.js` подключает `ui/dash-reviews.css` для своего pane и активного состояния вкладки. Оба stylesheet link создаются соответствующими ESM-модулями, не `index.html`.
- Таймерная политика клиентского представления находится в `core/order-reminder-policy.js`; `orders.js` — единственный runtime-потребитель и владелец применения этой политики.
- `core/dash-reviews.js` владеет только pane `#dashReviews` и диалогом заказа внутри общего `#dashModal`; `core/dash.js` владеет переключением вкладок.
- Срочность активной очереди адресована только роли `dispatch`: после 5 минут у нового заказа и после дедлайна текущей стадии мигает следующая кнопка статуса, а карточка получает соответствующий уровень срочности. Кассир и администратор не получают мигание или звуковые сигналы.
- `ui/dispatch-orders.css` владеет анимацией кнопки следующего действия (`is-next`, `is-new`, `is-soon`, `is-overdue`, `is-critical`) и карточки заказа. `prefers-reduced-motion` и пользовательский переключатель визуальных сигналов отключают движение.
- Таймерные пороги: `new` — 5 минут на принятие; `accept` — 5 минут на начало приготовления; `cook` — 30/45/60/90/120 минут по нагрузке корзины; `way` — 45 минут. Сирена звучит при истечении этапа и повторяется раз в минуту до смены статуса; только на экране диспетчера после разрешения браузерного аудио.
- Проверять safe-area, overflow, клавиатурный фокус и hit-targets в dispatcher на mobile portrait/landscape и desktop; для other staff roles проверить отсутствие urgency motion/audio.
