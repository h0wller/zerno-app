import { test, expect } from '@playwright/test';
import { useActiveDeliveryDrinks } from './fixtures/active-delivery-drinks.js';

const BRANDS = [
  { brand: 'coffee', rail: '#rail', active: '#rail button.on' },
  { brand: 'delivery', rail: '#deliveryRail', active: '#deliveryRail button.on' },
];

async function scrollPageAsUser(page, top) {
  await page.evaluate((nextTop) => {
    const deltaY = nextTop - window.scrollY;
    if (deltaY && (navigator.maxTouchPoints > 0 || 'ontouchstart' in window)) {
      const startY = Math.max(40, window.innerHeight - 40);
      const endY = Math.max(0, Math.min(window.innerHeight, startY - deltaY));
      const dispatchTouch = (type, y, hasActiveTouch) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'touches', {
          value: hasActiveTouch ? [{ clientY: y }] : [],
        });
        window.dispatchEvent(event);
      };
      dispatchTouch('touchstart', startY, true);
      dispatchTouch('touchmove', endY, true);
      dispatchTouch('touchend', endY, false);
    } else if (deltaY) {
      window.dispatchEvent(new WheelEvent('wheel', {
        deltaY,
        deltaMode: 0,
        bubbles: true,
        cancelable: true,
      }));
    }
    window.scrollTo({ top: nextTop, behavior: 'instant' });
  }, top);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(top);
}

for (const brand of BRANDS) {
  test(`${brand.brand}: tapping the selected category returns to the page top`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
    await expect(page.locator(brand.active)).toBeVisible({ timeout: 15000 });
    const rail = page.locator(brand.rail);
    const cartFab = page.locator('#cartFab');
    // Keep the delayed in-flow install guide out of the measured scroll sequence.
    await expect(page.locator('#installBanner')).toBeVisible({ timeout: 5000 });
    if (brand.brand === 'delivery') {
      const card = page.locator('#deliveryGrid .card:not(.skeleton-card)').first();
      await expect(card).toBeVisible({ timeout: 15000 });
      const option = card.locator('.opts label.opt-btn, .opts button').first();
      if (await option.count()) await option.click();
      await card.locator('[data-add]').click();
      await expect(cartFab).toBeVisible();
    }

    const catalog = page.locator(brand.brand === 'coffee' ? '#grid' : '#deliveryGrid');
    const before = await catalog.evaluate(el => ({
      y: scrollY, top: el.getBoundingClientRect().top,
      installHeight: document.getElementById('installBanner').getBoundingClientRect().height
    }));
    expect(before.installHeight).toBeGreaterThan(0);
    expect(before.y).toBeLessThan(700);
    await scrollPageAsUser(page, 700);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    if (brand.brand === 'delivery') await expect(cartFab).toHaveClass(/is-scroll-fading/);
    await expect.poll(() => catalog.evaluate((el, expectedTop) =>
      Math.abs(el.getBoundingClientRect().top - expectedTop), before.top - (700 - before.y)
    )).toBeLessThanOrEqual(1);
    await expect.poll(() => page.locator('#installBanner').evaluate(el =>
      el.getBoundingClientRect().height
    )).toBe(before.installHeight);

    await page.evaluate(() => {
      window.__scrollTopFadeStates = [];
      window.addEventListener('scroll', () => {
        window.__scrollTopFadeStates.push({
          rail: !!document.querySelector('#rail.is-scroll-fading, #deliveryRail.is-scroll-fading'),
          cart: !!document.querySelector('#cartFab.is-scroll-fading')
        });
      }, { passive: true });
    });
    await page.locator(brand.active).click();
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 5000 }).toBeLessThanOrEqual(80);
    const topScrollStates = await page.evaluate(() => window.__scrollTopFadeStates);
    expect(topScrollStates.length, 'scroll-to-top should produce observable scroll events').toBeGreaterThan(0);
    expect(topScrollStates.every(state => !state.rail && !state.cart),
      'neither floating control may fade during programmatic scroll-to-top').toBe(true);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await expect.poll(() => rail.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.9);
    if (brand.brand === 'delivery') {
      await expect(cartFab).not.toHaveClass(/is-scroll-fading/);
      await expect.poll(() => cartFab.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.9);
    }
    await testInfo.attach('category-scroll-' + brand.brand + '-category-to-top-390x844', {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await expect(page.locator('#scrollTopBtn')).toHaveCount(0);
  });

  test(`${brand.brand}: scroll direction controls rail visibility with an 8px threshold`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand.rail);
    const cartFab = page.locator('#cartFab');
    await expect(rail).toBeVisible({ timeout: 15000 });

    if (brand.brand === 'delivery') {
      const card = page.locator('#deliveryGrid .card:not(.skeleton-card)').first();
      await expect(card).toBeVisible({ timeout: 15000 });
      const option = card.locator('.opts label.opt-btn, .opts button').first();
      if (await option.count()) await option.click();
      await card.locator('[data-add]').click();
      await expect(cartFab).toBeVisible();
    }

    // The Chrome install guide is now in document flow. Let its delayed
    // first-render geometry settle before measuring pixel-level gestures.
    await expect(page.locator('#installBanner')).toBeVisible({ timeout: 5000 });

    // Repeated layout alignment must not register another scroll handler.
    await page.evaluate(() => {
      window.alignRailWithCard();
      window.alignRailWithCard();
      window.alignRailWithCard();
    });

    const scrollTo = async (top) => scrollPageAsUser(page, top);

    await testInfo.attach(`${brand.brand}-rail-visible-initial-390x844`, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // Sub-threshold finger jitter in either direction must leave the rail visible.
    await scrollTo(4);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await scrollTo(7);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await scrollTo(4);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await scrollTo(0);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);

    await scrollTo(700);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    await expect.poll(() => rail.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity)))
      .toBeLessThan(0.1);
    if (brand.brand === 'delivery') await expect(cartFab).toHaveClass(/is-scroll-fading/);

    // Stopping must preserve the hidden state; no timeout may reveal the rail.
    await page.waitForTimeout(650);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    const documentHeightWhileHidden = await page.evaluate(() => document.documentElement.scrollHeight);
    await testInfo.attach(`${brand.brand}-rail-hidden-down-390x844`, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    // A delayed in-flow install hint can scroll-anchor the page after the
    // first gesture. Measure the reversal from the actual viewport position.
    const hiddenAt = await page.evaluate(() => window.scrollY);
    expect(hiddenAt).toBeGreaterThan(8);
    const catalogCard = page.locator(brand.brand === 'coffee'
      ? '#grid .card:not(.skeleton-card)' : '#deliveryGrid .card:not(.skeleton-card)').first();
    const cardTopWhileHidden = await catalogCard.evaluate(el => el.getBoundingClientRect().top);
    // Seven pixels upward is below threshold and must not flicker the rail.
    await scrollTo(hiddenAt - 5);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    await scrollTo(hiddenAt - 7);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    // The eighth pixel in the same direction reveals it.
    await scrollTo(hiddenAt - 8);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight))
      .toBe(documentHeightWhileHidden);
    // Reversing the scroll by 8px moves the catalog by 8px, not by a layout jump.
    await expect.poll(() => catalogCard.evaluate((el, expectedTop) =>
      Math.abs(el.getBoundingClientRect().top - expectedTop), cardTopWhileHidden + 8
    )).toBeLessThanOrEqual(1);
    await expect.poll(() => rail.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity)))
      .toBeGreaterThan(0.9);
    if (brand.brand === 'delivery') await expect(cartFab).not.toHaveClass(/is-scroll-fading/);

    await testInfo.attach(`${brand.brand}-rail-visible-up-390x844`, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await page.waitForTimeout(650);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);

    // Fast reversal is handled once each direction crosses the same threshold.
    await scrollTo(hiddenAt - 4);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await scrollTo(hiddenAt);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    await scrollTo(hiddenAt - 4);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    await scrollTo(hiddenAt - 8);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);

    // Returning to the page top overrides the previous direction/state.
    await scrollTo(0);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await expect.poll(() => rail.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity)))
      .toBeGreaterThan(0.9);
    await testInfo.attach(`${brand.brand}-rail-visible-at-top-390x844`, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
  });
}



for (const brand of BRANDS) {
  test(`${brand.brand}: visibility follows actual scroll direction when momentum and input signals differ`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand.rail);
    await expect(rail).toBeVisible({ timeout: 15000 });

    await scrollPageAsUser(page, 700);
    await expect(rail).toHaveClass(/is-scroll-fading/);

    // An older momentum frame can arrive after the finger/wheel has reversed.
    // The rail must follow the actual viewport movement, not the stale input direction.
    await page.evaluate(() => {
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: -24, bubbles: true, cancelable: true }));
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: 24, bubbles: true, cancelable: true }));
      window.scrollTo({ top: 676, behavior: 'instant' });
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(676);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);

    await page.evaluate(() => {
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: -24, bubbles: true, cancelable: true }));
      window.scrollTo({ top: 700, behavior: 'instant' });
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
    await expect(rail).toHaveClass(/is-scroll-fading/);
  });
}

test('brand transitions retain the scroll state and reveal the newly active rail on upward scroll', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
  await page.goto('/?brand=coffee', { waitUntil: 'domcontentloaded' });
  const coffeeRail = page.locator('#rail');
  const deliveryRail = page.locator('#deliveryRail');
  await expect(coffeeRail).toBeVisible({ timeout: 15000 });

  await scrollPageAsUser(page, 700);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
  await expect(coffeeRail).toHaveClass(/is-scroll-fading/);

  await page.locator('#venueToggle').click();
  await page.locator('#brandSeg [data-brand="delivery"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-brand', 'delivery');
  await expect(deliveryRail).toHaveClass(/is-scroll-fading/);
  await testInfo.attach('delivery-rail-hidden-after-brand-transition-390x844', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });

  await page.locator('#venueToggle').click();
  await page.locator('#brandSeg [data-brand="coffee"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-brand', 'coffee');
  await expect(coffeeRail).toHaveClass(/is-scroll-fading/);

  // Brand DOM updates may trigger browser scroll anchoring. Start from the actual
  // post-transition position so this assertion always includes a real upward gesture.
  const postTransitionScrollY = await page.evaluate(() => window.scrollY);
  const upwardTarget = Math.max(0, postTransitionScrollY - 20);
  expect(postTransitionScrollY).toBeGreaterThan(20);
  await scrollPageAsUser(page, upwardTarget);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(upwardTarget);
  await expect(coffeeRail).not.toHaveClass(/is-scroll-fading/);
  await expect.poll(() => coffeeRail.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity)))
    .toBeGreaterThan(0.9);
  await testInfo.attach('coffee-rail-visible-after-brand-roundtrip-scroll-up-390x844', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
});

for (const brand of BRANDS) {
  test(`${brand.brand}: desktop sidebar remains visible in both scroll directions`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand.rail);
    await expect(rail).toBeVisible({ timeout: 15000 });

    const maxScroll = await page.evaluate(() =>
      Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    );
    const downPosition = Math.min(500, maxScroll - 16);
    expect(downPosition).toBeGreaterThan(8);
    await scrollPageAsUser(page, downPosition);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await scrollPageAsUser(page, downPosition - 12);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await expect.poll(() => page.evaluate(() =>
      document.documentElement.scrollWidth <= window.innerWidth
    )).toBe(true);
  });
}

for (const brand of BRANDS) {
  test(`${brand.brand}: reduced motion preserves direction behavior without rail animation`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand.rail);
    await expect(rail).toBeVisible({ timeout: 15000 });
    await expect.poll(() => rail.evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s');

    await scrollPageAsUser(page, 700);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700);
    await expect(rail).toHaveClass(/is-scroll-fading/);
    await scrollPageAsUser(page, 680);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(680);
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
  });
}



for (const brand of BRANDS) {
  test(`${brand.brand}: switching category from a scrolled page does not fade the rail`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand.rail);
    await expect(page.locator(brand.active)).toBeVisible({ timeout: 15000 });
    await page.evaluate(() => window.scrollToWithoutRailFade(700));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    await expect.poll(() => rail.evaluate(el => el.classList.contains('is-scroll-fading')), { timeout: 5000 }).toBe(false);

    await page.evaluate(() => {
      window.__categorySwitchFadeStates = [];
      window.addEventListener('scroll', () => {
        window.__categorySwitchFadeStates.push(!!document.querySelector('#rail.is-scroll-fading, #deliveryRail.is-scroll-fading'));
      }, { passive: true });
    });
    await rail.locator('button:not(.on)').first().click();
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 5000 }).not.toBe(700);
    await expect.poll(() => page.evaluate(() => window.__categorySwitchFadeStates.length)).toBeGreaterThan(0);
    const states = await page.evaluate(() => window.__categorySwitchFadeStates);
    expect(states.every(faded => !faded), 'rail must not fade while the app scrolls to the new category').toBe(true);
    await expect.poll(() => rail.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.9);
  });
}


for (const brand of BRANDS) {
  test(`${brand.brand}: landscape layout keeps the category rail visible`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand.rail);
    await expect(rail).toBeVisible({ timeout: 15000 });
    await expect(rail).not.toHaveClass(/is-scroll-fading/);
    await testInfo.attach(`${brand.brand}-rail-landscape-844x390`, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
  });
}


for (const brand of BRANDS) {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    test(`${brand.brand}: changing category aligns new content below the topbar (${reducedMotion})`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion });
      await page.addInitScript(() => {
        sessionStorage.setItem('splashDone', '1');
        const nativeScrollTo = window.scrollTo.bind(window);
        window.__categoryScrollBehaviors = [];
        window.scrollTo = function (...args) {
          const options = args[0];
          window.__categoryScrollBehaviors.push(
            options && typeof options === 'object' ? (options.behavior || 'auto') : 'instant'
          );
          return nativeScrollTo(...args);
        };
      });
      await page.goto('/?brand=' + brand.brand, { waitUntil: 'domcontentloaded' });
      await expect(page.locator(brand.active)).toBeVisible({ timeout: 15000 });
      await expect(page.locator(brand.brand === 'coffee' ? '#grid .card' : '#deliveryGrid .card').first())
        .toBeVisible({ timeout: 15000 });

      await scrollPageAsUser(page, 700);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
      await page.evaluate(() => { window.__categoryScrollBehaviors = []; });

      const nextCategory = page.locator(brand.rail + ' button:not(.on)').first();
      const nextCategoryId = await nextCategory.getAttribute(brand.brand === 'coffee' ? 'data-cat' : 'data-dcat');
      await nextCategory.click();
      await expect(page.locator(brand.active)).toHaveAttribute(
        brand.brand === 'coffee' ? 'data-cat' : 'data-dcat',
        nextCategoryId
      );
      const contentSelector = brand.brand === 'coffee'
        ? '#grid'
        : '#deliverySubFilterViewport:not([hidden]), #deliveryGrid';
      await expect.poll(() => page.evaluate((selector) => {
        const content = document.querySelector(selector);
        const topbar = document.querySelector('header.topbar');
        if (!content || !topbar) return null;
        return Math.abs(content.getBoundingClientRect().top - topbar.getBoundingClientRect().bottom - 12);
      }, contentSelector), { timeout: 10000 }).toBeLessThanOrEqual(3);

      await expect.poll(() => page.evaluate(() => window.__categoryScrollBehaviors.at(-1)), {
        timeout: 5000
      }).toBe(reducedMotion === 'reduce' ? 'auto' : 'smooth');
    });
  }
}


test('delivery subfilters remain visible while the primary category rail fades during scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
  await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });

  const pizza = page.locator('#deliveryRail [data-dcat="pizza"]');
  if (!(await pizza.evaluate(element => element.classList.contains('on')))) {
    await pizza.click();
  }
  const subfilters = page.locator('#deliverySubFilterViewport:not([hidden])');
  await expect(subfilters).toBeVisible({ timeout: 10000 });
  const firstSubfilter = subfilters.locator('button').first();
  await expect(firstSubfilter).toBeVisible();

  await scrollPageAsUser(page, 500);
  await expect(page.locator('#deliveryRail')).toHaveCSS('opacity', '0.06');
  await expect(subfilters).toHaveCSS('opacity', '1');
  await expect(firstSubfilter).toHaveCSS('opacity', '1');
});


for (const width of [390, 820, 1024]) {
  test(`delivery scroll spy exposes the visible category without changing filter selection at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await useActiveDeliveryDrinks(page);
    await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
    const rail = page.locator('#deliveryRail');
    await expect(rail.locator('button[data-dcat]')).toHaveCount(5, { timeout: 15000 });
    await expect(rail.locator('button[aria-pressed="true"]')).toHaveCount(1);
    const selectedBeforeScroll = await rail.locator('button[aria-pressed="true"]').getAttribute('data-dcat');
    expect(selectedBeforeScroll).toBeTruthy();

    const scrollTarget = await page.evaluate(() =>
      Math.min(900, Math.max(0, document.documentElement.scrollHeight - window.innerHeight))
    );
    await scrollPageAsUser(page, scrollTarget);
    await page.evaluate(() => window.__syncDeliveryScrollSpy?.());

    await expect.poll(() => rail.locator('button[aria-current="location"]').count()).toBe(1);
    const current = rail.locator('button[aria-current="location"]');
    await expect(current).toHaveClass(/on/);
    await expect(current).toHaveAttribute('data-dcat');
    await expect(rail.locator('button[aria-pressed="true"]')).toHaveAttribute('data-dcat', selectedBeforeScroll);
    await expect(rail.locator('button[aria-pressed="true"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(rail.locator('button[aria-current="location"]')).toHaveCount(1);
  });
}

for (const brand of ['coffee', 'delivery']) {
  test(`${brand} category selection exposes one pressed control and clears stale current state`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand === 'coffee' ? '#rail' : '#deliveryRail');
    const dataAttribute = brand === 'coffee' ? 'data-cat' : 'data-dcat';
    await expect(rail.locator('button[aria-pressed="true"]')).toHaveCount(1, { timeout: 15000 });
    const next = rail.locator('button:not(.on)').first();
    const nextId = await next.getAttribute(dataAttribute);
    const selectedTarget = rail.locator(`button[${dataAttribute}="${nextId}"]`);
    await next.click();
    await expect(rail.locator('button[aria-pressed="true"]')).toHaveCount(1);
    await expect(rail.locator('button[aria-current="location"]')).toHaveCount(1);
    await expect(rail.locator('button[aria-pressed="true"]')).toHaveAttribute(dataAttribute, nextId);
    await expect(selectedTarget).toHaveAttribute('aria-current', 'location');
  });
}


for (const brand of ['coffee', 'delivery']) {
  test(`${brand} category rail supports keyboard selection with an accessible current state`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
    await page.goto('/?brand=' + brand, { waitUntil: 'domcontentloaded' });
    const rail = page.locator(brand === 'coffee' ? '#rail' : '#deliveryRail');
    const attribute = brand === 'coffee' ? 'data-cat' : 'data-dcat';
    const target = rail.locator('button:not(.on)').first();
    const targetId = await target.getAttribute(attribute);
    const selectedTarget = rail.locator(`button[${attribute}="${targetId}"]`);
    await target.focus();
    await target.press('Enter');
    await expect(rail.locator('button[aria-pressed="true"]')).toHaveAttribute(attribute, targetId);
    await expect(rail.locator('button[aria-current="location"]')).toHaveAttribute(attribute, targetId);
    await expect(selectedTarget).toHaveAttribute('aria-current', 'location');
  });
}

test('delivery category rail remains operable by touch', async ({ page }, testInfo) => {
  test.skip(!testInfo.project.use.hasTouch, 'Touch input is exercised in the Mobile Chrome project');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
  await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
  const rail = page.locator('#deliveryRail');
  const target = rail.locator('button:not(.on)').first();
  const targetId = await target.getAttribute('data-dcat');
  await target.tap();
  await expect(rail.locator('button[aria-pressed="true"]')).toHaveAttribute('data-dcat', targetId);
  await expect(rail.locator('button[aria-current="location"]')).toHaveAttribute('data-dcat', targetId);
});

test('delivery: a newly visible cart follows further scroll while the rail is already faded', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem('splashDone', '1'));
  await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });
  const rail = page.locator('#deliveryRail');
  const cartFab = page.locator('#cartFab');
  const card = page.locator('#deliveryGrid .card:not(.skeleton-card)').first();
  const add = card.locator('[data-add]');
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#installBanner')).toBeVisible({ timeout: 5000 });
  await expect(cartFab).toBeHidden();
  const option = card.locator('.opts label.opt-btn, .opts button').first();
  if (await option.count()) await option.click();
  // Bring the actual add control fully into view before the click; otherwise
  // Playwright's own auto-scroll could reverse the rail's direction.
  const hiddenAt = await add.evaluate(el => Math.max(100, Math.round(
    scrollY + el.getBoundingClientRect().top + el.offsetHeight / 2 - innerHeight / 2
  )));
  await scrollPageAsUser(page, hiddenAt);
  await expect(rail).toHaveClass(/is-scroll-fading/);
  await expect(add).toBeInViewport({ ratio: 1 });
  const point = await add.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
  });
  expect(point.hit).toBe(true);
  if (testInfo.project.use.hasTouch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  await expect(cartFab).toBeVisible();
  await expect(rail).toHaveClass(/is-scroll-fading/);
  await expect(cartFab).not.toHaveClass(/is-scroll-fading/);
  await expect.poll(() => cartFab.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.9);
  const witness = await card.evaluate(el => ({
    top: el.getBoundingClientRect().top,
    y: scrollY,
    height: document.documentElement.scrollHeight,
    cart: localStorage.getItem('zt_cart')
  }));
  expect(JSON.parse(witness.cart)).toHaveLength(1);
  // Continued downward travel, not the add itself, must fade the newly visible cart.
  await scrollPageAsUser(page, witness.y + 24);
  await expect(rail).toHaveClass(/is-scroll-fading/);
  await expect(cartFab).toHaveClass(/is-scroll-fading/);
  await expect.poll(() => cartFab.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity))).toBeLessThan(0.1);
  await expect.poll(() => card.evaluate((el, expectedTop) =>
    Math.abs(el.getBoundingClientRect().top - expectedTop), witness.top - 24
  )).toBeLessThanOrEqual(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBe(witness.height);
  // The same 8px threshold reveals both floating controls.
  await scrollPageAsUser(page, witness.y + 17);
  await expect(rail).toHaveClass(/is-scroll-fading/);
  await expect(cartFab).toHaveClass(/is-scroll-fading/);
  await scrollPageAsUser(page, witness.y + 16);
  await expect(rail).not.toHaveClass(/is-scroll-fading/);
  await expect(cartFab).not.toHaveClass(/is-scroll-fading/);
  await expect.poll(() => cartFab.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.9);
  await scrollPageAsUser(page, 0);
  await expect(rail).not.toHaveClass(/is-scroll-fading/);
  await expect(cartFab).not.toHaveClass(/is-scroll-fading/);
  expect(await page.evaluate(() => localStorage.getItem('zt_cart'))).toBe(witness.cart);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBe(witness.height);
});
