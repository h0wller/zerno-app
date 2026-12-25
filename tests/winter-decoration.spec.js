import { test, expect } from '@playwright/test';

const views = [
  { width: 320, height: 640 }, { width: 390, height: 844 },
  { width: 844, height: 390 }, { width: 1440, height: 900 },
];
const inSeason = new Date('2026-12-24T12:00:00+02:00');

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

async function ready(page, brand, platform='web') {
  await page.addInitScript(() => {
    localStorage.setItem('zt_onb', '1');
    localStorage.setItem('zt_inst_hide', '1');
    sessionStorage.setItem('splashDone', '1');
  });
  await page.clock.setFixedTime(inSeason);
  await page.goto(`/?brand=${brand}${platform==='tg'?'&src=tg':''}`);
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

const staffCases = [
  { role: 'admin', mode: 'admin', view: null },
  { role: 'cashier', mode: 'cashier', view: '#cashierView' },
  { role: 'dispatch', mode: 'orders', view: '#ordersView' },
];
async function staffSession(request, role) {
  // Existing isolated test seam creates a real database customer and token.
  const seeded=await request.post('/__test/staff-session',{data:{role,name:'Season fixture'}});
  expect(seeded.ok()).toBeTruthy();
  const {token,customer}=await seeded.json();
  expect(token).toBeTruthy();
  const headers={Authorization:'Bearer '+token};
  // This matrix isolates seasonal hit targets, not push onboarding. With
  // service workers blocked, the existing delayed push hint can cover the
  // profile button on iOS standalone. Use the real per-account preference.
  const notify=await request.put('/api/me/notify',{headers,data:{tg:customer.notify_tg===1,web:false}});
  expect(notify.ok()).toBeTruthy();
  const me=await request.get('/api/me',{headers});
  expect(me.ok()).toBeTruthy();
  const verified=(await me.json()).customer;
  expect(verified.id).toBe(customer.id);
  expect(verified.role).toBe(role);
  expect(verified.notify_tg).toBe(customer.notify_tg);
  expect(verified.notify_web).toBe(0);
  return token;
}
async function staffReady(page, brand, role, token, platform) {
  await page.addInitScript(({token,role,platform})=>{
    localStorage.setItem('zt_user',token);
    localStorage.setItem('zt_role',role); // Actual server-verified cached hint.
    Object.defineProperty(navigator,'userAgent',{get:()=>
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'+(platform==='tg'?' Telegram':''),configurable:true});
    if(platform==='standalone') Object.defineProperty(navigator,'standalone',{get:()=>true,configurable:true});
  },{token,role,platform});
  await ready(page,brand,platform);
  await expect(page.locator('html')).toHaveAttribute('data-staff-role',role);
  await expect(page.locator('html')).toHaveAttribute('data-staff-ready','1');
  await page.waitForFunction(role=>window.me?.role===role&&window.me.notify_web===0,role);
  await expect(page.locator('#modeSeg button[data-mode="guest"]')).toBeVisible();
  if(platform==='standalone') await expect(page.locator('html')).toHaveClass(/is-ios-standalone/);
  else await expect(page.locator('body')).toHaveClass(/in-tg/);
}
const staffGeometry=page=>page.evaluate(()=>{
  const snapshot=()=>{
    const selectors=['header.topbar','#headerBrand','#venueToggle','#profileTopBtn','#modeSeg','#modeSeg button','.menu-head','#adminBar','#adminBar button','#editToggle','#searchInput','#dSearch','#chatFab','#cashierView','#ordersView'];
    return {
      width:document.documentElement.scrollWidth,
      viewport:document.documentElement.clientWidth,
      entries:selectors.flatMap(s=>[...document.querySelectorAll(s)].flatMap(el=>{
        const r=el.getBoundingClientRect();
        if(!r.width||!r.height||getComputedStyle(el).visibility==='hidden')return [];
        const target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        return [{selector:s,rect:[r.x,r.y,r.width,r.height],hit:!!target&&el.contains(target)}];
      })),
    };
  };
  document.documentElement.classList.remove('winter-2026');
  const baseline=snapshot();
  document.documentElement.classList.add('winter-2026');
  return {baseline,decorated:snapshot()};
});
const staffArt=page=>page.evaluate(()=>{
  const topbar=document.querySelector('header.topbar'),head=getComputedStyle(topbar,'::before'),brand=document.querySelector('#headerBrand');
  return {
    header:head.content,background:head.backgroundImage,pointer:head.pointerEvents,top:head.top,
    snow:getComputedStyle(document.querySelector('.wrap')).backgroundImage,
    sides:['::before','::after'].map(p=>getComputedStyle(brand,p).content),
    menus:[...document.querySelectorAll('.menu-head')].map(e=>getComputedStyle(e,'::after').content),
  };
});
for(const brand of ['coffee','delivery'])for(const platform of ['standalone','tg'])for(const {role,mode,view} of staffCases){
  test(`winter staff safe decor ${role} ${brand} ${platform}`,async({page,request},testInfo)=>{
    const token=await staffSession(request,role);
    await page.setViewportSize({width:320,height:640});
    await staffReady(page,brand,role,token,platform);
    for(const width of [320,390]){
      await page.setViewportSize({width,height:width===320?640:844});
      for(const activeMode of ['guest',mode]){
        const button=page.locator(`#modeSeg button[data-mode="${activeMode}"]`);
        await button.click();
        await expect(button).toHaveClass(/on/);
        if(activeMode===mode&&view)await expect(page.locator(view)).toBeVisible();
        else await expect(page.locator(brand==='coffee'?'#menuView':'#deliveryView')).toBeVisible();
        const {baseline,decorated}=await staffGeometry(page);
        const art=await staffArt(page);
        expect(art.header).toBe('""');
        expect(art.background).toContain(`${brand}-garland.svg`);
        expect(art.pointer).toBe('none');
        expect(art.snow).toContain(`${brand}-snow.svg`);
        expect(art.sides).toEqual(['none','none']);
        expect(art.menus.every(v=>v==='none')).toBeTruthy();
        if(platform==='standalone')expect(art.top).toBe('47px');
        expect(decorated).toEqual(baseline);
        await page.locator('#venueToggle').click({trial:true});
        await page.locator('#profileTopBtn').click({trial:true});
        await button.click({trial:true});
        // Capture the settled UI, not transient role-change toasts.
        await expect(page.locator('#toasts .toast')).toHaveCount(0, {timeout:8000});
        await page.screenshot({path:testInfo.outputPath(`${width}-${activeMode}.png`),animations:'disabled'});
      }
    }
    await page.emulateMedia({forcedColors:'active'});
    const forced=await staffArt(page);
    expect(forced.header).toBe('none');
    expect(forced.snow).toBe('none');
  });
}

test('desktop chooser has a balanced two-card layout and season remains paint-only', async ({page}, testInfo) => {
  await page.setViewportSize({width:1440,height:900});
  await page.clock.setFixedTime(inSeason);
  await page.goto('/');
  const splash=page.locator('#brandSplashStatic, #brandSplash').first();
  await expect(splash).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/winter-2026/);
  const geometry=()=>splash.evaluate(el=>{
    const inner=el.querySelector('.spInner');
    const pizza=el.querySelector('.spPizza');
    const coffee=el.querySelector('.spCoffee');
    return [inner.offsetWidth, pizza.offsetWidth, pizza.offsetHeight, coffee.offsetWidth, coffee.offsetHeight,
      pizza.offsetTop, coffee.offsetTop];
  });
  const first=await geometry();
  expect(first[0]).toBeGreaterThanOrEqual(760);
  expect(first[1]).toBe(first[3]);
  expect(first[2]).toBe(first[4]);
  expect(first[5]).toBe(first[6]);
  await expect.poll(()=>splash.locator('.spPizza').evaluate(el=>getComputedStyle(el).backgroundImage)).toContain('delivery-garland.svg');
  await expect.poll(()=>splash.locator('.spCoffee').evaluate(el=>getComputedStyle(el).backgroundImage)).toContain('coffee-garland.svg');
  await page.screenshot({path:testInfo.outputPath('desktop-winter.png'),animations:'disabled'});
  await page.evaluate(()=>document.documentElement.classList.remove('winter-2026'));
  expect(await geometry()).toEqual(first);
  await expect.poll(()=>splash.locator('.spPizza').evaluate(el=>getComputedStyle(el).backgroundImage)).not.toContain('winter-2026');
  await page.evaluate(()=>document.documentElement.classList.add('winter-2026'));
  await splash.locator('.spPizza').click({trial:true});
  await splash.locator('.spCoffee').click({trial:true});
  await page.emulateMedia({forcedColors:'active'});
  expect(await splash.evaluate(el=>getComputedStyle(el,'::before').content)).toBe('none');
});
