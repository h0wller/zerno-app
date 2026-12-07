import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(new URL('../../public/app/core/deeplink.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/m, '');

for (const existing of [false, true]) {
  test('URL bearer is not used as a login credential: existing=' + existing, async () => {
    const intervals = [];
    const calls = [];
    const installed = [];
    const historyWrites = [];
    const location = new URL('https://example.test/?auth_token=untrusted-bearer');
    const context = createContext({
      URL, URLSearchParams, location,
      history: { replaceState(_state, _title, path) { historyWrites.push(path); } },
      localStorage: { getItem: () => existing ? 'own-token' : null },
      document: { createElement: () => ({}), head: { appendChild() {} } },
      setInterval(fn) { intervals.push(fn); return intervals.length; }, clearInterval() {},
      setTimeout() {}, brand: 'coffee', me: existing ? { id: 'own' } : null,
      api: async (path, opts) => { calls.push({path, opts}); return {customer:{id:'foreign'}}; },
      setUser: (...args) => installed.push(args),
    });
    context.window = context;
    runInContext(source, context);
    for (const tick of intervals) tick();
    await Promise.resolve();
    assert.deepEqual(calls, []);
    assert.deepEqual(installed, []);
    assert.ok(historyWrites.length > 0);
    assert.ok(historyWrites.every(path => !path.includes('auth_token')));
  });
}
