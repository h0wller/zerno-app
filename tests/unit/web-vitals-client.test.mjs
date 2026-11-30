import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

const root = path.resolve(import.meta.dirname, '../..');
const sourcePath = path.join(root, 'public/app/core/web-vitals.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^import \\{ onCLS, onINP, onLCP \} from 'web-vitals';\\s*/m, '');

function loadWebVitals({
  brand = 'coffee',
  splashPending = false,
  userAgent = 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36',
  webdriver = false,
  search = '',
  isAudit = false,
} = {}) {
  const callbacks = new Map();
  const events = new Map();
  const requests = [];
  const window = {
    brand,
    mode: 'guest',
    __brandSplashPending: splashPending,
    matchMedia: () => ({ matches: false }),
    ztBus: {
      on(name, callback) {
        events.set(name, callback);
      },
    },
  };
  const context = {
    window,
    navigator: { userAgent, webdriver },
    location: { search },
    document: {
      documentElement: {
        classList: {
          contains(name) {
            return name === 'is-audit' && isAudit;
          },
        },
      },
    },
    onCLS(callback) { callbacks.set('CLS', callback); },
    onINP(callback) { callbacks.set('INP', callback); },
    onLCP(callback) { callbacks.set('LCP', callback); },
    fetch(url, options) {
      requests.push({ url, payload: JSON.parse(options.body) });
      return Promise.resolve({ ok: true });
    },
  };

  runInNewContext(source, context, { filename: sourcePath });

  return {
    callbacks,
    events,
    requests,
    window,
    emitBrandSelected(detail) {
      if (detail && detail.source === 'splash') {
        window.__brandSplashPending = false;
      }
      events.get('brand:selected')?.(detail);
    },
    report(name = 'LCP') {
      callbacks.get(name)?.({
        id: 'page-metric-1',
        name,
        value: name === 'CLS' ? 0.04 : 1200,
      });
    },
  };
}

test('page-load metrics keep the brand captured before a later brand switch', () => {
  const client = loadWebVitals({ brand: 'coffee' });

  client.window.brand = 'delivery';
  client.emitBrandSelected({ brand: 'delivery', source: 'switcher' });
  client.report('LCP');

  assert.equal(client.requests.length, 1);
  assert.equal(client.requests[0].payload.brand, 'coffee');
});

test('a pending splash attributes delayed metrics to its first selected brand, not a later switch', () => {
  const client = loadWebVitals({ brand: 'coffee', splashPending: true });

  client.report('LCP');
  assert.equal(client.requests.length, 0, 'no brand should be reported before the splash choice');

  client.emitBrandSelected({ brand: 'delivery', source: 'splash' });
  client.window.brand = 'coffee';
  client.emitBrandSelected({ brand: 'coffee', source: 'switcher' });
  client.report('LCP');

  assert.equal(client.requests.length, 1);
  assert.equal(client.requests[0].payload.brand, 'delivery');
});

test('a real Moto G Power user agent is not treated as a Lighthouse audit', () => {
  const client = loadWebVitals({
    userAgent: 'Mozilla/5.0 (Linux; Android 13; moto g power 5G) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36',
  });

  assert.equal(client.callbacks.size, 3);
  client.report('CLS');
  assert.equal(client.requests.length, 1);
});

test('Lighthouse markers, audit query parameters and webdriver still disable RUM collection', () => {
  for (const options of [
    { isAudit: true },
    { search: '?lighthouse=1' },
    { search: '?clean=1' },
    { userAgent: 'Mozilla/5.0 Chrome/130.0 Chrome-Lighthouse' },
    { webdriver: true },
  ]) {
    assert.equal(loadWebVitals(options).callbacks.size, 0, JSON.stringify(options));
  }
});

test('audit detection never uses a real device model as an automation signal', () => {
  for (const file of [
    'public/index.html',
    'public/app/core/state.js',
    'public/app/core/splash.js',
    'public/app/core/boot.js',
    'public/app/core/web-vitals.js',
  ]) {
    const content = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(content, /moto g power/i, file);
  }
});
