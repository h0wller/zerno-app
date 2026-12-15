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
    order('late-new', 801, 'new', 6),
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

test('dispatcher sees overdue unconfirmed future preorder and exempts it only after acceptance', async ({ page }, testInfo) => {
  const fixture = await openDispatcher(page, { width: 390, height: 844 });
  await expect(page.locator('#dispatchAttentionCount')).toHaveText('3');
  await expect(page.locator('.orderCard[data-oid="late-new"]')).toHaveAttribute('data-reminder-level', 'overdue');
  await expect(page.locator('.orderCard[data-oid="late-new"] .ocNextAction')).toHaveClass(/is-overdue/);
  await expect(page.locator('.orderCard[data-oid="late-new"] .ocNextAction')).toContainText('Принять заказ');
  await expect(page.locator('.orderCard[data-oid="late-cook"]')).toHaveAttribute('data-reminder-level', 'critical');
  await expect(page.locator('.orderCard[data-oid="late-cook"] .ocNextAction')).toHaveClass(/is-critical/);
  const preorder = page.locator('.orderCard[data-oid="future-preorder"]');
  await expect(preorder).toHaveAttribute('data-reminder-level', 'critical');
  await expect(preorder.locator('.ocNextAction')).toContainText('Принять заказ');
  await expect(preorder.locator('.ocNextAction')).toHaveClass(/is-critical/);
  await testInfo.attach('dispatcher-future-preorder-unconfirmed', { body: await page.screenshot(), contentType: 'image/png' });
  fixture.setOrders([
    order('late-new', 801, 'new', 6),
    order('late-cook', 802, 'cook', 90),
    order('normal-way', 803, 'way', 8),
    order('future-preorder', 804, 'accept', 0, { is_preorder: 1, slot: futureSlot() }),
  ]);
  await page.evaluate(() => window.renderOrders(true, true));
  await expect(preorder).toHaveAttribute('data-reminder-level', 'scheduled');
  await expect(preorder).toContainText('Ожидает времени предзаказа');
  await expect(page.locator('#dispatchAttentionCount')).toHaveText('2');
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

test('dispatcher sees animated next-action button in the 30-to-120-minute cooking window', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const staff = await page.request.post('/__test/staff-session', {
    data: { role: 'dispatch', name: 'Dispatcher Deadline Visual' },
  });
  if (!staff.ok()) throw new Error('Unable to seed dispatch session: ' + staff.status());
  const staffSession = await staff.json();
  await page.addInitScript(({ token, role }) => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', role);
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    localStorage.setItem('zt_dispatch_reminder_prefs', JSON.stringify({
      sound: false, visual: true, volume: 0.65, intensity: 2,
    }));
    sessionStorage.setItem('splashDone', '1');
  }, { token: staffSession.token, role: staffSession.customer.role });

  const orders = [
    order('new-arrival-visual', 920, 'new', 1),
    order('five-minute-overdue-visual', 921, 'new', 6),
    order('large-cooking-visual', 922, 'cook', 110, {
      items: [{ qty: 10, name: 'Пицца', modifiers: [] }],
    }),
  ];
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

  const fresh = page.locator('.orderCard[data-oid="new-arrival-visual"]');
  const overdue = page.locator('.orderCard[data-oid="five-minute-overdue-visual"]');
  const cooking = page.locator('.orderCard[data-oid="large-cooking-visual"]');
  await expect(fresh).toHaveClass(/is-new-arrival/);
  await expect(fresh.locator('.ocNextAction')).toHaveClass(/is-new/);
  await expect(overdue.locator('.ocNextAction')).toHaveClass(/is-overdue/);
  await expect(overdue.locator('.ocNextHint')).toContainText('ПРОСРОЧЕНО');
  await expect(cooking.locator('.ocNextAction')).toHaveClass(/is-soon/);
  await expect(cooking.locator('.ocNextHint')).toContainText('СРОК СКОРО ИСТЕКАЕТ');
  // Do not capture the mode-change toast or the first transition frame.
  await expect(page.locator('#toasts .toast')).toHaveCount(0, { timeout: 5000 });
  await page.waitForTimeout(500);

  await testInfo.attach('dispatcher-next-action-deadline-mobile-390x844', {
    body: await page.screenshot(), contentType: 'image/png',
  });
  await page.evaluate(() => document.querySelector('.orderCard[data-oid="new-arrival-visual"] .ocNextAction')?.scrollIntoView({ block: 'center', inline: 'nearest' }));
  await testInfo.attach('dispatcher-next-action-button-mobile-390x844', {
    body: await page.screenshot(), contentType: 'image/png',
  });

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => document.querySelector('.orderCard[data-oid="five-minute-overdue-visual"] .ocNextAction')?.scrollIntoView({ block: 'center', inline: 'nearest' }));
  await testInfo.attach('dispatcher-next-action-deadline-landscape-844x390', {
    body: await page.screenshot(), contentType: 'image/png',
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await testInfo.attach('dispatcher-next-action-deadline-desktop-1440x900', {
    body: await page.screenshot(), contentType: 'image/png',
  });
});

test('cashier sees the order queue without dispatcher-only audio or blinking cues', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const staff = await page.request.post('/__test/staff-session', {
    data: { role: 'cashier', name: 'Cashier Quiet E2E' },
  });
  if (!staff.ok()) throw new Error('Unable to seed cashier session: ' + staff.status());
  const staffSession = await staff.json();
  await page.addInitScript(({ token, role }) => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', role);
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    localStorage.setItem('zt_dispatch_reminder_prefs', JSON.stringify({
      sound: true, visual: true, volume: 1, intensity: 3,
    }));
    sessionStorage.setItem('splashDone', '1');
    window.__toneStarts = 0;
    class FakeAudioContext {
      constructor() { window.__audioContextCreated = true; }
      state = 'running';
      currentTime = 0;
      destination = {};
      async resume() {}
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

  let orders = [order('cashier-existing', 930, 'new', 10)];
  await page.route('**/api/orders', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ orders }),
  }));
  await page.goto('/?brand=coffee');
  await page.waitForFunction(() =>
    window.me?.role === 'cashier' && typeof window.renderOrders === 'function'
  );
  await page.evaluate(() => window.setMode('orders'));
  orders = [...orders, order('cashier-new-arrival', 931, 'new', 0)];
  await page.evaluate(() => window.renderOrders());

  const card = page.locator('.orderCard[data-oid="cashier-new-arrival"]');
  await expect(card).toHaveCount(1);
  await expect(page.locator('#dispatchAttentionBar')).toBeHidden();
  await expect(card).not.toHaveClass(/is-new-arrival/);
  await expect(card.locator('.ocNextAction')).not.toHaveClass(/is-new|is-next|is-soon|is-overdue|is-critical/);
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(0);
  await expect.poll(() => page.evaluate(() => Boolean(window.__audioContextCreated))).toBe(false);
  await expect(page.locator('#toasts')).not.toContainText('Новый заказ #931');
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
  await expect(page.locator('#dispatchAttentionCount')).toHaveText('3');
  await expect(page.locator('.orderCard[data-oid="future-preorder"]')).toHaveAttribute('data-reminder-level', 'critical');
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(geometry.document).toBeLessThanOrEqual(geometry.viewport);
  await testInfo.attach('dispatcher-reminders-landscape-after', {
    body: await page.screenshot(), contentType: 'image/png',
  });
});

test('five-minute overdue stage triggers a siren that repeats once per minute', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const staff = await page.request.post('/__test/staff-session', {
    data: { role: 'dispatch', name: 'Dispatcher Siren E2E' },
  });
  if (!staff.ok()) throw new Error('Unable to seed dispatch session: ' + staff.status());
  const staffSession = await staff.json();
  await page.addInitScript(({ token, role }) => {
    let dispatchClock = Date.now();
    Date.now = () => dispatchClock;
    window.__advanceDispatcherClock = milliseconds => { dispatchClock += milliseconds; };
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', role);
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    localStorage.setItem('zt_dispatch_reminder_prefs', JSON.stringify({
      sound: true, visual: true, volume: 0.65, intensity: 2,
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

  const orders = [order('siren-overdue-order', 940, 'new', 6)];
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
  await expect(page.locator('.orderCard[data-oid="siren-overdue-order"] .ocNextAction')).toHaveClass(/is-overdue/);

  // The initial siren is queued until a trusted gesture unlocks audio.
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(0);
  await page.locator('#dispatchAttentionCount').click();
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(6);

  await page.evaluate(() => window.renderOrders());
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(6);

  await page.evaluate(() => window.__advanceDispatcherClock(59_999));
  await page.evaluate(() => window.renderOrders());
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(6);

  await page.evaluate(() => window.__advanceDispatcherClock(1));
  await page.evaluate(() => window.renderOrders());
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(12);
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
  let orders = [order('audio-baseline', 910, 'new', 3)];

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
  await expect.poll(() => page.evaluate(() => window.__toneStarts)).toBe(3);
});

test('older orders remain visible and actionable after a paginated queue refresh', async ({ page }) => {
  await openDispatcher(page, { width: 1440, height: 900 });
  const recent = Array.from({length:50}, (_,i) => order('page-order-'+i, 900-i, 'way', 1));
  const old = order('old-paged-order', 800, 'new', 6);
  let fail = false;
  await page.route('**/api/orders**', route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/orders') return route.fallback();
    return url.searchParams.has('beforeNo')
      ? route.fulfill({status:fail?503:200,json:fail?{error:'Temporary failure'}:{orders:[old],nextBeforeNo:null,nextBeforeId:null}})
      : route.fulfill({json:{orders:recent,nextBeforeNo:851,nextBeforeId:'page-order-49'}});
  });
  await page.evaluate(() => window.renderOrders());
  await expect(page.locator('#ordersList .orderCard')).toHaveCount(51);
  const oldest = page.locator('#ordersList .orderCard[data-oid="old-paged-order"]');
  await expect(oldest).toHaveAttribute('data-reminder-level','overdue');
  await expect(oldest.locator('[data-os="accept"]')).toHaveCount(1);
  fail = true;
  await page.evaluate(() => window.renderOrders());
  await expect(page.locator('#ordersList .orderCard')).toHaveCount(51);
  await expect(oldest).toHaveCount(1);
});
