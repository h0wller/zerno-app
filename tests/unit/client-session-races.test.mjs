import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

function fixture() {
  const values = new Map([['zt_user', 'token-a']]);
  const pending = [];
  const intervals = [];
  const rendered = [];
  const context = createContext({
    AbortController, Headers, URL, setTimeout, clearTimeout,
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    document: { visibilityState: 'visible', addEventListener() {}, getElementById: () => null },
    navigator: {}, addEventListener() {}, clearInterval() {},
    setInterval: (fn, delay) => { intervals.push({ fn, delay }); return intervals.length; },
    fetch: (url, opts) => new Promise(resolve => pending.push({ url, opts, resolve })),
    USER_TOKEN: 'token-a', me: { id: 'a', stamps: 1 }, __authSessionRevision: 1,
    renderProfile() { rendered.push(context.me.id); },
    setUser(token, customer) {
      context.USER_TOKEN = token;
      context.me = customer;
      context.__authSessionRevision++;
      context.__ztAuthDead = !token;
      if (token) values.set('zt_user', token);
      else values.delete('zt_user');
    },
  });
  context.window = context;
  for (const path of ['core/ui.js', 'live.js']) {
    runInContext(readFileSync(new URL('../../public/app/' + path, import.meta.url), 'utf8'), context);
  }
  return { context, pending, intervals, rendered };
}

function respond(request, status, body) {
  request.resolve({ status, ok: status >= 200 && status < 300, json: async () => body });
}

test('late unauthorized response cannot clear a newer login', async () => {
  const { context, pending } = fixture();
  const request = context.api('/me');
  const rejection = assert.rejects(request);
  context.setUser('token-b', { id: 'b' });
  respond(pending[0], 401, { error: 'expired' });
  await rejection;
  assert.equal(context.USER_TOKEN, 'token-b');
  assert.equal(context.me.id, 'b');
});

test('current session unauthorized response still clears the login', async () => {
  const { context, pending } = fixture();
  const request = context.api('/me');
  const rejection = assert.rejects(request, { status: 401 });
  respond(pending[0], 401, { error: 'expired' });
  await rejection;
  assert.equal(context.USER_TOKEN, null);
  assert.equal(context.me, null);
});

test('invalid explicit bearer cannot clear an unrelated current login', async () => {
  const { context, pending } = fixture();
  const request = context.api('/me', { headers: { authorization: 'Bearer another-token' } });
  const rejection = assert.rejects(request);
  respond(pending[0], 401, { error: 'expired' });
  await rejection;
  assert.equal(context.USER_TOKEN, 'token-a');
});

test('late profile response cannot overwrite a new account', async () => {
  const { context, pending, intervals, rendered } = fixture();
  const refresh = intervals.find(entry => entry.delay === 45000).fn();
  context.setUser('token-b', { id: 'b', stamps: 1 });
  respond(pending[0], 200, { customer: { id: 'a', stamps: 9 } });
  await refresh;
  assert.equal(context.me.id, 'b');
  assert.deepEqual(rendered, []);
});

test('same account refresh still updates the displayed profile', async () => {
  const { context, pending, intervals, rendered } = fixture();
  const refresh = intervals.find(entry => entry.delay === 45000).fn();
  respond(pending[0], 200, { customer: { id: 'a', stamps: 9 } });
  await refresh;
  assert.equal(context.me.stamps, 9);
  assert.deepEqual(rendered, ['a']);
});

test('an old GET cannot be reused after a logout and same-token login', async () => {
  const { context, pending } = fixture();
  const first = context.api('/me');
  const firstSettled = first.catch(() => {});
  context.setUser(null, null);
  context.setUser('token-a', { id: 'a' });
  const second = context.api('/me');
  const count = pending.length;
  for (const entry of pending) respond(entry, 200, { customer: { id: 'a' } });
  await Promise.all([firstSettled, second]);
  assert.equal(count, 2);
});
