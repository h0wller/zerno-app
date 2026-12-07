import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function fixture() {
  const elements = new Map(), storage = new Map(), requests = [], intervals = [], events = new Map();
  function node(selector) {
    if (!elements.has(selector)) {
      const classes = new Set(), listeners = {}, children = [];
      elements.set(selector, {
        value: '', hidden: false, disabled: false, listeners, children,
        get innerHTML() { return children.map(child => child.innerHTML).join(''); },
        set innerHTML(value) { children.length = 0; if (value) children.push({ innerHTML: value }); },
        append(child) { children.push(child); },
        classList: {
          add: name => classes.add(name), remove: name => classes.delete(name),
          contains: name => classes.has(name),
          toggle(name, force) { if (force ?? !classes.has(name)) classes.add(name); else classes.delete(name); },
        },
        querySelector: child => node(child), focus() {},
        addEventListener: (event, fn) => { listeners[event] = fn; },
      });
    }
    return elements.get(selector);
  }
  const context = createContext({
    $: node, esc: text => String(text), me: { id: 'ua1b2c3d4e5f', role: 'guest' },
    document: { activeElement: null, body: {}, visibilityState: 'visible',
      createElement: () => ({ innerHTML: '' }) },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
    },
    navigator: {}, location: { search: '' }, URLSearchParams, encodeURIComponent,
    syncOverlay() {}, toast() {}, setInterval(fn, delay) { intervals.push({ fn, delay }); },
    setTimeout() {}, clearTimeout() {}, API_BASE: '',
    api: async () => ({ threads: [] }),
    fetch: url => new Promise(resolve => requests.push({ url, resolve })),
    ztBus: { on: (name, fn) => events.set(name, fn) },
    __authSessionRevision: 1,
  });
  context.window = context;
  runInContext(readFileSync(new URL('../../public/app/chat.js', import.meta.url), 'utf8'), context);
  let brand = 'c';
  context.chatKey = () => context.me.id + ':' + brand;
  function switchBrand(next) { brand = next; events.get('brand:selected')?.(); }
  function respond(index, msgs, state = 'bot') {
    requests[index].resolve({ ok: true, json: async () => ({ msgs, state }) });
  }
  const message = (id, text) => ({ id, who: 'guest', text });
  return { context, node, requests, intervals, switchBrand, respond, message, events };
}

test('returning to the same brand cannot accept history from its previous visit', async () => {
  const f = fixture();
  const oldCoffee = f.context.loadHistory();
  f.switchBrand('d');
  const delivery = f.context.loadHistory();
  f.switchBrand('c');
  const newCoffee = f.context.loadHistory();
  f.respond(2, [f.message(30, 'Current coffee')]);
  await newCoffee;
  f.respond(1, [f.message(20, 'Old delivery')]);
  f.respond(0, [f.message(10, 'Old coffee')]);
  await Promise.all([delivery, oldCoffee]);
  assert.match(f.node('#chatMsgs').innerHTML, /Current coffee/);
  assert.doesNotMatch(f.node('#chatMsgs').innerHTML, /Old coffee|Old delivery/);
  assert.equal(f.context.lastChatId, 30);
});

test('brand change clears old transcript, draft, cursor and human state immediately', async () => {
  const f = fixture();
  const initial = f.context.loadHistory();
  f.respond(0, [f.message(100, 'Coffee private question')], 'human');
  await initial;
  f.node('#chatInput').value = 'Coffee draft';
  f.switchBrand('d');
  assert.equal(f.node('#chatMsgs').innerHTML, '');
  assert.equal(f.node('#chatInput').value, '');
  assert.equal(f.context.lastChatId, 0);
  assert.equal(f.context.staffIn, false);
  assert.equal(f.context.historyLoaded, false);
});

test('history loads remaining pages before declaring the thread loaded', async () => {
  const f = fixture();
  const loading = f.context.loadHistory();
  f.respond(0, Array.from({ length: 100 }, (_, i) => f.message(i + 1, 'Message ' + (i + 1))));
  for (let i = 0; i < 10 && f.requests.length < 2; i++) await Promise.resolve();
  assert.equal(f.requests.length, 2);
  assert.match(f.requests[1].url, /after=100/);
  f.respond(1, [f.message(101, 'Latest message')]);
  await loading;
  assert.equal(f.context.lastChatId, 101);
  assert.match(f.node('#chatMsgs').innerHTML, /Latest message/);
  assert.equal(f.context.historyLoaded, true);
});

test('same-scope duplicate initial history reads share one request', async () => {
  const f = fixture();
  const one = f.context.loadHistory();
  const two = f.context.loadHistory();
  const count = f.requests.length;
  for (let i = 0; i < count; i++) f.respond(i, []);
  await Promise.all([one, two]);
  assert.equal(count, 1);
});

test('polling does not duplicate already acknowledged guest or bot messages', async () => {
  const f = fixture();
  const loading = f.context.loadHistory();
  f.respond(0, []);
  await loading;
  f.context.recordChatMessage(10, 'me', 'Acknowledged guest');
  f.context.recordChatMessage(11, 'bot', 'Acknowledged bot');
  const tick = f.intervals.find(entry => entry.delay === 7000).fn();
  f.respond(1, [
    { id: 10, who: 'guest', text: 'Acknowledged guest' },
    { id: 11, who: 'bot', text: 'Acknowledged bot' },
    { id: 12, who: 'staff', text: 'New staff message' },
  ], 'human');
  await tick;
  const html = f.node('#chatMsgs').innerHTML;
  assert.equal(html.split('Acknowledged guest').length, 2);
  assert.equal(html.split('Acknowledged bot').length, 2);
  assert.match(html, /New staff message/);
  assert.equal(f.context.lastChatId, 12);
});
