import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function fixture(file) {
  const elements = new Map(), pending = [], events = new Map();
  function node(selector) {
    const id = selector.replace(/^#/, '');
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        value: '', textContent: '', innerHTML: '', hidden: false, disabled: false,
        style: {}, children: [], isConnected: true,
        classList: { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x) },
        addEventListener() {}, querySelector: node, querySelectorAll: () => [], focus() {},
      });
    }
    return elements.get(id);
  }
  const context = createContext({
    $: node, document: { getElementById: node, addEventListener() {}, hidden: false },
    addEventListener() {}, setInterval() {}, clearInterval() {},
    toast() {}, confetti() {}, renderBonus() {}, stampIcon() { return ''; },
    esc: String, fmtTs: String, ph10: String, console,
    USER_TOKEN: 'staff-token', __authSessionRevision: 1, me: { id: 'staff', role: 'cashier' },
    ztBus: { on(event, handler) { if (!events.has(event)) events.set(event, []); events.get(event).push(handler); } },
    api(path, options) {
      if (path === '/staff/log?scope=coffee') return Promise.resolve({ log: [] });
      return new Promise((resolve, reject) => pending.push({ path, options, resolve, reject }));
    },
  });
  context.window = context;
  runInContext(readFileSync(new URL('../../public/app/' + file, import.meta.url), 'utf8'), context);
  return { context, node, pending, emit(event) { for (const fn of events.get(event) || []) fn(); } };
}
const guest = (id, stamps = 1) => ({ id, name: id, phone: id, stamps, free: 0, history: [] });
function lookup(f, id) { f.node('findInput').value = id; return f.node('findBtn').onclick(); }
function scan(f, id) { f.node('scanManual').value = id; return f.node('scanManualBtn').onclick(); }

test('cashier search keeps the latest selected customer despite reversed response order', async () => {
  const f = fixture('cashier.js');
  const a = lookup(f, 'A'), b = lookup(f, 'B');
  f.pending[1].resolve({ customers: [guest('B')] }); await b;
  f.pending[0].resolve({ customers: [guest('A')] }); await a;
  assert.equal(f.node('custName').textContent, 'B');
});

test('cashier double click issues only one stamp mutation and then permits a subsequent purchase', async () => {
  const f = fixture('cashier.js');
  f.context.showCust(guest('A'));
  const a = f.node('giveStampBtn').onclick(), b = f.node('giveStampBtn').onclick();
  const count = f.pending.length;
  for (const request of f.pending) request.resolve({ customer: guest('A', 2) });
  await Promise.all([a, b]);
  assert.equal(count, 1);
  const c = f.node('giveStampBtn').onclick();
  assert.equal(f.pending.length, 2);
  f.pending[1].resolve({ customer: guest('A', 3) }); await c;
  assert.match(f.node('custNote').textContent, /3 из 9/);
});

test('cashier stamp result cannot replace a different selected customer', async () => {
  const f = fixture('cashier.js');
  f.context.showCust(guest('A'));
  const a = f.node('giveStampBtn').onclick();
  f.context.showCust(guest('B'));
  f.pending[0].resolve({ customer: guest('A', 2) }); await a;
  assert.equal(f.node('custName').textContent, 'B');
});

test('scanner late lookup cannot replace a newer guest', async () => {
  const f = fixture('scanner.js');
  const a = scan(f, 'A'), b = scan(f, 'B');
  f.pending[1].resolve({ customer: guest('B') }); await b;
  f.pending[0].resolve({ customer: guest('A') }); await a;
  assert.equal(f.node('gcName').textContent, 'B');
});

test('scanner late stamp response cannot mismatch visible name and next mutation target', async () => {
  const f = fixture('scanner.js');
  const a = scan(f, 'A'); f.pending[0].resolve({ customer: guest('A') }); await a;
  const stamp = f.node('gcStamp').onclick();
  const b = scan(f, 'B'); f.pending[2].resolve({ customer: guest('B') }); await b;
  f.pending[1].resolve({ customer: guest('A', 2) }); await stamp;
  const next = f.node('gcStamp').onclick();
  const target = f.pending[3].options.body.id;
  f.pending[3].resolve({ customer: guest('B', 2) }); await next;
  assert.equal(target, 'B');
  assert.equal(f.node('gcName').textContent, 'B');
});

test('scanner close invalidates an outstanding manual lookup', async () => {
  const f = fixture('scanner.js');
  f.node('guestCard').hidden = true;
  const a = scan(f, 'A');
  f.node('scanClose').onclick();
  f.pending[0].resolve({ customer: guest('A') }); await a;
  assert.equal(f.node('guestCard').hidden, true);
});

test('scanner renders nine-stamp loyalty goal', async () => {
  const f = fixture('scanner.js');
  const a = scan(f, 'A'); f.pending[0].resolve({ customer: guest('A', 8) }); await a;
  assert.match(f.node('gcStamps').textContent, /8 из 9/);
});
