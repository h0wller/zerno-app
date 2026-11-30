import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const positiveReview = {
  id: '00000000-0000-4000-8000-000000000001',
  order_id: 'review-order-701', order_no: 701, customer_id: 'review-customer',
  brand: 'delivery', rating: 1, comment: 'Доставка сильно задержалась. '.repeat(15),
  rating_at: '2026-11-29T11:30:00.000Z', state: 'completed',
  is_valid: 1, is_counted: 1, hasComment: true, order_method: 'delivery',
  order_created: '2026-11-29T10:30:00.000Z', order_status: 'done', order_total: 1800,
};
const secondReview = {
  ...positiveReview, id: '00000000-0000-4000-8000-000000000002',
  order_id: 'review-order-702', order_no: 702, rating: 2, comment: '',
  rating_at: '2026-11-28T09:30:00.000Z', hasComment: false,
};

async function openOwnerDashboard(page, viewport, brand = 'delivery') {
  await page.setViewportSize(viewport);
  const staff = await page.request.post('/__test/staff-session', {
    data: { role: 'admin', name: 'Owner Reviews E2E' },
  });
  if (!staff.ok()) throw new Error('Unable to seed owner session: ' + staff.status());
  const staffSession = await staff.json();
  await page.addInitScript(({ token, role }) => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_role', role);
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  }, { token: staffSession.token, role: staffSession.customer.role });
  let call = 0;

  await page.route('**/api/admin/reviews**', async route => {
    const url = new URL(route.request().url());
    call += 1;
    if (route.request().url().includes('/api/admin/reviews/') && !url.search) {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          review: positiveReview,
          order: {
            id: 'review-order-701', no: 701, created: positiveReview.order_created,
            status: 'done', method: 'delivery', place: 'Янтарный', address: 'Советская, 1',
            slot: '29.11 | 11:00–11:30', total: 1800,
            items: [{ name: 'Пицца', qty: 1 }], comment: '',
          },
        }),
      });
      return;
    }
    if (url.searchParams.get('rating') === 'negative') {
      const next = url.searchParams.has('beforeAt');
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          reviews: next ? [secondReview] : [positiveReview],
          summary: { total: 2, average: 1.5, counted: 2, distribution: { 1: 1, 2: 1, 3: 0, 4: 0, 5: 0 } },
          hasMore: !next,
          nextCursor: next ? null : { beforeAt: positiveReview.rating_at, beforeId: positiveReview.id },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ reviews: [], summary: { total: 0, average: null, counted: 0, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } }, hasMore: false, nextCursor: null }),
    });
  });
  await page.goto('/?brand=' + brand);
  await page.waitForFunction(() =>
    window.me?.role === 'admin' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.setMode === 'function'
  );
  await page.evaluate(() => window.setMode('admin'));
  await expect(page.locator('#dashToggle')).toBeVisible();
  await page.locator('#dashToggle').click();
  await expect(page.locator('#dashModal')).toHaveClass(/show/);
  await expect(page.locator('#dashReviewsTab')).toBeVisible();
  await page.locator('#dashReviewsTab').click();
  await expect(page.locator('#dashReviews')).toBeVisible();
  return { getCallCount: () => call };
}

test('owner reviews support negative filter, long comment, empty state and order detail', async ({ page }, testInfo) => {
  await openOwnerDashboard(page, { width: 390, height: 844 });
  await expect(page.locator('#dashReviewsStatus')).toContainText('По выбранным фильтрам отзывов нет');
  await page.locator('#dashReviewRating').selectOption('negative');
  await page.locator('#dashReviewApply').click();
  await expect(page.locator('.dashReviewRow')).toHaveCount(1);
  await expect(page.locator('.dashReviewStars')).toContainText('★');
  await expect(page.locator('.dashReviewComment')).toBeVisible();
  await page.getByRole('button', { name: 'Заказ #701' }).click();
  await expect(page.getByRole('dialog', { name: 'Отзыв и заказ' })).toBeVisible();
  await expect(page.locator('#dashReviewDetailContent')).toContainText('Пицца');
  const detailText = await page.locator('#dashReviewDetailContent').textContent();
  expect(detailText.replace(/\s/g, '')).toContain('1800');
  await page.locator('#dashReviewDetailClose').click();
  await testInfo.attach('owner-reviews-mobile-after', {
    body: await page.screenshot(), contentType: 'image/png',
  });
});

test('owner reviews paginate results and expose no-comment state on desktop', async ({ page }, testInfo) => {
  await openOwnerDashboard(page, { width: 1440, height: 900 });
  await page.locator('#dashReviewRating').selectOption('negative');
  await page.locator('#dashReviewApply').click();
  await expect(page.locator('.dashReviewRow')).toHaveCount(1);
  await page.locator('#dashReviewsMore').click();
  await expect(page.locator('.dashReviewRow')).toHaveCount(2);
  await expect(page.locator('.dashReviewNoComment')).toContainText('Без текстового комментария');
  await testInfo.attach('owner-reviews-desktop-after', {
    body: await page.screenshot(), contentType: 'image/png',
  });
});

test('owner feedback tab remains coherent when the current storefront brand is coffee', async ({ page }, testInfo) => {
  await openOwnerDashboard(page, { width: 1440, height: 900 }, 'coffee');
  await expect(page.locator('#dashReviews')).toBeVisible();
  await expect(page.locator('#dashReviewsStatus')).toContainText('По выбранным фильтрам отзывов нет');
  await testInfo.attach('owner-reviews-coffee-brand-after', { body: await page.screenshot(), contentType: 'image/png' });
});

test('owner reviews fit compact landscape without horizontal overflow', async ({ page }, testInfo) => {
  await openOwnerDashboard(page, { width: 844, height: 390 }, 'delivery');
  await page.locator('#dashReviewRating').selectOption('negative');
  await page.locator('#dashReviewApply').click();
  await expect(page.locator('.dashReviewRow')).toHaveCount(1);
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(geometry.document).toBeLessThanOrEqual(geometry.viewport);
  await testInfo.attach('owner-reviews-landscape-after', {
    body: await page.screenshot(), contentType: 'image/png',
  });
});
