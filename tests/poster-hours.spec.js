import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test.describe('Poster & Delivery Hours Suite (F3.66)', () => {
  test('delivery info endpoint returns schedule and today status', async ({ request }) => {
    const res = await request.get('/api/delivery/info');
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    expect(data.schedule).toBeDefined();
    expect(data.today).toBeDefined();
    expect(typeof data.today.isOpen).toBe('boolean');
    expect(typeof data.today.canAcceptAsap).toBe('boolean');
    expect(data.days).toHaveLength(2);
    expect(data.days.map(day => day.offset)).toEqual([0, 1]);
    for (const day of data.days) {
      expect(day.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(day.open).toBe(11);
      expect([21, 22]).toContain(day.close);
    }
  });

  test('schedule honors winter calendar and poster shows hours', async ({ request, page }) => {
    const d = await (await request.get('/api/delivery/info')).json();
    expect(d.schedule.open).toBe(11);
    expect([21, 22]).toContain(d.schedule.close);
    await page.goto('/poster.html');
    await expect(page.locator('body')).toContainText('Октябрь–апрель');
    await expect(page.locator('body')).toContainText('11:00–22:00');
  });
});


function deliverySchedule(date, tomorrow, close, tomorrowClose = close) {
  const day = (value, offset, dayClose) => ({ offset, date: value, open: 11, close: dayClose });
  return {
    eta: 45,
    slotStep: 30,
    slotDays: 2,
    zones: [],
    busySlots: [],
    schedule: { open: 11, close },
    today: { date, open: 11, close, isOpen: false, canAcceptAsap: false },
    days: [day(date, 0, close), day(tomorrow, 1, tomorrowClose)],
  };
}

test('клиентские предзаказы следуют зимнему расписанию при подмене системного времени', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-27T08:30:00.000Z'));
  let schedule = deliverySchedule('2026-10-27', '2026-10-28', 21);
  await page.route('**/api/delivery/info', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(schedule),
  }));

  await page.goto('/?brand=delivery');
  await page.evaluate(() => window.refreshDeliveryInfo());
  await expect.poll(() => page.evaluate(() => window.deliveryInfo && window.deliveryInfo.today && window.deliveryInfo.today.date))
    .toBe('2026-10-27');

  const beforeOpening = await page.evaluate(() => {
    window.populateSlots();
    return {
      clock: window.getKaliningradTime(),
      mode: window.preorderMode(),
      options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
    };
  });
  expect(beforeOpening.clock).toEqual({ hour: 10, minute: 30 });
  expect(beforeOpening.mode).toBe('today');
  expect(beforeOpening.options).toContain('27.10 | 11:30–12:00');
  expect(beforeOpening.options).toContain('27.10 | 20:30–21:00');
  expect(beforeOpening.options).not.toContain('27.10 | 21:00–21:30');

  await page.clock.setFixedTime(new Date('2026-10-27T18:14:00.000Z')); // 20:14 в Калининграде
  expect(await page.evaluate(() => window.preorderMode())).toBeNull();

  await page.clock.setFixedTime(new Date('2026-10-27T18:15:00.000Z')); // ровно за 45 минут до закрытия
  const afterCutoff = await page.evaluate(() => {
    window.populateSlots();
    return {
      mode: window.preorderMode(),
      groups: Array.from(document.querySelectorAll('#checkoutSlot optgroup')).map(group => group.label),
      options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
    };
  });
  expect(afterCutoff.mode).toBe('tomorrow');
  expect(afterCutoff.groups).toEqual(['Завтра (28.10)']);
  expect(afterCutoff.options.some(value => value.startsWith('27.10 |'))).toBe(false);
  expect(afterCutoff.options).toContain('28.10 | 20:30–21:00');
  expect(afterCutoff.options).not.toContain('28.10 | 21:00–21:30');

  // Приложение долго открыто: после полуночи обновляем график, а не используем вчерашнюю дату.
  await page.clock.setFixedTime(new Date('2026-10-27T22:01:00.000Z')); // 00:01 следующего дня
  schedule = deliverySchedule('2026-10-28', '2026-10-29', 21);
  await page.evaluate(() => window.refreshDeliveryInfo());
  const afterMidnight = await page.evaluate(() => ({
    today: window.deliveryInfo.today.date,
    mode: window.preorderMode(),
    options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
  }));
  expect(afterMidnight.today).toBe('2026-10-28');
  expect(afterMidnight.mode).toBe('today');
  expect(afterMidnight.options).toContain('28.10 | 11:30–12:00');
  expect(afterMidnight.options.some(value => value.startsWith('27.10 |'))).toBe(false);
});

test('пятничное зимнее расписание оставляет слот до 22:00 при подмене времени', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-30T18:45:00.000Z')); // 20:45 в Калининграде
  const schedule = deliverySchedule('2026-10-30', '2026-10-31', 22);
  await page.route('**/api/delivery/info', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(schedule),
  }));

  await page.goto('/?brand=delivery');
  await page.evaluate(() => window.refreshDeliveryInfo());
  await expect.poll(() => page.evaluate(() => window.deliveryInfo && window.deliveryInfo.today && window.deliveryInfo.today.date))
    .toBe('2026-10-30');

  const beforeClose = await page.evaluate(() => {
    window.populateSlots();
    return {
      mode: window.preorderMode(),
      options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
    };
  });
  expect(beforeClose.mode).toBeNull();
  expect(beforeClose.options).toContain('30.10 | 21:30–22:00');
  expect(beforeClose.options).not.toContain('30.10 | 22:00–22:30');

  await page.clock.setFixedTime(new Date('2026-10-30T19:15:00.000Z')); // 21:15, за 45 минут до закрытия
  expect(await page.evaluate(() => window.preorderMode())).toBe('tomorrow');
});


test('переход с летнего на зимнее расписание 1 октября проверяется с подменой времени', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-09-30T18:44:00.000Z')); // 20:44, слот 21:30 доступен с учётом ETA 45 мин
  let schedule = deliverySchedule('2026-09-30', '2026-10-01', 22, 21);
  await page.route('**/api/delivery/info', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(schedule),
  }));

  await page.goto('/?brand=delivery');
  await page.evaluate(() => window.refreshDeliveryInfo());
  await expect.poll(() => page.evaluate(() => window.deliveryInfo && window.deliveryInfo.today && window.deliveryInfo.today.date))
    .toBe('2026-09-30');

  const beforeSummerCutoff = await page.evaluate(() => {
    window.populateSlots();
    return {
      mode: window.preorderMode(),
      options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
    };
  });
  expect(beforeSummerCutoff.mode).toBeNull();
  expect(beforeSummerCutoff.options).toContain('30.09 | 21:30–22:00');

  await page.clock.setFixedTime(new Date('2026-09-30T19:15:00.000Z')); // за 45 минут до летнего закрытия
  const afterCutoff = await page.evaluate(() => {
    window.populateSlots();
    return {
      mode: window.preorderMode(),
      options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
    };
  });
  expect(afterCutoff.mode).toBe('tomorrow');
  expect(afterCutoff.options).toContain('01.10 | 20:30–21:00');
  expect(afterCutoff.options).not.toContain('01.10 | 21:00–21:30');

  await page.clock.setFixedTime(new Date('2026-09-30T22:01:00.000Z')); // 00:01, уже 1 октября
  schedule = deliverySchedule('2026-10-01', '2026-10-02', 21, 22);
  await page.evaluate(() => window.refreshDeliveryInfo());
  const afterMonthChange = await page.evaluate(() => ({
    today: window.deliveryInfo.today.date,
    close: window.deliveryInfo.today.close,
    mode: window.preorderMode(),
    options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
  }));
  expect(afterMonthChange.today).toBe('2026-10-01');
  expect(afterMonthChange.close).toBe(21);
  expect(afterMonthChange.mode).toBe('today');
  expect(afterMonthChange.options).toContain('01.10 | 20:30–21:00');
  expect(afterMonthChange.options).not.toContain('01.10 | 21:00–21:30');
});

test('переход с зимнего на летнее расписание 1 мая проверяется с подменой времени', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-04-30T19:15:00.000Z')); // 21:15, сегодня зимнее закрытие в 21:00
  let schedule = deliverySchedule('2026-04-30', '2026-05-01', 21, 22);
  await page.route('**/api/delivery/info', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(schedule),
  }));

  await page.goto('/?brand=delivery');
  await page.evaluate(() => window.refreshDeliveryInfo());
  await expect.poll(() => page.evaluate(() => window.deliveryInfo && window.deliveryInfo.today && window.deliveryInfo.today.date))
    .toBe('2026-04-30');

  const tomorrowSlots = await page.evaluate(() => {
    window.populateSlots();
    return {
      mode: window.preorderMode(),
      options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
    };
  });
  expect(tomorrowSlots.mode).toBe('tomorrow');
  expect(tomorrowSlots.options).toContain('01.05 | 21:30–22:00');
  expect(tomorrowSlots.options).not.toContain('01.05 | 22:00–22:30');

  await page.clock.setFixedTime(new Date('2026-04-30T22:01:00.000Z')); // 00:01, уже 1 мая
  schedule = deliverySchedule('2026-05-01', '2026-05-02', 22, 22);
  await page.evaluate(() => window.refreshDeliveryInfo());
  const afterMonthChange = await page.evaluate(() => ({
    today: window.deliveryInfo.today.date,
    close: window.deliveryInfo.today.close,
    mode: window.preorderMode(),
    options: Array.from(document.querySelectorAll('#checkoutSlot option')).map(option => option.value),
  }));
  expect(afterMonthChange.today).toBe('2026-05-01');
  expect(afterMonthChange.close).toBe(22);
  expect(afterMonthChange.mode).toBe('today');
  expect(afterMonthChange.options).toContain('01.05 | 21:30–22:00');
  expect(afterMonthChange.options).not.toContain('01.05 | 22:00–22:30');
});

test('новогодний график: 15:00, пропуск 1–2 января, предзаказ на 3 января', async ({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-31T12:59:00Z'));
  let schedule=deliverySchedule('2026-12-31','2027-01-03',21,22);
  schedule.today={...schedule.today,cutoffMinutes:900,cutoffReached:false,blockAll:false,closed:false};
  schedule.days[1].offset=3;
  await page.route('**/api/delivery/info',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(schedule)}));
  await page.goto('/?brand=delivery');
  await page.evaluate(()=>window.refreshDeliveryInfo());
  const slots=()=>page.evaluate(()=>{
    window.populateSlots();
    return {mode:window.preorderMode(),groups:Array.from(document.querySelectorAll('#checkoutSlot optgroup'),x=>x.label),
      options:Array.from(document.querySelectorAll('#checkoutSlot option'),x=>x.value),ticker:window.deliveryHoursTickerText()};
  });
  const before=await slots();
  expect(before.mode).toBeNull();
  expect(before.options).toContain('asap');
  expect(before.options).toContain('03.01 | 11:30–12:00');
  expect(before.ticker).toContain('15:00');
  await page.clock.setFixedTime(new Date('2026-12-31T13:00:00Z'));
  const after=await slots();
  expect(after.mode).toBe('tomorrow');
  expect(after.groups).toEqual(['Предзаказ (03.01)']);
  expect(after.options).not.toContain('asap');
  expect(after.options.some(v=>v.startsWith('31.12 |'))).toBe(false);
  for(const [date,instant,offset] of [['2027-01-01','2027-01-01T10:00:00Z',2],['2027-01-02','2027-01-02T10:00:00Z',1]]){
    await page.clock.setFixedTime(new Date(instant));
    schedule=deliverySchedule(date,'2027-01-03',22);
    schedule.today={...schedule.today,cutoffMinutes:0,cutoffReached:true,closed:true,blockAll:false};
    schedule.days[0].closed=true;schedule.days[1].offset=offset;
    await page.evaluate(()=>window.refreshDeliveryInfo());
    const holiday=await slots();
    expect(holiday.mode).toBe('tomorrow');
    expect(holiday.options).toContain('03.01 | 11:30–12:00');
    expect(holiday.options.some(v=>v.startsWith(date.slice(8)+'.01 |'))).toBe(false);
    expect(holiday.ticker).toContain('не работаем');
  }
  await page.clock.setFixedTime(new Date('2027-01-03T10:00:00Z'));
  schedule=deliverySchedule('2027-01-03','2027-01-04',22);
  await page.evaluate(()=>window.refreshDeliveryInfo());
  expect((await slots()).mode).toBeNull();
});

test('администратор меняет cutoff выбранной даты и сбрасывает исключение',async({page})=>{
  const phone='+79'+String(Date.now()).slice(-9);
  const reg=await page.request.post('/api/auth/register',{data:{name:'QA cutoff admin',phone,pin:'1234',consent:1}});
  expect(reg.ok()).toBeTruthy();
  const {token}=await reg.json();
  const act=await page.request.post('/api/auth/activate',{data:{code:String(process.env.ADMIN_CODE||'').length>=16?process.env.ADMIN_CODE:'ci-admin-role-code-2026'},headers:{Authorization:'Bearer '+token}});
  expect(act.ok()).toBeTruthy();
  await page.addInitScript(value=>{
    localStorage.setItem('zt_user',value);localStorage.setItem('zt_brand','delivery');
    localStorage.setItem('zt_onb','1');sessionStorage.setItem('splashDone','1');
  },token);
  await page.goto('/?brand=delivery');
  await page.waitForFunction(()=>window.me?.role==='admin');
  await page.locator('#modeSeg [data-mode=admin]').click();
  const button=page.getByRole('button',{name:'График заказов',exact:true});
  await expect(button).toBeVisible();
  await button.click();
  const dialog=page.getByRole('dialog',{name:'График заказов «Пятницы»'});
  await expect(dialog).toBeVisible();
  const future=new Date(Date.now()+17*86400000+2*3600000).toISOString().slice(0,10);
  await dialog.getByLabel('Дата',{exact:true}).fill(future);
  await expect(dialog.getByText('На эту дату действует обычный график.')).toBeVisible();
  await dialog.getByLabel('Принимать заказы до',{exact:true}).fill('15:00');
  await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();
  await expect(dialog.getByText('Исключение сохранено: до 15:00.')).toBeVisible();
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await button.click();
  await dialog.getByLabel('Дата',{exact:true}).fill(future);
  await expect(dialog.getByLabel('Принимать заказы до',{exact:true})).toHaveValue('15:00');
  await dialog.getByRole('button',{name:'Вернуть обычный график',exact:true}).click();
  await expect(dialog.getByText('На эту дату действует обычный график.')).toBeVisible();
  await page.screenshot({path:test.info().outputPath('delivery-cutoff-modal.png')});
});
