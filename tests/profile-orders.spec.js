import { test, expect } from '@playwright/test';

let mineRequestCount = 0;

const orderFixture = {
  "id": "profile-order-1",
  "no": "P-1042",
  "created": "2026-10-30T12:00:00.000Z",
  "status": "way",
  "total": 1290,
  "eta": "19:10",
  "items": [
    {
      "qty": 1,
      "name": "Филадельфия с огурцом"
    }
  ],
  "gifts": []
};

test.describe('Модуль заказов профиля', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('zt_onb', '1');
      localStorage.setItem('zt_inst_hide', '1');
      sessionStorage.setItem('splashDone', '1');
    });
    mineRequestCount = 0;
    await page.route('**/api/orders/mine', async route => {
      mineRequestCount += 1;
      const orders = mineRequestCount === 2
        ? [{ ...orderFixture, no: 'P-OLD' }]
        : mineRequestCount === 3
          ? [{ ...orderFixture, no: 'P-2044' }]
          : [orderFixture];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ orders })
      });
    });

    await page.goto('/?brand=delivery');
    await expect.poll(() => page.evaluate(() =>
      typeof window.boot === 'function' &&
      typeof window.syncBrandViews === 'function' &&
      typeof window.setUser === 'function' &&
      typeof window.openPanel === 'function'
    )).toBe(true);
    await expect.poll(() => page.evaluate(() =>
      document.documentElement.getAttribute('data-staff-ready') === '1' &&
      Array.isArray(window.DMENU) && window.DMENU.length > 0
    )).toBe(true);

    await page.evaluate(() => {
      const customer = {
        id: 'profile-test',
        name: 'Тестовый гость',
        phone: '+7 900 000-00-00',
        role: 'guest',
        cups: 2,
        stamps: 2,
        free: 0,
        qr: 'profile-test',
        history: [
          { ts: '2026-10-29T12:00:00.000Z', a: 'Начислен штамп', by: 'Кассир' },
          { ts: '2026-10-28T12:00:00.000Z', a: 'Покупка кофе', by: 'Кофейня' },
          { ts: '2026-10-27T12:00:00.000Z', a: 'Начислен штамп', by: 'Кассир' },
          { ts: '2026-10-26T12:00:00.000Z', a: 'Покупка кофе', by: 'Кофейня' },
          { ts: '2026-10-25T12:00:00.000Z', a: 'Начислен штамп', by: 'Кассир' }
        ],
        verified: 1
      };
      window.setUser('profile-test-token', customer);
      window.__profileMeReady();
      window.renderProfile();
      window.openPanel('profile');
    });

    await expect(page.locator('#panel')).toHaveClass(/open/);
    await expect(page.locator('#tabBonus, #tabProfile, #pvBonus')).toHaveCount(0);
    await expect(page.locator('#pvProfile')).toBeVisible();
    await expect(page.locator('#profileBox')).toBeVisible();
    await expect(page.locator('#myOrdersBtn')).toBeVisible();
    await expect(page.locator('#fridayInfo')).toBeVisible();
    await expect(page.locator('#fridayInfo a[aria-label="ВКонтакте"]')).toHaveAttribute('href', 'https://vk.ru/fridaypizza39');
    await expect(page.locator('#fridayInfo a[aria-label="Яндекс Карты"]')).toHaveAttribute('href', /yandex\.ru\/maps/);
    await expect.poll(() => page.locator('#fridayInfo').evaluate(element =>
      element.nextElementSibling?.classList.contains('profile-history-section')
    )).toBe(true);
  });
  test('заказ предшествует вторичному предложению уведомлений', async ({ page }) => {
    const priority = await page.evaluate(() => {
      const orders = document.getElementById('profileOrdersSection');
      const notify = document.getElementById('pushBtn');
      const button = document.getElementById('myOrdersBtn').getBoundingClientRect();
      return { before: !!(orders.compareDocumentPosition(notify) & Node.DOCUMENT_POSITION_FOLLOWING), height: button.height, width: button.width };
    });
    expect(priority.before).toBe(true);
    expect(Math.min(priority.width, priority.height)).toBeGreaterThanOrEqual(44);
    await page.locator('#myOrdersBtn').click();
    await expect(page.locator('#ordersModal')).toHaveClass(/show/);
  });

  test('визуальный снимок профиля доставки на мобильном экране', async ({ page }, testInfo) => {
    await expect(page.locator('#profileBox')).toBeVisible();
    await expect(page.locator('#profileOrdersSection')).toBeVisible();
    await expect(page.locator('#myOrders .myOrderCard')).toContainText('Заказ #P-1042');
    await testInfo.attach('delivery-profile-390x844', {
      body: await page.screenshot({ fullPage: false, animations: 'disabled' }),
      contentType: 'image/png'
    });
  });

  test('выводит последний заказ в профиле и список в отдельной модалке', async ({ page }) => {
    await expect(page.locator('#profileOrdersSection .profile-section-heading')).toContainText('Последний заказ');
    await expect(page.locator('#myOrders .myOrderCard')).toContainText('Заказ #P-1042');
    await expect(page.locator('#myOrders .myOrderCard')).toContainText('Филадельфия с огурцом');

    await page.evaluate(() => {
      const render = window.renderOrdersModal;
      window.__ordersModalRenderCount = 0;
      window.renderOrdersModal = function () {
        window.__ordersModalRenderCount += 1;
        return render.apply(this, arguments);
      };
    });

    await page.locator('#myOrdersBtn').click();
    await expect.poll(() => page.evaluate(() => window.__ordersModalRenderCount)).toBe(1);

    const modal = page.locator('#ordersModal');
    await expect(modal).toHaveClass(/show/);
    await expect(modal.locator('#omList .myOrderCard')).toContainText('Заказ #P-1042');
    await expect(modal.locator('[data-open-track="profile-order-1"]')).toBeVisible();
    expect(mineRequestCount).toBe(1);

    await expect(modal.locator('.omClose')).toBeFocused();
    const closeColors = await modal.locator('.omClose').evaluate(element => {
      const style = getComputedStyle(element);
      const bgProbe = document.createElement('span');
      const textProbe = document.createElement('span');
      bgProbe.style.color = style.getPropertyValue('--mclose-bg').trim();
      textProbe.style.color = style.getPropertyValue('--mclose-color').trim();
      document.body.append(bgProbe, textProbe);
      const result = {
        background: style.backgroundColor,
        tokenBackground: getComputedStyle(bgProbe).color,
        color: style.color,
        tokenColor: getComputedStyle(textProbe).color
      };
      bgProbe.remove();
      textProbe.remove();
      return result;
    });
    expect(closeColors.background).toBe(closeColors.tokenBackground);
    expect(closeColors.color).toBe(closeColors.tokenColor);

    await modal.locator('[data-open-track="profile-order-1"]').click();
    const trackModal = page.locator('#orderTrackModal');
    await expect(trackModal).toHaveClass(/show/);
    await expect(trackModal.locator('.ot-card')).toBeVisible();
    const stack = await page.evaluate(() => {
      const orders = document.getElementById('ordersModal');
      const track = document.getElementById('orderTrackModal');
      const rect = track.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        orders: Number(getComputedStyle(orders).zIndex),
        track: Number(getComputedStyle(track).zIndex),
        topLayer: top && top.closest('#orderTrackModal') ? 'orderTrackModal' : 'other'
      };
    });
    expect(stack.track).toBeGreaterThan(stack.orders);
    expect(stack.topLayer).toBe('orderTrackModal');
    await trackModal.locator('[data-ot-close]').click();
    await expect(trackModal).not.toHaveClass(/show/);
    await expect(modal).toHaveClass(/show/);

    await page.keyboard.press('Escape');
    await expect(modal).not.toHaveClass(/show/);
    await expect(page.locator('#myOrdersBtn')).toBeFocused();
  });

  test('настройки профиля содержат управление аккаунтом без общего сброса хранилища', async ({ page }, testInfo) => {
    await page.locator('#profileBox .gear').click();

    const settings = page.locator('#settingsModal');
    await expect(settings).toHaveClass(/show/);
    const settingsBackdrop = page.locator('#overlay');
    await expect(settingsBackdrop).toHaveClass(/show/);
    await expect(settingsBackdrop).toHaveCSS('backdrop-filter', /blur\(8px\) saturate\(0\.82\)/);
    await expect(settingsBackdrop).toHaveCSS('background-color', 'rgba(16, 20, 24, 0.48)');
    const settingsWidth = await settings.locator('.settings-card').evaluate(element => element.getBoundingClientRect().width);
    expect(settingsWidth).toBeLessThanOrEqual(401);
    await expect(settings.locator('#setPinGo2')).toBeVisible();
    await expect(settings.locator('#ntTg2')).toBeVisible();
    await expect(settings.locator('#ntWeb2')).toBeVisible();
    await expect(settings.locator('#logoutBtn')).toBeVisible();
    await expect(settings.locator('#deleteAccBtn')).toBeVisible();
    await expect(settings.locator('#deleteConfirmPanel')).toBeHidden();
    await expect(settings.locator('#deleteConfirmBtn')).toBeDisabled();

    const focusBoundary = await settings.locator('.settings-card').evaluate(card => {
      const selector = 'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
      const focusable = Array.from(card.querySelectorAll(selector))
        .filter(element => !element.closest('[hidden]'));
      return { first: focusable[0]?.id, last: focusable[focusable.length - 1]?.id };
    });
    expect(focusBoundary.first).toBeTruthy();
    expect(focusBoundary.last).toBeTruthy();
    await page.locator('#' + focusBoundary.last).focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#' + focusBoundary.first)).toBeFocused();
    await page.locator('#' + focusBoundary.first).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#' + focusBoundary.last)).toBeFocused();

    await testInfo.attach('settings-modal-390', {
      body: await page.screenshot({ fullPage: false, animations: 'disabled' }),
      contentType: 'image/png'
    });
    await expect(page.locator('#setPinBtn, #notifyDetails, #ntTg, #ntWeb, #resetBtn, #resetGo2')).toHaveCount(0);

    await settings.locator('#deleteAccBtn').click();
    await expect(settings.locator('#deleteConfirmPanel')).toBeVisible();
    await settings.locator('#deleteConfirmInput').fill('неверно');
    await expect(settings.locator('#deleteConfirmBtn')).toBeDisabled();
    await settings.locator('#deleteConfirmInput').fill('УДАЛИТЬ');
    await expect(settings.locator('#deleteConfirmBtn')).toBeEnabled();
    await settings.locator('#deleteCancelBtn').click();
    await expect(settings.locator('#deleteConfirmPanel')).toBeHidden();

    await settings.locator('#setPinGo2').click();
    await expect(page.locator('#setPinModal')).toHaveClass(/show/);
  });



  test('Escape dismisses only the tracking dialog, then the order history', async ({ page }, testInfo) => {
    await page.locator('#myOrdersBtn').click();
    const history = page.locator('#ordersModal');
    const order = history.locator('[data-open-track="profile-order-1"]');
    await order.click();
    const tracker = page.locator('#orderTrackModal');
    await expect(tracker).toHaveClass(/show/);
    await testInfo.attach('nested-tracking-before-escape', {
      body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png'
    });

    await page.keyboard.press('Escape');
    await testInfo.attach('nested-tracking-after-escape', {
      body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png'
    });
    await expect(tracker).not.toHaveClass(/show/);
    await expect(history).toHaveClass(/show/);
    await expect(page.locator('#panel')).toHaveClass(/open/);
    await expect(order).toBeFocused();
    await expect(page.locator('#overlay')).toHaveClass(/show/);

    await page.keyboard.press('Escape');
    await expect(history).not.toHaveClass(/show/);
    await expect(page.locator('#panel')).toHaveClass(/open/);
    await expect(page.locator('#myOrdersBtn')).toBeFocused();
  });

  test('Telegram back restores settings focus and closes only the top order dialog', async ({ page }) => {
    const gear = page.locator('#profileSettingsBtn');
    await gear.click();
    await expect(page.locator('#settingsModal #setClose')).toBeFocused();
    await page.evaluate(() => window.TgUx.closeTop());
    await expect(page.locator('#settingsModal')).not.toHaveClass(/show/);
    await expect(gear).toHaveAttribute('aria-expanded', 'false');
    await expect(gear).toBeFocused();
    await expect(page.locator('#panel')).toHaveClass(/open/);

    await page.locator('#myOrdersBtn').click();
    const history = page.locator('#ordersModal');
    const order = history.locator('[data-open-track="profile-order-1"]');
    await order.click();
    await expect(page.locator('#orderTrackModal')).toHaveClass(/show/);
    await page.evaluate(() => window.TgUx.closeTop());
    await expect(page.locator('#orderTrackModal')).not.toHaveClass(/show/);
    await expect(history).toHaveClass(/show/);
    await expect(order).toBeFocused();
    await page.evaluate(() => window.TgUx.closeTop());
    await expect(history).not.toHaveClass(/show/);
    await expect(page.locator('#myOrdersBtn')).toBeFocused();
    await expect(page.locator('#panel')).toHaveClass(/open/);
  });

  test('настройки возвращают фокус на шестерёнку при закрытии', async ({ page }) => {
    const gear = page.locator('#profileSettingsBtn');
    await gear.click();
    const closeButton = page.locator('#settingsModal #setClose');
    await expect(closeButton).toBeFocused();
    await closeButton.click();
    await expect(page.locator('#settingsModal')).not.toHaveClass(/show/);
    await expect(gear).toBeFocused();
    await expect(gear).toHaveAttribute('aria-expanded', 'false');
  });

  test('профильные QR и PIN модалки не наследуют точечный фон Пятницы', async ({ page, browser }, testInfo) => {
    const modalBackground = locator => locator.evaluate(element => getComputedStyle(element).backgroundImage);
    const openCoffee = await browser.newPage({ viewport: { width: 390, height: 844 } });

    await openCoffee.addInitScript(() => {
      localStorage.setItem('zt_onb', '1');
      localStorage.setItem('zt_inst_hide', '1');
      sessionStorage.setItem('splashDone', '1');
    });
    await openCoffee.goto('/?brand=coffee');
    await expect.poll(() => openCoffee.evaluate(() =>
      typeof window.setUser === 'function' &&
      typeof window.openPanel === 'function' &&
      document.documentElement.getAttribute('data-staff-ready') === '1'
    )).toBe(true);
    await openCoffee.evaluate(() => {
      const customer = {
        id: 'profile-test',
        name: 'Тестовый гость',
        phone: '+7 900 000-00-00',
        role: 'guest',
        cups: 2,
        stamps: 2,
        free: 0,
        qr: 'profile-test',
        history: [],
        verified: 1
      };
      window.setUser('profile-test-token', customer);
      window.__profileMeReady();
      window.renderProfile();
      window.openPanel('profile');
    });
    await expect(openCoffee.locator('#profileBox')).toBeVisible();
    const qrButton = openCoffee.locator('#qrOpenProfile');
    await expect(qrButton).toBeVisible();

    await qrButton.click();
    const qr = openCoffee.locator('#qrModal');
    await expect(qr).toHaveClass(/show/);
    await expect.poll(() => modalBackground(qr)).toBe('none');
    await expect.poll(() => modalBackground(qr.locator('.modal-card'))).toBe('none');
    await testInfo.attach('coffee-profile-qr-390', {
      body: await openCoffee.screenshot({ fullPage: false, animations: 'disabled' }),
      contentType: 'image/png'
    });
    await openCoffee.locator('#qrClose').click();
    await expect(qr).not.toHaveClass(/show/);
    await openCoffee.close();

    const settings = page.locator('#settingsModal');
    await expect(page.locator('#profileSettingsBtn')).toBeVisible();
    await page.locator('#profileSettingsBtn').click();
    await expect(settings).toHaveClass(/show/);
    await page.locator('#setPinGo2').click();
    const pin = page.locator('#setPinModal');
    await expect(pin).toHaveClass(/show/);
    await expect.poll(() => modalBackground(pin.locator('.modal-card'))).toBe('none');
    await testInfo.attach('delivery-profile-pin-390', {
      body: await page.screenshot({ fullPage: false, animations: 'disabled' }),
      contentType: 'image/png'
    });
    await page.locator('#setPinClose').click();
    await expect(pin).not.toHaveClass(/show/);
  });

  test('повторное закрытие профиля через backdrop снимает blur и освобождает клики', async ({ page }, testInfo) => {
    const panel = page.locator('#panel');
    const overlay = page.locator('#overlay');
    const profileButton = page.locator('#profileTopBtn');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await page.evaluate(() => window.openPanel('profile'));
      await expect(panel).toHaveClass(/open/);
      await expect(overlay).toHaveClass(/show/);
      await expect(page.locator('html')).toHaveClass(/no-splash/);
      await expect(overlay).toHaveCSS('visibility', 'visible');

      const backdropPoint = await overlay.evaluate(element => {
        const candidates = [
          { x: 4, y: Math.round(window.innerHeight / 2) },
          { x: Math.round(window.innerWidth - 4), y: Math.round(window.innerHeight / 2) },
          { x: Math.round(window.innerWidth / 2), y: 4 }
        ];
        return candidates.find(point => {
          const hit = document.elementFromPoint(point.x, point.y);
          return hit === element || (hit && hit.closest('#overlay'));
        }) || null;
      });
      expect(backdropPoint, 'a visible backdrop area exists outside the profile drawer').toBeTruthy();
      await page.mouse.click(backdropPoint.x, backdropPoint.y);

      await expect(panel).not.toHaveClass(/open/);
      await expect(overlay).not.toHaveClass(/show/);
      await expect.poll(() => overlay.evaluate(element => {
        const style = getComputedStyle(element);
        return {
          visibility: style.visibility,
          pointerEvents: style.pointerEvents,
          opacity: Number(style.opacity)
        };
      })).toEqual({ visibility: 'hidden', pointerEvents: 'none', opacity: 0 });

      if (attempt === 0) {
        await testInfo.attach('delivery-profile-backdrop-dismissed-390x844', {
          body: await page.screenshot({ fullPage: false, animations: 'disabled' }),
          contentType: 'image/png'
        });
      }

      await expect(profileButton).toBeVisible();
      await profileButton.click();
      await expect(panel).toHaveClass(/open/);
    }
  });

  test('клик по затемнению закрывает настройки, но оставляет профиль открытым', async ({ page }) => {
    const panel = page.locator('#panel');
    const panelWasOpen = await panel.evaluate(element => element.classList.contains('open'));

    await page.locator('#profileBox .gear').click();
    const settings = page.locator('#settingsModal');
    await expect(settings).toHaveClass(/show/);

    await settings.click({ position: { x: 8, y: 8 } });
    await expect(settings).not.toHaveClass(/show/);
    await expect.poll(() => panel.evaluate(element => element.classList.contains('open'))).toBe(panelWasOpen);
  });

  test('Escape closes settings without closing the profile panel', async ({ page }) => {
    const panel = page.locator('#panel');
    const panelWasOpen = await panel.evaluate(element => element.classList.contains('open'));

    await page.locator('#profileBox .gear').click();
    const settings = page.locator('#settingsModal');
    await expect(settings).toHaveClass(/show/);

    await page.keyboard.press('Escape');
    await expect(settings).not.toHaveClass(/show/);
    await expect.poll(() => panel.evaluate(element => element.classList.contains('open'))).toBe(panelWasOpen);
  });


  test('focus-visible is visible for profile actions in both brand themes', async ({ page }) => {
    const edit = page.locator('#nameEditBtn');
    await edit.focus();
    await expect(edit).toBeFocused();
    await expect(edit).toHaveCSS('outline-style', 'solid');
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-brand', 'coffee');
      document.body.setAttribute('data-brand', 'coffee');
      if (typeof window.applyProfileBrand === 'function') window.applyProfileBrand();
    });
    await edit.focus();
    await expect(edit).toHaveCSS('outline-style', 'solid');
  });

  test('редактирование имени переиспользует карандаш и шестерёнку как отмену и сохранение', async ({ page }, testInfo) => {
    await page.route('**/api/me', async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      const payload = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          customer: {
            id: 'profile-test',
            name: payload.name,
            phone: '+7 900 000-00-00',
            role: 'guest',
            cups: 2,
            stamps: 2,
            free: 0,
            history: [],
            verified: 1
          }
        })
      });
    });

    await page.setViewportSize({ width: 320, height: 740 });
    const name = page.locator('#nameInput');
    const cancel = page.getByRole('button', { name: 'Изменить имя' });
    const settings = page.getByRole('button', { name: 'Настройки профиля' });
    await expect(name).toHaveAttribute('readonly', '');
    await expect(cancel.locator('svg')).toBeVisible();

    const initialSettings = await page.locator('#profileSettingsBtn').evaluate(button => button.innerHTML);
    await cancel.click();
    await expect(page.getByRole('button', { name: 'Отменить изменение имени' })).toBeVisible();
    await expect(name).not.toHaveAttribute('readonly', '');
    await expect(page.getByRole('button', { name: 'Отменить изменение имени' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Сохранить имя' })).toBeVisible();
    await expect(page.locator('#nameEditActions')).toHaveCount(0);

    const editingGeometry = await page.evaluate(() => {
      const selectors = ['#nameInput', '#nameEditBtn', '#profileSettingsBtn', '#phoneLbl', '#roleLbl', '#avInit'];
      const rect = selector => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const nodes = selectors.map(rect);
      return {
        nodes,
        actionCenters: selectors.slice(1, 3).map(selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }),
        rowsSeparated: nodes[3].top >= nodes[0].bottom && nodes[4].top >= nodes[3].bottom,
        avatarBelowName: nodes[5].top >= nodes[0].bottom,
        phoneBesideAvatar: nodes[3].left >= nodes[5].right,
        avatarCenterY: nodes[5].top + nodes[5].height / 2,
        identityCenterY: (nodes[3].top + nodes[4].bottom) / 2
      };
    });
    expect(editingGeometry.nodes[1].width).toBeGreaterThanOrEqual(44);
    expect(editingGeometry.nodes[1].height).toBeGreaterThanOrEqual(44);
    expect(editingGeometry.nodes[2].width).toBeGreaterThanOrEqual(44);
    expect(editingGeometry.nodes[2].height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(editingGeometry.nodes[1].top - editingGeometry.nodes[0].top)).toBeLessThanOrEqual(1);
    expect(Math.abs(editingGeometry.nodes[2].top - editingGeometry.nodes[0].top)).toBeLessThanOrEqual(1);
    expect(Math.abs(editingGeometry.nodes[1].bottom - editingGeometry.nodes[0].bottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(editingGeometry.nodes[2].bottom - editingGeometry.nodes[0].bottom)).toBeLessThanOrEqual(1);
    expect(editingGeometry.rowsSeparated).toBe(true);
    expect(editingGeometry.avatarBelowName).toBe(true);
    expect(editingGeometry.phoneBesideAvatar).toBe(true);
    expect(Math.abs(editingGeometry.avatarCenterY - editingGeometry.identityCenterY)).toBeLessThanOrEqual(14);
    expect(editingGeometry.nodes[1].left).toBeGreaterThanOrEqual(editingGeometry.nodes[0].right);
    expect(editingGeometry.nodes[2].left).toBeGreaterThanOrEqual(editingGeometry.nodes[1].right);

    await testInfo.attach('profile-name-editing-320px', {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await testInfo.attach('profile-name-editing-390px', {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    await name.fill('Черновик');
    await page.getByRole('button', { name: 'Отменить изменение имени' }).click();
    await expect(name).toHaveAttribute('readonly', '');
    await expect(name).toHaveValue('Тестовый гость');
    await expect(settings).toHaveAttribute('aria-controls', 'settingsModal');
    await expect(page.locator('#profileSettingsBtn')).toHaveAttribute('aria-label', 'Настройки профиля');
    await expect(page.locator('#profileSettingsBtn')).toHaveJSProperty('innerHTML', initialSettings);

    await page.getByRole('button', { name: 'Изменить имя' }).click();
    await name.fill('Новое имя');
    await page.getByRole('button', { name: 'Сохранить имя' }).click();
    await expect(name).toHaveAttribute('readonly', '');
    await expect(name).toHaveValue('Новое имя');
    await expect(settings).toHaveAttribute('aria-controls', 'settingsModal');
  });

  test('смена аккаунта очищает старый заказ и игнорирует поздний ответ прежней сессии', async ({ page }) => {
    const host = page.locator('#myOrders');
    await expect(host).toContainText('Заказ #P-1042');
    expect(mineRequestCount).toBe(1);

    await page.evaluate(() => {
      const nativeFetch = window.fetch.bind(window);
      let delayed = false;
      window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : input.url;
        const response = nativeFetch(input, init);
        if (!delayed && url.includes('/api/orders/mine')) {
          delayed = true;
          return response.then(result => new Promise(resolve => {
            window.__releaseOldOrdersResponse = function () { resolve(result); };
          }));
        }
        return response;
      };
      window.setUser('profile-test-token-second', { ...window.me, id: 'profile-test-second-account' });
      window.loadMyOrders();
    });
    await expect.poll(() => mineRequestCount).toBe(2);
    await expect.poll(() => page.evaluate(() => typeof window.__releaseOldOrdersResponse)).toBe('function');
    await expect(host).toContainText('Загрузка заказа…');
    await expect(host).not.toContainText('P-1042');

    await page.evaluate(() => {
      window.setUser('profile-test-token-third', { ...window.me, id: 'profile-test-third-account' });
      window.loadMyOrders();
    });
    await expect.poll(() => mineRequestCount).toBe(3);
    await expect(host).toContainText('Заказ #P-2044');

    await page.evaluate(() => window.__releaseOldOrdersResponse());
    await expect(host).toContainText('Заказ #P-2044');
    await expect(host).not.toContainText('P-OLD');
  });

  test('история показывает последние записи и раскрывает полный список', async ({ page }) => {
    await expect(page.locator('#histList .hmini')).toHaveCount(3);
    await expect(page.locator('#historyCount')).toHaveText('5 записей');
    const toggle = page.locator('#historyToggleBtn');
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(page.locator('#histList .hmini')).toHaveCount(5);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(page.locator('#histList .hmini')).toHaveCount(3);
  });

  test('элементы профиля помещаются на узком экране, верхняя граница danger zone видима', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => window.openPanel('profile'));

    const panel = page.locator('#panel');
    await expect(panel).toHaveClass(/open/);
    const heading = page.locator('#profileOrdersSection .profile-section-heading');
    const layout = await heading.evaluate(element => {
      const button = element.querySelector('#myOrdersBtn');
      const headingRect = element.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      return {
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        buttonRight: buttonRect.right,
        headingRight: headingRect.right
      };
    });
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
    expect(layout.buttonRight).toBeLessThanOrEqual(layout.headingRight + 1);

    const editButton = page.locator('#nameEditBtn');
    await expect(editButton).toHaveAttribute('aria-label', 'Изменить имя');
    await expect(editButton.locator('svg')).toHaveCount(1);

    await page.locator('#profileSettingsBtn').click();
    const dangerZone = page.locator('#settingsModal .settings-danger-zone');
    await expect(dangerZone).toBeVisible();
    const settingsCard = await page.locator('#settingsModal .settings-card').boundingBox();
    expect(settingsCard.width).toBeLessThanOrEqual(285);
    expect(settingsCard.x).toBeGreaterThanOrEqual(17);
    const border = await dangerZone.evaluate(element => {
      const style = getComputedStyle(element);
      return { topStyle: style.borderTopStyle, topColor: style.borderTopColor };
    });
    expect(border.topStyle).toBe('solid');
    expect(border.topColor).toBe('rgb(179, 55, 43)');
  });

  test('информация о Пятнице показывает актуальное расписание и брендовые ссылки', async ({ page }) => {
    const info = page.locator('#fridayInfo');
    await expect(info).toBeVisible();
    await expect(info).toContainText('п. Янтарный, ул. Советская, 38А · доставка из приложения');
    await expect(info).toContainText('Май–сентябрь');
    await expect(info).toContainText('пн–вс 11:00–22:00');
    await expect(info).toContainText('Октябрь–апрель');
    await expect(info).toContainText('пн–чт 11:00–21:00');
    await expect(info).toContainText('пт–вс 11:00–22:00');
    await expect(info).not.toContainText('самовывоз');
    await expect(info).not.toContainText('Ежедневно 11:00–22:00');

    await expect(info.getByRole('heading', { name: 'О заведении' })).toBeVisible();
    await expect(info.locator('details, summary')).toHaveCount(0);
    await expect(info.locator('.friday-info-body')).toBeVisible();
    const phone = info.getByRole('link', {name:'Заказать по телефону +7 (911) 455-42-82'});
    await expect(phone).toBeVisible();
    await expect(phone).toHaveAttribute('href','tel:+79114554282');

    const vk = info.getByRole('link', { name: 'ВКонтакте' });
    const yandex = info.getByRole('link', { name: 'Яндекс Карты' });
    await expect(vk).toHaveAttribute('href', 'https://vk.ru/fridaypizza39');
    await expect(vk.locator('svg')).toHaveCount(1);
    await expect(yandex).toHaveAttribute('href', 'https://yandex.ru/maps/org/pyatnitsa/33658031357/reviews/');
    await expect(yandex.locator('svg')).toHaveCount(1);
    const socialRow = info.locator('.friday-info-links');
    const socialLayout = await socialRow.evaluate(element => {
      const [first, second] = element.querySelectorAll('.friday-info-link');
      const row = element.getBoundingClientRect();
      const firstRect = first.getBoundingClientRect();
      const secondRect = second.getBoundingClientRect();
      return {
        display: getComputedStyle(element).display,
        gap: getComputedStyle(element).columnGap,
        distance: secondRect.left - firstRect.right,
        firstWidth: firstRect.width, secondWidth: secondRect.width,
        firstHeight: firstRect.height, secondHeight: secondRect.height,
        firstLabelWidth: first.querySelector('span').getBoundingClientRect().width,
        secondLabelWidth: second.querySelector('span').getBoundingClientRect().width,
        boundsFit: firstRect.left >= row.left && secondRect.right <= row.right + 1,
        bottom: row.bottom
      };
    });
    expect(socialLayout.display).toBe('grid');
    expect(socialLayout.gap).toBe('8px');
    expect(socialLayout.distance).toBeGreaterThanOrEqual(7);
    expect(socialLayout.distance).toBeLessThanOrEqual(9);
    expect(socialLayout.boundsFit).toBe(true);
    expect(Math.abs(socialLayout.firstWidth - socialLayout.secondWidth)).toBeLessThanOrEqual(1);
    expect(socialLayout.firstWidth).toBeGreaterThanOrEqual(44);
    expect(socialLayout.secondWidth).toBeGreaterThanOrEqual(44);
    expect(socialLayout.firstHeight).toBeGreaterThanOrEqual(44);
    expect(socialLayout.secondHeight).toBeGreaterThanOrEqual(44);
    expect(socialLayout.firstLabelWidth).toBeGreaterThan(1);
    expect(socialLayout.secondLabelWidth).toBeGreaterThan(1);

    const summerHours = info.locator('.friday-info-hours-row').first().locator('span');
    await expect.poll(() => summerHours.evaluate(element => getComputedStyle(element).textAlign))
      .toBe('right');

    const review = info.locator('.friday-info-review');
    await expect(review).toBeVisible();
    await expect(review).toHaveText('Оставить отзыв');
    await expect(review).toHaveAttribute('href', 'https://yandex.ru/maps/org/pyatnitsa/33658031357/reviews/?add-review=true');
    await expect(review.locator('svg')).toHaveCount(0);
    const reviewLayout = await review.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const parent = element.parentElement.getBoundingClientRect();
      return {
        display: getComputedStyle(element).display,
        justifyContent: getComputedStyle(element).justifyContent,
        textAlign: getComputedStyle(element).textAlign,
        centerOffset: Math.abs(rect.left + rect.width / 2 - (parent.left + parent.width / 2)),
        top: rect.top
      };
    });
    expect(reviewLayout.display).toBe('flex');
    expect(reviewLayout.justifyContent).toBe('center');
    expect(reviewLayout.textAlign).toBe('center');
    expect(reviewLayout.centerOffset).toBeLessThanOrEqual(1);
    expect(reviewLayout.top).toBeGreaterThanOrEqual(socialLayout.bottom);

    expect(await info.evaluate(element => getComputedStyle(element).textAlign)).toBe('left');
  });

  for (const width of [320, 390]) {
    test(`раздел о заведении Пятницы всегда виден без обрезания на ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      const venue = page.locator('#fridayInfo');
      const body = venue.locator('.friday-info-body');
      await expect(venue.getByRole('heading',{name:'О заведении'})).toBeVisible();
      await expect(venue.locator('details, summary, .friday-info-chevron')).toHaveCount(0);
      await expect(body).toBeVisible();
      await expect(venue.getByRole('link',{name:'Заказать по телефону +7 (911) 455-42-82'})).toHaveAttribute('href','tel:+79114554282');
      const geometry = await venue.evaluate(el => {
        const box = el.getBoundingClientRect();
        const targets = [...el.querySelectorAll('a')].map(e => e.getBoundingClientRect());
        const labels = [...el.querySelectorAll('.friday-info-link span')].map(e => e.getBoundingClientRect());
        return {
          fits: el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
          targetsFit: targets.every(r => r.width >= 44 && r.height >= 44 && r.left >= box.left && r.right <= box.right + 1),
          labelFits: labels.every((r,i) => r.width > 1 && r.left >= targets[i+1].left && r.right <= targets[i+1].right + 1),
        };
      });
      expect(geometry).toEqual({ fits: true, targetsFit: true, labelFits: true });
      await expect(venue.getByRole('link', {name:'ВКонтакте'})).toHaveAttribute('href','https://vk.ru/fridaypizza39');
      await expect(venue.getByRole('link', {name:'Яндекс Карты'})).toHaveAttribute('href','https://yandex.ru/maps/org/pyatnitsa/33658031357/reviews/');
      await expect(venue.getByRole('link', {name:'Оставить отзыв на Яндекс Картах'})).toHaveAttribute('href','https://yandex.ru/maps/org/pyatnitsa/33658031357/reviews/?add-review=true');
      await venue.getByRole('heading',{name:'О заведении'}).click();
      await expect(body).toBeVisible();
      const phone = venue.getByRole('link',{name:'Заказать по телефону +7 (911) 455-42-82'});
      await phone.focus();
      await expect(phone).toBeFocused();
    });
  }

  test('кнопка закрытия списка заказов использует кофейные брендированные токены', async ({ page }) => {
    await page.locator('#myOrdersBtn').click();
    const close = page.locator('#ordersModal .omClose');
    await expect(close).toBeVisible();

    await page.evaluate(() => {
      document.documentElement.setAttribute('data-brand', 'coffee');
      document.body.setAttribute('data-brand', 'coffee');
    });

    await expect.poll(() => close.evaluate(element => getComputedStyle(element).backgroundColor))
      .toBe('rgb(18, 58, 107)');
    await expect.poll(() => close.evaluate(element => getComputedStyle(element).color))
      .toBe('rgb(255, 255, 255)');
  });

  test('содержимое профиля меняется вместе с брендом, единая панель без вкладок', async ({ page }) => {
    await expect(page.locator('#profileOrdersSection')).toBeVisible();
    await expect(page.locator('#profileCoffeeSection')).toBeHidden();
    await expect(page.locator('#qrOpenProfile')).toBeHidden();
    await expect(page.locator('#profileBox .coffee-venue-card')).toBeHidden();
    await expect(page.locator('#profileBox .coffee-review-card')).toBeHidden();
    await expect(page.locator('#tabBonus, #tabProfile, #pvBonus')).toHaveCount(0);
    await page.evaluate(() => window.openPanel('bonus'));
    await expect(page.locator('#pvProfile')).toBeVisible();
    await expect(page.locator('#fridayInfo')).toBeVisible();
    await expect(page.locator('#fridayInfo').evaluate(el => el.parentElement.id)).resolves.toBe('profileBox');

    await page.evaluate(() => {
      window.brand = 'coffee';
      window.applyProfileBrand();
    });
    await expect(page.locator('#profileCoffeeSection')).toBeVisible();
    await expect(page.locator('#profileOrdersSection')).toBeHidden();
    await expect(page.locator('#fridayInfo')).toBeHidden();
    await expect(page.locator('#profileBox .coffee-venue-card')).toBeVisible();
    await expect(page.locator('#profileBox .coffee-review-card')).toBeVisible();

    const coffeeVenue = page.locator('#profileBox .coffee-venue-card');
    await expect(coffeeVenue).toContainText('п. Янтарный, ул. Советская, 70г');
    await expect(coffeeVenue).toContainText('Май–сентябрь');
    await expect(coffeeVenue).toContainText('Октябрь–апрель');
    const telegram = coffeeVenue.getByRole('link', { name: 'Telegram-канал' });
    const instagram = coffeeVenue.getByRole('link', { name: 'Instagram' });
    const bot = coffeeVenue.getByRole('link', { name: 'Бот с бонусами' });
    await expect(telegram).toHaveAttribute('href', 'https://t.me/and_coffee39');
    await expect(instagram).toHaveAttribute('href', 'https://www.instagram.com/and_coffee39/');
    await expect(bot).toHaveAttribute('href', 'https://t.me/and_coffee_bot');
    await expect(coffeeVenue).not.toContainText('t.me/and_coffee39');
    await expect(coffeeVenue).not.toContainText('instagram.com/and_coffee39');
    await expect(coffeeVenue.locator('.coffee-place-link svg')).toHaveCount(3);

    const coffeeReview = page.locator('#reviewBtn');
    await expect(coffeeReview).toContainText('Оставить отзыв');
    await expect(coffeeReview.locator('svg')).toHaveCount(0);
    await expect.poll(() => coffeeReview.evaluate(element => getComputedStyle(element).justifyContent))
      .toBe('center');

    await page.evaluate(() => {
      window.me = null;
      window.renderProfile();
      window.applyProfileBrand();
    });
    await expect(page.locator('#profileNoUser')).toBeVisible();
    await expect(page.locator('#profileCoffeePrompt')).toBeVisible();
    await expect(page.locator('#profileDeliveryPrompt')).toBeHidden();

    await page.evaluate(() => {
      window.brand = 'delivery';
      window.applyProfileBrand();
    });
    await expect(page.locator('#profileDeliveryPrompt')).toBeVisible();
    await expect(page.locator('#profileCoffeePrompt')).toBeHidden();

    await page.evaluate(() => {
      window.brand = 'coffee';
      window.syncBrandViews();
    });

    await expect(page.locator('#tabBonus, #tabProfile, #pvBonus')).toHaveCount(0);
    await page.locator('#panel .tabs .btn-back').focus();
    await expect(page.locator('#panel .tabs .btn-back')).toBeFocused();
  });

  test('delivery profile back action fits at narrow mobile widths', async ({ page }, testInfo) => {
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator('#panel')).toHaveClass(/open/);
      await expect(page.locator('#tabBonus, #tabProfile, #pvBonus')).toHaveCount(0);

      const layout = await page.evaluate(() => {
        const back = document.querySelector('#panel .tabs .btn-back');
        const footer = document.querySelector('#panel .tabs');
        const rect = element => {
          const box = element.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
        };
        return {
          back: rect(back),
          footer: rect(footer),
          childCount: footer.children.length,
        };
      });

      expect(layout.childCount, 'only the back action remains in the panel toolbar').toBe(1);
      expect(layout.back.height, 'Back action keeps a comfortable touch target').toBeGreaterThanOrEqual(44);
      expect(layout.back.width, 'Back action is not compressed into an icon-width button').toBeGreaterThan(100);
      expect(layout.back.left).toBeGreaterThanOrEqual(layout.footer.left);
      expect(layout.back.right).toBeLessThanOrEqual(layout.footer.right);
      await testInfo.attach(`delivery-profile-footer-${width}px`, {
        body: await page.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
    }
  });

});

test('order deep link uses instant scroll and a static highlight under reduced motion', async ({ page }) => {
  // This scenario validates the mobile profile drawer, not the desktop side-by-side panel.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('zt_user', 'profile-order-deeplink-test-token');
  });
  await page.route('**/api/orders/mine', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ orders: [orderFixture] })
  }));
  await page.route('**/api/me', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      customer: {
        id: 'profile-test',
        name: 'Тестовый гость',
        phone: '+7 900 000-00-00',
        role: 'guest',
        cups: 2,
        stamps: 2,
        free: 0,
        qr: 'profile-test',
        history: [],
        verified: 1
      }
    })
  }));
  mineRequestCount = 0;
  await page.addInitScript(() => {
    window.__orderDeepScrollCalls = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      if (this.matches && this.matches('#myOrders .myOrderCard')) {
        window.__orderDeepScrollCalls.push(options || {});
      }
      return original ? original.call(this, options) : undefined;
    };
  });

  await page.goto('/?brand=delivery&tab=orders&no=P-1042');
  await expect(page.locator('#panel')).toHaveClass(/open/, { timeout: 10000 });
  const card = page.locator('#myOrders .myOrderCard').first();
  await expect(card).toContainText('Заказ #P-1042');
  await expect(card).toHaveClass(/flash/, { timeout: 10000 });
  await expect.poll(() => card.evaluate(element => getComputedStyle(element).animationName))
    .toBe('none');
  await expect.poll(() => page.evaluate(() => window.__orderDeepScrollCalls.length))
    .toBeGreaterThan(0);
  const scrollOptions = await page.evaluate(() => window.__orderDeepScrollCalls.at(-1));
  expect(scrollOptions.behavior).toBe('auto');
});


test('profile stamps, gift icon and history rows remove decorative motion under reduced motion', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    sessionStorage.setItem('splashDone', '1');
  });
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => {
    const link = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .find((item) => item.href.includes('110-panel.css'));
    return link && link.media === 'all' && Array.from(document.styleSheets)
      .some((sheet) => sheet.href === link.href);
  });
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.id = 'profileMotionFixtures';
    host.innerHTML = [
      '<div class="stamp n"></div>',
      '<div class="freeCard"><span class="fe">🎁</span></div>',
      '<div class="hmini">История заказа</div>',
      '<div class="stats"><div class="stat">Заказов <b>3</b></div></div>'
    ].join('');
    document.body.appendChild(host);
  });

  const stamp = page.locator('#profileMotionFixtures .stamp');
  const gift = page.locator('#profileMotionFixtures .fe');
  const history = page.locator('#profileMotionFixtures .hmini');
  const stat = page.locator('#profileMotionFixtures .stat');

  await expect.poll(() => stamp.evaluate((element) => getComputedStyle(element).animationName)).toBe('nextp');
  await expect.poll(() => gift.evaluate((element) => getComputedStyle(element).animationName)).toBe('sway');
  await expect.poll(() => history.evaluate((element) => getComputedStyle(element).animationName)).toBe('rise');
  await expect(stat).toHaveCSS('transition-duration', '0.2s');
  await stat.hover();
  await expect.poll(() => stat.evaluate((element) => getComputedStyle(element).transform))
    .not.toBe('none');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => {
    const host = document.getElementById('profileMotionFixtures');
    return {
      stamp: getComputedStyle(host.querySelector('.stamp')).animationName,
      gift: getComputedStyle(host.querySelector('.fe')).animationName,
      history: getComputedStyle(host.querySelector('.hmini')).animationName,
      stampTransition: getComputedStyle(host.querySelector('.stamp')).transitionDuration,
      statTransition: getComputedStyle(host.querySelector('.stat')).transitionDuration,
      statTransform: getComputedStyle(host.querySelector('.stat:hover')).transform
    };
  })).toEqual({
    stamp: 'none',
    gift: 'none',
    history: 'none',
    stampTransition: '0s',
    statTransition: '0s',
    statTransform: 'none'
  });
});


test('preorder waiting pulse pauses while the mobile profile drawer is closed and resumes when opened', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    sessionStorage.setItem('splashDone', '1');
  });
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() =>
    window.PreorderTimer && typeof window.PreorderTimer.updateAll === 'function' &&
    typeof window.openPanel === 'function' && typeof window.closePanel === 'function'
  );
  await page.waitForFunction(() => {
    const link = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .find((item) => item.href.includes('160-01-rail-fab-mobile.css'));
    return link && link.media === 'all' && Array.from(document.styleSheets)
      .some((sheet) => sheet.href === link.href);
  });

  await page.evaluate(() => {
    const card = document.createElement('article');
    card.className = 'myOrderCard';
    const futureDate = new Date(Date.now() + 2 * 60 * 60 * 1000);
    futureDate.setUTCDate(futureDate.getUTCDate() + 2);
    const dateLabel = String(futureDate.getUTCDate()).padStart(2, '0')
      + '.' + String(futureDate.getUTCMonth() + 1).padStart(2, '0');
    card.innerHTML = '<div class="moSt">В пути</div><span class="preorder-slot" data-slot="'
      + dateLabel + ' | 20:00–21:00"></span>';
    document.querySelector('#pvProfile').appendChild(card);
    window.PreorderTimer.updateAll();
  });

  const timer = page.locator('#pvProfile .preorder-timer-waiting');
  await expect(timer).toHaveCount(1);
  await expect.poll(() => timer.evaluate((element) => getComputedStyle(element).animationName))
    .not.toContain('preorder-pulse');

  await page.evaluate(() => window.openPanel('profile'));
  await expect(page.locator('#panel')).toHaveClass(/open/);
  await expect.poll(() => timer.evaluate((element) => getComputedStyle(element).animationName))
    .toContain('preorder-pulse');

  await page.evaluate(() => window.closePanel());
  await expect(page.locator('#panel')).not.toHaveClass(/open/);
  await expect.poll(() => timer.evaluate((element) => getComputedStyle(element).animationName))
    .not.toContain('preorder-pulse');

  await page.evaluate(() => window.openPanel('profile'));
  await expect(page.locator('#panel')).toHaveClass(/open/);
  await expect.poll(() => timer.evaluate((element) => getComputedStyle(element).animationName))
    .toContain('preorder-pulse');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(timer).toHaveCSS('animation-name', 'none');
});

test('empty latest-order refresh keeps the following profile section anchored', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let releaseResponse;
    let markRequestStarted;
    const requestStarted = new Promise(resolve => { markRequestStarted = resolve; });
    const responseGate = new Promise(resolve => { releaseResponse = resolve; });

    await page.addInitScript(() => {
      localStorage.setItem('zt_onb', '1');
      localStorage.setItem('zt_inst_hide', '1');
      sessionStorage.setItem('splashDone', '1');
    });
    await page.route('**/api/orders/mine', async route => {
      markRequestStarted();
      await responseGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ orders: [] })
      });
    });

    await page.goto('/?brand=delivery');
    await page.waitForFunction(() =>
      typeof window.setUser === 'function' &&
      typeof window.renderProfile === 'function' &&
      typeof window.openPanel === 'function' &&
      typeof window.__profileMeReady === 'function' &&
      Array.isArray(window.DMENU) && window.DMENU.length > 0
    );
    await page.evaluate(() => {
      const customer = {
        id: 'profile-layout-refresh',
        name: 'Тестовый гость',
        phone: '+7 900 000-00-09',
        role: 'guest',
        cups: 2,
        stamps: 2,
        free: 0,
        qr: 'profile-layout-refresh',
        history: [],
        verified: 1
      };
      window.setUser('profile-layout-refresh-token', customer);
      window.__profileMeReady();
      window.renderProfile();
      window.openPanel('profile');
    });
    await expect(page.locator('#panel')).toHaveClass(/open/);

    await requestStarted;
    await expect(page.locator('#myOrders')).toContainText('Загрузка заказа…');
    const before = await page.evaluate(() => ({
      hostHeight: document.querySelector('#myOrders').getBoundingClientRect().height,
      nextY: document.querySelector('#fridayInfo').getBoundingClientRect().y
    }));

    releaseResponse();
    await expect(page.locator('#myOrders')).toContainText('Заказов пока нет');
    const after = await page.evaluate(() => ({
      hostHeight: document.querySelector('#myOrders').getBoundingClientRect().height,
      nextY: document.querySelector('#fridayInfo').getBoundingClientRect().y
    }));

    expect(before.hostHeight).toBeGreaterThanOrEqual(64);
    expect(Math.abs(after.nextY - before.nextY), 'content after the latest-order slot does not move').toBeLessThanOrEqual(1);
    expect(Math.abs(after.hostHeight - before.hostHeight), 'latest-order slot retains its reserved height').toBeLessThanOrEqual(1);
  });

test.describe('exact Telegram order routes', () => {
  test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const guest = { id: 'profile-link-test', name: 'Тестовый гость', phone: '+7 900 000-00-01', role: 'guest', verified: 1, cups: 0, stamps: 0, free: 0, history: [] };
  const latest = { ...orderFixture, id: 'newest', no: 123, status: 'way' };
  const older = { ...orderFixture, id: 'old-order', no: 12, status: 'done' };
  async function prepareLink(page, customer, url, loggedIn = true, token = 'order-link-token') {
    await page.addInitScript(({ active, sessionToken }) => {
      localStorage.setItem('zt_onb', '1');
      localStorage.setItem('zt_inst_hide', '1');
      sessionStorage.setItem('splashDone', '1');
      if (active) localStorage.setItem('zt_user', sessionToken);
    }, { active: loggedIn, sessionToken: token });
    await page.route('**/api/me', route => route.fulfill({ json: { customer } }));
    await page.route('**/api/orders/mine**', route => {
      const no = new URL(route.request().url()).searchParams.get('no');
      return route.fulfill({ json: { orders: no ? (no === '12' ? [older] : []) : [latest] } });
    });
    await page.goto(url);
  }
  test('old exact number opens its own details, not a prefix-matching recent order', async ({ page }) => {
    await prepareLink(page, guest, '/?brand=delivery&tab=orders&no=12');
    await expect(page.locator('#orderTrackModal.show')).toContainText('12');
    await expect(page.locator('#orderTrackModal.show')).not.toContainText('123');
  });
  test('missing order never highlights a different order', async ({ page }) => {
    await prepareLink(page, guest, '/?brand=delivery&tab=orders&no=999');
    await expect(page.locator('#toasts')).toContainText('Заказ не найден');
    await expect(page.locator('#myOrders .flash')).toHaveCount(0);
    await expect(page.locator('#orderTrackModal.show')).toHaveCount(0);
  });
  test('pending order link survives login', async ({ page }) => {
    await prepareLink(page, guest, '/?brand=delivery&tab=orders&no=12', false);
    await expect(page.locator('#authModal.show')).toBeVisible();
    await page.evaluate(customer => {
      window.setUser(null, null);
      window.setUser('order-link-token', customer);
      window.closeAuth?.();
    }, guest);
    await expect(page.locator('#orderTrackModal.show')).toContainText('12');
  });
  test('staff order link opens dispatch mode for an authorized dispatcher', async ({ page }) => {
    await page.route('**/api/orders', route => route.fulfill({ json: { orders: [] } }));
    const seeded = await page.request.post('/__test/staff-session', { data: { role: 'dispatch', name: 'Deep link dispatcher' } });
    expect(seeded.ok()).toBe(true);
    const staff = await seeded.json();
    await prepareLink(page, staff.customer, '/?brand=delivery&tab=staff_orders', true, staff.token);
    await expect.poll(() => page.evaluate(() => window.mode)).toBe('orders');
    await expect(page.locator('#ordersView')).toBeVisible();
  });
  test('staff order link does not grant guest access to dispatcher mode', async ({ page }) => {
    await prepareLink(page, guest, '/?brand=delivery&tab=staff_orders');
    await expect(page.locator('#toasts')).toContainText('Доступно только сотрудникам');
    await expect.poll(() => page.evaluate(() => window.mode)).not.toBe('orders');
    await expect(page.locator('#ordersView')).toBeHidden();
  });
});
