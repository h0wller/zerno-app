// RESEARCH ONLY: standard client/provider integration in a disposable local process.
// No real credentials, claims, endpoints or production database/session. The library's
// dev interaction UI is intentionally confined to an ephemeral loopback test port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { chromium } from '@playwright/test';
import Provider from 'oidc-provider';
import { createRequire } from 'node:module';
// Same root-pinned module instance as the actual server helper; a second
// package copy creates incompatible Configuration instances.
const client = await import(createRequire(new URL('../../package.json', import.meta.url)).resolve('openid-client'));
import { beginTelegramOidc } from '../../server/domain/telegram-oidc.js';

const CLIENT_ID = 'zerno-local-rnd-only';
const SUBJECT = 'fixture-local-alice';
// Deliberately non-real +7 fixture digits; only syntax is evaluated for review.
const FICTIONAL_PHONE = '+70000000000';

async function setupFixture(t, redirect) {
  let callback;
  let jwksPath;
  let jwksRequests = 0;
  const accounts = new Map([[SUBJECT, FICTIONAL_PHONE], ['fixture-other', FICTIONAL_PHONE], ['fixture-legacy', '+70000000001'], ['fixture-failure', '+70000000002']]);
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (path === jwksPath) jwksRequests++;
    if (path === '/fixture-callback') {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Fixture authorization returned. No Zerno login.');
    } else {
      callback(req, res);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const issuer = new URL('http://127.0.0.1:' + server.address().port);

  const secret = randomUUID() + randomUUID(); // generated for this disposable fixture
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const provider = new Provider(issuer.href.slice(0, -1), {
    clients: [{
      client_id: CLIENT_ID, client_secret: secret, redirect_uris: [redirect],
      response_types: ['code'], grant_types: ['authorization_code'],
      token_endpoint_auth_method: 'client_secret_basic', id_token_signed_response_alg: 'RS256',
    }],
    jwks: { keys: [{ ...privateKey.export({ format: 'jwk' }), kid: randomUUID(), use: 'sig', alg: 'RS256' }] },
    cookies: { keys: [randomUUID() + randomUUID()] },
    features: { devInteractions: { enabled: true } },
    pkce: { required: () => true },
    claims: { openid: ['sub'], phone: ['phone_number', 'phone_number_verified'] },
    // Fixture mimics Telegram's documented ID-token claim placement; no UserInfo.
    conformIdTokenClaims: false,
    findAccount: async (_ctx, sub) => accounts.has(sub) ? {
      accountId: sub,
      claims: async () => ({ sub, phone_number: accounts.get(sub), phone_number_verified: true }),
    } : undefined,
  });
  callback = provider.callback();

  const config = await client.discovery(issuer, CLIENT_ID, secret, client.ClientSecretBasic(secret), {
    // Official library option restricted to this ephemeral 127.0.0.1 fixture.
    // The production architecture must use HTTPS and never use this option.
    execute: [client.allowInsecureRequests, client.enableNonRepudiationChecks],
  });
  const metadata = config.serverMetadata();
  for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) {
    assert.equal(new URL(endpoint).origin, issuer.origin);
  }
  assert.equal(metadata.issuer, issuer.href.slice(0, -1));
  jwksPath = new URL(metadata.jwks_uri).pathname;
  assert.ok(metadata.supportsPKCE('S256'));

  return {configuration: config, issuer, accounts};
}

test('normal browser-bound guest registration and repeat sign-in, local fixture only', {timeout: 240_000}, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'zerno-browser-oidc-'));
  process.env.DB_PATH = path.join(directory,'fixture.db');
  process.env.TELEGRAM_BOT_TOKEN = '';
  process.env.TEST_TOKEN = '';
  process.env.PUBLIC_URL = '';
  process.env.ADMIN_CODE = 'fixture-admin-access-code';
  process.env.CASHIER_CODE = 'fixture-cashier-access-code';
  process.env.DISPATCH_CODE = 'fixture-dispatch-access-code';
  const {db} = await import('../../server/db/connection.js');
  const {initSchema} = await import('../../server/db/schema.js');
  const {createTelegramOidcRouter} = await import('../../server/routes/telegram-oidc.js');
  initSchema();
  t.after(async()=>{db.close();await rm(directory,{recursive:true,force:true});});
  const key = path.join(directory,'fixture.key'), cert = path.join(directory,'fixture.crt');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-keyout',key,'-out',cert,'-days','1','-nodes','-subj','/CN=localhost'],{stdio:'ignore'});
  const app = express();
  const web = createHttpsServer({key:readFileSync(key),cert:readFileSync(cert)},app);
  await new Promise((resolve,reject)=>{web.once('error',reject);web.listen(3100,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>web.close(resolve)));
  const origin = 'https://127.0.0.1:'+web.address().port;
  const redirectUri = origin+'/api/auth/telegram-oidc/callback';
  const fixture = await setupFixture(t,redirectUri);
  app.use(express.json());
  let enabled=true;
  app.use(createTelegramOidcRouter({getSettings:()=>enabled?({redirectUri}):undefined,discover:async()=>({configuration:fixture.configuration,redirectUri}),reserve:()=>true}));
  const {authRouter}=await import('../../server/routes/auth.js');
  app.use(authRouter);
  app.get('/api/config',(_req,res)=>res.json({tgUsername:'',smsAuthEnabled:false}));
  app.get(['/api/menu','/api/dmenu'],(_req,res)=>res.json({items:[],updatedAt:null}));
  let serveUi=false;
  app.get('/',(_req,res,next)=>serveUi?next():res.type('text').send('LOCAL FIXTURE — return to Zerno; not actual Telegram.'));
  app.use(express.static(path.resolve(import.meta.dirname,'../../public')));
  const executablePath=process.env.ZERNO_FIXTURE_CHROMIUM_PATH;
  const browser=await chromium.launch(executablePath?{executablePath,args:['--no-sandbox']}:{});
  t.after(()=>browser.close());
  const snapshot=()=>['customers','telegram_oidc_identities','tokens','bonus_grants','promos'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
  async function normalFlow({intent,subject=SUBJECT,brand='coffee',cancel=false,expectFallback=false,name='Тестовый гость', legacyLogin, beforeComplete, beforeLegacyLogin}) {
    const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844},serviceWorkers:'block'});
    try {
      await context.route('**/*',route=>[origin,fixture.issuer.origin].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
      const page=await context.newPage();
      await page.goto(origin);
      const before=snapshot();
      const result=await page.evaluate(async ({intent,brand,name})=> (await fetch('/api/auth/telegram-oidc/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({intent,brand,src:'qr',consent:true,sharePhoneConsent:true,...(intent==='register'?{name}:{})})})).json(),{intent,brand,name});
      assert.equal(new URL(result.authorizationUrl).origin,fixture.issuer.origin);
      const cookies=await context.cookies(origin);
      assert.ok(cookies.some(c=>c.name==='__Host-zerno-oidc'&&c.secure&&c.httpOnly&&c.sameSite==='Lax'));
      await page.goto(result.authorizationUrl);
      await page.getByPlaceholder('Enter any login').fill(subject);
      await page.getByPlaceholder('and password').fill('fixture-only-password');
      await page.getByRole('button',{name:'Sign-in'}).click();
      if(cancel) { await page.getByRole('link',{name:'[ Cancel ]'}).click(); }
      else { await page.getByRole('button',{name:'Continue'}).click(); }
      await page.waitForURL(u=>u.origin===origin&&u.pathname==='/'&&u.searchParams.get('oidc')===((cancel||expectFallback)?'fallback':'ready'));
      assert.deepEqual([...new URL(page.url()).searchParams.keys()].sort(),['brand','oidc']);
      assert.deepEqual(snapshot(),before,'callback does not create loyalty account/session');
      if(cancel) return {status:'cancelled'};
      if(expectFallback) return {status:'fallback'};
      await page.reload();
      if(beforeComplete) beforeComplete();
      const completion=await page.evaluate(async()=>await (await fetch('/api/auth/telegram-oidc/complete',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).json());
      if (legacyLogin) {
        if(beforeLegacyLogin) beforeLegacyLogin();
        const login = await page.evaluate(async body => {
          const response = await fetch('/api/auth/login', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
          return {status: response.status, body: await response.json()};
        }, legacyLogin);
        return {completion, login};
      }
      return completion;
    } finally {await context.close();}
  }
  const first=await normalFlow({intent:'register'});
  assert.equal(first.status,'registered'); assert.equal(first.customer.verified,1); assert.equal(first.customer.name,'Тестовый гость');
  const second=await normalFlow({intent:'login',brand:'delivery'});
  assert.equal(second.status,'signed-in'); assert.equal(second.customer.id,first.customer.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bonus_grants WHERE cid=?').get(first.customer.id).n,1);
  const repeatedRegister=await normalFlow({intent:'register',name:'Другое имя'});
  assert.equal(repeatedRegister.status,'signed-in');assert.equal(repeatedRegister.customer.name,'Тестовый гость');assert.equal(repeatedRegister.customer.id,first.customer.id);
  // A new Telegram-only guest must establish a usable fallback before a
  // staff role change revokes its guest association and sessions.
  for (const [index,role] of ['cashier','dispatch','admin'].entries()) {
    const subject='fixture-promotion-'+role, phone='+7000000040'+index;
    fixture.accounts.set(subject,phone);
    const guest=await normalFlow({intent:'register',subject});
    assert.equal(guest.status,'registered');
    const id=guest.customer.id;
    const context=await browser.newContext({ignoreHTTPSErrors:true});
    try {
      const headers={Authorization:'Bearer '+guest.token};
      const code='fixture-'+role+'-access-code';
      const original=snapshot();
      const denied=await context.request.post(origin+'/api/auth/activate',{headers,data:{code}});
      assert.equal(denied.status(),409,'role change must not strand the account');
      assert.equal((await denied.json()).code,'PIN_REQUIRED_FOR_ROLE');
      assert.deepEqual(snapshot(),original);
      assert.equal((await context.request.get(origin+'/api/me',{headers})).status(),200);
      const setup=await context.request.post(origin+'/api/auth/setup-pin',{headers,data:{pin:'1357'}});
      assert.equal(setup.status(),200);
      const accepted=await context.request.post(origin+'/api/auth/activate',{headers,data:{code}});
      assert.equal(accepted.status(),200);
      const staff=await accepted.json();
      assert.equal(staff.customer.role,role);
      assert.ok(staff.token);
      assert.equal((await context.request.get(origin+'/api/me',{headers})).status(),401);
      const login=await context.request.post(origin+'/api/auth/login',{data:{phone,pin:'1357'}});
      assert.equal(login.status(),200);
      assert.equal((await login.json()).customer.role,role);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(id).n,0);
    } finally {await context.close();}
  }
  const before=snapshot();
  fixture.accounts.set('fixture-no-phone',undefined);
  assert.equal((await normalFlow({intent:'register',subject:'fixture-no-phone',expectFallback:true})).status,'fallback');assert.deepEqual(snapshot(),before);
  const unknown=await normalFlow({intent:'login',subject:'fixture-failure'});
  assert.equal(unknown.status,'registration-required'); assert.deepEqual(snapshot(),before);
  const cancelled=await normalFlow({intent:'register',subject:'fixture-failure',cancel:true});
  assert.equal(cancelled.status,'cancelled'); assert.deepEqual(snapshot(),before);
  const conflict=await normalFlow({intent:'register',subject:'fixture-other'});
  assert.equal(conflict.status,'existing-ownership-flow'); assert.deepEqual(snapshot(),before);
  // Existing real route credentials, not synthetic session injection. A phone
  // match alone never issues a session. The user may link only after normal proof.
  const {createCustomer} = await import('../../server/domain/customers.js');
  const {hashPin} = await import('../../server/utils/security.js');
  const {authUser} = await import('../../server/middleware/auth.js');
  const {otpStore} = await import('../../server/utils/otp.js');
  const {fmtPhone} = await import('../../server/utils/phone.js');
  // Model time at the application boundary only, not at the provider's signed
  // callback. A returned, validated proof gets a fresh bounded linking window.
  for (const [index,expired] of [false,true].entries()) {
    const subject='fixture-link-window-'+index,phone='+7000000060'+index;
    fixture.accounts.set(subject,phone);
    const old=createCustomer('Существующий профиль',phone,'');
    db.prepare('UPDATE customers SET verified=1,pin=? WHERE id=?').run(hashPin('1357'),old.customer.id);
    const now=Date.now;
    try {
      const linked=await normalFlow({intent:'login',subject,legacyLogin:{phone,pin:'1357',rememberTelegram:true},
        beforeComplete:()=>{Date.now=()=>now()+240_000;},
        beforeLegacyLogin:()=>{Date.now=()=>now()+(expired?545_000:360_000);}});
      assert.equal(linked.completion.canLink,true);
      assert.equal(linked.login.status,200);
      assert.equal(linked.login.body.telegramLinked,!expired,'confirmation has its own bounded five-minute window');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(old.customer.id).n,expired?0:1);
    } finally {Date.now=now;}
  }
  for (const [index, role] of ['guest','cashier','dispatch','admin'].entries()) {
    const phone = '+7000000010'+index;
    const subject = 'fixture-existing-'+role;
    fixture.accounts.set(subject,phone);
    const old = createCustomer('Существующий профиль',phone,'');
    const id = old.customer.id;
    db.prepare('UPDATE customers SET role=?,verified=1,pin=? WHERE id=?').run(role,hashPin('1357'),id);
    const before = snapshot();
    const initial = await normalFlow({intent:'login',subject});
    assert.equal(initial.status,'existing-ownership-flow',role);
    assert.equal(initial.canLink,true,role);
    assert.deepEqual(snapshot(),before,role+' phone alone did not authorize or link');
    const wrong = await normalFlow({intent:'login',subject,legacyLogin:{phone,pin:'2468',rememberTelegram:true}});
    assert.equal(wrong.login.status,403,role);
    assert.deepEqual(snapshot(),before,role+' incorrect PIN did not authorize or link');
    const ordinary = await normalFlow({intent:'login',subject,legacyLogin:{phone,pin:'1357'}});
    assert.equal(ordinary.login.status,200,role);
    assert.equal(ordinary.login.body.telegramLinked,undefined,role);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(id).n,0);
    if(role==='admin') {
      const changed = await normalFlow({intent:'login',subject,legacyLogin:{phone,pin:'1357',rememberTelegram:true},beforeLegacyLogin:()=>{
        db.prepare("UPDATE customers SET role='guest' WHERE id=?").run(id);
        db.prepare("UPDATE customers SET role='admin' WHERE id=?").run(id);
      }});
      assert.equal(changed.login.status,200);
      assert.equal(changed.login.body.telegramLinked,false);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(id).n,0);
    }
    const useOtp = index%2===1;
    if(useOtp) assert.equal(otpStore.trySetMany([[fmtPhone(phone),{code:'8642',via:'telegram',expires:Date.now()+60_000}]]),true);
    const linked = await normalFlow({intent:'login',subject,legacyLogin:{phone,...(useOtp?{otp:'8642'}:{pin:'1357'}),rememberTelegram:true}});
    if(useOtp) assert.equal(otpStore.get(fmtPhone(phone)),undefined);
    assert.equal(linked.login.status,200,role);
    assert.equal(linked.login.body.telegramLinked,true,role);
    assert.equal(linked.login.body.customer.id,id,role);
    assert.equal(linked.login.body.customer.role,role);
    const repeat = await normalFlow({intent:'login',subject,brand:'delivery'});
    assert.equal(repeat.status,'signed-in',role);
    assert.equal(repeat.customer.id,id,role);
    assert.equal(repeat.customer.role,role);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers WHERE phone10=?').get(phone.slice(2)).n,1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bonus_grants WHERE cid=?').get(id).n,0);
    const conflictingSubject = subject+'-other';
    fixture.accounts.set(conflictingSubject,phone);
    const conflict = await normalFlow({intent:'login',subject:conflictingSubject});
    assert.equal(conflict.status,'existing-ownership-flow');
    assert.equal(conflict.canLink,undefined);
    assert.equal(conflict.token,undefined);
    // Role change revokes OIDC sessions before they could inherit new rights.
    const request = token => ({header:()=>`Bearer ${token}`});
    assert.equal(authUser(request(repeat.token)).role,role);
    const actionContext=await browser.newContext({ignoreHTTPSErrors:true});
    const bearer={Authorization:'Bearer '+repeat.token};
    const me=await actionContext.request.get(origin+'/api/me',{headers:bearer});
    assert.equal(me.status(),200);
    assert.equal((await me.json()).customer.role,role);
    const staff=await actionContext.request.get(origin+'/api/staff/pending',{headers:bearer});
    assert.equal(staff.status(),role==='guest'?403:200);
    const admin=await actionContext.request.get(origin+'/api/admin/bonuses',{headers:bearer});
    assert.equal(admin.status(),role==='admin'?200:403);
    console.log('verified role guards',role,'profile',me.status(),'staff',staff.status(),'admin',admin.status());

    let replacement;
    try {
      const changed=await actionContext.request.post(origin+'/api/auth/set-pin',{headers:{Authorization:'Bearer '+repeat.token},data:{pin:'9753'}});
      assert.equal(changed.status(),200);
      const response=await changed.json();
      assert.equal(response.telegramRelinkRequired,true);
      replacement=response.token;
      assert.ok(replacement);
      assert.equal(authUser(request(repeat.token)),null);
      assert.equal(authUser(request(replacement)).role,role);
      assert.equal(db.prepare('SELECT login_scope FROM tokens WHERE token=?').get(replacement).login_scope,'oidc:action:'+role);
    } finally {await actionContext.close();}
    db.prepare('UPDATE customers SET role=? WHERE id=?').run(role==='admin'?'guest':'admin',id);
    assert.equal(authUser(request(replacement)),null);
    assert.equal(authUser(request(repeat.token)),null);
    assert.equal(authUser(request(linked.login.body.token)).id,id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(id).n,0);

  }
  // Additional UI path uses the actual built app and actual local provider.
  // Interception is fixture transport only; never contact the official origin.
  serveUi=true;
  async function uiFlow({brand,width,height=844,subject,intent='register',cancel=false,off=false,registrationRequired=false,ownershipConflict=false,linkViaUi=false,expectedRole='guest',expectedName='Тестовый гость',promote=false}) {
  const ui = await browser.newContext({ignoreHTTPSErrors:true,viewport:{width,height},serviceWorkers:'block'});
  try {
    let nextLocal;
    await ui.addInitScript(()=>{localStorage.setItem('zt_onb','1');sessionStorage.setItem('splashDone','1');});
    await ui.route('**/*',async route=>{
      const u=new URL(route.request().url());
      if(u.origin===origin&&u.pathname==='/api/auth/telegram-oidc/start') {
        const response=await route.fetch({maxRedirects:0});
        const body=await response.json();
        nextLocal=body.authorizationUrl;
        assert.equal(new URL(nextLocal).origin,fixture.issuer.origin);
        return route.fulfill({response,json:{authorizationUrl:'https://oauth.telegram.org/auth?local_fixture=1'}});
      }
      if(u.origin==='https://oauth.telegram.org'&&u.pathname==='/auth'&&nextLocal) {
        const target=nextLocal;nextLocal=undefined;
        return route.fulfill({status:302,headers:{location:target}});
      }
      return [origin,fixture.issuer.origin].includes(u.origin)?route.continue():route.abort();
    });
    const page=await ui.newPage();
    page.on('response', r=>{const pathname=new URL(r.url()).pathname;if(pathname.startsWith('/api/auth/telegram-oidc/')) console.log('fixture HTTP',pathname,r.status());});
    page.on('pageerror',()=>console.log('fixture page error'));
    const output=process.env.ZERNO_FIXTURE_SHOTS;
    const tag=brand+'-'+width+(height===844?'':'x'+height)+'-'+intent+(cancel?'-cancel':'')+(off?'-off':'')+(registrationRequired?'-new':'')+(ownershipConflict?'-existing':'')+(linkViaUi?'-link':'')+'-'+expectedRole;
    await page.goto(origin+'/?brand='+brand+'&ref=qr');
    await page.locator('#authModal.show').waitFor();
    if(off) {await page.locator('#regTgBtn').waitFor();assert.equal(await page.locator('#regOidcBtn').isVisible(),false);assert.equal(await page.locator('#regPhone').isVisible(),true);return;}
    if(intent==='login') await page.locator('#toLogin').click();
    const cta=intent==='login'?'#loginOidcBtn':'#regOidcBtn';
    const consent=intent==='login'?'#loginOidcConsent':'#regOidcConsent';
    const phone=intent==='login'?'#logPhone':'#regPhone';
    await page.locator(cta).waitFor({state:'visible'});
    if(intent==='login') {
      assert.equal(await page.locator('#authTitle').textContent(),'Вход в профиль');
      assert.equal(await page.locator('#toReg').getAttribute('aria-pressed'),'false');
      assert.equal(await page.locator('#toLogin').getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('#regForm').isVisible(),false);
      assert.equal(await page.locator('#loginForm').isVisible(),true);
      // Allow the existing 180ms background/color transition to settle before
      // proving the selected state, not just its instantaneous first frame.
      await page.waitForFunction(()=>{
        const reg=getComputedStyle(document.getElementById('toReg'));
        const login=getComputedStyle(document.getElementById('toLogin'));
        const cta=getComputedStyle(document.getElementById('loginOidcBtn'));
        return reg.backgroundColor==='rgba(0, 0, 0, 0)'&&login.backgroundColor===cta.backgroundColor&&login.color===cta.color;
      });
    }
    assert.equal(await page.locator(consent).isChecked(),false);
    assert.equal(await page.evaluate(()=>!!window.__tgInitData),false);
    assert.equal(await page.locator('#oidcOtherMethods').textContent(),intent==='login'?'Код из Telegram или PIN':'Нет Telegram');
    if(intent==='register') assert.match(await page.locator(cta).textContent(),/Зарегистрироваться через Telegram/);
    if(output) await page.screenshot({path:path.join(output,tag+'-01-entry.png')});
    assert.equal(await page.locator(phone).isVisible(),false);
    await page.locator('#oidcOtherMethods').click();
    assert.equal(await page.locator(phone).isVisible(),true);
    if(intent==='register') {
      assert.equal(await page.locator('#regName').isVisible(),true);
      assert.equal(await page.locator('#regPin').isVisible(),true);
      assert.equal(await page.locator('#regBtn').isVisible(),true);
      assert.equal(await page.locator('#regTgBtn').isVisible(),false);
      assert.equal(await page.locator('#regManualChoice').isVisible(),false);
      assert.equal(await page.locator('#regTelegramPinHint').isVisible(),false);
    }
    assert.equal(await page.locator('#oidcOtherMethods').textContent(),intent==='login'?'К способам входа':'Выбрать способ регистрации');
    assert.equal(new URL(page.url()).origin,origin);
    if(output) await page.screenshot({path:path.join(output,tag+'-alternate.png')});
    await page.locator('#oidcOtherMethods').click();
    assert.equal(await page.locator(phone).isVisible(),false);
    assert.equal(new URL(page.url()).origin,origin);
    if(intent==='register'){
      await page.locator(cta).click();
      assert.equal(await page.locator('#regName').evaluate(e=>e===document.activeElement),true);
      await page.locator('#regName').fill('Тестовый гость');
    }
    await page.locator(cta).click();
    assert.equal(await page.locator(consent).evaluate(e=>e===document.activeElement),true);
    const row=page.locator(consent+'Row');
    assert.ok((await row.boundingBox()).height>=44);
    assert.ok((await page.locator(cta).boundingBox()).height>=44);
    assert.notEqual(await row.evaluate(e=>getComputedStyle(e).outlineStyle),'none');
    await row.locator('span').click({position:{x:4,y:4}});
    assert.equal(await page.locator(consent).isChecked(),true);
    await page.locator(consent).focus();
    await page.keyboard.press('Space');assert.equal(await page.locator(consent).isChecked(),false);
    await page.keyboard.press('Space');assert.equal(await page.locator(consent).isChecked(),true);
    await page.locator(cta).scrollIntoViewIfNeeded();
    await page.locator(cta).click();
    await page.getByPlaceholder('Enter any login').fill(subject);
    await page.getByPlaceholder('and password').fill('fixture-only-password');
    await page.getByRole('button',{name:'Sign-in'}).click();
    await page.getByRole('button',{name:'Continue'}).waitFor();
    if(output) await page.screenshot({path:path.join(output,tag+'-02-local-provider-consent.png')});
    if(cancel){await page.getByRole('link',{name:'[ Cancel ]'}).click();await page.locator('#authModal.show').waitFor();assert.equal(await page.evaluate(()=>!!window.USER_TOKEN),false);return;}
    await page.getByRole('button',{name:'Continue'}).click();
    if(registrationRequired || ownershipConflict || linkViaUi) {
      await page.locator('#authModal.show').waitFor();
      if(registrationRequired) {
        await page.locator('#regOidcBtn').waitFor({state:'visible'});
        assert.equal(await page.locator('#regName').inputValue(),'');
        assert.equal(await page.locator('#regOidcConsent').isChecked(),false);
        assert.match(await page.locator('#regOidcStatus').textContent(),/создайте профиль/);
      } else {
        await page.locator('#logPhone').waitFor({state:'visible'});
        assert.equal(await page.locator('#logPin').isVisible(),true);
        assert.equal(await page.locator('#otpBtn').isVisible(),true);
        assert.equal(await page.locator('#loginOidcBtn').isVisible(),false);
      }
      assert.equal(await page.evaluate(()=>!!window.USER_TOKEN),false);
      if(output) await page.screenshot({path:path.join(output,tag+'-03-return-choice.png')});
      if (!linkViaUi) return;
      const remember=page.locator('#loginRememberTelegram');
      await remember.waitFor({state:'visible'});
      assert.equal(await remember.isChecked(),false);
      assert.equal(await page.locator('#loginRememberTelegramHint').isVisible(),true);
      assert.equal(await page.locator('#toasts .toast').count(),0);
      const rememberRow=page.locator('#loginRememberTelegramRow');
      assert.ok((await rememberRow.boundingBox()).height>=44);
      await remember.focus();
      await rememberRow.scrollIntoViewIfNeeded();
      const box=await rememberRow.boundingBox();
      assert.ok(box.x>=0 && box.x+box.width<=width+1);
      if(output) await page.screenshot({path:path.join(output,tag+'-03-link-offer.png')});
      assert.notEqual(await rememberRow.evaluate(e=>getComputedStyle(e).outlineStyle),'none');
      await rememberRow.click();
      assert.equal(await remember.isChecked(),true);
      await page.locator('#logPin').fill('1357');
      await page.locator('#logBtn').click();
      await page.waitForFunction(role=>!!window.USER_TOKEN && window.me?.role===role,expectedRole);
      assert.equal(await page.locator('#authModal').evaluate(el=>el.classList.contains('show')),false);
      if(output) {
        await page.locator('#toasts .toast').first().waitFor({state:'hidden',timeout:8000}).catch(()=>{});
        await page.screenshot({path:path.join(output,tag+'-04-linked-profile.png')});
      }
      return;
    }
    try {await page.locator('#profileBox').waitFor({state:'visible',timeout:8000});} catch(e) {console.log('fixture post-return state',await page.evaluate(()=>({path:location.pathname,queryKeys:[...new URL(location.href).searchParams.keys()],boot:document.documentElement.getAttribute('data-staff-boot-started'),signedIn:!!window.USER_TOKEN,profile:!!window.me,auth:document.getElementById('authModal')?.classList.contains('show')})));if(output)await page.screenshot({path:path.join(output,tag+'-debug.png')});throw e;}
    assert.equal(await page.locator('#nameInput').inputValue(),expectedName);
    assert.equal(await page.evaluate(()=>window.me?.role),expectedRole);
    assert.doesNotMatch(await page.locator('#phoneLbl').textContent(),/вход по номеру/);
    assert.ok(await page.locator('#nameEditBtn').isVisible());
    assert.equal(await page.evaluate(()=>Number(window.me?.verified)),1);
    if(output) {
      await page.locator('#toasts .toast').first().waitFor({state:'hidden',timeout:8000}).catch(()=>{});
      await page.screenshot({path:path.join(output,tag+'-03-profile.png')});
    }
    if(promote) {
      const roleOutput=process.env.ZERNO_FIXTURE_ROLE_SHOTS || output;
      await page.locator('#profileSettingsBtn').click();
      await page.locator('#activateBtn').click();
      assert.equal(await page.locator('#toasts .toast').filter({hasText:'Номер подтверждён через Telegram'}).count(),0,'old success notice must not cover the staff dialog');
      await page.locator('#pinInput').fill('fixture-cashier-access-code');
      if(roleOutput) await page.screenshot({path:path.join(roleOutput,tag+'-role-before.png')});
      await page.locator('#pinGo').click();
      try { await page.locator('#setPinModal.show').waitFor({timeout:5000}); }
      catch(error) { if(roleOutput) await page.screenshot({path:path.join(roleOutput,tag+'-role-error.png')}); throw error; }
      assert.equal(await page.locator('#pinModal.show').count(),0);
      assert.equal(await page.evaluate(()=>window.me?.role),'guest');
      if(roleOutput) await page.screenshot({path:path.join(roleOutput,tag+'-role-fallback-pin.png')});
      await page.locator('#setPinInput').fill('1357');
      await page.locator('#setPinGo').click();
      await page.locator('#pinModal.show').waitFor();
      assert.equal(await page.locator('#pinInput').inputValue(),'');
      if(roleOutput) await page.screenshot({path:path.join(roleOutput,tag+'-role-retry.png')});
      await page.locator('#pinInput').fill('fixture-cashier-access-code');
      await page.locator('#pinGo').click();
      await page.waitForFunction(()=>window.me?.role==='cashier' && !!window.USER_TOKEN);
      if(roleOutput) await page.screenshot({path:path.join(roleOutput,tag+'-role-complete.png')});
    }
  } finally {await ui.close();}
  }
  let index=4;
  for(const brand of ['coffee','delivery']) for(const width of [320,390]) {
    const subject='fixture-ui-'+brand+'-'+width;fixture.accounts.set(subject,'+7000000000'+index++);
    await uiFlow({brand,width,subject});
  }
  await uiFlow({brand:'delivery',width:320,subject:'fixture-ui-delivery-320',intent:'login'});
  const priorCancel=snapshot();await uiFlow({brand:'coffee',width:390,subject:'fixture-ui-coffee-390',cancel:true});assert.deepEqual(snapshot(),priorCancel);
  const beforeNewLogin=snapshot();fixture.accounts.set('fixture-ui-new-login','+70000000008');
  await uiFlow({brand:'delivery',width:320,subject:'fixture-ui-new-login',intent:'login',registrationRequired:true});assert.deepEqual(snapshot(),beforeNewLogin);
  await uiFlow({brand:'coffee',width:390,subject:'fixture-other',intent:'login',ownershipConflict:true});assert.deepEqual(snapshot(),beforeNewLogin);
  // Actual application UI and real server PIN route; all four roles link
  // voluntarily and then open on a fresh browser without a second PIN.
  for (const [index,role] of ['guest','cashier','dispatch','admin'].entries()) {
    const phone = '+7000000020'+index;
    const subject = 'fixture-ui-legacy-'+role;
    fixture.accounts.set(subject,phone);
    const account = createCustomer('Существующий профиль',phone,'');
    const id = account.customer.id;
    db.prepare('UPDATE customers SET role=?,verified=1,pin=? WHERE id=?').run(role,hashPin('1357'),id);
    const brand=index%2===0?'coffee':'delivery';
    const width=index%2===0?320:390;
    await uiFlow({brand,width,subject,intent:'login',linkViaUi:true,expectedRole:role});
    assert.equal(db.prepare('SELECT role_at_link FROM telegram_oidc_identities WHERE customer_id=?').get(id)?.role_at_link,role);
    await uiFlow({brand:brand==='coffee'?'delivery':'coffee',width:width===320?390:320,subject,intent:'login',expectedRole:role,expectedName:'Существующий профиль'});
    await uiFlow({brand,width:667,height:375,subject,intent:'login',expectedRole:role,expectedName:'Существующий профиль'});
    // Reset of a pre-existing PIN revokes the OIDC association, not the profile or its role.
    db.prepare('UPDATE customers SET pin=? WHERE id=?').run(hashPin('9753'),id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM telegram_oidc_identities WHERE customer_id=?').get(id).n,0);
    serveUi=false;
    const revoked = await normalFlow({intent:'login',subject});
    serveUi=true;
    assert.equal(revoked.status,'existing-ownership-flow');
    assert.equal(revoked.token,undefined);
    assert.equal(db.prepare('SELECT role FROM customers WHERE id=?').get(id).role,role);
  }
  for (const [index,brand] of ['coffee','delivery'].entries()) {
    const phone = '+7000000030'+index;
    const subject = 'fixture-landscape-link-'+brand;
    fixture.accounts.set(subject,phone);
    const account = createCustomer('Существующий профиль',phone,'');
    const role=index===0?'guest':'admin';
    db.prepare('UPDATE customers SET role=?,verified=1,pin=? WHERE id=?').run(role,hashPin('1357'),account.customer.id);
    await uiFlow({brand,width:667,height:375,subject,intent:'login',linkViaUi:true,expectedRole:role});
    assert.equal(db.prepare('SELECT role_at_link FROM telegram_oidc_identities WHERE customer_id=?').get(account.customer.id)?.role_at_link,role);
  }
  for(const [index,[brand,width,height]] of [['coffee',320,844],['delivery',390,844],['coffee',667,375],['delivery',667,375]].entries()) {
    const subject='fixture-ui-promote-'+index;
    fixture.accounts.set(subject,'+7000000050'+index);
    await uiFlow({brand,width,height,subject,promote:true});
  }
  enabled=false;await uiFlow({brand:'coffee',width:320,off:true});

});
