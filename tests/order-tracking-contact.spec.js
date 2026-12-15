import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

async function openDeliveryApp(page) {
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    localStorage.removeItem('zt_chatctx');
    localStorage.setItem('zt_cart', JSON.stringify([{
      key: 'pickup-test', id: 'pickup-test', oi: -1, name: 'Тестовая позиция',
      price: 100, qty: 1, sz: 0
    }]));
    sessionStorage.removeItem('zt_support_ctx');
    sessionStorage.setItem('splashDone', '1');
  });
  await page.goto('/?brand=delivery');
}

test('самовывоз скрывает адресную группу без ошибок DOM', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  // Fix the browser clock at 17:00 Kaliningrad time so the normal pickup discount is deterministic.
  await page.clock.install({ time: new Date('2026-11-02T15:00:00.000Z') });
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.renderCart === 'function');
  await page.evaluate(() => document.getElementById('cartPanel').classList.add('open'));

  const deliveryGroup = page.locator('#checkoutDeliveryGroup');
  await expect(deliveryGroup).toBeVisible();

  await page.locator('#checkoutMethod').selectOption('pickup');
  await expect(deliveryGroup).toBeHidden();
  await expect(page.locator('#cartDiscount')).toContainText('10%');

  await page.locator('#checkoutMethod').selectOption('delivery');
  await expect(deliveryGroup).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test('регистрационная бесплатная доставка сохраняется во время обеденной акции', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-02T10:00:00.000Z') });
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    localStorage.setItem('zt_user', 'registered-guest-lunch-test-token');
    localStorage.removeItem('zt_cartpromo');
    localStorage.setItem('zt_cart', JSON.stringify([{
      key: 'registration-free-delivery-test',
      id: 'registration-free-delivery-test',
      oi: -1,
      name: 'Тестовая позиция',
      price: 1000,
      qty: 1,
      sz: 0
    }]));
    sessionStorage.setItem('splashDone', '1');
  });

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    let body = { ok: true, items: [], orders: [], pending: [], customers: [], threads: [], msgs: [], promos: [] };
    if (url.pathname === '/api/me') {
      body = {
        customer: {
          id: 'registered-guest-lunch-test',
          name: 'Lunch Guest',
          phone: '+7 999 123-45-67',
          role: 'guest',
          verified: 1,
          cups: 0,
          stamps: 0,
          free: 0,
          history: [],
          qr: 'registered-guest-lunch-test'
        }
      };
    } else if (url.pathname === '/api/me/free-delivery') {
      body = { code: 'B1234ABCD' };
    } else if (url.pathname === '/api/promo/info') {
      body = {
        ok: true,
        kind: 'freeship',
        value: 0,
        code: url.searchParams.get('code')
      };
    } else if (url.pathname === '/api/delivery/info') {
      body = {
        zones: [{ fee: 200, places: ['Янтарный'] }],
        today: { isOpen: true, canAcceptAsap: true, open: 11, close: 22 },
        schedule: { open: 11, close: 22 },
        days: [],
        busySlots: [],
        weekPromo: null,
        pizzaMonth: null
      };
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body)
    });
  });

  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => window.me && window.me.id === 'registered-guest-lunch-test');
  await page.waitForFunction(() => typeof window.refreshDeliveryInfo === 'function');
  await page.evaluate(() => window.refreshDeliveryInfo());
  await page.waitForFunction(() => typeof window.renderCart === 'function');
  await page.evaluate(() => {
    document.getElementById('cartPanel').classList.add('open');
    window.renderCart();
  });
  await page.locator('#checkoutPlace').selectOption('Янтарный');

  await expect(page.locator('#cartSubtotal')).toContainText('1 000 ₽');
  await expect(page.locator('#cartDiscount')).toContainText('Обеденная акция · 20%');
  await expect(page.locator('#cartDiscount')).toContainText('−200 ₽');
  await expect(page.locator('#cartDiscount')).toContainText('Будни, 11:00–15:00');
  await expect(page.locator('#cartFee')).toContainText('Бесплатно');
  await expect(page.locator('#cartFee')).toHaveClass(/is-free/);
  await expect(page.locator('#cartFee')).toContainText('Бонус за регистрацию');
  await expect(page.locator('#cartFee')).toContainText('экономия 200 ₽');
  await expect(page.locator('#cartPromoLine')).toContainText('Бонус за регистрацию применён');
  await expect.poll(() => page.evaluate(() => window.totalsNow().total)).toBe(800);
});

test('контакт из заказа открывает доставочный чат с историей и номером заказа', async ({ page }) => {
  const threadKeys = [];
  await page.route('**/api/chat/thread**', async route => {
    threadKeys.push(new URL(route.request().url()).searchParams.get('key') || '');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ msgs: [] })
    });
  });
  await page.route('**/api/orders/mine', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ orders: [] })
  }));

  await openDeliveryApp(page);
  await page.waitForFunction(() =>
    typeof window.openOrderTrackModal === 'function' &&
    typeof window.reloadChatThread === 'function' &&
    window.chatState
  );

  await page.evaluate(() => window.openOrderTrackModal({
    id: 'order-1234',
    no: 1234,
    status: 'new',
    total: 890,
    items: [{ id: 1, name: 'Пицца', price: 890, qty: 1 }]
  }));

  await page.locator('#orderTrackModal [data-ot-chat]').click();

  await expect(page.locator('#chatPanel')).toHaveClass(/open/);
  await expect(page.locator('#chatPanel .chatHead')).toContainText('доставка');
  await expect(page.locator('#chatMsgs')).toContainText('Привет! Я Ника, поддержка доставки');
  await expect(page.locator('#chatInput')).toHaveValue(
    'Здравствуйте! У меня вопрос по заказу №1234.'
  );
  await expect.poll(() => threadKeys.some(key => key.endsWith(':d'))).toBe(true);
  await expect(page.locator('#orderTrackModal')).not.toHaveClass(/show/);
});


test('тариф доставки в корзине совпадает с серверной сеткой для всех населённых пунктов', async ({ page }) => {
  await page.route('**/api/delivery/info', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      zones: [
        { fee: 200, places: ['Янтарный', 'Покровское', 'Синявино'] },
        { fee: 500, places: ['Кленовое', 'Охотное', 'Русское', 'Поваровка', 'Морозовка', 'Янтаровка', 'Красноторовка', 'Ягодное'] },
        { fee: 1100, places: ['Донское', 'Прислово'] }
      ],
      today: { isOpen: true, canAcceptAsap: true, open: 11, close: 22 },
      schedule: { open: 11, close: 22 },
      days: [],
      busySlots: [],
      weekPromo: null,
      pizzaMonth: null
    })
  }));

  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.refreshDeliveryInfo === 'function');
  await page.evaluate(() => window.refreshDeliveryInfo());
  await page.waitForFunction(() => window.deliveryInfo && window.deliveryInfo.zones.length === 3);
  await page.evaluate(() => {
    document.getElementById('cartPanel').classList.add('open');
    window.renderCart();
  });

  const tariffs = [
    ['Янтарный', 200], ['Покровское', 200], ['Синявино', 200],
    ['Кленовое', 500], ['Охотное', 500], ['Русское', 500], ['Поваровка', 500],
    ['Морозовка', 500], ['Янтаровка', 500], ['Красноторовка', 500], ['Ягодное', 500],
    ['Донское', 1100], ['Прислово', 1100]
  ];

  await expect.poll(() => page.evaluate(() => window.AddressModule.getStreets('Донское').length)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.AddressModule.getStreets('Неизвестное'))).toEqual([]);
  expect(await page.evaluate(() => window.AddressModule.isValidStreet('Янтарный', 'Советская'))).toBe(true);
  expect(await page.evaluate(() => window.AddressModule.isValidStreet('Янтарный', 'Несуществующая'))).toBe(false);

  for (const [place, expectedFee] of tariffs) {
    await page.locator('#checkoutPlace').selectOption(place);
    await expect.poll(() => page.evaluate(() => window.totalsNow().fee)).toBe(expectedFee);
    await expect(page.locator('#cartFee')).toContainText(expectedFee.toLocaleString('ru-RU'));
  }
});


test('повтор заказа из карточки сохраняет выбранный вариант и платные модификаторы', async ({ page }) => {
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function');

  await page.evaluate(() => {
    window.__cartBeforeRepeat = window.cart;
    window.openOrderTrackModal({
    id: 'order-reorder-1',
    no: 77,
    status: 'done',
    total: 2040,
    items: [{
      id: 'pz-test',
      oi: 2,
      name: 'Тестовая пицца',
      opt: '35 см, тонкое',
      sz: 35,
      price: 970,
      qty: 2,
      modifiers: [{ id: 'cheese-test', name: 'Доп. сыр', price: 50 }]
    }]
    });
  });

  await page.locator('#orderTrackModal [data-ot-repeat]').click();

  const cartState = await page.evaluate(() => ({
    sameArray: window.cart === window.__cartBeforeRepeat,
    item: window.cart[0]
  }));
  expect(cartState.sameArray).toBe(true);
  const restored = cartState.item;
  expect(restored).toMatchObject({
    key: 'pz-test_2',
    id: 'pz-test',
    oi: 2,
    opt: '35 см, тонкое',
    sz: 35,
    price: 970,
    qty: 2,
    modifiers: [{ id: 'cheese-test', name: 'Доп. сыр', price: 50 }]
  });
  await expect(page.locator('#cartPanel')).toHaveClass(/open/);
});


test('карточка трекинга различает отмену и самовывоз, показывает модификаторы и eta', async ({ page }) => {
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function');

  await page.evaluate(() => window.openOrderTrackModal({
    id: 'cancelled-order',
    no: 81,
    status: 'cancel',
    method: 'delivery',
    total: 1200,
    fee: 200,
    items: [{ id: 'cancelled-pizza', name: 'Пицца', price: 1000, qty: 1 }]
  }));
  const modal = page.locator('#orderTrackModal');
  await expect(modal).toContainText('Заказ отменён');
  await expect(modal).not.toContainText('Заказ принят');
  await expect(modal.locator('.ot-progress')).toHaveCount(0);
  await page.locator('#orderTrackModal [data-ot-close]').click();

  await page.evaluate(() => window.openOrderTrackModal({
    id: 'pickup-order',
    no: 82,
    status: 'cook',
    method: 'pickup',
    eta: '+15 мин',
    slot: 'asap',
    total: 1450,
    fee: 0,
    discount: 100,
    discount_label: 'Скидка',
    gifts: [{ name: 'Соус', qty: 1 }],
    items: [{
      id: 'pickup-pizza',
      name: 'Пицца',
      price: 1350,
      qty: 1,
      modifiers: [{ id: 'extra-cheese', name: 'Дополнительный сыр', price: 100 }]
    }]
  }));
  await expect(modal).toContainText('готовится к самовывозу');
  await expect(modal).toContainText('Советская, 38А');
  await expect(modal).not.toContainText('Курьер в пути');
  await expect(modal).toContainText('Дополнительный сыр');
  await expect(modal).toContainText('+15 мин');
  await expect(modal).toContainText('Соус');
  await expect(modal).not.toContainText('Доставка:');
  await expect(modal).toContainText('−100 ₽');
  await expect(modal).toContainText('Итого:');
  await page.locator('#orderTrackModal [data-ot-close]').click();

  await page.evaluate(() => window.openOrderTrackModal({
    id: 'delivery-way-order', no: 83, status: 'way', method: 'delivery',
    addr: 'Советская, 10', fee: 200, total: 1500, eta: '+20 мин', items: []
  }));
  await expect(modal).toContainText('Курьер выехал');
  await expect(modal).toContainText('Доставка:');
  await expect(modal).toContainText('Советская, 10');
});

test('a late terminal response for a closed order cannot replace or stop tracking a newer order', async ({ page }) => {
  await page.clock.install();
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function');
  await page.evaluate(() => {
    const originalApi = window.api;
    const first = { id: 'late-a', no: 901, status: 'new', method: 'delivery', total: 500, items: [] };
    const second = { ...first, id: 'current-b', no: 902 };
    window.__trackRace = { first, second, pending: [], current: second };
    window.api = function (path, ...args) {
      if (path !== '/orders/mine') return originalApi.call(this, path, ...args);
      return new Promise(resolve => window.__trackRace.pending.push(resolve));
    };
    window.openOrderTrackModal(first);
  });
  const modal = page.locator('#orderTrackModal');
  await expect(modal.locator('.ot-title')).toContainText('#901');
  await page.clock.runFor(5000);
  await expect.poll(() => page.evaluate(() => window.__trackRace.pending.length)).toBe(1);
  await page.evaluate(async () => {
    const race = window.__trackRace;
    window.closeOrderTrackModal();
    window.openOrderTrackModal(race.second);
    race.pending.shift()({ orders: [{ ...race.first, status: 'done' }] });
    await Promise.resolve();
  });
  await expect(modal.locator('.ot-title')).toContainText('#902');
  await page.clock.runFor(5000);
  await expect.poll(() => page.evaluate(() => window.__trackRace.pending.length)).toBe(1);
  await page.evaluate(async () => {
    const race = window.__trackRace;
    race.pending.shift()({ orders: [{ ...race.second, status: 'way' }] });
    await Promise.resolve();
  });
  await expect(modal.locator('.ot-title')).toContainText('#902');
  await expect(modal).toContainText('Курьер выехал');
});

test('opening another order with identical details updates the order number', async ({ page }) => {
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function');
  await page.evaluate(() => {
    const order = { id: 'same-a', no: 903, status: 'new', method: 'delivery', total: 500, items: [] };
    window.openOrderTrackModal(order);
    window.openOrderTrackModal({ ...order, id: 'same-b', no: 904 });
  });
  await expect(page.locator('#orderTrackModal .ot-title')).toContainText('#904');
});

test('delivery tracker distinguishes every actual status at mobile and landscape sizes', async ({ page }, testInfo) => {
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function');
  for (const viewport of [{ width: 320, height: 740 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    for (const [status, index, label] of [['new', 0, 'Оформлен'], ['accept', 1, 'Принят'], ['cook', 2, 'Готовится'], ['way', 3, 'Курьер в пути'], ['done', 4, 'Доставлен']]) {
      await page.evaluate(stage => window.openOrderTrackModal({
        id: 'five-stage-order', no: 905, status: stage, method: 'delivery', total: 500, items: []
      }), status);
      const modal = page.locator('#orderTrackModal');
      await expect(modal.locator('.ot-progress')).toHaveAttribute('data-step-idx', String(index));
      await expect(modal.locator('.ot-step')).toHaveCount(5);
      await expect(modal.locator('.ot-step.active .ot-lbl')).toHaveText(label);
      await expect(modal.locator('.ot-step[aria-current="step"]')).toHaveCount(1);
      const fits = await modal.locator('.ot-progress').evaluate(el => el.scrollWidth <= el.clientWidth + 1);
      expect(fits).toBe(true);
      const geometry = await modal.evaluate(el => {
        const badge = el.querySelector('.ot-head-badge').getBoundingClientRect();
        const close = el.querySelector('[data-ot-close]').getBoundingClientRect();
        const overlaps = badge.left < close.right && badge.right > close.left &&
          badge.top < close.bottom && badge.bottom > close.top;
        const steps = [...el.querySelectorAll('.ot-step')];
        return {
          overlaps,
          rows: new Set(steps.map(step => Math.round(step.getBoundingClientRect().top))).size,
          labelsFit: steps.every(step => {
            const label = step.querySelector('.ot-lbl');
            return label.scrollWidth <= label.clientWidth + 1;
          }),
          closeWidth: close.width, closeHeight: close.height,
        };
      });
      expect(geometry.overlaps, 'status badge must not be covered by close button').toBe(false);
      expect(geometry.labelsFit).toBe(true);
      expect(geometry.closeWidth).toBeGreaterThanOrEqual(44);
      expect(geometry.closeHeight).toBeGreaterThanOrEqual(44);
      if (viewport.width <= 460) expect(geometry.rows, 'narrow timeline uses complete readable rows').toBe(5);
      if (status === 'new') {
        await expect(modal).toContainText('ожидает подтверждения');
        await expect(modal).not.toContainText('около 45 минут');
      }
      if (status === 'accept' || status === 'cook') await testInfo.attach(
        'tracking-' + viewport.width + '-' + status, { body: await page.screenshot(), contentType: 'image/png' });
    }
  }
});

test('terminal order tracker clears private content on account change', async ({ page }) => {
  // Synthetic session identity is the subject of this test, not server auth.
  await page.route('**/api/orders/mine**', route => route.fulfill({ json: { orders: [] } }));
  await page.route('**/api/me', route => route.fulfill({ json: { customer: {
    id: 'track-a', role: 'guest', name: 'A', verified: 1
  } } }));
  await page.route('**/api/chat/thread**', route => route.fulfill({ json: { msgs: [] } }));
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function' && typeof window.setUser === 'function');
  await page.evaluate(() => {
    window.setUser('track-account-a', { id: 'track-a', role: 'guest', name: 'A' });
    window.openOrderTrackModal({ id: 'private-a', no: 906, status: 'done', method: 'delivery', addr: 'Private address A', items: [] });
  });
  await expect(page.locator('#orderTrackModal.show')).toContainText('Private address A');
  await page.evaluate(() => window.setUser('track-account-b', { id: 'track-b', role: 'guest', name: 'B' }));
  await expect(page.locator('#orderTrackModal.show')).toHaveCount(0);
  await expect(page.locator('#orderTrackModal')).not.toContainText('Private address A');
});

test('live status update preserves the focused action within the tracker', async ({ page }) => {
  await page.clock.install();
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function');
  await page.evaluate(() => {
    const order = { id: 'focus-order', no: 907, status: 'new', method: 'delivery', total: 500, items: [] };
    const previous = window.api;
    window.api = (path, ...args) => path === '/orders/mine'
      ? Promise.resolve({ orders: [{ ...order, status: 'accept' }] })
      : previous(path, ...args);
    window.openOrderTrackModal(order);
    document.querySelector('#orderTrackModal [data-ot-chat]').focus();
  });
  await page.clock.runFor(5000);
  await expect(page.locator('#orderTrackModal .ot-head-badge')).toContainText('подтверждён');
  await expect(page.locator('#orderTrackModal [data-ot-chat]')).toBeFocused();
  await expect(page.locator('#orderTrackModal')).toHaveAttribute('role', 'dialog');
});

test('real guest checkout, dispatcher support, fulfillment and customer history share one order', async ({ page, browser }, testInfo) => {
  test.setTimeout(120000);
  const digits = '9' + String(Math.floor(100000000 + Math.random() * 900000000));
  const phone = '+7 ' + digits.slice(0, 3) + ' ' + digits.slice(3, 6) + '-' +
    digits.slice(6, 8) + '-' + digits.slice(8, 10);
  const otp = await page.request.post('/__test/otp', {
    data: { key: 'reg:' + phone, code: '2468', expiresInMs: 300000 }
  });
  expect(otp.ok()).toBe(true);
  const registration = await page.request.post('/api/auth/register', {
    data: { name: 'Lifecycle guest', phone, pin: '1234', consent: true, code: '2468' }
  });
  const registrationText = await registration.text();
  expect(registration.status(), registrationText).toBe(200);
  const guest = JSON.parse(registrationText);
  expect(guest.customer.verified).toBe(1);

  const staffResponse = await page.request.post('/__test/staff-session', {
    data: { role: 'dispatch', name: 'Lifecycle dispatcher' }
  });
  expect(staffResponse.ok()).toBe(true);
  const staff = await staffResponse.json();
  const staffContext = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
    // Functional flow uses real controls with the existing accessibility motion preference.
    // The dispatcher visual suite separately exercises normal-motion urgency animations.
    reducedMotion: 'reduce'
  });
  try {
    async function initSession(target, token) {
      await target.addInitScript(value => {
        localStorage.setItem('zt_user', value);
        localStorage.setItem('zt_onb', '1');
        localStorage.setItem('zt_inst_hide', '1');
        localStorage.setItem('zt_dispatch_reminder_prefs', JSON.stringify({
          sound: false, visual: true, volume: 0.2, intensity: 2
        }));
        sessionStorage.setItem('splashDone', '1');
      }, token);
    }
    const dispatch = await staffContext.newPage();
    await initSession(page, guest.token);
    await initSession(dispatch, staff.token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?brand=delivery');
    await page.waitForFunction(id => window.me?.id === id && window.DMENU?.some(p => Array.isArray(p.opts) && p.opts.some(o => Number(o.p) > 0)), guest.customer.id);
    // Seed the cart through its production owner using an actual server menu item.
    await page.evaluate(() => {
      const product = window.DMENU.filter(p => Array.isArray(p.opts) && p.opts.some(o => Number(o.p) > 0) && p.on !== 0)
        .sort((a, b) => Math.max(...b.opts.map(o => Number(o.p) || 0)) - Math.max(...a.opts.map(o => Number(o.p) || 0)))[0];
      if (!product) throw new Error('No available variant in delivery catalog');
      const oi = product.opts.reduce((best, option, index) =>
        Number(option.p) > Number(product.opts[best].p) ? index : best, 0);
      const option = product.opts[oi];
      window.replaceCartItems([]);
      for (let i = 0; i < 3; i++) window.addDeliveryCartItem(product, { optionIndex: oi, option, price: Number(option.p) });
    });
    await page.locator('#cartFab').click();
    await page.locator('#checkoutMethod').selectOption('delivery');
    await page.locator('#checkoutPlace').selectOption('Янтарный');
    await page.locator('#checkoutStreet').fill('Советская');
    await page.locator('#checkoutHouse').fill('1');
    await page.locator('#checkoutTimeModeSeg [data-tmode="slot"]').click();
    const slot = page.locator('#checkoutSlot');
    await expect.poll(() => slot.locator('option').evaluateAll(options =>
      options.filter(o => !o.disabled && o.value.includes('|')).length
    )).toBeGreaterThan(0);
    const slotValue = await slot.locator('option').evaluateAll(options =>
      options.filter(o => !o.disabled && o.value.includes('|')).at(-1).value);
    await slot.selectOption(slotValue);
    const checkout = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/orders' && response.request().method() === 'POST');
    await page.locator('#checkoutBtn').click();
    const created = await checkout;
    const checkoutText = await created.text();
    expect(created.ok(), checkoutText).toBe(true);
    const { order } = JSON.parse(checkoutText);
    expect(order.status).toBe('new');
    const tracker = page.locator('#orderTrackModal');
    await expect(tracker.locator('.ot-title')).toContainText('#' + order.no);
    await expect(tracker.locator('.ot-progress')).toHaveAttribute('data-step-idx', '0');
    await testInfo.attach('lifecycle-guest-created', { body: await page.screenshot(), contentType: 'image/png' });

    await dispatch.goto('/?brand=delivery&tab=staff_orders');
    await dispatch.waitForFunction(() => window.me?.role === 'dispatch' && window.mode === 'orders');
    const card = dispatch.locator('.orderCard[data-oid="' + order.id + '"]');
    await expect(card).toBeVisible();
    await testInfo.attach('lifecycle-dispatch-new', { body: await dispatch.screenshot(), contentType: 'image/png' });

    // The guest opens support directly from the actual order.
    await tracker.locator('[data-ot-chat]').click();
    await expect(page.locator('#chatInput')).toHaveValue(new RegExp('№' + order.no));
    await page.locator('#chatInput').fill('позови сотрудника');
    await page.locator('#chatInput').press('Enter');
    const call = page.locator('.chatHint', { hasText: 'Позвать сотрудника' });
    await expect(call).toBeVisible();
    await call.click();
    await page.locator('.chatHint.armed').click();
    await expect.poll(() => page.evaluate(() => window.getChatSupportState())).toBe('waiting');
    const key = await page.evaluate(() => window.chatKey());
    expect(key.endsWith(':d')).toBe(true);
    await dispatch.evaluate(() => window.openStaffChat('delivery'));
    await dispatch.locator('#scList [data-sck="' + key + '"]').click();
    await expect(dispatch.locator('#scSend')).toBeEnabled();
    await dispatch.locator('#scInput').fill('Заказ принят в работу');
    await dispatch.locator('#scSend').click();
    await expect(page.locator('#chatMsgs .msg.staff', { hasText: 'Заказ принят в работу' })).toBeVisible({ timeout: 20000 });
    await testInfo.attach('lifecycle-guest-human-reply', { body: await page.screenshot(), contentType: 'image/png' });
    await dispatch.locator('#scCloseThread').click();
    await expect.poll(() => page.evaluate(() => window.getChatSupportState()), { timeout: 20000 }).toBe('closed');
    await dispatch.locator('#scClose').click();
    await page.locator('#chatClose').click();
    await page.evaluate(async id => {
      const result = await window.api('/orders/mine?id=' + encodeURIComponent(id));
      window.openOrderTrackModal(result.orders[0]);
    }, order.id);

    // Every click is the dispatcher's actual next-action control; the guest polls the actual database.
    for (const [status, index] of [['accept', 1], ['cook', 2], ['way', 3], ['done', 4]]) {
      const changed = dispatch.waitForResponse(response => new URL(response.url()).pathname === '/api/orders/' + order.id + '/status' &&
        response.request().method() === 'POST');
      await card.locator('[data-os="' + status + '"]').click({ timeout: 10000 });
      expect((await changed).ok()).toBe(true);
      await expect(tracker.locator('.ot-progress')).toHaveAttribute('data-step-idx', String(index), { timeout: 20000 });
    }
    await expect(card).toHaveCount(0);
    await expect(tracker.locator('.ot-step.active .ot-lbl')).toHaveText('Доставлен');
    await testInfo.attach('lifecycle-guest-delivered', { body: await page.screenshot(), contentType: 'image/png' });
    const final = await page.request.get('/api/orders/mine?id=' + encodeURIComponent(order.id), {
      headers: { Authorization: 'Bearer ' + guest.token }
    });
    expect(final.ok()).toBe(true);
    expect((await final.json()).orders[0].status).toBe('done');
    const history = await dispatch.request.get('/api/orders/history?no=' + order.no, {
      headers: { Authorization: 'Bearer ' + staff.token }
    });
    expect(history.ok()).toBe(true);
    expect((await history.json()).orders.map(item => item.id)).toContain(order.id);
  } finally {
    await staffContext.close();
  }
});

test('tracking marks a failed or missing poll stale and clears the notice on an unchanged successful response', async ({ page }, testInfo) => {
  await page.clock.install();
  await openDeliveryApp(page);
  await page.waitForFunction(() => typeof window.openOrderTrackModal === 'function');
  await page.evaluate(() => {
    const original = window.api;
    const order = { id:'freshness-order',no:905,status:'cook',method:'delivery',total:500,items:[] };
    window.__freshnessTest = { fail:true, missing:false, calls:0 };
    window.api = async function(path, ...args) {
      if (path !== '/orders/mine' && !path.startsWith('/orders/mine?id=')) return original.call(this,path,...args);
      window.__freshnessTest.calls++;
      if (window.__freshnessTest.fail) throw new Error('offline');
      return {orders:window.__freshnessTest.missing ? [] : [order]};
    };
    window.openOrderTrackModal(order);
  });
  const modal = page.locator('#orderTrackModal');
  await expect(modal).toContainText('Заказ готовится');
  await page.clock.runFor(5000);
  await expect(modal.locator('[data-ot-freshness]')).toBeVisible();
  await expect(modal.locator('[data-ot-freshness]')).toContainText('Не удалось обновить');
  await expect(modal).toContainText('Заказ готовится');
  await page.evaluate(() => { window.__freshnessTest.fail = false; });
  await page.clock.runFor(5000);
  await expect(modal.locator('[data-ot-freshness]')).toBeHidden();
  await expect(modal).toContainText('Заказ готовится');
  await page.evaluate(() => { window.__freshnessTest.missing = true; });
  await page.clock.runFor(5000);
  await expect(modal.locator('[data-ot-freshness]')).toBeVisible();
  await expect(modal.locator('[data-ot-freshness]')).toContainText('Последнее обновление:');
  await testInfo.attach('tracking-stale-status', { body: await page.screenshot({ animations:'disabled' }), contentType:'image/png' });
  await page.evaluate(() => {
    window.closeOrderTrackModal();
    window.openOrderTrackModal({id:'another-order',no:906,status:'done',method:'delivery',total:500,items:[]});
  });
  await expect(modal.locator('[data-ot-freshness]')).toBeHidden();
  await expect(modal.locator('.ot-title')).toContainText('#906');
});
