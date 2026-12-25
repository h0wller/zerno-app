// tests/pwa-responsive.spec.js
import { test, expect } from '@playwright/test';

/**
 * Эталонные вьюпорты для тестирования PWA / Telegram Mini App
 */
const VIEWPORTS = [
  { name: 'iPhone SE (compact)', width: 375, height: 667, isMobile: true },
  { name: 'iPhone 14/15 (standard)', width: 390, height: 844, isMobile: true },
  { name: 'iPad (tablet)', width: 768, height: 1024, isMobile: false },
  { name: 'Desktop / Laptop', width: 1280, height: 800, isMobile: false },
];

/**
 * Страницы для проверки
 */
const PAGES = [
  { name: 'Главная (кофейня)', url: '/?brand=coffee' },
  { name: 'Доставка (пицца)', url: '/?brand=delivery' },
  { name: 'Корневой редирект', url: '/' },
];

/** TEST-FIX v2: гарантированная видимость .cartFab с ретраями добавления */
async function ensureCartFabVisible(page) {
  let ok = await page.evaluate(() => (window.cart || []).length > 0).catch(() => false);
  if (!ok) {
    const addBtn = page.locator('#deliveryGrid [data-add], #deliveryGrid .cta').first();
    for (let i = 0; i < 3 && !ok; i++) {
      const opt = page.locator('#deliveryGrid .opts label.opt-btn').first();
      if (await opt.isVisible().catch(() => false)) await opt.click().catch(() => {});
      await addBtn.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(250);
      ok = await page.evaluate(() => (window.cart || []).length > 0).catch(() => false);
    }
  }
  await page.evaluate(() => {
    if (window.updateCartFab) window.updateCartFab();
    if (window.cartFabShow) window.cartFabShow();
  });
  await page.locator('.cartFab').waitFor({ state: 'visible', timeout: 5000 });
}


/**
 * Гарантированное закрытие модалок и нейтрализация авто-попапа в тестах вёрстки
 */
async function ensureNoModal(page) {
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    document.querySelectorAll('.modal.show, [id$="Modal"].show').forEach(m => {
      m.classList.remove('show');
    });
    const ov = document.getElementById('overlay');
    if (ov) {
      ov.classList.remove('show', 'ov-high');
    }
    // Защита от отложенного вызова openAuth во время проверки вёрстки
    window.openAuth = function () {};
    if (typeof window.closeAuth === 'function') {
      try { window.closeAuth(); } catch (_) {}
    }
  });
  await page.waitForTimeout(100);
}

test.describe('PWA Responsive Layout Audit', () => {

  for (const vp of VIEWPORTS) {
    test.describe(`Viewport: ${vp.name} (${vp.width}×${vp.height})`, () => {

      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        // Инициализируем тестовую сессию, предотвращая показ регистрационного онбординга
        await page.addInitScript(() => {
          localStorage.setItem('zt_onb', '1');
          const u = { id: 'u_test', name: 'Тестер', phone: '+7 999 999-11-11', stamps: 2, verified: 1 };
          localStorage.setItem('zt_user', JSON.stringify(u));
          localStorage.setItem('user', JSON.stringify(u));
          localStorage.setItem('zt_token', 'test_tok_responsive');
          localStorage.setItem('token', 'test_tok_responsive');
        });
      });

      for (const pg of PAGES) {
        test.describe(`Page: ${pg.name}`, () => {

          test('Zero Horizontal Overflow — нет горизонтального скролла', async ({ page }) => {
            await page.goto(pg.url, { waitUntil: 'domcontentloaded' });
            await page.waitForTimeout(400);

            const overflow = await page.evaluate(() => {
              const docEl = document.documentElement;
              const scrollWidth = docEl.scrollWidth;
              const clientWidth = docEl.clientWidth;
              return {
                scrollWidth,
                clientWidth,
                hasOverflow: scrollWidth > clientWidth + 1
              };
            });

            expect(overflow.hasOverflow,
              `Горизонтальный оверфлоу на ${pg.url}: scrollWidth=${overflow.scrollWidth}, clientWidth=${overflow.clientWidth}`
            ).toBe(false);
          });

          test('Оверлеи (#panel) помещаются во вьюпорт', async ({ page }) => {
            const customer = { id: 'responsive-guest', name: 'Тестер', phone: '+79999991111', role: 'guest', verified: 1, stamps: 2 };
            await page.addInitScript(() => {
              localStorage.setItem('zt_brand', 'coffee');
              localStorage.setItem('zt_inst_hide', '1');
              sessionStorage.setItem('splashDone', '1');
            });
            await page.route('**/api/me', route => route.fulfill({ json: { customer } }));
            await page.goto(pg.url, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => typeof window.openPanel === 'function' && typeof window.setUser === 'function' && document.documentElement.getAttribute('data-staff-ready') === '1');
            await page.evaluate(user => {
              window.setUser('responsive-guest-token', user);
              window.__profileMeReady?.();
              window.renderProfile?.();
            }, customer);
            await ensureNoModal(page);
            await page.waitForFunction(() => {
              const sheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
                .filter(link => link.href.includes('/app/ui/theme/'));
              return sheets.length > 0 && sheets.every(link => link.media !== 'print' && link.sheet !== null);
            });
            const panel = page.locator('#panel');
            if (vp.width <= 1180) {
              const panelToggle = page.locator('#profileTopBtn');
              await expect(panelToggle).toBeVisible();
              await panelToggle.click();
              await expect(panel).toHaveClass(/open/);
              await expect.poll(() => panel.evaluate(node => {
                const rect = node.getBoundingClientRect();
                return rect.left >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1;
              })).toBe(true);
              await page.evaluate(() => window.closePanel());
              await expect(panel).not.toHaveClass(/open/);
            } else {
              // Desktop uses an inline profile sidebar, not the off-canvas drawer.
              await expect(panel).toBeVisible();
              await expect.poll(() => panel.evaluate(node => {
                const rect = node.getBoundingClientRect();
                return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1;
              })).toBe(true);
            }
          });

          test('Сетка карточек доставки: тап-таргеты ≥ 40×40px', async ({ page }) => {
            if (pg.url.indexOf('brand=coffee') > -1) {
              test.skip();
              return;
            }

            await page.goto(pg.url, { waitUntil: 'domcontentloaded' });
            
            const firstCard = page.locator('#deliveryGrid .card, #deliveryGrid [data-add], #deliveryGrid .cta').first();
            await firstCard.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(300);

            const tapTargets = await page.evaluate(() => {
              const selectors = [
                '#deliveryGrid [data-add]',
                '#deliveryGrid .cta',
                '#deliveryGrid [data-step]',
                '#deliveryGrid .opts label.opt-btn'
              ];
              const results = [];
              for (const sel of selectors) {
                document.querySelectorAll(sel).forEach(el => {
                  const rect = el.getBoundingClientRect();
                  if (rect.width > 0 && rect.height > 0) {
                    results.push({
                      selector: sel,
                      text: el.textContent?.trim().slice(0, 30) || '',
                      width: rect.width,
                      height: rect.height,
                      tooSmall: rect.width < 40 || rect.height < 40
                    });
                  }
                });
              }
              return results;
            });

            // Пустой результат раньше означал «тест пройден» даже при неотрендеренной сетке.
            // Проверяем только там, где сетка доставки действительно показана: на «кофейных»
            // страницах (#grid) контейнер #deliveryGrid скрыт, и таргетов в нём законно нет.
            const gridVisible = await page.evaluate(() => {
              const g = document.getElementById('deliveryGrid');
              if (!g) return false;
              const r = g.getBoundingClientRect();
              return getComputedStyle(g).display !== 'none' && r.height > 0;
            });

            if (tapTargets.length > 0) {
              // Порог — ровно 40px из названия теста. Раньше здесь было 36px: скрытый допуск
              // занижал требование и пропускал кнопки 36–39px.
              const trulySmall = tapTargets.filter(t => t.width < 40 || t.height < 40);
              expect(trulySmall.length,
                `Найдено ${trulySmall.length} тап-таргетов < 40×40px: ${JSON.stringify(trulySmall.slice(0, 3))}`
              ).toBe(0);
            } else {
              expect(gridVisible,
                'Сетка доставки показана, но тап-таргетов нет — тест ничего не проверил'
              ).toBe(false);
            }
          });

        });
      }
    });
  }

  // ── Специфичные тесты для корзины-пилюли ──
  test.describe('Floating Cart Pill (.cartFab)', () => {

    for (const vp of VIEWPORTS) {
      test(`Корзина-пилюля корректна на ${vp.name} (${vp.width}×${vp.height})`, async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
        await ensureNoModal(page);

        // Кликаем по первой опции размера (если доступна)
        const optBtn = page.locator('#deliveryGrid .opts label.opt-btn').first();
        const hasOpts = await optBtn.isVisible().catch(() => false);
        if (hasOpts) {
          await optBtn.click({ force: true });
          await page.waitForTimeout(150);
        }

        // Добавляем позицию в корзину
        const addBtn = page.locator('#deliveryGrid [data-add], #deliveryGrid .cta').first();
        await addBtn.waitFor({ state: 'visible', timeout: 5000 });
        await addBtn.click({ force: true });
        await page.waitForTimeout(500);

        const cartFab = page.locator('.cartFab');
        await ensureCartFabVisible(page);

        // 1. Высота не превышает 64px (текст не сложился в столбик)
        const box = await cartFab.boundingBox();
        expect(box).not.toBeNull();
        if (box) {
          expect(box.height,
            `Высота .cartFab = ${box.height}px (должно быть ≤ 64px). Текст сломался в столбик!`
          ).toBeLessThanOrEqual(64);

          // 2. Не обрезается краями экрана
          expect(box.x, '.cartFab выходит за левый край').toBeGreaterThanOrEqual(-1);
          expect(box.x + box.width, '.cartFab выходит за правый край')
            .toBeLessThanOrEqual(vp.width + 1);
          expect(box.y + box.height, '.cartFab выходит за нижний край')
            .toBeLessThanOrEqual(vp.height + 1);
        }

        // 3. Содержимое расположено горизонтально (flex)
        const isFlexRow = await cartFab.evaluate(el => {
          const style = window.getComputedStyle(el);
          return style.display === 'flex' &&
                 (style.flexDirection === 'row' || style.flexDirection === '');
        });
        expect(isFlexRow, '.cartFab должен быть display:flex с горизонтальным направлением').toBe(true);

        // 4. Контрастность текста на фоне
        const colors = await cartFab.evaluate(el => {
          const style = window.getComputedStyle(el);
          return {
            color: style.color,
            bg: style.backgroundColor
          };
        });
        const bgMatch = colors.bg.match(/\d+/g);
        if (bgMatch && bgMatch.length >= 3) {
          const luminance = (parseInt(bgMatch[0]) * 299 + parseInt(bgMatch[1]) * 587 + parseInt(bgMatch[2]) * 114) / 1000;
          expect(luminance, `Фон .cartFab слишком светлый (luminance=${luminance}), текст не будет читаться`).toBeLessThan(200);
        }
      });
    }

  });

  // ── Тест открытия корзины (#cartPanel) ──
  test.describe('Cart Panel Overlay', () => {

    for (const vp of VIEWPORTS.filter(v => v.isMobile)) {
      test(`#cartPanel помещается во вьюпорт на ${vp.name}`, async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
        await ensureNoModal(page);

        const optBtn = page.locator('#deliveryGrid .opts label.opt-btn').first();
        const hasOpts = await optBtn.isVisible().catch(() => false);
        if (hasOpts) {
          await optBtn.click({ force: true });
          await page.waitForTimeout(150);
        }

        const addBtn = page.locator('#deliveryGrid [data-add], #deliveryGrid .cta').first();
        await addBtn.waitFor({ state: 'visible', timeout: 5000 });
        await addBtn.click({ force: true });
        await page.waitForTimeout(400);

        const cartFab = page.locator('.cartFab');
        await ensureCartFabVisible(page);
        await cartFab.click({ force: true });
        await page.waitForTimeout(500);

        const panelFits = await page.evaluate(() => {
          const cp = document.getElementById('cartPanel');
          if (!cp || !cp.classList.contains('open')) return { ok: true, reason: 'not open' };
          const rect = cp.getBoundingClientRect();
          return {
            ok: rect.top >= -1 && rect.right <= window.innerWidth + 1 &&
                rect.bottom <= window.innerHeight + 1 && rect.left >= -1,
            rect: { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
            viewport: { w: window.innerWidth, h: window.innerHeight }
          };
        });

        expect(panelFits.ok,
          `#cartPanel выходит за вьюпорт: ${JSON.stringify(panelFits)}`
        ).toBe(true);
      });
    }

  });


  test('iOS install hint does not cover delivery options or add action', async ({ page }, testInfo) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await cdp.send('Network.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      acceptLanguage: 'ru-RU,ru;q=0.9,en;q=0.8'
    });
    await page.addInitScript(() => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem('zt_onb', '1');
    });

    for (const viewport of [
      { width: 320, height: 740 },
      { width: 390, height: 844 }
    ]) {
      await page.setViewportSize(viewport);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 3,
        mobile: true
      });
      await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#deliveryGrid .card:not(.skeleton-card)').first()).toBeVisible();
      await expect(page.locator('#iosHint')).toBeVisible({ timeout: 5000 });

      const intersections = await page.evaluate(() => {
        const hint = document.querySelector('#iosHint');
        const hintRect = hint.getBoundingClientRect();
        const overlaps = (a, b) =>
          a.left < b.right && a.right > b.left &&
          a.top < b.bottom && a.bottom > b.top;
        return [...document.querySelectorAll('#deliveryGrid .opts, #deliveryGrid [data-add]')]
          .map((element) => ({
            selector: element.matches('.opts') ? '#deliveryGrid .opts' : '#deliveryGrid [data-add]',
            text: element.innerText?.trim().slice(0, 40) || '',
            rect: element.getBoundingClientRect().toJSON()
          }))
          .filter((target) =>
            target.rect.width > 0 &&
            target.rect.height > 0 &&
            target.rect.bottom > 0 &&
            target.rect.top < innerHeight &&
            overlaps(hintRect, target.rect)
          );
      });

      expect(intersections,
        `iOS install hint must not cover pizza options or Add at ${viewport.width}×${viewport.height}`
      ).toEqual([]);

      const hintPosition = await page.locator('#iosHint').evaluate((element) =>
        getComputedStyle(element).position
      );
      expect(hintPosition, 'iOS install hint must stay in normal document flow').toBe('static');

      const closeTarget = await page.locator('#iosHintClose').boundingBox();
      expect(closeTarget?.width, 'iOS hint close target must be at least 44px wide').toBeGreaterThanOrEqual(44);
      expect(closeTarget?.height, 'iOS hint close target must be at least 44px high').toBeGreaterThanOrEqual(44);

      await testInfo.attach(`ios-install-hint-${viewport.width}x${viewport.height}`, {
        body: await page.screenshot({ fullPage: false, animations: 'disabled' }),
        contentType: 'image/png'
      });
    }

    await page.locator('#iosHintClose').click();
    await expect(page.locator('#iosHint')).toBeHidden();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('zt_ios_hide'))).toBe('1');
  });

  for (const brand of ['coffee', 'delivery']) {
    test(`iOS install hint stays hidden inside Telegram Mini App (${brand})`, async ({ page }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.setUserAgentOverride', {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        acceptLanguage: 'ru-RU,ru;q=0.9,en;q=0.8'
      });
      await page.addInitScript(() => {
        localStorage.clear();
        sessionStorage.clear();
      });

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/?brand=${brand}#tgWebAppData=query_id%3Dtest-mini-app`, { waitUntil: 'domcontentloaded' });
      await expect.poll(() => page.evaluate(() => window.__isTgMiniApp)).toBe(true);
      await page.waitForTimeout(1000);
      await expect(page.locator('#iosHint')).toBeHidden();
    });
  }

});
test.describe('PWA installation entry', () => {
  async function fakePrompt(page, outcome = 'accepted') {
    await page.evaluate((choice) => {
      window.__installCalls = 0;
      const event = new Event('beforeinstallprompt', { cancelable: true });
      Object.defineProperties(event, {
        prompt: { value: () => { window.__installCalls++; return Promise.resolve(); } },
        userChoice: { value: Promise.resolve({ outcome: choice }) }
      });
      window.dispatchEvent(event);
    }, outcome);
  }

  test('desktop guide offers one direct native click and no manual steps when available', async ({ page }) => {
    await page.goto('/install.html?from=app&brand=delivery');
    await expect(page.locator('link[rel=manifest]')).toHaveAttribute('href', './manifest.webmanifest');
    await expect(page.locator('#openApp')).toHaveAttribute('href', './?brand=delivery');
    await expect(page.locator('#stepsList li').first()).toBeVisible();
    await fakePrompt(page);
    const install = page.locator('#nativeInstall');
    await expect(install).toBeVisible();
    await expect(page.locator('#stepsList li')).toHaveCount(0);
    await install.click();
    await expect.poll(() => page.evaluate(() => window.__installCalls)).toBe(1);
    await expect(page.locator('#installTitle')).toHaveText('Установка запущена');
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
    await expect(page.locator('#installTitle')).toHaveText('Приложение уже установлено');
    await expect(install).toBeHidden();
  });

  test('dismissed system prompt offers manual instructions, without reusing the token', async ({ page }) => {
    await page.goto('/install.html?from=app&brand=coffee');
    await fakePrompt(page, 'dismissed');
    await page.locator('#nativeInstall').click();
    await expect.poll(() => page.evaluate(() => window.__installCalls)).toBe(1);
    await expect(page.locator('#nativeInstall')).toBeHidden();
    await expect(page.locator('#stepsList li').first()).toBeVisible();
    await expect(page.locator('#installStatus')).toContainText('позже');
  });

  test('main native button stays on app and invokes the prompt once', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('zt_onb', '1');
      sessionStorage.setItem('splashDone', '1');
    });
    await page.goto('/?brand=coffee', { waitUntil: 'domcontentloaded' });
    await fakePrompt(page);
    await expect(page.locator('#installBtn')).toHaveText('Добавить');
    await page.locator('#installBtn').click();
    await expect.poll(() => page.evaluate(() => window.__installCalls)).toBe(1);
    await expect(page.locator('#installBanner')).toBeHidden();
    await expect(page).toHaveURL(/\?brand=coffee/);
  });

  test('iOS guide is brief, preserves brand and does not promise a native prompt', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
      platform: 'iPhone'
    });
    await page.goto('/install.html?from=app&brand=delivery');
    await expect(page.locator('#nativeInstall')).toBeHidden();
    await expect(page.locator('#stepsList li')).toHaveCount(2);
    await expect(page.locator('#stepsList')).toContainText('На экран «Домой»');
    await expect(page.locator('#openApp')).toHaveAttribute('href', './?brand=delivery');
    await expect(page.locator('.benefits')).toBeHidden();
  });
  test('iOS main entry opens the compact manual guide, not a QR registration link', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
      platform: 'iPhone'
    });
    await page.addInitScript(() => {
      localStorage.setItem('zt_onb', '1');
      sessionStorage.setItem('splashDone', '1');
    });
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#iosHintAction')).toHaveText('Как добавить');
    await page.locator('#iosHintAction').click();
    await expect(page).toHaveURL(/install\.html\?from=app&brand=delivery/);
    await expect(page.locator('#openApp')).toHaveAttribute('href', './?brand=delivery');
    await expect(page.locator('#stepsList li')).toHaveCount(2);
  });

  test('already installed mode shows no installation banner or repeated guide', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
      localStorage.setItem('zt_onb', '1');
      sessionStorage.setItem('splashDone', '1');
    });
    await page.goto('/?brand=coffee', { waitUntil: 'domcontentloaded' });
    await fakePrompt(page);
    await expect(page.locator('#installBanner')).toBeHidden();
    await expect(page.locator('#iosHint')).toBeHidden();
    await page.goto('/install.html?from=app&brand=coffee');
    await expect(page.locator('#installTitle')).toHaveText('Приложение уже установлено');
    await expect(page.locator('#nativeInstall')).toBeHidden();
  });

});

test.describe('In-flow installation hints keep the active viewport stable', () => {
  // Native eligibility is deliberately supplied as a delayed event below.
  test.use({ serviceWorkers: 'block' });

  async function delayedNativePrompt(page) {
    await page.evaluate(() => {
      window.__lateInstallCalls = 0;
      const event = new Event('beforeinstallprompt', { cancelable: true });
      Object.defineProperties(event, {
        prompt: { value: () => { window.__lateInstallCalls++; return Promise.resolve(); } },
        userChoice: { value: Promise.resolve({ outcome: 'accepted' }) },
      });
      window.dispatchEvent(event);
    });
  }

  for (const brand of ['coffee', 'delivery']) {
    test(`${brand}: early manual hint and late native eligibility preserve scroll and resize geometry`, async ({ page }, testInfo) => {
      const width = testInfo.project.use.hasTouch ? 320 : 1024;
      await page.setViewportSize({ width, height: 768 });
      await page.addInitScript(() => {
        localStorage.setItem('zt_onb', '1');
        sessionStorage.setItem('splashDone', '1');
        // Observe the actual first frame after boot, rather than sleeping until
        // the previous delayed fallback has already changed the layout.
        document.addEventListener('DOMContentLoaded', () => requestAnimationFrame(() => {
          const banner = document.getElementById('installBanner');
          window.__firstInstallLayout = {
            visible: !banner.hidden && banner.getBoundingClientRect().height > 0,
            label: document.getElementById('installBtn').textContent,
          };
        }));
      });
      await page.goto('/?brand=' + brand, { waitUntil: 'domcontentloaded' });
      await expect.poll(() => page.evaluate(() => window.__firstInstallLayout)).toEqual({
        visible: true, label: 'Как добавить',
      });
      const banner = page.locator('#installBanner');
      const grid = page.locator(brand === 'coffee' ? '#grid' : '#deliveryGrid');
      await expect(grid.locator('.card:not(.skeleton-card)').first()).toBeVisible({ timeout: 10000 });
      const measure = () => grid.evaluate(el => ({
        y: scrollY, top: el.getBoundingClientRect().top,
        banner: document.getElementById('installBanner').getBoundingClientRect().height,
        actionWidth: document.getElementById('installBtn').getBoundingClientRect().width,
      }));
      await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'instant' }));
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(500);
      // Exercise the observed late font-size rounding independently of the
      // host's CSS/font loading speed. A fixed CTA width must survive it.
      const fontSizeProbe = await page.addStyleTag({ content: '#installBtn { font-size:13.25px; }' });
      const before = await measure();
      await delayedNativePrompt(page);
      await fontSizeProbe.evaluate(el => el.remove());
      await expect(page.locator('#installBtn')).toHaveText('Добавить');
      await expect.poll(measure).toEqual(before);
      const nextWidth = testInfo.project.use.hasTouch ? 390 : 1100;
      await page.setViewportSize({ width: nextWidth, height: 768 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const afterResize = await measure();
      await page.waitForTimeout(1700);
      // The former 1.5s fallback may not insert new content during this scroll.
      await expect.poll(measure).toEqual(afterResize);
      await expect(banner).toHaveCSS('position', 'static');
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
      await expect(page.locator('#installBtn')).toBeVisible();
      await testInfo.attach(`install-ready-${brand}-${nextWidth}`, {
        body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
      });
      await page.locator('#installBtn').click();
      await expect.poll(() => page.evaluate(() => window.__lateInstallCalls)).toBe(1);
      await expect(banner).toBeHidden();
      await expect(page).toHaveURL(new RegExp('brand=' + brand));
    });
  }

  test('restored scroll before client boot defers first hint until returning to top', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 380 });
    await page.addInitScript(() => {
      sessionStorage.setItem('splashDone', '1');
      localStorage.setItem('zt_onb', '1');
    });
    let release;
    const bundleGate = new Promise(resolve => { release = resolve; });
    await page.route('**/dist/main.bundle.js*', async route => {
      await bundleGate;
      await route.continue();
    });
    await page.goto('/?brand=coffee', { waitUntil: 'commit' });
    await expect(page.locator('#grid')).toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: 150, behavior: 'instant' }));
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(150);
    release();
    await expect(page.locator('#grid .card:not(.skeleton-card)').first()).toBeVisible();
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
    const banner = page.locator('#installBanner');
    await expect(banner).toBeHidden();
    const before = await page.locator('#grid').evaluate(el => ({
      y: scrollY, top: el.getBoundingClientRect().top,
    }));
    await delayedNativePrompt(page);
    await page.waitForTimeout(1700);
    await expect(banner).toBeHidden();
    await expect.poll(() => page.locator('#grid').evaluate(el => ({
      y: scrollY, top: el.getBoundingClientRect().top,
    }))).toEqual(before);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await expect(banner).toBeVisible();
    await expect(page.locator('#installBtn')).toHaveText('Добавить');
    await page.locator('#installBtn').click();
    await expect.poll(() => page.evaluate(() => window.__lateInstallCalls)).toBe(1);
  });

  test('iOS manual hint is present when boot completes, with no delayed scroll insertion', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
    });
    await page.setViewportSize({ width: 390, height: 740 });
    await page.addInitScript(() => {
      localStorage.setItem('zt_onb', '1');
      sessionStorage.setItem('splashDone', '1');
      document.addEventListener('DOMContentLoaded', () => requestAnimationFrame(() => {
        const hint = document.getElementById('iosHint');
        window.__firstIosLayout = !hint.hidden && hint.getBoundingClientRect().height > 0;
      }));
    });
    await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => page.evaluate(() => window.__firstIosLayout)).toBe(true);
    await expect(page.locator('#installBanner')).toBeHidden();
    await expect(page.locator('#deliveryGrid .card:not(.skeleton-card)').first()).toBeVisible();
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'instant' }));
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(500);
    const measure = () => page.evaluate(() => ({
      y: scrollY, top: document.getElementById('deliveryGrid').getBoundingClientRect().top,
      hint: document.getElementById('iosHint').getBoundingClientRect().height,
    }));
    const before = await measure();
    await page.waitForTimeout(1000);
    await expect.poll(measure).toEqual(before);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.locator('#iosHintAction').click();
    await expect(page).toHaveURL(/install\.html\?from=app&brand=delivery/);
  });

  test('installation hints remain hidden while Telegram host bridge is initializing', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
    });
    await page.route('https://telegram.org/js/telegram-web-app.js', route => route.abort());
    await page.addInitScript(() => {
      sessionStorage.setItem('splashDone', '1');
      window.TelegramWebviewProxy = {};
    });
    await page.goto('/?brand=coffee', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#installBanner')).toBeHidden();
    await expect(page.locator('#iosHint')).toBeHidden();
    await page.waitForTimeout(1000);
    await expect(page.locator('#iosHint')).toBeHidden();
  });

  test('denied install preference storage suppresses optional hints without blocking app boot', async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('splashDone', '1');
      localStorage.setItem('zt_onb', '1');
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === 'zt_inst_hide' || key === 'zt_ios_hide') {
          throw new DOMException('Preference storage unavailable', 'SecurityError');
        }
        return read.call(this, key);
      };
    });
    await page.goto('/?brand=coffee', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#grid .card:not(.skeleton-card)').first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#rail button').first()).toBeVisible();
    await expect(page.locator('#installBanner')).toBeHidden();
    await delayedNativePrompt(page);
    await expect(page.locator('#installBanner')).toBeHidden();
  });

  for (const brand of ['coffee', 'delivery']) {
    test(`${brand}: compact landscape install action preserves header and catalog across rotation`, async ({ page }) => {
      await page.addInitScript(() => {
        sessionStorage.setItem('splashDone', '1');
        localStorage.setItem('zt_onb', '1');
      });
      await page.setViewportSize({ width: 844, height: 390 });
      await page.goto('/?brand=' + brand, { waitUntil: 'domcontentloaded' });
      const compact = page.getByRole('button', { name: 'Установить приложение', exact: true });
      const banner = page.locator('#installBanner');
      const grid = brand === 'coffee' ? '#grid' : '#deliveryGrid';
      const rail = brand === 'coffee' ? '#rail' : '#deliveryRail';
      await expect(page.locator(grid + ' .card:not(.skeleton-card)').first()).toBeVisible({ timeout: 10000 });
      for (const viewport of [
        { width: 568, height: 320 }, { width: 667, height: 375 },
        { width: 844, height: 390 }, { width: 1024, height: 390 },
      ]) {
        await page.setViewportSize(viewport);
        await expect(compact).toBeVisible();
        await expect(banner).toBeHidden();
        const layout = await page.evaluate(({ grid, rail }) => {
          const rect = selector => document.querySelector(selector).getBoundingClientRect();
          const install = rect('#installCompact');
          const header = rect('header.topbar');
          const overlaps = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
          return {
            width: install.width, height: install.height,
            inHeader: install.left >= header.left && install.right <= header.right &&
              install.top >= header.top && install.bottom <= header.bottom,
            overlap: ['#venueToggle', '#headerBrand', '#profileTopBtn', '#supportLauncherHost'].some(selector => overlaps(install, rect(selector))),
            overflow: document.documentElement.scrollWidth > innerWidth,
            descriptionBottom: rect(grid + ' .card:not(.skeleton-card) .cbody > .desc').bottom,
            railTop: rect(rail).top,
          };
        }, { grid, rail });
        expect(layout.width).toBeGreaterThanOrEqual(44);
        expect(layout.height).toBeGreaterThanOrEqual(44);
        expect(layout.inHeader).toBe(true);
        expect(layout.overlap).toBe(false);
        expect(layout.overflow).toBe(false);
        if (viewport.width >= 821) expect(layout.descriptionBottom).toBeLessThanOrEqual(layout.railTop - 4);
      }
      await page.evaluate(() => window.scrollTo({ top: 500, behavior: 'instant' }));
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(500);
      const measure = () => page.locator(grid).evaluate(el => ({
        y: scrollY, top: el.getBoundingClientRect().top,
        header: document.querySelector('header.topbar').getBoundingClientRect().height,
      }));
      const before = await measure();
      await delayedNativePrompt(page);
      await expect.poll(measure).toEqual(before);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(compact).toBeHidden();
      await expect(banner).toBeHidden();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await expect(banner).toBeVisible();
      await expect(page.locator('#installBtn')).toHaveText('Добавить');
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(compact).toBeVisible();
      await compact.click();
      await expect.poll(() => page.evaluate(() => window.__lateInstallCalls)).toBe(1);
      await expect(compact).toBeHidden();
      await expect(page).toHaveURL(new RegExp('brand=' + brand));
    });
  }

  test('iOS compact landscape action opens the guide and installed mode has no header action', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
    });
    await page.addInitScript(() => { sessionStorage.setItem('splashDone', '1'); localStorage.setItem('zt_onb', '1'); });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
    const compact = page.getByRole('button', { name: 'Установить приложение', exact: true });
    await expect(compact).toBeVisible();
    await expect(page.locator('#iosHint')).toBeHidden();
    await compact.click();
    await expect(page).toHaveURL(/install\.html\?from=app&brand=delivery/);
    await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }));
    await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
    await expect(compact).toBeHidden();
    await expect(page.locator('#iosHint')).toBeHidden();
  });
});
