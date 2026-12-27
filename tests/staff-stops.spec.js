import { test, expect } from '@playwright/test';

const staffCode = (value, fallback) => String(value || '').length >= 16 ? value : fallback;
const TEST_ADMIN_CODE = staffCode(process.env.ADMIN_CODE, 'ci-admin-role-code-2026');
const TEST_CASHIER_CODE = staffCode(process.env.CASHIER_CODE, 'ci-cashier-role-code-2026');
const TEST_DISPATCH_CODE = staffCode(process.env.DISPATCH_CODE, 'ci-dispatch-role-code-2026');

test.describe('Staff Stops & Guards Suite (F3.68)', () => {
  test('cashier cannot perform full menu put update', async ({ request }) => {
    const res = await request.put('/api/menu/pz-marg', {
      data: { name: 'Hacked Name' }
    });
    // Без авторизации или под кассиром полный PUT без прав должен быть отвергнут
    expect(res.status()).toBeGreaterThanOrEqual(401);
  });
});

test.describe('Staff Codes Suite (F3.60)', () => {
  test('diag codes_present + admin self-demotion forbidden', async ({ request }) => {
    const digits = '9' + String(Date.now()).slice(-9);
    const reg = await request.post('/api/auth/register', {
      data: { name: 'F360 Admin', phone: '+7' + digits, pin: '1234', consent: 1 }
    });
    expect(reg.ok()).toBeTruthy();
    const { token } = await reg.json();
    const auth = { Authorization: 'Bearer ' + token };
    const up = await request.post('/api/auth/activate', { data: { code: TEST_ADMIN_CODE }, headers: auth });
    expect(up.status()).toBe(200);
    const down = await request.post('/api/auth/activate', { data: { code: TEST_CASHIER_CODE }, headers: auth });
    expect(down.status()).toBe(409);
    const diag = await request.get('/api/tg/diag', { headers: auth });
    expect(diag.status()).toBe(200);
    const d = await diag.json();
    expect(typeof d.codes_present.admin).toBe('boolean');
    expect(typeof d.codes_present.cashier).toBe('boolean');
    expect(typeof d.codes_present.dispatch).toBe('boolean');
  });
});

/* ── F3.68: права стоп-листа vs редактор (серверные guard'ы) ── */
let staffPhoneSequence = 0;
async function staffToken(request, code, name) {
  const digits = '9' + String(Date.now() + staffPhoneSequence++).slice(-9);
  const reg = await request.post('/api/auth/register', { data: { name, phone: '+7' + digits, pin: '1234', consent: 1 } });
  const { token } = await reg.json();
  const act = await request.post('/api/auth/activate', { data: { code }, headers: { Authorization: 'Bearer ' + token } });
  expect(act.status()).toBe(200);
  return token;
}

test.describe('Stop-list Guards (F3.68)', () => {
  test('cashier toggles coffee stop-list but cannot edit/create', async ({ request }) => {
    const auth = { Authorization: 'Bearer ' + await staffToken(request, TEST_CASHIER_CODE, 'F368 Cashier') };
    // Cashier may change availability of coffee items, but cannot update other menu fields.
    expect((await request.put('/api/menu/cap', { data: { on: 0 }, headers: auth })).status()).toBe(200);
    expect((await request.put('/api/menu/cap', { data: { on: 1 }, headers: auth })).status()).toBe(200);
    expect((await request.put('/api/menu/pz-marg', { data: { name: 'Hacked' }, headers: auth })).status()).toBe(403);
    expect((await request.post('/api/menu', { data: { name: 'X' }, headers: auth })).status()).toBe(403);
  });
  test('dispatch cannot delete menu items', async ({ request }) => {
    const tok = await staffToken(request, TEST_DISPATCH_CODE, 'F368 Dispatch');
    expect((await request.delete('/api/menu/pz-marg', { headers: { Authorization: 'Bearer ' + tok } })).status()).toBe(403);
  });
});


test('cashier and dispatcher can toggle only their own menu section', async ({ request }) => {
  const cashierAuth = {
    Authorization: 'Bearer ' + await staffToken(request, TEST_CASHIER_CODE, 'Section Cashier')
  };
  const dispatchAuth = {
    Authorization: 'Bearer ' + await staffToken(request, TEST_DISPATCH_CODE, 'Section Dispatch')
  };
  const adminAuth = {
    Authorization: 'Bearer ' + await staffToken(request, TEST_ADMIN_CODE, 'Section Admin')
  };

  const menuResponse = await request.get('/api/menu/all', { headers: adminAuth });
  expect(menuResponse.status()).toBe(200);
  const items = (await menuResponse.json()).items || [];
  const coffeeItem = items.find(item => item.section === 'coffee');
  const deliveryItem = items.find(item => item.section === 'delivery');
  expect(coffeeItem, 'a coffee menu item is required for the stop-list test').toBeTruthy();
  expect(deliveryItem, 'a delivery menu item is required for the stop-list test').toBeTruthy();

  async function toggleAndRestore(item, auth) {
    const nextOn = Number(item.on) ? 0 : 1;
    const changed = await request.put('/api/menu/' + item.id, {
      data: { on: nextOn },
      headers: auth
    });
    expect(changed.status()).toBe(200);
    expect((await changed.json()).on).toBe(nextOn);

    const restored = await request.put('/api/menu/' + item.id, {
      data: { on: Number(item.on) ? 1 : 0 },
      headers: auth
    });
    expect(restored.status()).toBe(200);
  }

  await toggleAndRestore(coffeeItem, cashierAuth);
  await toggleAndRestore(deliveryItem, dispatchAuth);
  await toggleAndRestore(coffeeItem, adminAuth);
  await toggleAndRestore(deliveryItem, adminAuth);

  async function expectForbiddenWithoutMutation(item, auth) {
    const response = await request.put('/api/menu/' + item.id, {
      data: { on: Number(item.on) ? 0 : 1 },
      headers: auth
    });
    if (response.status() !== 403) {
      await request.put('/api/menu/' + item.id, {
        data: { on: Number(item.on) ? 1 : 0 },
        headers: adminAuth
      });
    }
    expect(response.status()).toBe(403);

    const refreshed = await request.get('/api/menu/all', { headers: adminAuth });
    const unchanged = (await refreshed.json()).items.find(entry => entry.id === item.id);
    expect(Number(unchanged.on)).toBe(Number(item.on));
  }

  await expectForbiddenWithoutMutation(deliveryItem, cashierAuth);
  await expectForbiddenWithoutMutation(coffeeItem, dispatchAuth);
});

test.describe('Cashier guest PIN and reward picker', () => {
  test.use({ serviceWorkers: 'block' });

  const cashierStaff = {
    id: 'cashier-pin-e2e-staff',
    name: 'Cashier E2E',
    phone: '+7 900 000-00-01',
    role: 'admin',
    verified: 1,
    cups: 0,
    stamps: 0,
    free: 0,
    history: [],
    qr: 'cashier-pin-e2e-staff'
  };
  const cashierGuest = {
    id: 'cashier-pin-e2e-guest',
    name: 'Guest E2E',
    phone: '+7 900 000-00-02',
    role: 'guest',
    verified: 1,
    cups: 10,
    stamps: 0,
    free: 1,
    history: [],
    qr: 'cashier-pin-e2e-guest'
  };

  async function mockCashierSession(page, onRequest = () => {}, options = {}) {
    await page.addInitScript(() => {
      localStorage.setItem('zt_onb', '1');
      localStorage.setItem('zt_inst_hide', '1');
      localStorage.setItem('zt_user', 'cashier-pin-e2e-token');
      localStorage.setItem('zt_role', 'admin');
      sessionStorage.setItem('splashDone', '1');
    });
    await page.route('**/api/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      const path = url.pathname;
      let body = { ok: true, items: [], orders: [], pending: [], customers: [], threads: [], msgs: [], promos: [], log: [] };

      if (path === '/api/me') body = { customer: cashierStaff };
      if (path === '/api/staff/customers' && method === 'GET') {
        const customers = typeof options.searchCustomers === 'function'
          ? options.searchCustomers(request)
          : [cashierGuest];
        body = { customers };
      }
      const customerMatch = path.match(/^\/api\/staff\/customers\/([^/]+)$/);
      if (customerMatch && method === 'GET') {
        const customer = typeof options.getCustomer === 'function'
          ? options.getCustomer(decodeURIComponent(customerMatch[1]))
          : cashierGuest;
        body = { customer };
      }
      if (path === '/api/staff/scan' && method === 'POST') body = { customer: cashierGuest };
      if (path === '/api/staff/customers' && method === 'POST') {
        onRequest('create', request.postDataJSON());
        body = {
          customer: { ...cashierGuest, name: request.postDataJSON().name, phone: request.postDataJSON().phone },
          created: true,
          reused: false,
          pinSet: true
        };
      }
      if (path === '/api/staff/redeem' && method === 'POST') {
        onRequest('redeem', request.postDataJSON());
        body = { customer: { ...cashierGuest, free: 0 } };
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body)
      });
    });
  }

  async function enterCashierMode(page, brand = 'coffee', viewport = { width: 390, height: 844 }) {
    await page.setViewportSize(viewport);
    await page.goto('/?brand=' + brand);
    await page.waitForFunction(() =>
      window.me && window.me.role === 'admin' &&
      document.documentElement.hasAttribute('data-staff-ready') &&
      typeof window.setMode === 'function'
    );
    await page.evaluate(() => window.setMode('cashier'));
    await expect(page.locator('#cashierView')).toBeVisible();
  }

  test('guest form sends a four-digit PIN across brands and mobile viewports', async ({ page }, testInfo) => {
    let submitted = null;
    await mockCashierSession(page, (type, payload) => {
      if (type === 'create') submitted = payload;
    });

    const brands = ['coffee', 'delivery'];
    const viewports = [
      { name: 'portrait', width: 390, height: 844 },
      { name: 'landscape', width: 844, height: 390 },
      { name: 'short', width: 320, height: 568 }
    ];

    for (const brand of brands) {
      for (const viewport of viewports) {
        submitted = null;
        await enterCashierMode(page, brand, viewport);

        await page.locator('#newGuestBtn').click();
        await expect(page.locator('#ngCard')).toBeVisible();
        const pinInput = page.locator('#ngPin');
        await pinInput.scrollIntoViewIfNeeded();
        await expect(pinInput).toBeVisible();

        const pinBox = await pinInput.boundingBox();
        expect(pinBox).not.toBeNull();
        expect(pinBox.x).toBeGreaterThanOrEqual(0);
        expect(pinBox.x + pinBox.width).toBeLessThanOrEqual(viewport.width + 1);

        await testInfo.attach('cashier-new-guest-pin-' + brand + '-' + viewport.name + '.png', {
          body: await page.screenshot({ animations: 'disabled' }),
          contentType: 'image/png'
        });

        await page.locator('#ngName').fill('New Guest');
        await page.locator('#ngPhone').fill('+7 900 000-00-03');
        await pinInput.fill('4826');
        await page.locator('#ngSave').click();

        await expect.poll(() => submitted).toMatchObject({
          name: 'New Guest',
          phone: '+7 900 000-00-03',
          pin: '4826'
        });
        await expect(page.locator('#ngCard')).toBeHidden();
        await expect(page.locator('#custName')).toHaveText('New Guest');
      }
    }
  });

  test('gift redemption waits for drink selection across brands and mobile viewports', async ({ page }, testInfo) => {
    const redemptions = [];
    await mockCashierSession(page, (type, payload) => {
      if (type === 'redeem') redemptions.push(payload);
    });

    const brands = ['coffee', 'delivery'];
    const viewports = [
      { name: 'portrait', width: 390, height: 844 },
      { name: 'landscape', width: 844, height: 390 },
      { name: 'short', width: 320, height: 568 }
    ];

    for (const brand of brands) {
      for (const viewport of viewports) {
        redemptions.length = 0;
        await enterCashierMode(page, brand, viewport);

        await page.locator('#findInput').fill('Guest E2E');
        await page.locator('#findBtn').click();
        await expect(page.locator('#redeemBtn')).toBeVisible();

        const modal = page.locator('#redeemPick');
        await page.locator('#redeemBtn').click();
        await expect(modal).toHaveClass(/show/);
        await expect(modal).toBeVisible();
        expect(redemptions).toHaveLength(0);

        const card = await modal.locator('.omCard').boundingBox();
        expect(card).not.toBeNull();
        expect(card.x).toBeGreaterThanOrEqual(0);
        expect(card.y).toBeGreaterThanOrEqual(0);
        expect(card.x + card.width).toBeLessThanOrEqual(viewport.width + 1);
        expect(card.y + card.height).toBeLessThanOrEqual(viewport.height + 1);

        const titleLayout = await modal.evaluate(element => {
          const title = element.querySelector('#redeemPickTitle');
          const close = element.querySelector('.omClose').getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(title);
          const overlaps = [...range.getClientRects()].some(rect =>
            rect.left < close.right && rect.right > close.left && rect.top < close.bottom && rect.bottom > close.top);
          return { overlaps, closeWidth: close.width, closeHeight: close.height };
        });
        expect(titleLayout.overlaps).toBe(false);
        expect(titleLayout.closeWidth).toBeGreaterThanOrEqual(32);
        expect(titleLayout.closeHeight).toBeGreaterThanOrEqual(32);

        await testInfo.attach('cashier-gift-picker-' + brand + '-' + viewport.name + '.png', {
          body: await page.screenshot({ animations: 'disabled' }),
          contentType: 'image/png'
        });

        const lastDrink = modal.locator('[data-rp="Батч брю"]');
        await lastDrink.scrollIntoViewIfNeeded();
        await expect(lastDrink).toBeInViewport({ ratio: 1 });
        expect(await lastDrink.evaluate(node => {
          const box = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })).toBe(true);
        if (viewport.name === 'landscape') {
          await testInfo.attach('cashier-gift-picker-bottom-' + brand + '-landscape.png', {
            body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png'
          });
        }
        await modal.locator('.omClose').click();
        await expect(modal).not.toHaveClass(/show/);
        expect(redemptions).toHaveLength(0);

        await page.locator('#redeemBtn').click();
        await expect(modal).toHaveClass(/show/);
        await modal.locator('[data-rp="Капучино"]').click();

        await expect.poll(() => redemptions).toHaveLength(1);
        expect(redemptions[0]).toEqual({
          id: cashierGuest.id,
          item: 'Капучино',
          operation_id: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
        });
        await expect(modal).not.toHaveClass(/show/);
        await expect(page.locator('#redeemBtn')).toBeHidden();
      }
    }
  });
  
  for (const brand of ['coffee', 'delivery']) {
    test(`uncertain stamp response is retryable with the original operation key in ${brand}`, async ({ page }, testInfo) => {
      await mockCashierSession(page);
      const requests = [];
      let release;
      const responseGate = new Promise(resolve => { release = resolve; });
      await page.route('**/api/staff/stamp', async route => {
        requests.push(route.request().postDataJSON());
        if (requests.length === 1) {
          await responseGate;
          await route.fulfill({ status: 503, json: { error: 'Response unavailable' } });
        } else {
          await route.fulfill({ json: { customer: { ...cashierGuest, stamps: 1 }, msg: 'Штамп начислен', replayed: true } });
        }
      });
      await enterCashierMode(page, brand, { width: 390, height: 844 });
      await page.locator('#findInput').fill('Guest E2E');
      await page.locator('#findBtn').click();
      const stamp = page.locator('#giveStampBtn');
      await expect(stamp).toBeVisible();
      await stamp.click();
      try {
        await expect.poll(() => requests.length).toBe(1);
        await expect(stamp).toBeDisabled();
        await testInfo.attach('cashier-stamp-pending-' + brand, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
      } finally { release(); }
      await expect(stamp).toBeEnabled();
      await expect(stamp).toHaveText('Повторить начисление');
      await testInfo.attach('cashier-stamp-retry-' + brand, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
      await stamp.click();
      await expect.poll(() => requests.length).toBe(2);
      expect(requests[0].operation_id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      expect(requests[1]).toEqual(requests[0]);
      await expect(stamp).toContainText('будет 2 из 9');
    });
  }

  test('gift picker preempts a competing legacy redeem onclick handler', async ({ page }) => {
    const redemptions = [];
    await mockCashierSession(page, (type, payload) => {
      if (type === 'redeem') redemptions.push(payload);
    });
    await enterCashierMode(page);

    await page.locator('#findInput').fill('Guest E2E');
    await page.locator('#findBtn').click();
    await expect(page.locator('#redeemBtn')).toBeVisible();

    // Reproduce the legacy direct-redeem handler being assigned after cashier.js.
    await page.evaluate(() => {
      document.getElementById('redeemBtn').onclick = () => {
        window.__legacyDirectRedeemCalled = true;
      };
    });

    const modal = page.locator('#redeemPick');
    await page.locator('#redeemBtn').click();

    await expect(modal).toHaveClass(/show/);
    expect(await page.evaluate(() => Boolean(window.__legacyDirectRedeemCalled))).toBe(false);
    expect(redemptions).toHaveLength(0);
  });

  test('QR guest redemption opens the shared drink picker before spending the reward', async ({ page }) => {
    const redemptions = [];
    await mockCashierSession(page, (type, payload) => {
      if (type === 'redeem') redemptions.push(payload);
    });
    await enterCashierMode(page);
    await page.waitForFunction(() => typeof window.openRedeemPicker === 'function');

    // Exercise the same onScanned path without requesting camera permissions.
    await page.locator('#scanModal').evaluate(element => { element.hidden = false; });
    await page.locator('#scanManual').fill('Z-1A2B3C');
    await page.locator('#scanManualBtn').click();
    await expect(page.locator('#guestCard')).toBeVisible();
    await expect(page.locator('#gcRedeem')).toBeEnabled();

    const modal = page.locator('#redeemPick');
    await page.locator('#gcRedeem').click();
    await expect(modal).toHaveClass(/show/);
    expect(redemptions).toHaveLength(0);

    await modal.locator('.omClose').click();
    await expect(modal).not.toHaveClass(/show/);
    expect(redemptions).toHaveLength(0);

    await page.locator('#gcRedeem').click();
    await expect(modal).toHaveClass(/show/);
    await modal.locator('[data-rp="Капучино"]').click();

    await expect.poll(() => redemptions).toHaveLength(1);
    expect(redemptions[0]).toEqual({
      id: cashierGuest.id,
      item: 'Капучино',
      operation_id: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    });
    await expect(page.locator('#gcStamps')).toContainText('Бесплатных: 0');
    await expect(page.locator('#gcRedeem')).toBeDisabled();
  });

  test('ambiguous cashier name lookup does not silently open the first profile', async ({ page }) => {
    const annaOne = { ...cashierGuest, id: 'anna-one', name: 'Анна', phone: '+7 911 111-11-11', free: 1 };
    const annaTwo = { ...cashierGuest, id: 'anna-two', name: 'Анна', phone: '+7 911 222-22-22', free: 0 };
    await mockCashierSession(page, () => {}, {
      searchCustomers: () => [annaOne, annaTwo]
    });
    await enterCashierMode(page);

    await page.locator('#findInput').fill('Анна');
    await page.locator('#findBtn').click();

    await expect(page.locator('#custCard')).not.toHaveClass(/show/);
    await expect(page.locator('#redeemBtn')).toBeHidden();
  });

  test('cashier card refreshes the selected guest after a redemption elsewhere', async ({ page }) => {
    let currentCustomer = { ...cashierGuest };
    await mockCashierSession(page, () => {}, {
      getCustomer: () => currentCustomer
    });
    await enterCashierMode(page);

    await page.locator('#findInput').fill('Guest E2E');
    await page.locator('#findBtn').click();
    await expect(page.locator('#redeemBtn')).toBeVisible();

    currentCustomer = {
      ...currentCustomer,
      free: 0,
      history: [{ ts: '2026-11-26', a: '🎁 Списан бесплатный кофе: Латте', by: 'Кассир' }]
    };
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    await expect(page.locator('#redeemBtn')).toBeHidden();
    await expect(page.locator('#custFree')).toBeHidden();
    await expect(page.locator('#custHist')).toContainText('Списан бесплатный кофе: Латте');
  });

  test('stale cashier reward cannot open the picker or send a redemption request', async ({ page }) => {
    let currentCustomer = { ...cashierGuest };
    const redemptions = [];
    await mockCashierSession(page, (type, payload) => {
      if (type === 'redeem') redemptions.push(payload);
    }, {
      getCustomer: () => currentCustomer
    });
    await enterCashierMode(page);

    await page.locator('#findInput').fill('Guest E2E');
    await page.locator('#findBtn').click();
    await expect(page.locator('#redeemBtn')).toBeVisible();

    currentCustomer = { ...currentCustomer, free: 0 };
    await page.locator('#redeemBtn').click();

    await expect(page.locator('#redeemPick')).not.toHaveClass(/show/);
    await expect(page.locator('#redeemBtn')).toBeHidden();
    expect(redemptions).toHaveLength(0);
  });

  test('cashier guest history renders the latest ten entries in a scrollable region', async ({ page }) => {
    const history = Array.from({ length: 10 }, (_, index) => ({
      ts: '2026-11-' + String(26 - index).padStart(2, '0') + 'T12:00:00.000Z',
      a: 'Событие истории ' + index,
      by: 'Система'
    }));
    const guestWithHistory = { ...cashierGuest, history };
    await mockCashierSession(page, () => {}, {
      searchCustomers: () => [guestWithHistory],
      getCustomer: () => guestWithHistory
    });
    await enterCashierMode(page);

    await page.locator('#findInput').fill('Guest E2E');
    await page.locator('#findBtn').click();

    await expect(page.locator('#custHist .hmini')).toHaveCount(10);
    const metrics = await page.locator('#custHist').evaluate(element => ({
      overflowY: getComputedStyle(element).overflowY,
      maxHeight: getComputedStyle(element).maxHeight,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight
    }));
    expect(metrics.overflowY).toBe('auto');
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    await page.locator('#custHist').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(page.locator('#custHist .hmini').last()).toContainText('Событие истории 9');
  });

  test('cashier phone search forwards the canonical last ten digits and selects the exact phone match', async ({ page }) => {
    const anna = { ...cashierGuest, id: 'anna-phone-exact', name: 'Анна', phone: '+7 911 854-30-45', free: 0 };
    let searched = '';
    await mockCashierSession(page, () => {}, {
      searchCustomers: request => {
        searched = new URL(request.url()).searchParams.get('search') || '';
        return searched === '9118543045' ? [anna] : [];
      },
      getCustomer: () => anna
    });
    await enterCashierMode(page);

    await page.locator('#findInput').fill('+7 911 854-30-45');
    await page.locator('#findBtn').click();

    await expect.poll(() => searched).toBe('9118543045');
    await expect(page.locator('#custName')).toHaveText('Анна');
    await expect(page.locator('#custPhone')).toContainText('+7 911 854-30-45');
    await expect(page.locator('#redeemBtn')).toBeHidden();
  });

});

test('admin deletes the mistaken pending registration after confirmation and preserves activated guests', async ({page,request,browser},testInfo) => {
  const adminToken = await staffToken(request,TEST_ADMIN_CODE,'Pending UI Admin');
  const auth = {Authorization:'Bearer '+adminToken};
  let sequence = 0;
  async function pending(name, phone) {
    const value = phone || '+79'+String(Date.now()+sequence++).slice(-9);
    const result = await request.post('/api/auth/register',{data:{name,phone:value,pin:'1357',consent:1}});
    expect(result.ok(),await result.text()).toBeTruthy();
    return result.json();
  }
  await page.addInitScript(token=>{localStorage.setItem('zt_user',token);localStorage.setItem('zt_onb','1');sessionStorage.setItem('splashDone','1');},adminToken);
  for(const [brand,mode,width,height] of [['coffee','cashier',320,568],['delivery','orders',390,844],['coffee','cashier',667,375],['delivery','orders',667,375]]) {
    const guest=await pending('Гость '+brand+' '+width);
    await page.setViewportSize({width,height});
    await page.goto('/?brand='+brand);
    await page.waitForFunction(()=>window.me?.role==='admin'&&document.documentElement.hasAttribute('data-staff-ready')&&typeof window.setMode==='function');
    await page.evaluate(m=>window.setMode(m),mode);
    await page.evaluate(()=>window.loadPending());
    const host=page.locator(mode==='cashier'?'#pendingBox':'#pendingBoxD');
    const row=host.locator('[data-pending-id="'+guest.customer.id+'"]');
    await host.getByText(guest.customer.phone,{exact:false}).first().waitFor({state:'visible'});
    const loadedShot=testInfo.outputPath('pending-'+brand+'-'+width+'-loaded.png');
    await page.screenshot({path:loadedShot,animations:'disabled'});
    await testInfo.attach('pending-'+brand+'-'+width+'-loaded',{path:loadedShot,contentType:'image/png'});
    const button=row.getByRole('button',{name:'Удалить неактивированную регистрацию: '+guest.customer.phone});
    await expect(button).toBeVisible();
    await button.scrollIntoViewIfNeeded();
    const box=await button.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(32);
    expect(box.width).toBeGreaterThanOrEqual(32);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(width+1);
    const deleteShot=testInfo.outputPath('pending-'+brand+'-'+width+'-delete.png');
    await page.screenshot({path:deleteShot,animations:'disabled'});
    await testInfo.attach('pending-'+brand+'-'+width+'-delete',{path:deleteShot,contentType:'image/png'});
    page.once('dialog',async dialog=>{expect(dialog.message()).toContain(guest.customer.phone);await dialog.dismiss();});
    await button.click();
    await expect(row).toBeVisible();
    const confirmResponse=page.waitForResponse(r=>r.url().endsWith('/api/admin/pending-guests/delete')&&r.request().method()==='POST');
    page.once('dialog',dialog=>dialog.accept());
    await button.click();
    expect((await confirmResponse).status()).toBe(200);
    await expect(row).toHaveCount(0);
    const old=await request.get('/api/me',{headers:{Authorization:'Bearer '+guest.token}});
    expect(old.status()).toBe(401);
    const recreated=await pending('Правильный номер',guest.customer.phone);
    expect(recreated.customer.id).not.toBe(guest.customer.id);
    // The test creates a fresh pending row for each viewport. Clean it only on the isolated test server.
    const cleanup=await request.post('/api/admin/pending-guests/delete',{headers:auth,data:{id:recreated.customer.id,phone:recreated.customer.phone}});
    expect(cleanup.status()).toBe(200);
  }
  const raced=await pending('Гость активируется');
  await page.evaluate(()=>window.loadPending());
  const racedRow=page.locator('#pendingBoxD [data-pending-id="'+raced.customer.id+'"]');
  const racedButton=racedRow.getByRole('button',{name:'Удалить неактивированную регистрацию: '+raced.customer.phone});
  await expect(racedButton).toBeVisible();
  const response=page.waitForResponse(r=>r.url().endsWith('/api/admin/pending-guests/delete')&&r.request().method()==='POST');
  page.once('dialog',async dialog=>{
    const act=await request.post('/api/staff/activate-guest',{headers:auth,data:{id:raced.customer.id,pin:'2468'}});
    expect(act.status()).toBe(200);
    await dialog.accept();
  });
  await racedButton.click();
  expect((await response).status()).toBe(409);
  await expect(racedRow).toHaveCount(0);
  const verified=await request.post('/api/auth/login',{data:{phone:raced.customer.phone,pin:'2468'}});
  expect(verified.ok()).toBeTruthy();
  expect((await verified.json()).customer.id).toBe(raced.customer.id);

  const cashier = await staffToken(request,TEST_CASHIER_CODE,'Pending UI Cashier');
  const guest=await pending('Ожидает активации');
  const context=await browser.newContext();
  try {
    const other=await context.newPage();
    await other.addInitScript(token=>{localStorage.setItem('zt_user',token);localStorage.setItem('zt_onb','1');sessionStorage.setItem('splashDone','1');},cashier);
    await other.goto('/?brand=coffee');
    await other.waitForFunction(()=>window.me?.role==='cashier'&&document.documentElement.hasAttribute('data-staff-ready'));
    await other.evaluate(()=>{window.setMode('cashier');return window.loadPending();});
    const cashierRow=other.locator('#pendingBox [data-pending-id="'+guest.customer.id+'"]');
    await expect(cashierRow.getByRole('button',{name:'Активировать'})).toBeVisible();
    await expect(cashierRow.getByRole('button',{name:/Удалить/})).toHaveCount(0);
  } finally {await context.close();}
});
