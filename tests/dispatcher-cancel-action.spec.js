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

test('stale status conflict refreshes the queue immediately and removes the terminal order', async ({ page }) => {
  const seeded = await page.request.post('/__test/staff-session', { data: { role: 'dispatch', name: 'Conflict Dispatcher' } });
  expect(seeded.ok()).toBe(true);
  const staff = await seeded.json();
  await page.addInitScript(token => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', 'dispatch');
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  }, staff.token);
  let terminal = false, requests = 0;
  const order = { id: 'conflict-order', no: 61, status: 'new', name: 'Test Buyer',
    phone: '+7 900 000-00-00', method: 'delivery', place: 'Янтарный', addr: 'Советская 1',
    slot: 'asap', pay: 'cash', created: new Date().toISOString(), total: 500,
    items: [{ qty: 1, name: 'Пицца' }] };
  await page.route('**/api/orders', route => route.fulfill({ json: { orders: terminal ? [] : [order] } }));
  await page.route('**/api/orders/conflict-order/status', route => {
    requests++;
    terminal = true;
    return route.fulfill({ status: 409, json: { error: 'Недопустимый переход статуса заказа' } });
  });
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function');
  await page.evaluate(() => window.setMode('orders'));
  const card = page.locator('.orderCard[data-oid="conflict-order"]');
  await expect(card).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await card.locator('[data-os="cancel"]').click();
  await expect(card).toHaveCount(0, { timeout: 3000 });
  expect(requests).toBe(1);
});

test('pending status action remains locked after queue rerender and offline refresh blocks stale actions', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const seeded = await page.request.post('/__test/staff-session', { data: { role: 'dispatch', name: 'Pending Dispatcher' } });
  expect(seeded.ok()).toBe(true);
  const staff = await seeded.json();
  await page.addInitScript(token => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', 'dispatch');
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  }, staff.token);
  let offline = false, requests = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const order = { id: 'pending-order', no: 62, status: 'new', name: 'Test Buyer',
    phone: '+7 900 000-00-00', method: 'delivery', place: 'Янтарный', addr: 'Советская 1',
    slot: 'asap', pay: 'cash', created: new Date().toISOString(), total: 500,
    items: [{ qty: 1, name: 'Пицца' }] };
  await page.route('**/api/orders', route => offline
    ? route.fulfill({ status: 503, json: { error: 'offline' } })
    : route.fulfill({ json: { orders: [order] } }));
  await page.route('**/api/orders/pending-order/status', async route => {
    requests++;
    await gate;
    return route.fulfill({ status: 503, json: { error: 'offline' } });
  });
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function');
  await page.evaluate(() => window.setMode('orders'));
  const card = page.locator('.orderCard[data-oid="pending-order"]');
  const accept = card.locator('[data-os="accept"]');
  await expect(accept).toBeEnabled();
  await expect.poll(() => accept.evaluate(node => getComputedStyle(node).animationName)).not.toBe('none');
  const stable = await accept.evaluate(async node => {
    const animation = node.getAnimations().find(a => a.effect?.target === node);
    if (!animation) return false;
    const frames = animation.effect.getKeyframes();
    return frames.every(frame => !frame.transform || frame.transform === 'none');
  });
  expect(stable, 'attention animation must not move or scale the click target').toBe(true);
  await accept.click();
  await expect.poll(() => requests).toBe(1);
  try {
    await page.evaluate(() => window.renderOrders(true, true));
    await expect(accept).toBeDisabled({ timeout: 2000 });
    await expect(card).toHaveAttribute('data-action-state', 'pending');
    await expect(card.locator('.ocActionState')).toHaveText('Проверяем результат операции…');
    await expect(card.locator('.ocActionState')).toBeInViewport();
    await testInfo.attach('dispatcher-action-pending', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    offline = true;
  } finally { release(); }
  await expect(page.locator('#ordersQueueStatus')).toBeVisible();
  await expect(accept).toBeDisabled();
  await expect(card).toHaveAttribute('data-action-state', 'stale');
  await expect(card.locator('.ocActionState')).toHaveText('Нет актуальных данных · обновите очередь');
  await expect(card.locator('.ocActionState')).toBeInViewport();
  await testInfo.attach('dispatcher-queue-offline', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  offline = false;
  await page.locator('#ordersRefresh').click();
  await expect(accept).toBeEnabled();
  await expect(card.locator('.ocActionState')).toBeHidden();
  expect(requests).toBe(1);
});

test('dispatcher card reflects stored ETA and replacement after a delay', async ({ page }, testInfo) => {
  const seeded = await page.request.post('/__test/staff-session', { data: { role: 'dispatch', name: 'ETA Dispatcher' } });
  expect(seeded.ok()).toBe(true);
  const staff = await seeded.json();
  await page.addInitScript(token => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', 'dispatch');
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  }, staff.token);
  const order = { id:'eta-card',no:63,status:'cook',name:'Synthetic Guest',phone:'',method:'pickup',
    slot:'asap',pay:'cash',created:new Date().toISOString(),total:500,items:[],eta:'+15 мин' };
  await page.route('**/api/orders', route => route.fulfill({ json:{orders:[order]} }));
  await page.route('**/api/orders/delay-all', route => {
    order.eta = '+' + route.request().postDataJSON().min + ' мин';
    return route.fulfill({ json:{ok:true,count:1} });
  });
  await page.route('**/api/orders/eta-card/delay', route => {
    order.eta = '+' + route.request().postDataJSON().min + ' мин';
    return route.fulfill({ json:{ok:true} });
  });
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function');
  await page.evaluate(() => window.setMode('orders'));
  const card = page.locator('.orderCard[data-oid="eta-card"]');
  await expect(card).toContainText('Задержка: +15 мин');
  page.once('dialog', dialog => dialog.accept(''));
  await card.locator('[data-dly="30"]').click();
  await expect(card).toContainText('Задержка: +30 мин');
  await expect(card).not.toContainText('Задержка: +15 мин');
  await testInfo.attach('dispatcher-saved-eta', { body: await page.screenshot({ animations:'disabled' }), contentType:'image/png' });
  page.once('dialog', dialog => dialog.accept(''));
  await page.locator('[data-dlyall="15"]').click();
  await expect(page.locator('#toasts')).toContainText('Задержка обновлена у заказов: 1');
  await expect(page.locator('#toasts')).not.toContainText('Уведомлено заказов');
  await expect(card).toContainText('Задержка: +15 мин');
});
