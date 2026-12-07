import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function fixture(file) {
  const elements = new Map(), pending = [], toasts = [];
  function node(selector) {
    const id = selector.replace(/^#/, '');
    if (!elements.has(id)) {
      const classes = new Set(), listeners = {};
      elements.set(id, {
        value: '', innerHTML: '', textContent: '', hidden: false, disabled: false, style: {}, dataset: {}, listeners,
        classList: { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x), toggle() {} },
        addEventListener(event, fn) { listeners[event] = fn; },
        querySelector: node, querySelectorAll: () => [], closest: node, focus() {},
        insertAdjacentHTML(_, html) { this.innerHTML += html; },
        showModal() { this.open = true; }, close() { this.open = false; this.listeners.close?.(); }, open: false,
      });
    }
    return elements.get(id);
  }
  const context = createContext({
    $: node, document: { getElementById: node, querySelectorAll: () => [], documentElement: { getAttribute: () => 'admin' }, body: node('body') },
    URLSearchParams, encodeURIComponent, esc: String, fmt: String, clone: x => JSON.parse(JSON.stringify(x)),
    me: { id: 'admin', role: 'admin' }, USER_TOKEN: 'token', __authSessionRevision: 1,
    brand: 'coffee', mode: 'admin', MENU: [], DMENU: [], CATS: [{ id: 'coffee', e: '', l: 'Coffee' }],
    edit: null, editMode: false, cat: '', query: '', dcat: '', syncOverlay() {}, renderZone() {}, renderRail() {},
    renderMenu() {}, renderDeliveryMenu() {}, loadMenu: async () => {}, loadDelivery: async () => {},
    closeEditor() { node('emModal').classList.remove('show'); },
    setTimeout() {}, toast: msg => toasts.push(msg), confirm: () => true, loadPromos: async () => {},
    api(path, options) { return new Promise((resolve, reject) => pending.push({ path, options, resolve, reject })); },
  });
  context.window = context;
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
