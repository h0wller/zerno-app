import { test, expect } from '@playwright/test';

test.use({
  viewport: { width: 360, height: 800 },
  serviceWorkers: 'block',
});

test('расписание Пятницы на узком экране сохраняет периоды и время без наложения', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    sessionStorage.setItem('splashDone', '1');
  });

  const customer = {id:'venue-layout',name:'Тестовый гость',phone:'+7 900 000-00-00',role:'guest',verified:1,cups:0,stamps:0,free:0,history:[],qr:'venue-layout'};
  await page.route('**/api/me', route => route.fulfill({status:200,json:{customer}}));
  await page.route('**/api/orders/mine', route => route.fulfill({status:200,json:{orders:[]}}));
  await page.goto('/?brand=delivery', { waitUntil: 'domcontentloaded' });

  await page.waitForFunction(() => typeof window.openPanel === 'function' && typeof window.setUser === 'function' && document.documentElement.getAttribute('data-staff-ready') === '1');
  await page.evaluate(customer => { window.setUser('synthetic-venue-layout', customer); window.__profileMeReady(); window.renderProfile(); window.openPanel('profile'); }, customer);
  await expect(page.locator('#panel')).toHaveClass(/open/);
  await expect(page.locator('#profileBox')).toBeVisible();
  const venue = page.locator('#fridayInfo');
  await expect(venue).toBeVisible();
  const times = venue.locator('.friday-info-hours-row span');
  await expect(times).toHaveCount(2);
  await expect(times.first()).toHaveText('пн–вс 11:00–22:00');
  await expect(times.last()).toContainText('пн–чт 11:00–21:00');
  await expect(times.last()).toContainText('пт–вс 11:00–22:00');
  const geometry = await venue.evaluate(el => [...el.querySelectorAll('.friday-info-hours-row')].every(row => { const name=row.querySelector('b').getBoundingClientRect();const time=row.querySelector('span').getBoundingClientRect();return time.left>=name.right && row.scrollWidth <= row.clientWidth; }));
  expect(geometry).toBe(true);
  expect(await venue.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
