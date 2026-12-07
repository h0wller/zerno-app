import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

function fixture(file, storage = new Map()) {
  const elements = new Map(), pending = [], toasts = [], events = new Map();
  function node(selector) {
    const id = selector.replace(/^#/, '');
    if (!elements.has(id)) {
      const classes = new Set(), listeners = {};
      elements.set(id, {
        value: '', innerHTML: '', textContent: '', hidden: false, disabled: false, style: {}, dataset: {}, listeners,
        classList: { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x), toggle() {} },
        addEventListener(event, fn) { listeners[event] = fn; },
        querySelector: node, querySelectorAll: () => [], closest: node, focus() {}, select() {}, setAttribute() {}, replaceChildren() {},
        insertAdjacentHTML(_, html) { this.innerHTML += html; },
        showModal() { this.open = true; }, close() { this.open = false; this.listeners.close?.(); }, open: false,
      });
    }
    return elements.get(id);
  }
  const context = createContext({
    $: node, document: { getElementById: id => ['tickerTrack','brandMark','brandSeg'].includes(id) ? null : node(id), querySelector: () => null, querySelectorAll: () => [], documentElement: { getAttribute: () => 'admin' }, body: node('body'), addEventListener() {} },
    URLSearchParams, location: { search: "" }, encodeURIComponent, esc: String, fmt: String, clone: x => JSON.parse(JSON.stringify(x)), crypto: webcrypto,
    sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key) },
    me: { id: 'admin', role: 'admin', name: 'Admin' }, USER_TOKEN: 'token', __authSessionRevision: 1,
    brand: 'coffee', mode: 'admin', MENU: [], DMENU: [], canToggleStopList: () => true, CATS: [{ id: 'coffee', e: '', l: 'Coffee' }],
    edit: null, editMode: false, cat: '', query: '', dcat: '', syncOverlay() {}, renderZone() {}, renderRail() {},
    renderMenu() {}, renderDeliveryMenu() {}, loadMenu: async () => {}, loadDelivery: async () => {},
    closeEditor() { node('emModal').classList.remove('show'); },
    ztBus: { on(event, fn) { if (!events.has(event)) events.set(event, []); events.get(event).push(fn); }, emit(event, value) { for (const fn of events.get(event) || []) fn(value); } },
    setTimeout() {}, refreshPushBtn() {}, renderBonus() {}, renderProfile() {}, confetti() {}, fmtTs: String, toast: msg => toasts.push(msg), confirm: () => true, loadPromos: async () => {},
    api(path, options) { return new Promise((resolve, reject) => pending.push({ path, options, resolve, reject })); },
  });
  context.window = context;
  runInContext(readFileSync(new URL('../../public/app/core/admin-intent.js', import.meta.url), 'utf8'), context);
  runInContext(readFileSync(new URL('../../public/app/' + file, import.meta.url), 'utf8'), context);
  return { context, node, pending, toasts };
}
function reviews(comment, cursor = null) {
  return { reviews: [{ id: comment, comment, rating: 5, order_no: 1 }], summary: {}, nextCursor: cursor, hasMore: !!cursor };
}

test('new review filter replaces an in-flight query; old results cannot overwrite it', async () => {
  const f = fixture('core/dash-reviews.js');
  const first = f.context.loadOrderReviews();
  f.node('dashReviewRating').value = '5';
  const second = f.context.loadOrderReviews();
  assert.equal(f.pending.length, 2);
  assert.match(f.pending[1].path, /rating=5/);
  f.pending[1].resolve(reviews('new-result')); await second;
  f.pending[0].resolve(reviews('old-result')); await first;
  assert.match(f.node('dashReviewList').innerHTML, /new-result/);
  assert.doesNotMatch(f.node('dashReviewList').innerHTML, /old-result/);
});

test('late review details cannot replace a newly opened order', async () => {
  const f = fixture('core/dash-reviews.js');
  const first = f.context.openReviewDetails('A');
  f.node('dashReviewDetailDialog').close();
  const second = f.context.openReviewDetails('B');
  f.pending[1].resolve({ review: { comment: 'second-order', rating: 5 }, order: { no: 2 } }); await second;
  f.pending[0].resolve({ review: { comment: 'first-order', rating: 1 }, order: { no: 1 } }); await first;
  assert.match(f.node('dashReviewDetailContent').innerHTML, /second-order/);
  assert.doesNotMatch(f.node('dashReviewDetailContent').innerHTML, /first-order/);
});

test('review pagination does not mix a previous cursor with edited filters', async () => {
  const f = fixture('core/dash-reviews.js');
  const first = f.context.loadOrderReviews();
  f.pending[0].resolve(reviews('page-one', { beforeAt: '2026-12-01', beforeId: 'old' })); await first;
  f.node('dashReviewRating').value = '2';
  const next = f.context.loadOrderReviews(false);
  assert.equal(f.pending.length, 2);
  assert.match(f.pending[1].path, /rating=2/);
  assert.doesNotMatch(f.pending[1].path, /beforeId/);
  f.pending[1].resolve(reviews('filtered')); await next;
  assert.doesNotMatch(f.node('dashReviewList').innerHTML, /page-one/);
});

test('bonus settings cannot be saved before a successful load or after a failed reload', async () => {
  const f = fixture('core/promo.js');
  assert.equal(f.node('bzSave').disabled, true);
  await f.node('bzSave').onclick();
  assert.equal(f.pending.length, 0);
  const loading = f.context.loadBonuses();
  f.pending[0].resolve({ kinds: {}, days: 30 }); await loading;
  assert.equal(f.node('bzSave').disabled, false);
  const failed = f.context.loadBonuses();
  f.pending[1].reject(new Error('offline')); await failed;
  assert.equal(f.node('bzSave').disabled, true);
  await f.node('bzSave').onclick();
  assert.equal(f.pending.length, 2);
});

test('duplicate promo toggle is blocked and failure is visible', async () => {
  const f = fixture('core/promo.js');
  const target = { dataset: { pt: 'promo-a' }, disabled: false };
  const event = { target: { closest: s => s === '[data-pt]' ? target : null } };
  const a = f.node('pmList').listeners.click(event), b = f.node('pmList').listeners.click(event);
  const results = Promise.allSettled([a,b]);
  const count = f.pending.length;
  for (const request of f.pending) request.reject(new Error('offline'));
  await results;
  assert.equal(count, 1);
  assert.ok(f.toasts.some(t => /offline/.test(t)));
});

test('double click on menu save creates one item only', async () => {
  const f = fixture('menu-editor.js');
  f.context.openEditor();
  f.node('emName').value = 'New dish';
  const a = f.node('emSave').onclick(), b = f.node('emSave').onclick();
  const count = f.pending.length;
  for (const request of f.pending) request.resolve({ ok: true, id: 'new-dish' });
  await Promise.all([a,b]);
  assert.equal(count, 1);
});

test('profile save is single flight and cannot apply a previous account response', async () => {
  const f = fixture('profile.js');
  f.node('nameEditBtn').listeners.click();
  f.node('nameInput').value = 'New name';
  const first = f.context.saveProfileName(), second = f.context.saveProfileName();
  const count = f.pending.length;
  f.context.USER_TOKEN = 'other-token';
  f.context.__authSessionRevision++;
  f.context.me = { id: 'other', name: 'Other', role: 'guest' };
  for (const request of f.pending) request.resolve({ customer: { id: 'admin', name: 'New name', role: 'admin' } });
  await Promise.all([first,second]);
  assert.equal(count, 1);
  assert.equal(f.context.me.id, 'other');
});

test('weekly promotion cannot be saved before loading valid configuration', async () => {
  const f = fixture('core/promo.js');
  assert.equal(f.node('wpSave').disabled, true);
  assert.equal(f.node('pmSave').disabled, true);
  await f.node('wpSave').onclick();
  await f.node('pmSave').onclick();
  assert.equal(f.pending.length, 0);
});

test('weekly promo save locks both actions and failed write requires reloading configuration', async () => {
  const f = fixture('core/promo.js');
  f.node('promoModal').classList.add('show');
  const load = f.context.loadWeekPromo();
  assert.equal(f.pending[0]?.path, '/admin/weekpromo');
  f.pending[0].resolve({ weekPromo: null, pizzaMonth: null }); await load;
  f.node('wpText').value = 'New gift';
  const first = f.node('wpSave').onclick(), second = f.node('pmSave').onclick();
  assert.equal(f.pending.length, 2);
  f.pending[1].reject(new Error('offline')); await Promise.all([first,second]);
  assert.equal(f.node('wpSave').disabled, true);
  assert.equal(f.node('pmSave').disabled, true);
});

test('late guest promo response cannot change another account', async () => {
  const f = fixture('core/promo.js');
  f.node('promoInput').value = 'ABC';
  const first = f.node('promoBtn').onclick(), second = f.node('promoBtn').onclick();
  const count = f.pending.length;
  f.context.USER_TOKEN = 'other-token';
  f.context.__authSessionRevision++;
  f.context.me = { id: 'other', name: 'Other', role: 'guest' };
  for (const request of f.pending) request.resolve({ customer: { id: 'admin', name: 'Admin' }, msg: 'Applied' });
  await Promise.all([first,second]);
  assert.equal(count, 1);
  assert.equal(f.context.me.id, 'other');
});

for (const brand of ['coffee', 'delivery']) {
  test(brand + ' stop-list sends only availability and serializes repeated toggle attempts', async () => {
    const f = fixture('core/catalog.js');
    const product = { id: 'item', name: 'Dish', price: 500, on: 1 };
    f.context.brand = brand;
    f.context.MENU = [product];
    f.context.DMENU = [product];
    const file = brand === 'coffee' ? 'menu.js' : 'delivery.js';
    const source = readFileSync(new URL('../../public/app/' + file, import.meta.url), 'utf8');
    const start = source.indexOf(brand === 'coffee'
      ? "$('#grid').addEventListener('change', async"
      : "$('#deliveryGrid').addEventListener('change', async");
    assert.ok(start >= 0);
    const endMarker = brand === 'coffee' ? '\n});' : '\n}, true);';
    const end = source.indexOf(endMarker, start);
    assert.ok(end > start);
    runInContext(source.slice(start, end + endMarker.length), f.context);
    const handler = f.node(brand === 'coffee' ? 'grid' : 'deliveryGrid').listeners.change;
    const input = { dataset: { onoff: 'item' }, checked: false, disabled: false };
    const event = { target: { closest: () => input }, stopPropagation() {} };
    const first = handler(event);
    const wasDisabled = input.disabled;
    input.checked = true;
    const second = handler(event);
    const count = f.pending.length;
    const body = JSON.parse(JSON.stringify(f.pending[0].options.body));
    for (const request of f.pending) request.resolve({ ok: true, id: 'item', on: 0 });
    await Promise.all([first,second]);
    assert.deepEqual(body, { on: 0 });
    assert.equal(wasDisabled, true);
    assert.equal(count, 1);
    assert.equal(product.on, 0);
  });
}

test('menu creation retry survives reopening and uses the exact original payload and UUID', async () => {
  const storage = new Map();
  const first = fixture('menu-editor.js', storage);
  first.context.openEditor();
  first.node('emName').value = 'New dish';
  const save = first.node('emSave').onclick();
  const original = JSON.parse(JSON.stringify(first.pending[0].options.body));
  assert.match(original.operation_id, /^[a-f0-9-]{36}$/);
  first.pending[0].reject(new Error('offline')); await save;
  assert.equal(first.node('emSave').textContent, 'Повторить создание');
  const second = fixture('menu-editor.js', storage);
  second.context.openEditor();
  assert.equal(second.node('emName').value, 'New dish');
  second.node('emName').value = 'Changed name';
  await second.node('emSave').onclick();
  assert.equal(second.pending.length, 0);
  second.context.openEditor();
  const retry = second.node('emSave').onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(second.pending[0].options.body)), original);
  second.pending[0].resolve({ ok: true, id: 'existing-dish', replayed: true }); await retry;
  assert.equal(second.context.adminIntent.read('menu-create:coffee'), null);
});

test('promotion retry restores original settings and does not create a fresh notification intent', async () => {
  const storage = new Map();
  const a = fixture('core/promo.js', storage);
  const loaded = a.context.loadWeekPromo();
  a.pending[0].resolve({ weekPromo: null, pizzaMonth: { name: 'Disabled', on: false } }); await loaded;
  assert.equal(a.node('pmName').value, 'Disabled');
  assert.equal(a.node('pmOn').checked, false);
  a.node('wpText').value = 'Gift'; a.node('wpPush').checked = true;
  const save = a.node('wpSave').onclick();
  const original = JSON.parse(JSON.stringify(a.pending[1].options.body));
  a.pending[1].reject(new Error('response lost')); await save;
  const b = fixture('core/promo.js', storage);
  const load = b.context.loadWeekPromo();
  b.pending[0].resolve({ weekPromo: null, pizzaMonth: null }); await load;
  assert.equal(b.node('wpText').value, 'Gift');
  assert.equal(b.node('wpPush').checked, true);
  assert.equal(b.node('pmSave').disabled, true);
  const retry = b.node('wpSave').onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(b.pending[1].options.body)), original);
  b.pending[1].resolve({ ok: true, replayed: true }); await retry;
  assert.equal(b.context.adminIntent.read('week-promo'), null);
});

test('promo list keeps newest response and clears private rows when session changes', async () => {
  const f = fixture('admin-extra.js');
  f.node('promoModal').classList.add('show');
  const first = f.context.loadPromos(), second = f.context.loadPromos();
  assert.equal(f.pending.length, 2);
  f.pending[1].resolve({ promos: [{ id: 'B', code: 'NEW_CODE', kind: 'stamp', value: 1 }] }); await second;
  f.pending[0].resolve({ promos: [{ id: 'A', code: 'OLD_CODE', kind: 'stamp', value: 1 }] }); await first;
  assert.match(f.node('pmList').innerHTML, /NEW_CODE/);
  assert.doesNotMatch(f.node('pmList').innerHTML, /OLD_CODE/);
  f.context.me = { id: 'guest', role: 'guest' }; f.context.__authSessionRevision++;
  f.context.ztBus.emit('auth:user-changed');
  assert.doesNotMatch(f.node('pmList').innerHTML, /NEW_CODE/);
});

test('failed promo list load shows an explicit error rather than an empty success state', async () => {
  const f = fixture('admin-extra.js');
  f.node('promoModal').classList.add('show');
  const load = f.context.loadPromos();
  f.pending[0].reject(new Error('offline')); await load;
  assert.match(f.node('pmList').innerHTML, /Не удалось/);
});

test('subscribers late response from old session cannot overwrite current report', async () => {
  const f = fixture('core/dash.js');
  f.node('dashModal').classList.add('show');
  const old = f.context.loadSubs();
  f.context.me = { id: 'next', role: 'admin' }; f.context.__authSessionRevision++;
  f.context.ztBus.emit('auth:user-changed');
  f.node('dashModal').classList.add('show');
  const fresh = f.context.loadSubs();
  f.pending[1].resolve({ subs: [{ name: 'NEW_SUB', phone: '22' }], tg: [] }); await fresh;
  f.pending[0].resolve({ subs: [{ name: 'OLD_SUB', phone: '11' }], tg: [] }); await old;
  assert.match(f.node('pushSubs').innerHTML, /NEW_SUB/);
  assert.doesNotMatch(f.node('pushSubs').innerHTML, /OLD_SUB/);
});

test('coffee report cache and in-flight response are scoped to the current account', async () => {
  const f = fixture('core/dash.js');
  f.node('dashModal').classList.add('show');
  f.node('dashCoffeeMonth').value = '2026-12';
  const first = f.context.loadCoffeeStats();
  f.pending[0].resolve({ total: 1 });
  f.pending[1].resolve({ month: '2026-12', items: [{ name: 'OLD_REPORT', qty: 1 }] });
  await first;
  f.context.me = { id: 'next', role: 'admin' }; f.context.__authSessionRevision++;
  f.context.ztBus.emit('auth:user-changed');
  assert.doesNotMatch(f.node('dashTop').innerHTML, /OLD_REPORT/);
  f.node('dashModal').classList.add('show');
  const fresh = f.context.loadCoffeeStats();
  assert.equal(f.pending.length, 4);
  f.pending[2].resolve({ total: 2 });
  f.pending[3].resolve({ month: '2026-12', items: [{ name: 'NEW_REPORT', qty: 1 }] });
  await fresh;
  assert.match(f.node('dashTop').innerHTML, /NEW_REPORT/);
});

test('delivery report permits a new account request and discards the old response', async () => {
  const f = fixture('core/dash-orders.js');
  f.node('dashModal').classList.add('show');
  const first = f.context.loadOrdersStats();
  f.context.me = { id: 'next', role: 'admin' }; f.context.__authSessionRevision++;
  f.context.ztBus.emit('auth:user-changed');
  f.node('dashModal').classList.add('show');
  const fresh = f.context.loadOrdersStats();
  assert.equal(f.pending.length, 2);
  f.pending[1].resolve({ week: { guest: { top: [{ name: 'NEW_ORDERS', qty: 1 }] } } }); await fresh;
  f.pending[0].resolve({ week: { guest: { top: [{ name: 'OLD_ORDERS', qty: 1 }] } } }); await first;
  assert.match(f.node('dashOrders').innerHTML, /NEW_ORDERS/);
  assert.doesNotMatch(f.node('dashOrders').innerHTML, /OLD_ORDERS/);
});

test('promo creation is single flight and preserves a newer code typed while saving', async () => {
  const f = fixture('core/promo.js');
  f.node('promoModal').classList.add('show');
  f.node('pmCode').value = 'FIRST';
  const first = f.node('pmCreate').onclick();
  const disabled = f.node('pmCreate').disabled;
  const duplicate = f.node('pmCreate').onclick();
  const count = f.pending.length;
  f.node('pmCode').value = 'NEXT';
  for (const request of f.pending) request.resolve({ ok: true });
  await Promise.all([first, duplicate]);
  assert.equal(count, 1);
  assert.equal(disabled, true);
  assert.equal(f.node('pmCode').value, 'NEXT');
  assert.equal(f.node('pmCreate').disabled, false);
});

test('old promo creation cannot clear or unlock a new administrator form', async () => {
  const f = fixture('core/promo.js');
  f.node('promoModal').classList.add('show');
  f.node('pmCode').value = 'OLD';
  const old = f.node('pmCreate').onclick();
  f.context.me = { id: 'next', role: 'admin' };
  f.context.USER_TOKEN = 'next-token';
  f.context.__authSessionRevision++;
  f.context.ztBus.emit('auth:user-changed');
  f.node('promoModal').classList.add('show');
  f.node('pmCode').value = 'NEW';
  const fresh = f.node('pmCreate').onclick();
  assert.equal(f.pending.length, 2);
  f.pending[0].resolve({ ok: true }); await old;
  const afterOld = { code: f.node('pmCode').value, disabled: f.node('pmCreate').disabled, toasts: f.toasts.length };
  f.pending[1].resolve({ ok: true }); await fresh;
  assert.deepEqual(afterOld, { code: 'NEW', disabled: true, toasts: 0 });
  assert.equal(f.node('pmCode').value, '');
  assert.equal(f.node('pmCreate').disabled, false);
});

for (const kind of ['week', 'bonus']) {
  for (const reopen of [true, false]) {
    test(kind + ' settings reconcile after a save settles only if the modal has reopened: ' + reopen, async () => {
      const f = fixture('core/promo.js');
      const modal = f.node('promoModal');
      const button = f.node(kind === 'week' ? 'wpSave' : 'bzSave');
      const load = kind === 'week' ? f.context.loadWeekPromo : f.context.loadBonuses;
      const endpoint = kind === 'week' ? '/admin/weekpromo' : '/admin/bonuses';
      const data = kind === 'week' ? { weekPromo: null, pizzaMonth: null } : { kinds: {}, days: 30 };
      modal.classList.add('show');
      const initial = load();
      f.pending[0].resolve(data);
      await initial;
      const saving = button.onclick();
      assert.equal(button.disabled, true);
      f.context.closePromo();
      if (reopen) {
        modal.classList.add('show');
        await load();
      }
      assert.equal(f.pending.length, 2);
      f.pending[1].resolve({ ok: true });
      await saving;
      if (reopen) {
        assert.equal(f.pending.length, 3);
        assert.equal(f.pending[2].path, endpoint);
        assert.equal(button.disabled, true);
        f.pending[2].resolve(data);
        // The API promise crosses the node:vm realm. Drain its continuations
        // before asserting the background read's final UI state.
        await new Promise(setImmediate);
        assert.equal(button.disabled, false);
      } else {
        assert.equal(f.pending.length, 2);
        assert.equal(button.disabled, true);
      }
    });
  }
}

test('weekly promotion feedback is inline and clears when the operation is reconciled', async () => {
  const f = fixture('core/promo.js');
  const modal = f.node('promoModal');
  modal.classList.add('show');
  const load = f.context.loadWeekPromo();
  f.pending[0].resolve({ weekPromo: null, pizzaMonth: null }); await load;
  f.node('wpText').value = 'Gift';
  const saving = f.node('wpSave').onclick();
  assert.match(f.node('wpStatus').textContent, /Сохраняем/);
  f.pending[1].reject(new Error('offline')); await saving;
  assert.match(f.node('wpStatus').textContent, /Результат не подтверждён/);
  assert.equal(f.toasts.length, 0);
  f.context.closePromo();
  assert.equal(f.node('wpStatus').textContent, '');
  modal.classList.add('show');
  const reload = f.context.loadWeekPromo();
  f.pending[2].resolve({ weekPromo: null, pizzaMonth: null }); await reload;
  assert.match(f.node('wpStatus').textContent, /Повторите/);
  const retry = f.node('wpSave').onclick();
  f.pending[3].resolve({ ok: true, replayed: true }); await retry;
  assert.equal(f.pending[4].path, '/admin/weekpromo');
  f.pending[4].resolve({ weekPromo: { text: 'Gift' }, pizzaMonth: null });
  await new Promise(setImmediate);
  assert.match(f.node('wpStatus').textContent, /Операция подтверждена/);
  assert.doesNotMatch(f.node('wpStatus').textContent, /не подтверждён/);
  assert.equal(f.toasts.length, 0);
});

test('identity change clears all administrative promotion form data and blocks guest reads', async () => {
  const f = fixture('core/promo.js');
  const bonusAmount = { dataset: { bz: 'signup:coffee' }, value: '' };
  const bonusFlag = { dataset: { bzf: 'signup' }, checked: false };
  f.context.document.querySelectorAll = selector => selector === '[data-bz]' ? [bonusAmount] :
    selector === '[data-bzf]' ? [bonusFlag] : [];
  f.node('promoModal').classList.add('show');
  const bonuses = f.context.loadBonuses();
  f.pending[0].resolve({ kinds: { signup: { coffee: 7, freeFirstDelivery: true } }, days: 99 });
  await bonuses;
  const week = f.context.loadWeekPromo();
  f.pending[1].resolve({ weekPromo: { text: 'Private draft', threshold: 2000, gift: 'Gift', until: '2026-12-31T12:00:00Z' }, pizzaMonth: { name: 'Private pizza', on: true } });
  await week;
  f.node('wpPush').checked = true;
  f.node('pmCode').value = 'PRIVATE';
  f.node('pmKind').value = 'free';
  f.node('pmValue').value = '9';
  f.node('pmDays').value = '10';
  f.node('pmMax').value = '20';
  const stale = f.context.loadBonuses();
  f.context.me = { id: 'guest', role: 'guest' };
  f.context.USER_TOKEN = 'guest-token';
  f.context.__authSessionRevision++;
  f.context.ztBus.emit('auth:user-changed');
  f.pending[2].resolve({ kinds: { signup: { coffee: 9, freeFirstDelivery: true } }, days: 88 });
  await stale;
  assert.equal(f.node('promoModal').classList.contains('show'), false);
  assert.equal(f.node('wpText').value, '');
  assert.equal(f.node('wpGift').value, '');
  assert.equal(f.node('wpUntil').value, '');
  assert.equal(String(f.node('wpThreshold').value), '0');
  assert.equal(f.node('wpPush').checked, false);
  assert.equal(f.node('pmName').value, '');
  assert.equal(f.node('pmOn').checked, false);
  assert.equal(f.node('pmCode').value, '');
  assert.equal(f.node('pmKind').value, 'stamp');
  assert.equal(String(f.node('pmValue').value), '1');
  assert.equal(String(f.node('pmDays').value), '0');
  assert.equal(String(f.node('pmMax').value), '0');
  assert.equal(String(f.node('bzDays').value), '30');
  assert.equal(String(bonusAmount.value), '0');
  assert.equal(bonusFlag.checked, false);
  f.node('promoToggle').onclick();
  await f.context.loadBonuses();
  assert.equal(f.node('promoModal').classList.contains('show'), false);
  assert.equal(f.pending.length, 3);
});

for (const monthly of [false, true]) {
  for (const readFails of [false, true]) {
    test('replayed promotion receipt reconciles authoritative settings: monthly=' + monthly + ', readFails=' + readFails, async () => {
      const f = fixture('core/promo.js');
      f.node('promoModal').classList.add('show');
      const current = { weekPromo: { text: 'Newer gift', threshold: 700 }, pizzaMonth: { name: 'Newer pizza', on: false } };
      const loaded = f.context.loadWeekPromo();
      f.pending[0].resolve({ weekPromo: null, pizzaMonth: null }); await loaded;
      const button = f.node(monthly ? 'pmSave' : 'wpSave');
      f.node('wpText').value = 'Old gift';
      f.node('pmName').value = 'Old pizza';
      f.node('pmOn').checked = true;
      const first = button.onclick();
      const original = JSON.parse(JSON.stringify(f.pending[1].options.body));
      f.pending[1].reject(new Error('response lost')); await first;
      f.context.closePromo();
      f.node('promoModal').classList.add('show');
      const load = f.context.loadWeekPromo();
      f.pending[2].resolve(current); await load;
      const retry = button.onclick();
      assert.deepEqual(JSON.parse(JSON.stringify(f.pending[3].options.body)), original);
      f.pending[3].resolve({ ok: true, replayed: true }); await retry;
      assert.equal(f.pending.length, 5);
      assert.equal(f.pending[4].path, '/admin/weekpromo');
      assert.equal(f.node('wpSave').disabled, true);
      assert.equal(f.node('pmSave').disabled, true);
      assert.equal(f.context.adminIntent.read('week-promo'), null);
      if (readFails) {
        f.pending[4].reject(new Error('offline'));
      } else {
        f.pending[4].resolve(current);
      }
      await new Promise(setImmediate);
      const status = f.node(monthly ? 'pmStatus' : 'wpStatus').textContent;
      if (readFails) {
        assert.match(status, /Не удалось загрузить/);
        assert.equal(button.disabled, true);
      } else {
        assert.equal(f.node('wpText').value, 'Newer gift');
        assert.equal(f.node('pmName').value, 'Newer pizza');
        assert.equal(f.node('pmOn').checked, false);
        assert.equal(f.node('wpSave').disabled, false);
        assert.equal(f.node('pmSave').disabled, false);
        assert.match(status, /актуальные настройки/);
      }
    });
  }
}

test('bonus save displays normalized settings before reporting success', async () => {
  const f = fixture('core/promo.js');
  const input = { dataset: { bz: 'signup:coffee' }, value: '' };
  f.context.document.querySelectorAll = selector => selector === '[data-bz]' ? [input] : [];
  const load = f.context.loadBonuses();
  f.pending[0].resolve({ kinds: { signup: { coffee: 4 } }, days: 30 });
  await load;
  input.value = '10';
  const save = f.node('bzSave').onclick();
  assert.equal(f.pending[1].options.body.kinds.signup.coffee, 10);
  f.pending[1].resolve({ kinds: { signup: { coffee: 9 } }, days: 30 });
  await save;
  assert.equal(Number(input.value), 9);
  assert.equal(f.toasts.at(-1), 'Бонусы сохранены');
});

test('dispatcher alerts once for a different unread message at the same badge count', async () => {
  const f = fixture('chat-core.js');
  const sample = (role, ctx, id, unread = 1) => {
    f.context.me.role = role;
    const pending = f.context.updateStaffBadge();
    f.pending.at(-1).resolve({ threads: [{ key: ctx, ctx, unread, latestGuestMessageId: id }], nextBeforeMid: null });
    return pending;
  };
  await sample('dispatch', 'delivery', 101);
  assert.equal(f.toasts.length, 0);
  await sample('dispatch', 'delivery', 104);
  assert.deepEqual(f.toasts, ['Новое сообщение · Пятница']);
  assert.ok(f.node('chatsToggleD').classList.contains('chat-new-signal'));
  assert.match(f.node('chatsToggleD').textContent, / · 1$/);
  await sample('dispatch', 'delivery', 104);
  await sample('dispatch', 'delivery', 106, 0);
  await sample('dispatch', 'coffee', 107);
  await sample('admin', 'delivery', 108);
  assert.equal(f.toasts.length, 1);
});
