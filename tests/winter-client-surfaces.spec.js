import { test, expect } from '@playwright/test';

const after=process.env.CI || process.env.WINTER_PHASE!=='baseline';
const fixture={
  id:'winter-qa-order',no:64,status:'done',created:'2026-12-24T11:00:00+02:00',
  items:[{id:'pizza',name:'Маргарита',qty:1,price:650}],total:650,fee:0,discount:0,
  method:'pickup',address:'Самовывоз',slot:'12:00–12:30',pay:'card'
};
const user={id:'winter-qa-guest',name:'Тестовый гость',phone:'+79000000000',role:'guest',stamps:5,free:1,cups:15,qr:'Z-WINTER-QA',history:[],verified:1};

test.use({serviceWorkers:'block',reducedMotion:'reduce'});

async function verifyPaintOnly(page,selector,pattern=/winter-2026/,paintSelector=selector){
  if(!after)return;
  const root=page.locator(selector).first();
  await expect(page.locator(paintSelector).first()).toHaveCSS('background-image',pattern);
  const {before,without}=await root.evaluate(el=>{
    const geometry=()=>[el,...el.querySelectorAll('button,input,canvas,summary')].filter(n=>n.getClientRects().length).map(n=>({id:n.id,box:JSON.stringify(n.getBoundingClientRect()),scroll:n.scrollWidth}));
    const before=geometry();
    document.documentElement.classList.remove('winter-2026');
    const without=geometry();
    document.documentElement.classList.add('winter-2026');
    return {before,without};
  });
  expect(without).toEqual(before);
}

const views=[{width:320,height:640},{width:390,height:844},{width:844,height:390},{width:1440,height:900},{width:390,height:844,platform:'tg'}];
for (const brand of ['coffee','delivery']) for (const viewport of views) {
  test(`winter client ${brand} ${viewport.width}x${viewport.height}${viewport.platform==='tg'?' telegram':''}`,async({page},info)=>{
    await page.setViewportSize({width:viewport.width,height:viewport.height});
    await page.clock.setFixedTime(new Date('2026-12-25T10:00:00+02:00'));
    await page.addInitScript(()=>{localStorage.setItem('zt_onb','1');localStorage.setItem('zt_inst_hide','1');sessionStorage.setItem('splashDone','1')});
    await page.route('**/api/orders/mine*',route=>route.fulfill({json:{orders:[fixture]}}));
    await page.route('**/api/menu',async route=>{
      const response=await route.fetch(),body=await response.json();
      await route.fulfill({response,json:{...body,items:body.items.filter(item=>item.cat!=='drinks')}});
    });
    await page.route('**/api/dmenu',async route=>{
      const response=await route.fetch(),body=await response.json();
      await route.fulfill({response,json:{...body,items:body.items.filter(item=>item.cat!=='drinks')}});
    });
    await page.goto('/?brand='+brand+(viewport.platform==='tg'?'&src=tg':''));
    await expect(page.locator('html')).toHaveClass(/winter-2026/);
    await expect(page.locator(brand==='coffee'?'#grid .card:visible':'#deliveryGrid .card:visible').first()).toBeVisible();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('link[rel="stylesheet"]')).filter(l=>l.href.includes('/app/ui/')).every(l=>l.media!=='print'&&l.sheet));
    const rail=page.locator(brand==='coffee'?'#rail':'#deliveryRail');
    if(after) await expect(rail.getByRole('button',{name:'Напитки',exact:true})).toHaveCount(0);
    await page.screenshot({path:info.outputPath('menu.png')});
    await page.waitForFunction(()=>typeof window.setUser==='function'&&typeof window.openPanel==='function');
    await page.evaluate(user=>{
      window.setUser('winter-qa-token',user);window.__profileMeReady();window.renderBonus();window.renderProfile();window.renderVerifyNote();window.openPanel('profile');
    },user);
    await expect(page.locator('#profileBox')).toBeVisible();
    if(viewport.width<1000) await expect(page.locator('#panel')).toHaveClass(/open/);
    const profile=page.locator('#pvProfile');
    await page.screenshot({path:info.outputPath('profile.png')});
    await verifyPaintOnly(page,'#profileBox > .profile-identity');
    if(after){
      await expect(profile).toHaveCSS('background-image','none');
      await verifyPaintOnly(page,'#pvProfile',/winter-2026/,'#profileBox');
    }
    if(brand==='coffee'){
      await page.locator('#qrOpenProfile').click();await expect(page.locator('#qrModal')).toHaveClass(/show/);
      const canvas=page.locator('#qrFull');
      const qr=()=>canvas.evaluate(c=>({pixels:c.toDataURL(),rect:JSON.stringify(c.getBoundingClientRect())}));
      await expect.poll(()=>canvas.evaluate(c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4!==3&&v<80))).toBe(true);
      const withDecor=await qr();
      await verifyPaintOnly(page,'#qrCard',/winter-2026/,'#qrCard > .qr-winter-decoration');
      if(after) {
        await expect(page.locator('#qrCard')).toHaveCSS('background-image','none');
        const ornament=page.locator('#qrCard > .qr-winter-decoration');
        await expect(ornament).toHaveCSS('pointer-events','none');
        await expect(ornament).toHaveAttribute('aria-hidden','true');
        const clear=await page.locator('#qrCard').evaluate(card=>{
          const rect=card.getBoundingClientRect(),title=card.querySelector('.qrttl').getBoundingClientRect(),hint=card.querySelector('.qrhint').getBoundingClientRect(),close=card.querySelector('#qrClose').getBoundingClientRect();
          const top=getComputedStyle(card,'::before'),bottom=getComputedStyle(card,'::after');
          if(top.content==='none'||top.content==='normal')return true;
          const left=rect.x+rect.width/2-parseFloat(top.width)/2,right=left+parseFloat(top.width);
          return rect.y+parseFloat(top.top)+parseFloat(top.height)<title.top && (right<=close.left||left>=close.right) &&
            rect.bottom-parseFloat(bottom.bottom)-parseFloat(bottom.height)>hint.bottom;
        });
        expect(clear).toBe(true);
      }
      await page.screenshot({path:info.outputPath('qr.png')});
      await page.evaluate(()=>document.documentElement.classList.remove('winter-2026'));
      expect(await qr()).toEqual(withDecor);
      if(after) await expect(page.locator('#qrCard > .qr-winter-decoration')).not.toBeVisible();
      await page.evaluate(()=>document.documentElement.classList.add('winter-2026'));
      await page.locator('#qrClose').click();await expect(page.locator('#qrModal')).not.toHaveClass(/show/);
    }else{
      await expect(page.locator('#myOrdersBtn')).toBeVisible();
      await page.locator('#myOrdersBtn').click();await expect(page.locator('#ordersModal')).toHaveClass(/show/);
      await expect(page.locator('#omList')).toContainText('Маргарита');
      await page.screenshot({path:info.outputPath('orders.png')});
      await verifyPaintOnly(page,'#ordersModal .omCard');
      await page.locator('#omList [data-open-track]').click();await expect(page.locator('#orderTrackModal')).toHaveClass(/show/);
      await expect(page.locator('#orderTrackModal')).toContainText('Маргарита');
      await page.screenshot({path:info.outputPath('details.png')});
      await verifyPaintOnly(page,'#orderTrackModal .ot-card');
      await page.locator('#orderTrackModal [data-ot-close]').click();
      await page.locator('#ordersModal .omClose').click();
    }
    await page.evaluate(()=>window.closePanel());
    if(brand==='delivery'){
      await page.evaluate(()=>window.replaceCartItems([{key:'winter-qa-item_1',id:'winter-qa-item',oi:1,name:'Тестовая пицца',opt:'Стандартный вариант',price:500,qty:1}]));
      await page.locator('#cartFab').click();await expect(page.locator('#cartPanel')).toHaveClass(/open/);
      await page.screenshot({path:info.outputPath('cart.png')});
      await verifyPaintOnly(page,'#cartPanel .cart-panel-header');
      if(after) await expect(page.locator('#cartAddons [data-atab=drinks]')).toHaveCount(0);
      await page.locator('#cartClose').click();await expect(page.locator('#cartPanel')).not.toHaveClass(/open/);
    }
    await page.locator('#chatFab').click();await expect(page.locator('#chatPanel')).toHaveClass(/open/);
    await expect(page.locator('#chatInput')).toBeVisible();
    await page.screenshot({path:info.outputPath('chat.png')});
    await verifyPaintOnly(page,'#chatPanel .chat-h');
    if(after&&viewport.width===390&&!viewport.platform){
      await page.emulateMedia({forcedColors:'active'});
      await expect(page.locator('#chatPanel .chat-h')).toHaveCSS('background-image','none');
      await page.emulateMedia({forcedColors:'none'});
    }
    await page.locator('#chatClose').click();await expect(page.locator('#chatPanel')).not.toHaveClass(/open/);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width+1);
  });
}

for(const brand of ['coffee','delivery']) {
  test(`empty drinks rail restores when catalogue returns ${brand}`,async({page})=>{
    if(!after) test.skip();
    await page.setViewportSize({width:390,height:844});
    await page.addInitScript(()=>{localStorage.setItem('zt_onb','1');localStorage.setItem('zt_inst_hide','1');sessionStorage.setItem('splashDone','1')});
    let active=false;
    const apiPattern=brand==='coffee'?'**/api/menu':'**/api/dmenu';
    await page.route(apiPattern,async route=>{
      const response=await route.fetch(),body=await response.json();
      const items=body.items.filter(item=>item.cat!=='drinks');
      if(active)items.push({...items[0],id:'winter-synthetic-drink',cat:'drinks',name:'Тестовый напиток',on:1,opts:[],section:brand});
      await route.fulfill({response,json:{...body,items}});
    });
    await page.goto('/?brand='+brand);
    await page.waitForFunction(()=>typeof window.loadMenu==='function'&&typeof window.loadDelivery==='function');
    const rail=page.locator(brand==='coffee'?'#rail':'#deliveryRail');
    const drinks=rail.getByRole('button',{name:'Напитки',exact:true});
    await expect(drinks).toHaveCount(0);
    active=true;
    await page.evaluate(brand=>brand==='coffee'?window.loadMenu():window.loadDelivery(),brand);
    await expect(drinks).toBeVisible();
    await drinks.click();
    await expect(drinks).toHaveAttribute('aria-current','location');
    await expect(page.locator(brand==='coffee'?'#grid':'#deliveryGrid')).toContainText('Тестовый напиток');
    active=false;
    await page.evaluate(brand=>brand==='coffee'?window.loadMenu():window.loadDelivery(),brand);
    await expect(drinks).toHaveCount(0);
    await expect(rail.locator('[aria-current="location"]')).toHaveCount(1);
    expect(await rail.locator('[aria-current="location"]').getAttribute('aria-label')).toBe(brand==='coffee'?'Кофе':'Пиццы');
  });
}
