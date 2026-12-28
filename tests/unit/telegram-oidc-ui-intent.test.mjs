import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function node() {
  const events = new Map(), attributes = new Map(), classes = new Set();
  return {
    style: {}, value: '', checked: false, hidden: false, disabled: false,
    classList: {
      add: key => classes.add(key),
      remove: key => classes.delete(key),
      contains: key => classes.has(key),
      toggle(key, force) {
        const next = force === undefined ? !classes.has(key) : !!force;
        if (next) classes.add(key); else classes.delete(key);
        return next;
      }
    },
    setAttribute: (key, value) => attributes.set(key, String(value)),
    getAttribute: key => attributes.get(key) ?? null,
    removeAttribute: key => attributes.delete(key),
    addEventListener: (key, fn) => events.set(key, fn),
    click() { return this.onclick ? this.onclick() : events.get('click')?.(); },
    focus() {}, querySelector: () => null, contains: () => false
  };
}

function storage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key)
  };
}

async function fixture() {
  const controls = new Map([
    'authModal','regForm','loginForm','toReg','toLogin','authTitle',
    'regName','regOidcConsent','regOidcBtn','regOidcConsentRow','loginOidcConsent',
    'loginOidcBtn','loginOidcConsentRow','oidcOtherMethods','regOidcStatus','loginOidcStatus'
  ].map(id => [id, node()]));
  const listeners = new Map(), pending = [], navigations = [];
  const context = createContext({
    URL, URLSearchParams, setTimeout: () => 1, clearTimeout() {},
    localStorage: storage(), sessionStorage: storage(),
    location: { search: '', assign: url => navigations.push(url) },
    document: {
      getElementById: id => controls.get(id) ?? null,
      querySelector: () => null,
      addEventListener(key, fn) {
        const handlers = listeners.get(key) ?? [];
        handlers.push(fn); listeners.set(key, handlers);
      }
    },
    brand: 'coffee',
    fetch(url, options) {
      if (url.endsWith('/status')) return Promise.resolve({ ok: true, json: async () => ({ available: true }) });
      assert.match(url, /\/start$/);
      return new Promise(resolve => pending.push({ resolve, body: JSON.parse(options.body) }));
    }
  });
  context.window = context;
  for (const path of ['core/auth.js', 'core/telegram-oidc.js']) {
    runInContext(readFileSync(new URL('../../public/app/' + path, import.meta.url), 'utf8'), context);
  }
  for (const callback of listeners.get('DOMContentLoaded')) callback();
  context.openAuth(false);
  await new Promise(setImmediate);
  const control = id => controls.get(id);
  control('regName').value = 'Гость';
  control('regOidcConsent').checked = true;
  return { context, control, pending, navigations };
}

const url = 'https://oauth.telegram.org/auth?fixture=ui-intent';
function complete(request, ok = true) {
  request.resolve({ ok, json: async () => ({ authorizationUrl: url }) });
}

for (const [label, transition] of [
  ['switch to login', ({ control }) => control('toLogin').click()],
  ['switch away and back', ({ control }) => { control('toLogin').click(); control('toReg').click(); }],
  ['close and reopen', ({ context }) => { context.closeAuth(); context.openAuth(false); }],
  ['switch methods and return', ({ control }) => { control('oidcOtherMethods').click(); control('oidcOtherMethods').click(); }]
]) {
  test('stale Telegram start cannot navigate after ' + label, async () => {
    const f = await fixture();
    const started = f.control('regOidcBtn').click();
    assert.equal(f.pending.length, 1);
    assert.equal(f.pending[0].body.intent, 'register');
    transition(f);
    complete(f.pending[0]);
    await started;
    assert.deepEqual(f.navigations, []);
    assert.equal(f.context.sessionStorage.getItem('zt_oidc_return_intent'), null);
    assert.equal(f.control('regOidcBtn').disabled, false);
    assert.equal(f.control('regOidcBtn').getAttribute('aria-busy'), null);
    assert.equal(f.context.__authPendingOperations, 0);
  });
}

test('unchanged explicit Telegram registration still navigates once', async () => {
  const f = await fixture();
  const started = f.control('regOidcBtn').click();
  assert.equal(f.pending.length, 1);
  complete(f.pending[0]);
  await started;
  assert.deepEqual(f.navigations, [url]);
  assert.equal(f.context.sessionStorage.getItem('zt_oidc_return_intent'), 'register');
});

test('obsolete Telegram start failure does not display a warning in the new intent', async () => {
  const f = await fixture();
  const started = f.control('regOidcBtn').click();
  f.control('toLogin').click();
  complete(f.pending[0], false);
  await started;
  assert.equal(f.control('regOidcStatus').textContent, '');
  assert.equal(f.control('regOidcStatus').hidden, true);
});

test('after an old registration settles, the chosen login can start normally', async () => {
  const f = await fixture();
  const first = f.control('regOidcBtn').click();
  f.control('toLogin').click();
  complete(f.pending[0]);
  await first;
  assert.deepEqual(f.navigations, []);
  f.control('loginOidcConsent').checked = true;
  const second = f.control('loginOidcBtn').click();
  assert.equal(f.pending.length, 2);
  assert.equal(f.pending[1].body.intent, 'login');
  complete(f.pending[1]);
  await second;
  assert.deepEqual(f.navigations, [url]);
  assert.equal(f.context.sessionStorage.getItem('zt_oidc_return_intent'), 'login');
});

test('current Telegram start failure still shows the fallback warning', async () => {
  const f = await fixture();
  const started = f.control('regOidcBtn').click();
  complete(f.pending[0], false);
  await started;
  assert.match(f.control('regOidcStatus').textContent, /Telegram Login недоступен/);
  assert.equal(f.control('regOidcStatus').hidden, false);
  assert.deepEqual(f.navigations, []);
});

test('a current login click while an obsolete registration settles gives feedback and can retry', async () => {
  const f = await fixture();
  const first = f.control('regOidcBtn').click();
  f.control('toLogin').click();
  f.control('loginOidcConsent').checked = true;
  await f.control('loginOidcBtn').click();
  assert.equal(f.pending.length, 1);
  assert.equal(f.control('loginOidcStatus').hidden, false);
  assert.match(f.control('loginOidcStatus').textContent, /предыдущего запроса/);
  complete(f.pending[0]);
  await first;
  assert.deepEqual(f.navigations, []);
  const second = f.control('loginOidcBtn').click();
  assert.equal(f.pending.length, 2);
  assert.equal(f.control('loginOidcStatus').hidden, true);
  complete(f.pending[1]);
  await second;
  assert.deepEqual(f.navigations, [url]);
  assert.equal(f.context.__authPendingOperations, 0);
});
