import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';

const A = 'u0000000001:d';
const B = 'u0000000002:d';

function fixture() {
  const elements = new Map(), dialogs = [], replies = [], intervals = [];
  function node(selector) {
    if (!elements.has(selector)) {
      const classes = new Set(), listeners = {};
      elements.set(selector, {
        value: '', innerHTML: '', hidden: false, disabled: false, listeners,
        scrollTop: 0, scrollHeight: 1000, clientHeight: 200,
        classList: {
          add: name => classes.add(name), remove: name => classes.delete(name),
          contains: name => classes.has(name),
        },
        querySelector: child => node(child), focus() {},
        addEventListener: (event, fn) => { listeners[event] = fn; },
      });
    }
    return elements.get(selector);
  }
  let clock = Date.now(), confirmNew = false;
  const confirmations = [];
  class TestDate extends Date { static now() { return clock; } }
  const context = createContext({
    Date: TestDate, confirm(message) { confirmations.push(message); return confirmNew; },
    $: node, esc: text => String(text), me: { id: 'dispatch', role: 'dispatch' },
    document: { activeElement: null, body: {}, visibilityState: 'visible' },
    crypto: webcrypto, navigator: {}, location: { search: '' }, URLSearchParams, encodeURIComponent,
    syncOverlay() {}, toast() {}, setInterval(fn, delay) { intervals.push({ fn, delay }); }, setTimeout() {}, clearTimeout() {},
    api(path, opts) {
      if (path.startsWith('/chat/dialog?')) {
        return new Promise((resolve, reject) => dialogs.push({ path, resolve, reject }));
      }
      if (path === '/chat/reply') {
        return new Promise((resolve, reject) => replies.push({ body: opts.body, resolve, reject }));
      }
      return Promise.resolve({ threads: [] });
    },
    __authSessionRevision: 1,
  });
  context.window = context;
  runInContext(readFileSync(new URL('../../public/app/chat.js', import.meta.url), 'utf8'), context);
  context.openStaffChat('delivery');
  function select(key) {
    node('#scList').listeners.click({ target: { closest: () => ({ dataset: { sck: key } }) } });
  }
  async function deliver(index, text) {
    dialogs[index].resolve({ msgs: [{ who: 'guest', text }] });
    await Promise.resolve();
    await Promise.resolve();
  }
  return { context, node, dialogs, replies, select, deliver, intervals, confirmations,
    advance(ms) { clock += ms; }, confirmNew(value) { confirmNew = value; } };
}

test('late response for A cannot replace selected conversation B or misdirect a reply', async () => {
  const f = fixture();
  f.select(A);
  f.select(B);
  await f.deliver(1, 'Conversation B');
  await f.deliver(0, 'Conversation A');
  assert.match(f.node('#scDialog').innerHTML, /Conversation B/);
  assert.doesNotMatch(f.node('#scDialog').innerHTML, /Conversation A/);
  f.node('#scInput').value = 'Reply to B';
  const send = f.context.scSend();
  assert.equal(f.replies[0].body.key, B);
  f.replies[0].resolve({ ok: true });
  await send;
});

test('selection immediately clears old transcript and cannot reply until B loads', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Conversation A');
  f.node('#scInput').value = 'Draft for A';
  f.select(B);
  assert.doesNotMatch(f.node('#scDialog').innerHTML, /Conversation A/);
  assert.equal(f.node('#scInput').value, '');
  assert.equal(f.node('#scSend').disabled, true);
  f.node('#scInput').value = 'Should not send while loading';
  await f.context.scSend();
  assert.equal(f.replies.length, 0);
});

test('a late successful reply to A cannot clear B draft or reload B', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Conversation A');
  f.node('#scInput').value = 'Reply to A';
  const send = f.context.scSend();
  f.select(B);
  await f.deliver(1, 'Conversation B');
  f.node('#scInput').value = 'Draft for B';
  f.replies[0].resolve({ ok: true });
  await send;
  assert.equal(f.node('#scInput').value, 'Draft for B');
  assert.equal(f.dialogs.length, 2);
});

test('failed dialog load never leaves another conversation available for reply', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Conversation A');
  f.select(B);
  f.dialogs[1].reject(new Error('offline'));
  await Promise.resolve();
  await Promise.resolve();
  assert.doesNotMatch(f.node('#scDialog').innerHTML, /Conversation A/);
  assert.equal(f.node('#scSend').disabled, true);
});

test('closing the modal invalidates an outstanding dialog response', async () => {
  const f = fixture();
  f.select(A);
  f.context.closeStaffChat();
  await f.deliver(0, 'Conversation A');
  assert.doesNotMatch(f.node('#scDialog').innerHTML, /Conversation A/);
  assert.equal(f.node('#scSend').disabled, true);
});

test('an old session cannot reply through its previously loaded staff dialog', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Conversation A');
  f.context.__authSessionRevision++;
  f.node('#scInput').value = 'Old session reply';
  const send = f.context.scSend();
  const count = f.replies.length;
  for (const reply of f.replies) reply.resolve({ ok: true });
  await send;
  assert.equal(count, 0);
});

test('open staff dialogue refreshes without clearing the draft or jumping while reading', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Initial question');
  const dialog = f.node('#scDialog');
  dialog.scrollTop = 100;
  f.node('#scInput').value = 'Unsent reply';
  const tick = f.intervals.find(entry => entry.delay === 10000).fn;
  const refresh = tick();
  assert.equal(f.dialogs.length, 2);
  assert.match(f.dialogs[1].path, /[?&]observe=1$/);
  assert.equal(f.node('#scSend').disabled, false);
  assert.match(dialog.innerHTML, /Initial question/);
  f.dialogs[1].resolve({ msgs: [{ who: 'guest', text: 'Initial question' }, { who: 'guest', text: 'Follow-up question' }], state: 'human' });
  await refresh;
  assert.match(dialog.innerHTML, /Follow-up question/);
  assert.equal(dialog.scrollTop, 100);
  assert.equal(f.node('#scInput').value, 'Unsent reply');
});

test('staff refresh does not overlap or overwrite another selected conversation', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Initial A');
  const tick = f.intervals.find(entry => entry.delay === 10000).fn;
  const refresh = tick();
  const second = tick();
  assert.equal(f.dialogs.length, 2);
  f.select(B);
  await f.deliver(2, 'Initial B');
  f.dialogs[1].resolve({ msgs: [{ who: 'guest', text: 'Late A' }], state: 'human' });
  await Promise.all([refresh, second]);
  assert.match(f.node('#scDialog').innerHTML, /Initial B/);
  assert.doesNotMatch(f.node('#scDialog').innerHTML, /Late A/);
});

test('staff poll cannot enable reply to a conversation that returned to bot mode', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Initial question');
  f.node('#scInput').value = 'Unsent reply';
  const refresh = f.intervals.find(entry => entry.delay === 10000).fn();
  f.dialogs[1].resolve({ msgs: [{ who: 'guest', text: 'New bot question' }], state: 'bot' });
  await refresh;
  assert.equal(f.node('#scSend').disabled, true);
  assert.equal(f.node('#scInput').value, 'Unsent reply');
  await f.context.scSend();
  assert.equal(f.replies.length, 0);
});

test('staff transcript labels current and legacy local answers as untrusted customer text',async()=>{
  const f=fixture();
  f.select(A);
  f.dialogs[0].resolve({state:'human',msgs:[
    {who:'guest_bot',text:'Local answer'},
    {who:'bot',text:'Legacy answer'},
    {who:'system',text:'Connected'},
    {who:'staff',text:'Human answer'}
  ]});
  await new Promise(resolve => setImmediate(resolve));
  const html=f.node('#scDialog').innerHTML;
  assert.match(html,/class="msg me"[^>]*>[^<]*Клиентская подсказка \(не проверено\): Local answer/);
  assert.match(html,/class="msg me"[^>]*>[^<]*Клиентская подсказка \(не проверено\): Legacy answer/);
  assert.match(html,/class="msg sys"[^>]*>Connected/);
  assert.match(html,/class="msg staff"[^>]*>Human answer/);
});

test('staff retries an ambiguous send with the same operation ID instead of duplicating a message', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Initial question');
  f.node('#scInput').value = 'Synthetic reply';
  const first = f.context.scSend();
  const key = f.replies[0].body.client_message_id;
  assert.equal(typeof key, 'string');
  assert.match(key, /^[0-9a-f]{32}$/);
  f.replies[0].reject(new Error('Response lost after commit'));
  await first;
  assert.equal(f.node('#scInput').value, 'Synthetic reply');
  const retry = f.context.scSend();
  assert.equal(f.replies[1].body.client_message_id, key);
  f.replies[1].resolve({ ok: true, messageId: 123 });
  await retry;
  assert.equal(f.node('#scInput').value, '');
});

test('ambiguous reply in A retains its operation ID after a different conversation B is sent', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Question A');
  f.node('#scInput').value = 'Reply A';
  const first = f.context.scSend();
  const id = f.replies[0].body.client_message_id;
  assert.match(id, /^[0-9a-f]{32}$/);
  f.replies[0].reject(new Error('Lost acknowledgement A'));
  await first;
  f.select(B);
  await f.deliver(1, 'Question B');
  f.node('#scInput').value = 'Reply B';
  const other = f.context.scSend();
  assert.notEqual(f.replies[1].body.client_message_id, id);
  f.replies[1].resolve({ok:true,messageId:100});
  await other;
  f.select(A);
  await f.deliver(f.dialogs.length - 1, 'Question A');
  f.node('#scInput').value = 'Reply A';
  const retry = f.context.scSend();
  assert.equal(f.replies[2].body.client_message_id, id);
  f.replies[2].resolve({ok:true,messageId:101,replayed:true});
  await retry;
});

test('same message in a different auth session never reuses a previous actor operation', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Question A');
  f.node('#scInput').value = 'Reply A';
  const first = f.context.scSend();
  const old = f.replies[0].body.client_message_id;
  f.replies[0].reject(new Error('Lost response'));
  await first;
  f.context.__authSessionRevision++;
  f.select(A);
  await f.deliver(f.dialogs.length - 1, 'Question A');
  f.node('#scInput').value = 'Reply A';
  const next = f.context.scSend();
  assert.notEqual(f.replies[1].body.client_message_id, old);
  f.replies[1].resolve({ok:true,messageId:102});
  await next;
});

test('expired ambiguous staff reply requires fresh history and explicit confirmation before a new operation', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0, 'Initial question');
  f.node('#scInput').value = 'Same reply';
  const first = f.context.scSend();
  const old = f.replies[0].body.client_message_id;
  f.replies[0].reject(new Error('Lost acknowledgement'));
  await first;
  f.advance(24 * 60 * 60_000);
  const review = f.context.scSend();
  assert.equal(f.replies.length, 1);
  assert.match(f.dialogs.at(-1).path, /observe=1/);
  f.dialogs.at(-1).resolve({state:'human',msgs:[{who:'staff',text:'Same reply'}]});
  await review;
  assert.match(f.node('#scDialog').innerHTML,/Same reply/);
  assert.equal(f.node('#scInput').value,'Same reply');
  assert.equal(f.confirmations.length,0);
  await f.context.scSend();
  assert.equal(f.confirmations.length,1);
  assert.equal(f.replies.length,1);
  f.confirmNew(true);
  const next = f.context.scSend();
  assert.equal(f.replies.length,2);
  assert.notEqual(f.replies[1].body.client_message_id,old);
  f.replies[1].resolve({ok:true,messageId:103});
  await next;
});

test('failed staff history refresh does not permit a new ID for an expired ambiguous reply', async () => {
  const f = fixture();
  f.select(A);
  await f.deliver(0,'Question');
  f.node('#scInput').value='Same reply';
  const first=f.context.scSend();
  f.replies[0].reject(new Error('Lost acknowledgement'));
  await first;
  f.advance(24*60*60_000);
  f.confirmNew(true);
  const review=f.context.scSend();
  f.dialogs.at(-1).reject(new Error('Offline'));
  await review;
  const retry=f.context.scSend();
  f.dialogs.at(-1).reject(new Error('Still offline'));
  await retry;
  assert.equal(f.replies.length,1);
  assert.equal(f.confirmations.length,0);
  assert.equal(f.node('#scInput').value,'Same reply');
});
