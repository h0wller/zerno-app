import { test, expect } from '@playwright/test';

const views = [
  { width: 320, height: 640 }, { width: 390, height: 844 },
  { width: 844, height: 390 }, { width: 1440, height: 900 },
];
const inSeason = new Date('2026-12-24T12:00:00+02:00');

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

async function ready(page, brand) {
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  });
  await page.clock.setFixedTime(inSeason);
  await page.goto(`/?brand=${brand}`);
  await expect(page.locator('html')).toHaveAttribute('data-brand', brand);
  await expect(page.locator('html')).toHaveClass(/winter-2026/);
  await expect(page.locator('#venueToggle')).toBeVisible();
  await expect(page.locator(brand === 'coffee' ? '#grid .card:visible' : '#deliveryGrid .card:visible').first()).toBeVisible();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('link[rel="stylesheet"]')).filter(l => l.href.includes('/app/ui/')).every(l => l.media !== 'print' && l.sheet));
  await page.evaluate(() => document.fonts.ready);
}

const snapshot = page => page.evaluate(() => {
  const rect = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
  const selectors = ['header.topbar', '#headerBrand', '#venueToggle', '#profileTopBtn', '.menu-head', '#rail', '#deliveryRail', '#searchInput', '#dSearch', '#chatFab', 'article.card'];
  return {
    width: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
    elements: selectors.map(s => [s, [...document.querySelectorAll(s)].filter(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0).slice(0, 3).map(el => [rect(el), el.matches('article.card') ? el.innerText : ''])]),
  };
});

for (const viewport of views) {
  for (const brand of ['coffee', 'delivery']) {
    test(`winter decoration preserves ${brand} guest layout ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      await ready(page, brand);
      await page.evaluate(() => document.documentElement.classList.remove('winter-2026'));
      const before = await snapshot(page);
      await page.screenshot({path: testInfo.outputPath('before.png'), animations: 'disabled'});
      await page.evaluate(() => document.documentElement.classList.add('winter-2026'));
      const art = await page.evaluate(async () => {
        const root = document.documentElement;
        await Promise.all(['garland', 'left', 'right', 'menu', 'snow'].map(name => new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = resolve;
          image.onerror = reject;
          image.src = getComputedStyle(root).getPropertyValue(`--winter-${name}`).trim().replace(/^url\(["']?|["']?\)$/g, '');
        })));
        const head = getComputedStyle(document.querySelector('header.topbar'), '::before');
        const layout = document.querySelector('.wrap');
        return {content: head.content, pointer: head.pointerEvents, background: head.backgroundImage, wrap: getComputedStyle(layout).backgroundImage};
      });
      expect(art.pointer).toBe('none');
      expect(art.background).toContain(`${brand}-garland.svg`);
      expect(art.wrap).toContain(`${brand}-snow.svg`);
      const after = await snapshot(page);
      expect(after).toEqual(before);
      expect(after.width).toBeLessThanOrEqual(after.viewport + 1);
      await page.screenshot({path: testInfo.outputPath('after.png'), animations: 'disabled'});
      await page.locator('#venueToggle').click({trial: true});
      await page.locator('#profileTopBtn').click({trial: true});
      await page.locator(brand === 'coffee' ? '#searchInput' : '#dSearch').focus();
      await expect(page.locator(brand === 'coffee' ? '#searchInput' : '#dSearch')).toBeFocused();
      await page.evaluate(() => document.documentElement.setAttribute('data-staff-role', 'cashier'));
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('header.topbar'), '::before').content)).toBe('none');
    });
  }
}

test('winter expires automatically and does not add chooser text', async ({ page }, testInfo) => {
  await page.setViewportSize({width:390,height:844});
  await page.clock.setFixedTime(new Date('2027-01-15T00:00:00+02:00'));
  await page.goto('/');
  await expect(page.locator('html')).not.toHaveClass(/winter-2026/);
  const splash = page.locator('#brandSplashStatic, #brandSplash').first();
  await expect(splash).toBeVisible();
  const before = await splash.innerText();
  await page.screenshot({path:testInfo.outputPath('chooser-before.png'),animations:'disabled'});
  await page.clock.setFixedTime(inSeason);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/winter-2026/);
  await expect(splash).toBeVisible();
  expect(await splash.innerText()).toBe(before);
  await expect.poll(() => splash.evaluate(el=>getComputedStyle(el,'::before').backgroundImage)).toContain('splash.svg');
  await page.screenshot({path:testInfo.outputPath('chooser-after.png'),animations:'disabled'});
});

for (const brand of ['coffee', 'delivery']) {
  test(`winter decorations yield to actual venue dropdown, bonuses and forced colors (${brand})`, async ({page}) => {
    await page.setViewportSize({width:390,height:844});
    await ready(page, brand);
    const sides = () => page.evaluate(() => {
      const mark = document.querySelector('#headerBrand');
      return ['::before','::after'].map(pseudo => getComputedStyle(mark,pseudo).content);
    });
    expect(await sides()).toEqual(['""','""']);
    await page.locator('#venueToggle').click();
    await expect(page.locator('#venueToggle')).toHaveAttribute('aria-expanded','true');
    expect(await sides()).toEqual(['none','none']);
    await page.locator('#venueToggle').click();
    await expect(page.locator('#venueToggle')).toHaveAttribute('aria-expanded','false');
    expect(await sides()).toEqual(['""','""']);
    await page.evaluate(() => {document.querySelector('#mbonusBtn').hidden = false;});
    expect(await sides()).toEqual(['none','none']);
    await page.evaluate(() => {document.querySelector('#mbonusBtn').hidden = true;});
    await page.emulateMedia({forcedColors:'active'});
    expect(await sides()).toEqual(['none','none']);
    const states = await page.evaluate(() => ({
      header: getComputedStyle(document.querySelector('header.topbar'),'::before').content,
      menu: getComputedStyle([...document.querySelectorAll('.menu-head')].find(e=>e.getBoundingClientRect().width>0),'::after').content,
      wrap: getComputedStyle(document.querySelector('.wrap')).backgroundImage,
    }));
    expect(states).toEqual({header:'none',menu:'none',wrap:'none'});
  });
}

test('winter does not activate before its date window',async ({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-23T23:59:59+02:00'));
  await page.goto('/?brand=coffee');
  await expect(page.locator('html')).not.toHaveClass(/winter-2026/);
});
