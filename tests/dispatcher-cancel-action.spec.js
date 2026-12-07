import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('dispatcher cards show the next required stage, one cancel action and no shortcuts', async ({ page }) => {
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
      {
        id: 'active-order', no: 51, status: 'new', name: 'Test Buyer',
        phone: '+7 900 000-00-00', method: 'delivery', place: 'Янтарный', addr: 'Советская, 1',
        slot: 'asap', pay: 'cash', created: '2026-11-03T19:00:00.000Z', total: 500,
        items: [{ qty: 1, name: 'Пицца' }]
      },
      {
        id: 'cancelled-order', no: 50, status: 'cancel', name: 'Test Buyer',
        phone: '+7 900 000-00-00', method: 'delivery', place: 'Янтарный', addr: 'Советская, 1',
        slot: 'asap', pay: 'cash', created: '2026-11-03T18:00:00.000Z', total: 500,
        items: [{ qty: 1, name: 'Пицца' }]
      }
    ] })
  }));

  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function');
  await page.evaluate(() => window.setMode('orders'));

  const active = page.locator('.orderCard[data-oid="active-order"]');
  const cancelled = page.locator('.orderCard[data-oid="cancelled-order"]');
  await expect(active).toBeVisible();
  await expect(active.locator('.ocProgressStep')).toHaveCount(5);
  await expect(active.locator('.ocProgressStep').nth(0)).toContainText('Новый');
  await expect(active.locator('.ocProgressStep').nth(1)).toContainText('Принят');
  await expect(active.locator('.ocProgressStep').nth(2)).toContainText('Готовится');
  await expect(active.locator('.ocProgressStep').nth(3)).toContainText('В пути');
  await expect(active.locator('.ocNextStep')).toHaveCount(1);
  await expect(active.locator('.ocNextAction')).toContainText('Принять заказ');
  await expect(active.locator('[data-os="cancel"]')).toHaveCount(1);
  await expect(active.getByRole('button', { name: /Отменить/ })).toHaveCount(1);
  await expect(active.locator('[data-os="accept"]')).toHaveCount(1);
  await expect(active.locator('[data-os="done"]')).toHaveCount(0);
  await expect(active.locator('[data-dly="15"]')).toBeVisible();
  await expect(active.locator('[data-dly="30"]')).toBeVisible();

  let cancelRequests = 0;
  await page.route('**/api/orders/active-order/status', route => {
    cancelRequests += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  page.once('dialog', dialog => dialog.dismiss());
  await active.locator('[data-os="cancel"]').click();
  await expect.poll(() => cancelRequests).toBe(0);

  page.once('dialog', dialog => {
    expect(dialog.message()).toContain('#51');
    return dialog.accept();
  });
  await active.locator('[data-os="cancel"]').click();
  await expect.poll(() => cancelRequests).toBe(1);

  await expect(cancelled).toHaveCount(0);
});
