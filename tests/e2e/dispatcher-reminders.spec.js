import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

function localDayParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kaliningrad', day: '2-digit', month: '2-digit',
  }).formatToParts(date);
  return {
    day: parts.find(part => part.type === 'day').value,
    month: parts.find(part => part.type === 'month').value,
  };
}

function futureSlot() {
  const date = new Date(Date.now() + 36 * 60 * 60 * 1000);
  const { day, month } = localDayParts(date);
  return day + '.' + month + ' | 12:00–12:30';
}

function order(id, no, status, minutesAgo, extra = {}) {
  const stamp = new Date(Date.now() - minutesAgo * 60000).toISOString();
  return {
    id, no, status, created: stamp, updated: stamp,
    is_preorder: 0, slot: 'asap', method: 'delivery',
    name: 'Проверочный гость', phone: '+7 900 000-00-00',
    place: 'Янтарный', addr: 'Советская, 1', pay: 'card',
    total: 1000, items: [{ qty: 1, name: 'Пицца' }], gifts: [],
    ...extra,
  };
}

async function openDispatcher(page, viewport) {
  await page.setViewportSize(viewport);
  const staff = await page.request.post('/__test/staff-session', {
    data: { role: 'dispatch', name: 'Dispatcher E2E' },
  });
  if (!staff.ok()) throw new Error('Unable to seed dispatch session: ' + staff.status());
  const staffSession = await staff.json();
  await page.addInitScript(({ token, role }) => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', role);
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    if (!localStorage.getItem('zt_dispatch_reminder_prefs')) {
      localStorage.setItem('zt_dispatch_reminder_prefs', JSON.stringify({
        sound: false, visual: true, volume: 0.2, intensity: 2,
      }));
    }
    sessionStorage.setItem('splashDone', '1');
  }, { token: staffSession.token, role: staffSession.customer.role });
  let orders = [
    order('late-new', 801, 'new', 4),
    order('late-cook', 802, 'cook', 90),
    order('normal-way', 803, 'way', 8),
    order('future-preorder', 804, 'new', 120, { is_preorder: 1, slot: futureSlot() }),
    order('done-order', 805, 'done', 90),
  ];

  await page.route('**/api/orders', async route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ orders }),
  }));
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() =>
    window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function'
  );
  await page.evaluate(() => window.setMode('orders'));
  await expect(page.locator('#dispatchAttentionBar')).toBeVisible();
  await expect(page.locator('#ordersList .orderCard')).toHaveCount(4);
  return {
    setOrders(next) { orders = next; },
  };
}

test('dispatcher sees stage age, overdue escalation and future preorder exemption', async ({ page }, testInfo) => {
  await openDispatcher(page, { width: 390, height: 844 });
  await expect(page.locator('#dispatchAttentionCount')).toHaveText('2');
  await expect(page.locator('.orderCard[data-oid="late-new"]')).toHaveAttribute('data-reminder-level', 'overdue');
  await expect(page.locator('.orderCard[data-oid="late-cook"]')).toHaveAttribute('data-reminder-level', 'critical');
  await expect(page.locator('.orderCard[data-oid="future-preorder"]')).toContainText('Ожидает времени предзаказа');
  await expect(page.locator('.orderCard[data-oid="done-order"]')).toHaveCount(0);
  await testInfo.attach('dispatcher-reminders-mobile-after', {
    body: await page.screenshot(), contentType: 'image/png',
  });
});

test('dispatcher sound and visual settings persist without repeated polling alerts', async ({ page }, testInfo) => {
  const fixture = await openDispatcher(page, { width: 1440, height: 900 });
  await page.locator('#dispatchAttentionSettings > summary').click();
  const sound = page.locator('#dispatchSoundToggle');
  await expect(sound).toHaveText('Звук выключен');
  await sound.click();
  await expect(sound).toHaveText('Звук включён');
  await page.locator('#dispatchVisualAlerts').uncheck();
  await expect(page.locator('#dispatchAttentionCount')).toHaveText('—');
  await expect(page.locator('#dispatchAttentionDetail')).toContainText('Визуальные сигналы выключены');
  await expect(page.locator('.orderCard[data-oid="late-new"]')).toHaveAttribute('data-reminder-level', 'normal');
  await expect(page.locator('.orderCard .ocUrgency')).toHaveCount(0);
  await expect(page.locator('.orderCard .ocStageAge')).toHaveCount(4);
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() =>
    window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function'
  );
  await page.evaluate(() => window.setMode('orders'));
  await page.locator('#dispatchAttentionSettings > summary').click();
  await expect(page.locator('#dispatchSoundToggle')).toHaveText('Звук включён');
  await expect(page.locator('#dispatchVisualAlerts')).not.toBeChecked();

  await page.evaluate(() => window.renderOrders());
  await expect(page.locator('#dispatchAttentionCount')).toHaveText('—');
  await testInfo.attach('dispatcher-reminders-desktop-after', { body: await page.screenshot(), contentType: 'image/png' });
  await fixture.setOrders([
    order('late-new', 801, 'new', 6),
    order('late-cook', 802, 'cook', 90),
    order('normal-way', 803, 'way', 8),
    order('future-preorder', 804, 'new', 120, { is_preorder: 1, slot: futureSlot() }),
    order('new-order-after-poll', 806, 'new', 0),
  ]);
  await page.evaluate(() => window.renderOrders(true));
  await expect(page.locator('#toasts')).toContainText('Новый заказ #806');
});

test('dispatcher queue remains usable with a large batch of active orders', async ({ page }, testInfo) => {
  const fixture = await openDispatcher(page, { width: 390, height: 844 });
  const large = Array.from({ length: 30 }, (_, index) =>
    order('batch-' + index, 900 + index, 'new', 0)
  );
  fixture.setOrders(large);
  await page.evaluate(() => window.renderOrders());
  await expect(page.locator('#ordersList .orderCard')).toHaveCount(30);
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    list: document.getElementById('ordersList').scrollWidth,
  }));
  expect(geometry.document).toBeLessThanOrEqual(geometry.viewport);
  expect(geometry.list).toBeLessThanOrEqual(geometry.viewport);
  await testInfo.attach('dispatcher-reminders-large-queue-after', { body: await page.screenshot(), contentType: 'image/png' });
});

test('dispatcher reminders fit a short landscape viewport', async ({ page }, testInfo) => {
  await openDispatcher(page, { width: 844, height: 390 });
  await expect(page.locator('#dispatchAttentionCount')).toHaveText('2');
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(geometry.document).toBeLessThanOrEqual(geometry.viewport);
  await testInfo.attach('dispatcher-reminders-landscape-after', {
    body: await page.screenshot(), contentType: 'image/png',
  });
});

test('new-order tone waits for a trusted user gesture when autoplay is blocked', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const staff = await page.request.post('/__test/staff-session', {
    data: { role: 'dispatch', name: 'Dispatcher Audio E2E' },
  });
  if (!staff.ok()) throw new Error('Unable to seed audio dispatch session: ' + staff.status());
  const staffSession = await staff.json();
  await page.addInitScript(({ token, role }) => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', role);
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    localStorage.setItem('zt_dispatch_reminder_prefs', JSON.stringify({
      sound: true, visual: true, volume: 0.25, intensity: 2,
    }));
    sessionStorage.setItem('splashDone', '1');
    window.__toneStarts = 0;
    class FakeAudioContext {
      state = 'suspended';
      currentTime = 0;
      destination = {};
      async resume() {
        if (navigator.userActivation?.isActive) this.state = 'running';
      }
      createOscillator() {
        return {
          type: 'sine', frequency: { value: 0 }, connect() {},
          start() { window.__toneStarts += 1; }, stop() {},
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
          },
          connect() {},
        };
      }
    }
    window.AudioContext = FakeAudioContext;
  }, { token: staffSession.token, role: staffSession.customer.role });
  let orders = [order('audio-baseline', 910, 'new', 10)];

  await page.route('**/api/orders', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ orders }),
  }));
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() =>
    window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.renderOrders === 'function'
  );
  await page.evaluate(() => window.setMode('orders'));
  orders = [...orders, order('audio-new-order', 911, 'new', 0)];
  await page.evaluate(() => window.renderOrders());
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(0);
  await page.locator('#dispatchAttentionCount').click();
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(3);
  await page.evaluate(() => window.renderOrders());
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(2);
});
