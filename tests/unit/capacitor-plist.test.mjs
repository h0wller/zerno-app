import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const cliRequire = createRequire(require.resolve('@capacitor/cli/package.json'));
const nativeRunRequire = createRequire(cliRequire.resolve('native-run/package.json'));
const xcodeRequire = createRequire(cliRequire.resolve('xcode/package.json'));
const simplePlist = xcodeRequire('simple-plist');
const simplePlistRequire = createRequire(xcodeRequire.resolve('simple-plist/package.json'));

// The security override crosses a major/ESM boundary. Exercise the actual
// CommonJS resolution used by Capacitor, native-run and simple-plist on Node 22.
test('Capacitor plist consumers resolve the patched version and round-trip iOS XML', () => {
  const plist = cliRequire('plist');
  assert.equal(nativeRunRequire.resolve('plist'), cliRequire.resolve('plist'));
  assert.equal(simplePlistRequire.resolve('plist'), cliRequire.resolve('plist'));
  const xml = readFileSync(new URL('../../ios/App/App/Info.plist', import.meta.url), 'utf8');
  const info = plist.parse(xml);
  assert.ok(info && typeof info === 'object');
  assert.deepEqual(plist.parse(plist.build(info)), info);
  assert.deepEqual(simplePlist.parse(xml), info);
  assert.deepEqual(simplePlist.parse(simplePlist.stringify(info)), info);
});

test('patched plist reads ordinary binary property lists', () => {
  const plist = cliRequire('plist');
  const data = { name: 'synthetic', values: [1, true, 'hello'], nested: { empty: '' } };
  assert.deepEqual(plist.parseBinary(plist.buildBinary(data)), data);
});


test('Capacitor SPM helper can read and write a copied Info.plist without dropping existing keys', async () => {
  const plist = cliRequire('plist');
  const spm = cliRequire('./dist/util/spm.js');
  const directory = mkdtempSync(join(tmpdir(), 'zerno-plist-'));
  try {
    const path = join(directory, 'Info.plist');
    const initial = plist.parse(readFileSync(new URL('../../ios/App/App/Info.plist', import.meta.url), 'utf8'));
    delete initial.CAPACITOR_DEBUG;
    writeFileSync(path, plist.build(initial));
    const config = { ios: { nativeTargetDirAbs: directory } };
    assert.equal(spm.hasSceneManifest(config), Object.hasOwn(initial, 'UIApplicationSceneManifest'));
    await spm.addInfoPlistDebugIfNeeded(config);
    assert.deepEqual(plist.parse(readFileSync(path, 'utf8')), { ...initial, CAPACITOR_DEBUG: '$(CAPACITOR_DEBUG)' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
