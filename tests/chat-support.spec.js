import { test, expect } from '@playwright/test';

/* SW на первом входе делает clients.claim() → controllerchange → location.reload():
   контекст страницы погибает посреди prepare(). Чат-тестам SW не нужен —
   блокируем целиком, как в ui-baseline.spec.js. */
test.use({ serviceWorkers: 'block' });

async function prepare(page, url = '/') {
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1'); sessionStorage.setItem('splashDone', '1'); /* шаг 4-fix3: сплэш вне чат-тестов */
  });
  await page.goto(url);

  // Небольшая пауза, чтобы CSS и классы из <head> применились
  await page.waitForTimeout(200);

  // Если открыт оверлей выбора темы поддержки — сплэш не трогаем
  const supportOverlay = page.locator('#supportChooseOverlay');
  const isSupportOverlayVisible = await supportOverlay.isVisible().catch(() => false);

  if (!isSupportOverlayVisible) {
    const coffeeBtn = page
      .locator('#brandSplashStatic [data-go="coffee"], #brandSplash [data-go="coffee"]')
      .first();
      
    if (await coffeeBtn.isVisible().catch(() => false)) {
      // Страховка: принудительно убираем перехватчики и кликаем
      await page.evaluate(() => {
        const ov = document.getElementById('supportChooseOverlay');
        if (ov) ov.style.display = 'none';
      });
      await coffeeBtn.click({ force: true });
    }
  }

  // Дожидаемся, пока сплэш точно исчезнет (или что он и не был показан)
  await page
    .waitForFunction(
      () => {
        const bs = document.getElementById('brandSplashStatic');
        const bd = document.getElementById('brandSplash');
        const bsHidden = !bs || getComputedStyle(bs).display === 'none';
        const bdHidden = !bd || getComputedStyle(bd).display === 'none';
        return bsHidden && bdHidden;
      },
      null,
      { timeout: 5000 }
    )
    .catch(() => {});
}

test('поддержка из бота: оверлей появляется и НЕ исчезает', async ({ page }) => {
  await prepare(page, '/?src=tg&tab=chat&support=choose');
// F2.x: fix-views v10-support может ре-создавать overlay каждые 250ms,
// если showSupportOverlay() бросит до clearInterval. Даём интервалу стабилизироваться.
await page.waitForTimeout(500);
  const ov = page.locator('#supportChooseOverlay');
  await expect(ov).toBeVisible({ timeout: 6000 });
  await page.waitForTimeout(2000);
  await expect(ov).toBeVisible();
});

test('выбор доставки открывает доставочную Нику', async ({ page }) => {
  await prepare(page, '/?src=tg&tab=chat&support=choose');
  // F2.x: обход race в fix-views v10-support (см. docs/frontend-todo.md)
  await page.locator('#supportChooseOverlay [data-support-topic="delivery"]').click();
  await expect(page.locator('#supportChooseOverlay')).toHaveCount(0);
  await expect(page.locator('#chatPanel .chatHead')).toContainText('доставка');
  await expect(page.locator('.chatHint').first()).toBeVisible({ timeout: 5000 });
});

test('выбор кофейни открывает кофейную Нику', async ({ page }) => {
  await prepare(page, '/?src=tg&tab=chat&support=choose');
  await page.locator('#supportChooseOverlay [data-support-topic="coffee"]').click();
  await expect(page.locator('#chatPanel .chatHead')).toContainText('кофейня');
  await expect.poll(() => page.evaluate(() =>
  document.getElementById('chatPanel').classList.contains('open')),
  { timeout: 3000 }).toBe(true);   // панель РЕАЛЬНО открыта, а не opacity:0
});

test('обычное открытие чата — без оверлея', async ({ page }) => {
  await prepare(page);
  await page.locator('#chatFab').click();
  await expect(page.locator('#supportChooseOverlay')).toHaveCount(0);
  await expect(page.locator('.chatHint').first()).toBeVisible({ timeout: 5000 });
});

test('анонимный чат не предлагает вызвать сотрудника при просьбе и fallback', async ({ page }) => {
  await prepare(page);
  await page.locator('#chatFab').click();

  const call = page.locator('.chatHint', { hasText: 'Позвать сотрудника' });
  await expect(call).toHaveCount(0);

  await page.locator('#chatInput').fill('позови сотрудника');
  await page.locator('#chatInput').press('Enter');
  await expect(call).toHaveCount(0);
  await expect(page.locator('#chatMsgs')).toContainText('войдите в профиль');

  await page.locator('#chatInput').fill('абырвалг');
  await page.locator('#chatInput').press('Enter');
  await expect(call).toHaveCount(0);
  await expect(page.locator('#chatMsgs')).toContainText('войдите в профиль');
});

test('авторизованный гость может подтвердить вызов сотрудника', async ({ page }) => {
  await page.route('**/api/chat/botlog', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/chat/send', route => route.fulfill({ json: { ok: true } }));
  await prepare(page);
  await page.evaluate(() => {
    window.setUser('test-customer-token', {
      id: 'ua1b2c3d4e5f', name: 'Тестовый гость', role: 'guest', verified: 1
    });
  });
  await page.locator('#chatFab').click();
  await page.locator('#chatInput').fill('абырвалг');
  await page.locator('#chatInput').press('Enter');
  const call = page.locator('.chatHint', { hasText: 'Позвать сотрудника' });
  await expect(call).toBeVisible({ timeout: 5000 });
  await call.click();
  const armed = page.locator('.chatHint.armed', { hasText: 'Точно позвать' });
  await expect(armed).toBeVisible();
  await armed.click();
  await expect(page.locator('.chatHint', { hasText: 'Позвать сотрудника' })).toHaveCount(0);
});


test('mobile support uses an icon and delivery search keeps an inset from the menu card edge', async ({ page }) => {
  for (const brand of ['coffee', 'delivery']) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => { sessionStorage.setItem('splashDone', '1'); localStorage.clear(); });
    await page.goto('/?brand=' + brand, { waitUntil: 'domcontentloaded' });
    const button = page.locator('#chatFab');
    await expect(button).toBeVisible();
    await expect(button.locator('svg')).toHaveCount(1);
    await expect(button.locator('svg')).toHaveAttribute('viewBox', '0 0 24 24');
    await expect(button.locator('svg path').first()).toHaveAttribute('d', /^M12 3C6\.5 3 2 6\.9/);
    await expect(button.locator('svg path').first()).toHaveAttribute('fill', '#fff');
    await expect(button).toHaveAttribute('aria-label', /поддерж/i);
    if (brand === 'delivery') {
      const spacing = await page.locator('#deliveryView .menu-head').evaluate(el => {
        const style=getComputedStyle(el), search=el.querySelector('.search').getBoundingClientRect(), box=el.getBoundingClientRect();
        return { paddingLeft:parseFloat(style.paddingLeft), inset:search.left-box.left };
      });
      expect(spacing.paddingLeft).toBeGreaterThanOrEqual(12);
      expect(spacing.inset).toBeGreaterThanOrEqual(12);
    }
  }
});



test('chat panel keeps compact responsive geometry in portrait and landscape for both brands', async ({ page }, testInfo) => {
  const viewports = [
    { name: 'portrait', width: 390, height: 844, maxHeightRatio: 0.82, minSideInset: 8 },
    { name: 'landscape', width: 844, height: 390, maxHeightRatio: 0.9, minSideInset: 12 },
    { name: 'short-landscape', width: 667, height: 375, maxHeightRatio: 0.9, minSideInset: 8 }
  ];

  for (const brand of ['coffee', 'delivery']) {
    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await prepare(page, '/?brand=' + brand);
      await page.locator('#chatFab').click();
      const panel = page.locator('#chatPanel');
      await expect(panel).toHaveClass(/open/);
      await expect(page.locator('#chatInput')).toBeVisible();
      await expect(page.locator('#chatSend')).toBeVisible();
      const geometry = await panel.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const transcript = document.getElementById('chatMsgs');
        const composer = element.querySelector('.chat-i').getBoundingClientRect();
        const close = element.querySelector('#chatClose').getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, transcriptScrollWidth: transcript.scrollWidth, transcriptClientWidth: transcript.clientWidth, composerBottom: composer.bottom, closeRight: close.right, closeTop: close.top, closeSize: close.width };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(-1);
      expect(geometry.right).toBeLessThanOrEqual(viewport.width + 1);
      expect(geometry.top).toBeGreaterThanOrEqual(-1);
      expect(geometry.bottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.height).toBeLessThanOrEqual(viewport.height * viewport.maxHeightRatio);
      expect(geometry.height).toBeGreaterThanOrEqual(Math.min(240, viewport.height * 0.62));
      expect(geometry.width).toBeLessThanOrEqual(viewport.width - viewport.minSideInset * 2 + 1);
      expect(geometry.transcriptScrollWidth).toBeLessThanOrEqual(geometry.transcriptClientWidth + 1);
      expect(geometry.composerBottom).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.closeRight).toBeGreaterThan(geometry.left + geometry.width * 0.72);
      expect(geometry.closeTop).toBeLessThan(geometry.top + 80);
      expect(geometry.closeSize).toBeGreaterThanOrEqual(44);
      await testInfo.attach('chat-' + brand + '-' + viewport.name, { body: await page.screenshot(), contentType: 'image/png' });
      await page.locator('#chatClose').click();
    }
  }
});
test('support launcher announces the action available in its current state', async ({ page }) => {
  for (const brand of ['coffee', 'delivery']) {
    await prepare(page, '/?brand=' + brand);
    const launcher = page.locator('#chatFab');

    await expect(launcher).toHaveAttribute('aria-label', /поддерж/i);
    await launcher.click();
    await expect(page.locator('#chatPanel')).toHaveClass(/open/);
    await expect(launcher).toHaveAttribute('aria-label', 'Закрыть чат поддержки');

    await page.locator('#chatClose').click();
    await expect(page.locator('#chatPanel')).not.toHaveClass(/open/);
    await expect(launcher).toHaveAttribute('aria-label', 'Открыть чат поддержки');
  }
});


test('mobile chat keeps system safe areas outside the header and composer', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });

  for (const brand of ['coffee', 'delivery']) {
    await prepare(page, '/?brand=' + brand);
    await page.locator('#chatFab').click();

    const internalSafeAreaRules = await page.evaluate(async () => {
      const css = await (await fetch('/app/ui/theme/100-chat.css')).text();
      return css.split('}').filter(rule =>
        (rule.includes('.chat-h') || rule.includes('.chat-i')) &&
        rule.includes('env(safe-area-inset-')
      );
    });
    expect(internalSafeAreaRules, 'chat header/composer must not consume device safe areas internally').toEqual([]);

    const padding = await page.evaluate(() => ({
      headerTop: getComputedStyle(document.querySelector('#chatPanel .chat-h')).paddingTop,
      composerBottom: getComputedStyle(document.querySelector('#chatPanel .chat-i')).paddingBottom
    }));
    expect(padding.headerTop).toBe('12px');
    expect(padding.composerBottom).toBe('9px');

    await testInfo.attach('chat-inner-safe-area-' + brand, {
      body: await page.screenshot(),
      contentType: 'image/png'
    });
    await page.locator('#chatClose').click();
  }
});

test('legacy staff_chat deep link opens the requested conversation', async ({ page }) => {
  const key = 'guest-thread:d';
  let requestedKey = null;

  await page.route('**/api/chat/list**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [] })
  }));
  await page.route('**/api/chat/dialog**', route => {
    requestedKey = new URL(route.request().url()).searchParams.get('key');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ msgs: [{ id: 1, who: 'guest', text: 'Нужен заказ' }] })
    });
  });

  await prepare(page, '/?tab=staff_chat&key=' + encodeURIComponent(key));
  await expect(page.locator('#staffChatModal')).toHaveClass(/show/);
  await expect(page.locator('#scDialogWrap')).not.toBeHidden();
  await expect.poll(() => requestedKey).toBe(key);
  await expect(page.locator('#scDialog')).toContainText('Нужен заказ');
});

test('chat motion uses short spatial transitions and no permanent ambient pulse', async ({ page }) => {
  const viewports = [
    { width: 390, height: 844 },
    { width: 667, height: 375 }
  ];

  for (const brand of ['coffee', 'delivery']) {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await prepare(page, '/?brand=' + brand);

      const fab = page.locator('#chatFab');
      const panel = page.locator('#chatPanel');
      await expect(fab).toBeVisible();

      const idlePulse = await fab.evaluate((element) =>
        getComputedStyle(element, '::before').animationName
      );
      expect(idlePulse).toBe('none');

      await fab.click();
      await expect(panel).toHaveClass(/open/);
      await expect.poll(() => panel.evaluate((element) => {
        const value = getComputedStyle(element).transitionDuration.split(',')[0].trim();
        const duration = Number.parseFloat(value);
        return value.endsWith('ms') ? duration / 1000 : duration;
      })).toBeCloseTo(0.3, 3);

      await page.evaluate(() => window.addMsg('bot', 'Проверка сообщения для motion system'));
      const message = page.locator('#chatMsgs .msg').last();
      await expect(message).toBeVisible();
      const messageDuration = await message.evaluate((element) => {
        const value = getComputedStyle(element).animationDuration.split(',')[0].trim();
        const duration = Number.parseFloat(value);
        return value.endsWith('ms') ? duration : duration * 1000;
      });
      expect(messageDuration).toBe(180);

      const hint = page.locator('#chatHintsBar .chatHint').first();
      await expect(hint).toBeVisible();
      await hint.evaluate((element) => element.classList.add('pulse'));
      const hintAnimation = await hint.evaluate((element) => getComputedStyle(element).animationName);
      expect(hintAnimation).toBe('hintPulse');

      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(() => panel.evaluate((element) => getComputedStyle(element).transitionDuration))
        .toBe('0s');
      await expect.poll(() => fab.evaluate((element) =>
        getComputedStyle(element, '::before').animationName
      )).toBe('none');
      await expect.poll(() => message.evaluate((element) =>
        getComputedStyle(element).animationName
      )).toBe('none');
      await expect.poll(() => hint.evaluate((element) =>
        getComputedStyle(element).animationName
      )).toBe('none');

      const finalState = await panel.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          opacity: getComputedStyle(element).opacity,
          pointerEvents: getComputedStyle(element).pointerEvents,
          width: rect.width,
          height: rect.height,
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: window.innerWidth
        };
      });
      expect(finalState.opacity).toBe('1');
      expect(finalState.pointerEvents).toBe('auto');
      expect(finalState.width).toBeGreaterThan(0);
      expect(finalState.height).toBeGreaterThan(0);
      expect(finalState.documentWidth).toBeLessThanOrEqual(finalState.viewportWidth + 1);

      await page.locator('#chatClose').click();
      await expect(panel).not.toHaveClass(/open/);
    }
  }
});


for (const brand of ['coffee', 'delivery']) {
  test(`${brand}: delayed staff conversation cannot replace the selected recipient`, async ({ page }, testInfo) => {
    await page.setViewportSize(brand === 'delivery' ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const suffix = brand === 'delivery' ? ':d' : ':c';
    const a = 'u0000000001' + suffix, b = 'u0000000002' + suffix;
    const staff = { id: 'u0000000003', role: brand === 'delivery' ? 'dispatch' : 'cashier', name: 'Тестовый сотрудник', verified: 1 };
    const threads = [a, b].map((key, index) => ({ key, ctx: brand, name: 'Гость ' + (index + 1), human: 1, unread: 1 }));
    let requestedA = false, releaseA;
    const delayedA = new Promise(resolve => { releaseA = resolve; });
    const sent = [];
    await page.route('**/api/me', route => route.fulfill({ json: { customer: staff } }));
    await page.route('**/api/chat/list**', route => route.fulfill({ json: { threads } }));
    await page.route('**/api/chat/dialog**', async route => {
      const key = new URL(route.request().url()).searchParams.get('key');
      if (key === a) { requestedA = true; await delayedA; }
      await route.fulfill({ json: { msgs: [{ id: key === a ? 1 : 2, who: 'guest', text: key === a ? 'Первое обращение' : 'Второе обращение' }] } });
    });
    await page.route('**/api/chat/reply', route => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await prepare(page, '/?brand=' + brand);
    await page.waitForFunction(() => typeof window.openStaffChat === 'function' && typeof window.setUser === 'function');
    await page.evaluate(({ customer, context }) => {
      window.setUser('staff-dialog-test-token', customer);
      window.openStaffChat(context);
    }, { customer: staff, context: brand });
    const list = page.locator('#scList');
    await expect(list.locator('[data-sck="' + a + '"]')).toBeVisible();
    await list.locator('[data-sck="' + a + '"]').click();
    await expect.poll(() => requestedA).toBe(true);
    await expect(page.locator('#scSend')).toBeDisabled();
    await testInfo.attach(brand + '-staff-dialog-loading', { body: await page.screenshot(), contentType: 'image/png' });

    await list.locator('[data-sck="' + b + '"]').click();
    await expect(page.locator('#scDialog')).toContainText('Второе обращение');
    await expect(page.locator('#scSend')).toBeEnabled();
    await page.locator('#scInput').fill('Ответ второму гостю');
    const oldResponse = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/chat/dialog' && url.searchParams.get('key') === a;
    });
    releaseA();
    await oldResponse;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('#scDialog')).toContainText('Второе обращение');
    await expect(page.locator('#scDialog')).not.toContainText('Первое обращение');
    await expect(page.locator('#scInput')).toHaveValue('Ответ второму гостю');
    await testInfo.attach(brand + '-staff-dialog-after-late-response', { body: await page.screenshot(), contentType: 'image/png' });
    await page.locator('#scSend').click();
    await expect.poll(() => sent).toEqual([{ key: b, text: 'Ответ второму гостю', client_message_id: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
  });
}

for (const brand of ['coffee', 'delivery']) {
  test(`${brand}: rejected guest message keeps the draft and is not shown as sent`, async ({ page }, testInfo) => {
    let calls = 0;
    await page.route('**/api/chat/send', route => {
      calls++;
      return route.fulfill({ status: 429, json: { error: 'Слишком много запросов' } });
    });
    await prepare(page, '/?brand=' + brand);
    await page.locator('#chatFab').click();
    const input = page.locator('#chatInput');
    await input.fill('Неотправленный вопрос');
    await input.press('Enter');
    await expect.poll(() => calls).toBe(1);
    await expect(page.locator('#toasts')).toContainText('Не удалось подтвердить отправку');
    await expect(input).toHaveValue('Неотправленный вопрос');
    await expect(page.locator('#chatMsgs .msg.me', { hasText: 'Неотправленный вопрос' })).toHaveCount(0);
    await testInfo.attach(brand + '-chat-rejected-send', { body: await page.screenshot(), contentType: 'image/png' });
  });

  test(`${brand}: staff escalation is acknowledged only after server acceptance`, async ({ page }, testInfo) => {
    let calls = 0;
    let rejectCall = true;
    const customer = { id: 'ua1b2c3d4e5f', name: 'Тестовый гость', role: 'guest', verified: 1 };
    await page.route('**/api/me', route => route.fulfill({ json: { customer } }));
    await page.route('**/api/chat/thread**', route => route.fulfill({ json: { msgs: [] } }));
    await page.route('**/api/chat/botlog', route => route.fulfill({ json: { ok: true } }));
    await page.route('**/api/chat/send', route => {
      if (!route.request().postDataJSON().human) return route.fulfill({ json: { ok: true } });
      calls++;
      return rejectCall
        ? route.fulfill({ status: 429, json: { error: 'Слишком много запросов' } })
        : route.fulfill({ json: { ok: true } });
    });
    await prepare(page, '/?brand=' + brand);
    await page.evaluate(user => window.setUser('test-customer-token', user), customer);
    await page.locator('#chatFab').click();
    await page.locator('#chatInput').fill('позови сотрудника');
    await page.locator('#chatInput').press('Enter');
    const call = page.locator('.chatHint', { hasText: 'Позвать сотрудника' });
    await expect(call).toBeVisible();
    await call.click();
    await page.locator('.chatHint.armed').click();
    await expect.poll(() => calls).toBe(1);
    await expect(page.locator('#toasts')).toContainText('Не удалось подтвердить отправку');
    await expect(page.locator('#chatMsgs')).not.toContainText(/Зову диспетчера|Зову сотрудника|Запрос на подключение принят/);
    await expect(call).toBeVisible();
    await testInfo.attach(brand + '-staff-call-rejected', { body: await page.screenshot(), contentType: 'image/png' });

    rejectCall = false;
    await call.click();
    await page.locator('.chatHint.armed').click();
    await expect.poll(() => calls).toBe(2);
    await expect(page.locator('#chatMsgs')).toContainText('Запрос на подключение принят');
    await expect(call).toHaveCount(0);
    await testInfo.attach(brand + '-staff-call-accepted', { body: await page.screenshot(), contentType: 'image/png' });
  });
}

for (const brand of ['coffee', 'delivery']) {
  test(`${brand}: acknowledged human handoff silences Nika until staff closes the conversation`, async ({ page }, testInfo) => {
    await page.clock.install();
    await page.setViewportSize({ width: 390, height: 844 });
    const customer = { id: 'ua1b2c3d4e5f', name: 'Тестовый гость', role: 'guest', verified: 1 };
    let state = 'bot';
    let messages = [];
    let messageId = 0;
    await page.route('**/api/me', route => route.fulfill({ json: { customer } }));
    await page.route('**/api/chat/thread**', route => {
      const after = Number(new URL(route.request().url()).searchParams.get('after') || 0);
      return route.fulfill({ json: { state, msgs: messages.filter(m => m.id > after) } });
    });
    await page.route('**/api/chat/send', route => {
      const body = route.request().postDataJSON();
      if (body.human) state = 'waiting';
      else if (state === 'closed') state = 'bot';
      messages.push({ id: ++messageId, who: 'guest', text: body.text });
      return route.fulfill({ json: { ok: true, state, messageId } });
    });
    await page.route('**/api/chat/botlog', route => {
      const body = route.request().postDataJSON();
      messages.push({ id: ++messageId, who: 'bot', text: body.text });
      return route.fulfill({ json: { ok: true, messageId } });
    });
    await prepare(page, '/?brand=' + brand);
    await page.evaluate(user => window.setUser('human-handoff-test-token', user), customer);
    await page.locator('#chatFab').click();
    const input = page.locator('#chatInput');
    await input.fill('позови сотрудника');
    await input.press('Enter');
    const call = page.locator('.chatHint', { hasText: 'Позвать сотрудника' });
    await expect(call).toBeVisible();
    await call.click();
    await page.locator('.chatHint.armed').click();
    await expect(page.locator('#chatMsgs')).toContainText('Запрос на подключение принят');
    await expect.poll(() => page.evaluate(() => window.getChatSupportState())).toBe('waiting');
    await expect(call).toHaveCount(0);
    await expect(page.locator('#chatPanel .chName')).toHaveText('Поддержка · ' + (brand === 'delivery' ? 'доставка' : 'кофейня'));
    await expect(page.locator('#chatSupportStatus')).toHaveText('Ожидаем сотрудника');
    await testInfo.attach(brand + '-handoff-waiting', { body: await page.screenshot(), contentType: 'image/png' });

    const botCount = await page.locator('#chatMsgs .msg.bot').count();
    await input.fill('Ещё один вопрос сотруднику');
    await input.press('Enter');
    await expect(page.locator('#chatMsgs .msg.me', { hasText: 'Ещё один вопрос сотруднику' })).toBeVisible();
    await expect(page.locator('#chatMsgs .msg.bot')).toHaveCount(botCount);
    state = 'human';
    messages.push({ id: ++messageId, who: 'system', text: 'Сотрудник подключился к чату' });
    await page.clock.fastForward(8000);
    await expect.poll(() => page.evaluate(() => window.getChatSupportState())).toBe('human');
    await expect(page.locator('#chatFab')).toHaveClass(/live/);
    await expect(page.locator('#chatPanel .chName')).toHaveText('Сотрудник · ' + (brand === 'delivery' ? 'доставка' : 'кофейня'));
    await expect(page.locator('#chatSupportStatus')).toHaveText('Сотрудник подключён');
    await input.fill('Вопрос после подключения');
    await input.press('Enter');
    await expect(page.locator('#chatMsgs .msg.me', { hasText: 'Вопрос после подключения' })).toBeVisible();
    await expect(page.locator('#chatMsgs .msg.bot')).toHaveCount(botCount);
    await testInfo.attach(brand + '-handoff-human', { body: await page.screenshot(), contentType: 'image/png' });

    state = 'closed';
    messages.push({ id: ++messageId, who: 'system', text: 'Чат закрыт. Бот Ника снова на связи.' });
    await page.clock.fastForward(8000);
    await expect.poll(() => page.evaluate(() => window.getChatSupportState())).toBe('closed');
    await expect(page.locator('#chatFab')).not.toHaveClass(/live/);
    await expect(page.locator('#chatPanel .chName')).toContainText('Ника');
    await expect(page.locator('#chatSupportStatus')).toHaveText('Снова на связи');
    await input.fill(brand === 'delivery' ? 'самовывоз' : 'как копить штампы');
    await input.press('Enter');
    await expect.poll(() => page.evaluate(() => window.getChatSupportState())).toBe('bot');
    await expect(page.locator('#chatMsgs .msg.bot')).toHaveCount(botCount + 1);
    await expect(page.locator('#chatSupportStatus')).toHaveText('Автоматический помощник');
    await expect(page.locator('#chatPanel .chatHead')).not.toContainText('~1 мин');
    await testInfo.attach(brand + '-handoff-bot-restored', { body: await page.screenshot(), contentType: 'image/png' });
  });
}

for (const brand of ['coffee', 'delivery']) {
  test(`${brand}: saved bot reply survives reload without duplication on polling`, async ({ page }) => {
    await page.clock.install();
    const messages = [];
    let messageId = 0;
    await page.route('**/api/chat/thread**', route => {
      const after = Number(new URL(route.request().url()).searchParams.get('after') || 0);
      return route.fulfill({ json: { msgs: messages.filter(m => m.id > after), state: 'bot' } });
    });
    await page.route('**/api/chat/send', route => {
      messages.push({ id: ++messageId, who: 'guest', text: route.request().postDataJSON().text });
      return route.fulfill({ json: { ok: true, state: 'bot', messageId } });
    });
    await page.route('**/api/chat/botlog', route => {
      messages.push({ id: ++messageId, who: 'bot', text: route.request().postDataJSON().text });
      return route.fulfill({ json: { ok: true, messageId } });
    });
    await prepare(page, '/?brand=' + brand);
    await page.locator('#chatFab').click();
    const q = brand === 'coffee' ? 'как копить штампы' : 'самовывоз';
    await page.locator('#chatInput').fill(q);
    await page.locator('#chatInput').press('Enter');
    await expect.poll(() => messages.filter(m => m.who === 'bot').length).toBe(1);
    const answer = messages.find(m => m.who === 'bot').text;
    await expect(page.locator('#chatMsgs .msg.bot', { hasText: answer })).toHaveCount(1);
    await page.clock.fastForward(8000);
    await expect.poll(() => page.evaluate(() => window.lastChatId)).toBe(messageId);
    await expect(page.locator('#chatMsgs .msg.me', { hasText: q })).toHaveCount(1);
    await expect(page.locator('#chatMsgs .msg.bot', { hasText: answer })).toHaveCount(1);
    await page.reload();
    await page.locator('#chatFab').click();
    await expect(page.locator('#chatMsgs .msg.bot', { hasText: answer })).toHaveCount(1);
  });
}

test('staff inbox and badge include waiting guests on subsequent pages', async ({ page }) => {
  const seeded = await page.request.post('/__test/staff-session', { data: { role: 'dispatch', name: 'Paged support test' } });
  expect(seeded.ok()).toBe(true);
  const staff = await seeded.json();
  await page.addInitScript(token => {
    localStorage.setItem('zt_user', token);
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  }, staff.token);
  const first = Array.from({length:50}, (_,i) => ({
    key:'page-thread-'+i+':d', name:'Guest '+i, ctx:'delivery', unread:1, human:1,
    callTs:'2026-12-01T10:00:00Z', lastTs:'2026-12-01T10:00:00Z'
  }));
  const old = {key:'old-page-thread:d', name:'Earlier guest', ctx:'delivery', unread:1, human:1,
    callTs:'2026-11-30T10:00:00Z', lastTs:'2026-11-30T10:00:00Z'};
  let fail = false;
  await page.route('**/api/chat/list**', route => {
    const cursor = new URL(route.request().url()).searchParams.get('beforeMid');
    return cursor ? route.fulfill({status:fail?503:200, json:fail?{error:'Temporary failure'}:{threads:[old],nextBeforeMid:null}})
      : route.fulfill({json:{threads:first,nextBeforeMid:100}});
  });
  await page.goto('/?brand=delivery');
  await page.waitForFunction(() => window.me?.role === 'dispatch' &&
    document.documentElement.getAttribute('data-staff-ready') === '1' &&
    typeof window.loadStaffChatPages === 'function');
  await page.evaluate(() => { window.setMode('orders'); window.openStaffChat('delivery'); });
  const list = page.locator('#scList [data-sck]');
  await expect(list).toHaveCount(51);
  await expect(list.first()).toHaveAttribute('data-sck',old.key);
  await page.evaluate(() => window.updateStaffBadge());
  await expect(page.locator('#chatsToggleD')).toContainText('51');
  fail = true;
  await page.evaluate(() => window.loadScList());
  await expect(list).toHaveCount(51);
});

for (const brand of ['coffee','delivery']) {
  test(`${brand}: pending profile can use Nika but cannot enter the staff queue`, async ({page}) => {
    let calls=0;
    const customer={id:'ua1b2c3d4e5f',name:'Pending profile',role:'guest',verified:0};
    await page.route('**/api/me',route=>route.fulfill({json:{customer}}));
    await page.route('**/api/chat/thread**',route=>route.fulfill({json:{msgs:[],state:'bot'}}));
    await page.route('**/api/chat/send',route=>{
      if(route.request().postDataJSON().human) calls++;
      return route.fulfill({json:{ok:true,state:'bot'}});
    });
    await page.route('**/api/chat/botlog',route=>route.fulfill({json:{ok:true}}));
    await prepare(page,'/?brand='+brand);
    await page.evaluate(user=>window.setUser('pending-profile-token',user),customer);
    await page.locator('#chatFab').click();
    await page.locator('#chatInput').fill('позови сотрудника');
    await page.locator('#chatInput').press('Enter');
    await expect(page.locator('#chatMsgs')).toContainText('подтвердите профиль через Telegram');
    await expect(page.locator('.chatHint',{hasText:'Позвать сотрудника'})).toHaveCount(0);
    expect(calls).toBe(0);
  });
}


test('anonymous FAQ remains available in explicitly labelled local mode when storage is full',async({page})=>{
  let writes=0, botWrites=0;
  await page.route('**/api/chat/thread**',route=>route.fulfill({json:{msgs:[]}}));
  await page.route('**/api/chat/send',route=>{
    writes++;
    return route.fulfill({status:202,json:{error:'История недоступна',code:'CHAT_ANONYMOUS_CAPACITY_FULL',localOnly:true,persisted:false,state:'bot'}});
  });
  await page.route('**/api/chat/botlog',route=>{botWrites++;return route.fulfill({json:{ok:true}});});
  await prepare(page,'/?brand=coffee');
  await page.locator('#chatFab').click();
  await page.locator('#chatInput').fill('позови сотрудника');
  await page.locator('#chatInput').press('Enter');
  await expect(page.locator('#chatMsgs')).toContainText('История временно не сохраняется');
  await expect(page.locator('#chatMsgs .bot').last()).toContainText('войдите в профиль');
  await page.locator('#chatInput').fill('как копить штампы');
  await page.locator('#chatInput').press('Enter');
  await expect(page.locator('#chatMsgs')).toContainText('как копить штампы');
  await expect(page.locator('#chatInput')).toHaveValue('');
  expect(writes).toBe(1);
  expect(botWrites).toBe(0);
  await expect(page.locator('.chatHint',{hasText:'Позвать сотрудника'})).toHaveCount(0);
});

test('guest retains the operation ID after a committed message loses its acknowledgement', async ({page}) => {
  const calls = [], messages = [];
  let committedId;
  await page.route('**/api/chat/thread**', route => route.fulfill({json:{msgs:messages,state:'bot'}}));
  await page.route('**/api/chat/send', async route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (!committedId) {
      committedId = body.client_message_id;
      messages.push({id:101,who:'guest',text:body.text});
      return route.abort('failed');
    }
    return route.fulfill({json:{ok:true,messageId:101,state:'bot',replayed:true}});
  });
  const botCalls = [];
  await page.route('**/api/chat/botlog', route => {
    botCalls.push(route.request().postDataJSON());
    return route.fulfill({json:{ok:true,messageId:102}});
  });
  await prepare(page,'/?brand=coffee');
  await page.locator('#chatFab').click();
  const input = page.locator('#chatInput');
  await input.fill('Как копить штампы?');
  await input.press('Enter');
  await expect(page.locator('#toasts')).toContainText('Не удалось подтвердить отправку');
  await expect(input).toHaveValue('Как копить штампы?');
  await expect.poll(() => calls.length).toBe(1);
  expect(committedId).toMatch(/^[0-9a-f]{32}$/);
  await input.press('Enter');
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1].client_message_id).toBe(committedId);
  await expect(input).toHaveValue('');
  await expect(page.locator('#chatMsgs .msg.me',{hasText:'Как копить штампы?'})).toHaveCount(1);
  await expect.poll(() => botCalls.length).toBe(1);
  expect(botCalls[0].client_message_id).toBe(committedId);
});

test('expired guest retry refreshes history and requires explicit confirmation for a new message ID', async ({page}) => {
  const calls = [], messages = [];
  let reads = 0;
  let offline = false;
  await page.route('**/api/chat/thread**', route => {
    reads++;
    return offline ? route.abort('failed') : route.fulfill({json:{msgs:messages,state:'bot'}});
  });
  await page.route('**/api/chat/send', async route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (calls.length === 1) {
      messages.push({id:101,who:'guest',text:body.text});
      return route.abort('failed');
    }
    return route.fulfill({json:{ok:true,messageId:102,state:'human'}});
  });
  await prepare(page,'/?brand=coffee');
  await page.locator('#chatFab').click();
  const input = page.locator('#chatInput');
  await input.fill('Проверочный вопрос');
  await input.press('Enter');
  await expect(page.locator('#toasts')).toContainText('Не удалось подтвердить отправку');
  await expect.poll(() => calls.length).toBe(1);
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 24 * 60 * 60_000;
  });
  offline = true;
  await input.press('Enter');
  await expect(page.locator('#toasts')).toContainText('Не удалось обновить историю');
  expect(calls).toHaveLength(1);
  offline = false;
  const before = reads;
  await input.press('Enter');
  await expect(page.locator('#toasts')).toContainText('История обновлена');
  expect(reads).toBeGreaterThan(before);
  expect(calls).toHaveLength(1);
  await expect(input).toHaveValue('Проверочный вопрос');
  await expect(page.locator('#chatMsgs .msg.me',{hasText:'Проверочный вопрос'})).toHaveCount(1);
  page.once('dialog', dialog => dialog.dismiss());
  await input.press('Enter');
  expect(calls).toHaveLength(1);
  page.once('dialog', dialog => dialog.accept());
  await input.press('Enter');
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1].client_message_id).not.toBe(calls[0].client_message_id);
  await expect(input).toHaveValue('');
});
