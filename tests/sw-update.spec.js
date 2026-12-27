import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

async function installWaitingServiceWorker(page, { standalone = true } = {}) {
  await page.addInitScript((isStandalone) => {
    Object.defineProperty(navigator, 'standalone', {
      configurable: true,
      value: isStandalone,
    });
  }, standalone);

  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    sessionStorage.setItem('splashDone', '1');

    const activatedKey = '__test_sw_update_activated';
    const container = new EventTarget();
    const activeController = {
      state: 'activated',
      scriptURL: location.origin + '/sw.js',
    };
    container.controller = activeController;

    const candidate = new EventTarget();
    candidate.state = 'installed';
    candidate.scriptURL = location.origin + '/sw.js';
    candidate.postMessage = function (message) {
      if (!message || message.type !== 'SKIP_WAITING') return;
      sessionStorage.setItem(activatedKey, '1');
      candidate.state = 'activated';
      container.controller = candidate;
      container.dispatchEvent(new Event('controllerchange'));
    };

    const registration = new EventTarget();
    registration.installing = null;
    registration.waiting = sessionStorage.getItem(activatedKey) === '1' ? null : candidate;
    registration.update = () => Promise.resolve();

    const ready = Promise.resolve(registration);
    container.register = () => ready;
    container.getRegistration = () => ready;
    container.ready = ready;

    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: container,
    });
  });
}

test('describes the exact waiting worker and drops delayed notes after replacement', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    localStorage.setItem('zt_onb', '1');
    sessionStorage.setItem('splashDone', '1');
    const container = new EventTarget();
    const registration = new EventTarget();
    container.controller = { state: 'activated' };
    function candidate(version, note, delay = 0) {
      const worker = new EventTarget();
      worker.state = 'installed';
      worker.postMessage = (message, ports) => {
        if (message.type !== 'GET_UPDATE_DETAILS') return;
        if (note === null) return; // worker predates the protocol
        setTimeout(() => {
          ports[0].postMessage({ type: 'UPDATE_DETAILS', version, note });
          if (delay) requestAnimationFrame(() => { window.__obsoleteReplySent = true; });
        }, delay);
      };
      return worker;
    }
    registration.waiting = candidate('zerno-static-v714', 'Старая версия', 1000);
    registration.update = async () => {};
    container.register = async () => registration;
    window.__replaceWaitingWorker = (version, note) => {
      const worker = candidate(version, note);
      registration.installing = worker;
      registration.waiting = worker;
      registration.dispatchEvent(new Event('updatefound'));
      worker.dispatchEvent(new Event('statechange'));
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
  });
  await page.goto('/?brand=coffee');
  const dialog = page.getByRole('dialog', { name: 'Доступно обновление' });
  const description = page.locator('#swUpdateDialogDescription');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.__replaceWaitingWorker('zerno-static-v715', 'Улучшили профиль'));
  await expect(description).toHaveText('Что новогоУлучшили профиль');
  const title = description.locator('strong');
  await expect(title).toHaveText('Что нового');
  await expect(title).toHaveCSS('font-weight', '700');
  await expect(description.getByRole('listitem')).toHaveText(['Улучшили профиль']);
  // The obsolete worker's deferred response must not restore its text.
  await expect.poll(() => page.evaluate(() => window.__obsoleteReplySent)).toBe(true);
  await expect(description).toHaveText('Что новогоУлучшили профиль');
  await page.evaluate(() => window.__replaceWaitingWorker('zerno-static-v717', 'Вход проще. Теперь быстрее | Удобнее профиль | <b>Текст</b>'));
  await expect(description.getByRole('listitem')).toHaveText(['Вход проще. Теперь быстрее', 'Удобнее профиль', '<b>Текст</b>']);
  await expect(description.locator('b')).toHaveCount(0);
  await page.evaluate(() => window.__replaceWaitingWorker('zerno-static-v718', 'А | Б | В | Г'));
  await expect(description).toContainText('Мы подготовили новую версию приложения');
  await expect(description.getByRole('listitem')).toHaveCount(0);
  // An old worker (rollback) has no protocol; clear immediately, still actionable.
  await page.evaluate(() => window.__replaceWaitingWorker('zerno-static-v713', null));
  await expect(description).toContainText('Мы подготовили новую версию приложения');
  await expect(title).toHaveCount(0);
  await expect(description).not.toHaveClass(/is-release-note/);
  await expect(page.getByRole('button', { name: 'Обновить приложение' })).toBeVisible();
  // A subsequent worker with an absent note also stays generic.
  await page.evaluate(() => window.__replaceWaitingWorker('zerno-static-v716', ''));
  await expect(description).toContainText('Мы подготовили новую версию приложения');
});

test('an update waits for explicit choice and stays visible until dismissed', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await installWaitingServiceWorker(page);

  for (const brand of ['coffee', 'delivery']) {
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 667, height: 375 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto('/?brand=' + brand);

      const dialog = page.getByRole('dialog', { name: 'Доступно обновление' });
      const later = page.getByRole('button', { name: 'Позже' });
      const update = page.getByRole('button', { name: 'Обновить приложение' });

      await expect(dialog).toBeVisible();
      await expect(later).toBeVisible();
      await expect(update).toBeVisible();
      await expect(page.locator('#toasts .toast', { hasText: 'Приложение обновлено' })).toHaveCount(0);

      const buttonSizes = await Promise.all(
        [later, update].map((button) => button.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        }))
      );
      expect(buttonSizes.every((size) => size.width >= 44 && size.height >= 44)).toBe(true);
      const layout = await dialog.evaluate(element => {
        const box = element.getBoundingClientRect();
        const buttons = [...element.querySelectorAll('button')].map(button => button.getBoundingClientRect());
        return {
          fits: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
          oneRow: Math.abs(buttons[0].top - buttons[1].top) < 1,
          noOverlap: buttons[0].right <= buttons[1].left,
        };
      });
      expect(layout).toEqual({ fits: true, oneRow: true, noOverlap: true });


      const focusOffset = await update.evaluate((button) => getComputedStyle(button).outlineOffset);
      expect(focusOffset).toBe('0px');

      await testInfo.attach(
        'sw-update-' + brand + '-' + viewport.width + 'x' + viewport.height + '.png',
        { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' }
      );

      await page.waitForTimeout(3600);
      await expect(dialog).toBeVisible();

      await later.click();
      await expect(dialog).toBeHidden();

      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(dialog).toBeVisible();
    }
  }
});

test('does not interrupt an active checkout modal', async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const blocker = document.createElement('div');
      blocker.id = 'sw-update-test-blocker';
      blocker.className = 'modal show';
      document.body.appendChild(blocker);
    }, { once: true });
  });
  await installWaitingServiceWorker(page);
  await page.goto('/?brand=delivery');

  const dialog = page.getByRole('dialog', { name: 'Доступно обновление' });
  await expect(page.locator('#sw-update-test-blocker')).toHaveClass(/show/);
  await expect(dialog).toHaveCount(0);

  await page.evaluate(() => {
    document.getElementById('sw-update-test-blocker').classList.remove('show');
    document.dispatchEvent(new Event('click', { bubbles: true }));
  });
  await expect(dialog).toBeVisible();
});

test('shows the success toast only after activation and reload', async ({ page }) => {
  await installWaitingServiceWorker(page);
  await page.goto('/?brand=coffee');

  await expect(page.getByRole('dialog', { name: 'Доступно обновление' })).toBeVisible();
  await expect(page.locator('#toasts .toast', { hasText: 'Приложение обновлено' })).toHaveCount(0);

  const initialDocument = await page.evaluate(() => performance.timeOrigin);
  const navigation = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame());
  await page.getByRole('button', { name: 'Обновить приложение' }).click();
  await navigation;

  const resultingDocument = await page.evaluate(() => performance.timeOrigin);
  expect(resultingDocument).toBeGreaterThan(initialDocument);
  await expect(page.locator('#toasts .toast', { hasText: 'Приложение обновлено' })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('zt_sw_update_applied'))).toBeNull();
});

test('does not show update dialog in regular browser tabs on desktop or mobile', async ({ page }) => {
  await installWaitingServiceWorker(page, { standalone: false });
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/?brand=coffee');

    await expect(page.getByRole('dialog', { name: 'Доступно обновление' })).toHaveCount(0);
    await page.waitForTimeout(3600);
    await expect(page.getByRole('dialog', { name: 'Доступно обновление' })).toHaveCount(0);
    await expect(page.locator('#toasts .toast', { hasText: 'Приложение обновлено' })).toHaveCount(0);
  }
});

test('new service workers wait until the page sends SKIP_WAITING', async ({ request }) => {
  const response = await request.get('/sw.js');
  expect(response.ok()).toBe(true);
  const source = await response.text();
  const installHandler = source.match(/self\.addEventListener\('install',[\s\S]*?\n\}\);/);

  expect(installHandler).not.toBeNull();
  expect(installHandler[0]).not.toContain('skipWaiting');
  expect(source).toContain("e.data.type === 'SKIP_WAITING'");
});


test('does not prompt before the page is controlled by an existing service worker', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    localStorage.setItem('zt_onb', '1');
    sessionStorage.setItem('splashDone', '1');

    const container = new EventTarget();
    container.controller = null;
    const candidate = new EventTarget();
    candidate.state = 'installed';
    candidate.postMessage = () => {};
    const registration = new EventTarget();
    registration.installing = null;
    registration.waiting = candidate;
    registration.update = () => Promise.resolve();
    const ready = Promise.resolve(registration);
    container.register = () => ready;
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
  });

  await page.goto('/?brand=coffee');
  await expect(page.getByRole('dialog', { name: 'Доступно обновление' })).toHaveCount(0);
});

test('keeps the update available when SKIP_WAITING cannot be posted', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    localStorage.setItem('zt_onb', '1');
    sessionStorage.setItem('splashDone', '1');

    const container = new EventTarget();
    const activeController = { state: 'activated', scriptURL: location.origin + '/sw.js' };
    container.controller = activeController;

    const candidate = new EventTarget();
    candidate.state = 'installed';
    candidate.postMessage = () => { throw new Error('synthetic postMessage failure'); };

    const registration = new EventTarget();
    registration.installing = null;
    registration.waiting = candidate;
    registration.update = () => Promise.resolve();
    const ready = Promise.resolve(registration);
    container.register = () => ready;

    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
  });

  await page.goto('/?brand=coffee');
  const dialog = page.getByRole('dialog', { name: 'Доступно обновление' });
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: 'Обновить приложение' }).click();
  await expect(dialog).toBeVisible();
  await expect(page.locator('#toasts .toast', { hasText: 'Приложение обновлено' })).toHaveCount(0);
});



test('offers an already-waiting update immediately after startup brand selection', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    localStorage.setItem('zt_onb', '1');
    sessionStorage.removeItem('splashDone');
    sessionStorage.removeItem('zt_splash_clicked');

    const container = new EventTarget();
    container.controller = { state: 'activated', scriptURL: location.origin + '/sw.js' };

    const waitingWorker = {
      state: 'installed',
      postMessage() {}
    };
    const registration = new EventTarget();
    registration.installing = null;
    registration.waiting = waitingWorker;
    registration.update = () => Promise.resolve();

    const ready = Promise.resolve(registration);
    container.register = () => {
      window.__testSwRegistered = true;
      return ready;
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: container,
    });
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    for (const brand of ['delivery', 'coffee']) {
      await page.setViewportSize(viewport);
      await page.goto('/?splash=1&sw-regression=' + brand + '-' + viewport.width, { waitUntil: 'load' });

      const splash = page.locator('#brandSplashStatic, #brandSplash');
      const dialog = page.getByRole('dialog', { name: 'Доступно обновление' });
      await expect(splash).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.__testSwRegistered === true)).toBe(true);
      await expect(dialog).toHaveCount(0);

      await splash.locator('[data-go="' + brand + '"]').click();

      await expect(page.locator('html')).toHaveAttribute('data-brand', brand);
      await expect(splash).toHaveCount(0);
      await expect(dialog).toBeVisible();

      await testInfo.attach('sw-update-after-splash-' + brand + '-' + viewport.width + 'x' + viewport.height + '.png', {
        body: await page.screenshot({ fullPage: false }),
        contentType: 'image/png'
      });
      await page.getByRole('button', { name: 'Позже' }).click();
      await expect(dialog).toBeHidden();
    }
  }
});

test('an update prompt is not blocked by a modal inside the inactive brand view', async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const inactiveView = document.getElementById('menuView');
      const staleModal = document.createElement('div');
      staleModal.id = 'sw-update-hidden-brand-modal';
      staleModal.className = 'modal show';
      inactiveView.appendChild(staleModal);
    }, { once: true });
  });
  await installWaitingServiceWorker(page);
  await page.goto('/?brand=delivery');

  await expect(page.locator('#menuView')).toBeHidden();
  await expect(page.locator('#sw-update-hidden-brand-modal')).toHaveClass(/show/);
  await expect(page.getByRole('dialog', { name: 'Доступно обновление' })).toBeVisible();
});
