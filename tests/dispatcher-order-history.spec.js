import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

function orderFixture(overrides = {}) {
  return {
    id: 'fixture-order', no: 64, status: 'done', is_preorder: 1,
    name: 'History Buyer', phone: '+7 900 000-00-00',
    method: 'pickup', place: '', addr: '', slot: '29.11 | 18:00–18:30',
    pay: 'card', created: '2026-11-29T09:08:00.000Z', total: 2754,
    items: [{ qty: 1, name: 'Пицца' }], gifts: [], ...overrides,
  };
}

async function enterDispatcher(page) {
  const seeded = await page.request.post('/__test/staff-session', { data: { role: 'dispatch', name: 'Dispatcher Test' } });
  expect(seeded.ok()).toBe(true);
  const staff = await seeded.json();
  await page.addInitScript(token => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', 'dispatch');
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  }, staff.token);
  await page.route('**/api/orders', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ orders: [
      orderFixture({ id: 'active-order', no: 70, status: 'cook', is_preorder: 0 }),
      orderFixture({ id: 'done-preorder', no: 64, status: 'done', is_preorder: 1 }),
      orderFixture({ id: 'cancelled-order', no: 63, status: 'cancel', is_preorder: 1 }),
    ] }),
  }));
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function');
  await page.evaluate(() => window.setMode('orders'));
  await expect(page.locator('.orderCard[data-oid="active-order"]')).toBeVisible();
  await expect(page.locator('.orderCard[data-oid="done-preorder"]')).toHaveCount(0);
  await expect(page.locator('.orderCard[data-oid="cancelled-order"]')).toHaveCount(0);
}

test('completed preorders leave the active queue and number history waits for submit', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const historyCalls = [];
  await page.route('**/api/orders/history**', async route => {
    const url = new URL(route.request().url());
    historyCalls.push(url.searchParams.toString());
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ orders: [orderFixture({ id: 'history-preorder' })], hasMore: false }),
    });
  });
  await enterDispatcher(page);
  await page.getByRole('button', { name: 'История' }).click();
  const dialog = page.getByRole('dialog', { name: 'История заказов' });
  await expect(dialog).toBeVisible();
  expect(historyCalls).toHaveLength(0);
  await dialog.locator('#ordersHistoryNo').fill('64');
  await dialog.getByRole('button', { name: 'Найти' }).click();
  const historicalOrder = dialog.locator('.orderCard[data-oid="history-preorder"]');
  await expect(historicalOrder).toBeVisible();
  await expect(historicalOrder).toContainText('Предзаказ');
  await expect(historicalOrder).toContainText('Выполнен');
  await expect(historicalOrder.locator('[data-os], [data-dly]')).toHaveCount(0);
  expect(historyCalls).toEqual(['no=64']);
  const screenshot = await page.screenshot();
  await testInfo.attach('dispatcher-order-history-number-search', { body: screenshot, contentType: 'image/png' });
});

test('date history is paginated and the next page loads only on demand', async ({ page }) => {
  let pageNumber = 0;
  const historyCalls = [];
  await page.route('**/api/orders/history**', async route => {
    const url = new URL(route.request().url());
    historyCalls.push(url.searchParams.toString());
    pageNumber += 1;
    const orders = pageNumber === 1
      ? [orderFixture({ id: 'history-page-one', no: 64 })]
      : [orderFixture({ id: 'history-page-two', no: 63, status: 'cancel' })];
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ orders, hasMore: pageNumber === 1 }),
    });
  });
  await enterDispatcher(page);
  await page.getByRole('button', { name: 'История' }).click();
  const dialog = page.getByRole('dialog', { name: 'История заказов' });
  expect(historyCalls).toHaveLength(0);
  await dialog.locator('#ordersHistoryDate').fill('2026-11-29');
  await dialog.getByRole('button', { name: 'Найти' }).click();
  await expect(dialog.locator('[data-oid="history-page-one"]')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Показать ещё' })).toBeVisible();
  expect(historyCalls).toEqual(['date=2026-11-29']);
  await dialog.getByRole('button', { name: 'Показать ещё' }).click();
  await expect(dialog.locator('[data-oid="history-page-two"]')).toBeVisible();
  expect(historyCalls).toEqual(['date=2026-11-29', 'date=2026-11-29&beforeNo=64']);
});
