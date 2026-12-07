import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function fixture(file) {
  const elements = new Map(), pending = [], events = new Map(), toasts = [], intervals = new Map();
  function node(selector) {
    const id = selector.replace(/^#/, '');
    if (!elements.has(id)) elements.set(id, {
      checked: false, disabled: false, hidden: false, textContent: '', value: '',
      classList: { add() {}, remove() {}, toggle() {} },
    });
    return elements.get(id);
  }
  const customer = { id: 'A', role: 'admin', notify_tg: 1, notify_web: 1 };
  let subscription = { toJSON: () => ({ endpoint: 'https://push.invalid/device' }) };
  let getSubscription = async () => subscription;
  const reg = { pushManager: { getSubscription: () => getSubscription(), subscribe: async () => subscription } };
  const store = new Map([['zt_user','token-a']]);
  const context = createContext({
    $: node, document: { getElementById: id => id === 'pushHint' ? elements.get(id) || null : node(id), visibilityState: 'visible', addEventListener() {} }, console,
    USER_TOKEN: 'token-a', __authSessionRevision: 1, me: customer,
    Notification: { permission: 'granted' }, PushManager: {},
    navigator: { userAgent: 'Chrome', serviceWorker: { ready: Promise.resolve(reg), addEventListener() {} } },
    matchMedia: () => ({ matches: false }), localStorage: { getItem: key => store.get(key) || null, setItem: (key,v) => store.set(key,v) },
    setTimeout() { return 1; }, clearTimeout() {}, setInterval(fn, ms) { intervals.set(ms, fn); return ms; }, clearInterval() {}, addEventListener() {}, confirm: () => true,
    toast: msg => toasts.push(msg),
    ztBus: { on(event, handler) { if (!events.has(event)) events.set(event, []); events.get(event).push(handler); } },
    api(path, options) { return new Promise((resolve, reject) => pending.push({ path, options, resolve, reject })); },
  });
  context.window = context;
  runInContext(readFileSync(new URL('../../public/app/core/' + file, import.meta.url), 'utf8'), context);
  return { context, node, pending, toasts, pollProfile() { return intervals.get(45000)(); }, loadLive() { runInContext(readFileSync(new URL('../../public/app/live.js', import.meta.url), 'utf8'), context); }, setSubscriptionGetter(fn) { getSubscription = fn; },
    switchAccount() {
      context.USER_TOKEN = 'token-b'; context.__authSessionRevision++;
      context.me = { id: 'B', role: 'admin', notify_tg: 1, notify_web: 1 };
      for (const fn of events.get('auth:user-changed') || []) fn();
    }
  };
}
const turn = () => new Promise(resolve => setImmediate(resolve));

test('notification preference save serializes both controls', async () => {
  const f = fixture('notify.js');
  const first = f.context.applyNotify(false, true);
  assert.equal(f.node('ntTg2').disabled, true);
  assert.equal(f.node('ntWeb2').disabled, true);
  const second = f.context.applyNotify(false, false);
  assert.equal(f.pending.length, 1);
  f.pending[0].resolve({ customer: { id: 'A', notify_tg: 0, notify_web: 1 } });
  await Promise.all([first, second]);
  assert.equal(f.context.me.notify_web, 1);
  assert.equal(f.node('ntTg2').disabled, false);
});

test('notification response from previous session never mutates current account', async () => {
  const f = fixture('notify.js');
  const first = f.context.applyNotify(false, false);
  f.switchAccount();
  f.pending[0].resolve({ customer: { id: 'A', notify_tg: 0, notify_web: 0 } });
  await first;
  assert.equal(f.context.me.id, 'B');
  assert.equal(f.context.me.notify_tg, 1);
  assert.equal(f.context.me.notify_web, 1);
  assert.equal(f.toasts.length, 0);
});

test('ambiguous preference write reads server state rather than claiming success', async () => {
  const f = fixture('notify.js');
  const first = f.context.applyNotify(false, false);
  f.pending[0].reject(new Error('response lost'));
  await turn();
  assert.equal(f.pending[1]?.path, '/me');
  f.pending[1].resolve({ customer: { id: 'A', notify_tg: 0, notify_web: 0 } });
  await first;
  assert.equal(f.context.me.notify_tg, 0);
  assert.equal(f.node('ntTg2').checked, false);
  assert.equal(f.node('ntTg2').disabled, false);
  assert.ok(f.toasts.every(msg => !msg.includes('сохранены:')));
});

test('push refresh ignores lookup completed under an old account', async () => {
  const f = fixture('push-ui.js');
  let release;
  f.setSubscriptionGetter(() => new Promise(resolve => { release = resolve; }));
  f.context.refreshPushBtn();
  await turn();
  f.switchAccount();
  release({ toJSON: () => ({ endpoint: 'https://push.invalid/device' }) });
  await turn();
  assert.equal(f.pending.length, 0);
});

test('failed browser push registration keeps retry button visible', async () => {
  const f = fixture('push-ui.js');
  f.context.refreshPushBtn();
  await turn();
  assert.equal(f.pending[0]?.path, '/push/subscribe');
  f.pending[0].reject(new Error('offline'));
  await turn();
  assert.equal(f.node('pushBtn').hidden, false);
});

test('admin broadcast is single-flight across both send actions', async () => {
  const f = fixture('push-ui.js');
  f.node('pushText').value = 'Test';
  const first = f.node('pushSend').onclick();
  const second = f.node('pushHoursSend').onclick();
  const count = f.pending.length;
  for (const request of f.pending) request.resolve({ ok: true, recipients: 1 });
  await Promise.all([first, second]);
  assert.equal(count, 1);
  assert.equal(f.node('pushSend').disabled, false);
});

test('unconfirmed write and failed reconciliation lock preferences until explicit retry succeeds', async () => {
  const f = fixture('notify.js');
  const first = f.context.applyNotify(false, false);
  f.pending[0].reject(new Error('response lost'));
  await turn();
  f.pending[1].reject(new Error('offline')); await first;
  assert.equal(f.node('notifySettingsStatus').hidden, false);
  assert.equal(f.node('notifySettingsRetry').hidden, false);
  assert.equal(f.node('ntWeb2').disabled, true);
  await f.context.applyNotify(true, true);
  assert.equal(f.pending.length, 2);
  const retry = f.context.refreshNotifySettings();
  f.pending[2].resolve({ customer: { id: 'A', notify_tg: 0, notify_web: 1 } }); await retry;
  assert.equal(f.node('notifySettingsStatus').hidden, true);
  assert.equal(f.node('ntWeb2').disabled, false);
  assert.equal(f.node('ntTg2').checked, false);
});

test('older live profile response cannot overwrite a completed preference write', async () => {
  const f = fixture('notify.js');
  f.loadLive();
  const old = f.pollProfile();
  const save = f.context.applyNotify(false, false);
  f.pending[1].resolve({ customer: { id: 'A', notify_tg: 0, notify_web: 0 } }); await save;
  f.pending[0].resolve({ customer: { id: 'A', notify_tg: 1, notify_web: 1 } }); await old;
  assert.equal(f.context.me.notify_web, 0);
  assert.equal(f.node('ntWeb2').checked, false);
});
