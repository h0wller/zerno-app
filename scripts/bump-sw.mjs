#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const swPath = 'public/sw.js';
const idxPath = 'public/index.html';

const sw = readFileSync(swPath, 'utf8');
const match = sw.match(/const STATIC_CACHE = ['"]zerno-static-v(\d+)['"]/);

if (!match) {
  console.error('❌ Не найден STATIC_CACHE в public/sw.js');
  process.exit(1);
}

const oldVer = parseInt(match[1], 10);
const newVer = process.env.BUILD_NUM ? oldVer + Number(process.env.BUILD_NUM) : oldVer + 1;

// Only the checked-out release commit can supply its note. A later unrelated
// commit (or a source archive without Git) deliberately gets no stale copy.
let note = '';
try {
  const trailers = execFileSync('git', ['log', '-1', '--format=%(trailers:key=Zerno-Update,valueonly)'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
  }).trim();
  const items = trailers.split(' | ').map(item => item.trim());
  if (trailers && trailers.length <= 96 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(trailers) &&
      items.length <= 3 && items.every(item => item && !item.includes('|'))) note = trailers;
} catch (_) {}

const nextSw = sw.replace(
  /const STATIC_CACHE = ['"]zerno-static-v\d+['"]/,
  `const STATIC_CACHE = 'zerno-static-v${newVer}'`
).replace(/^const UPDATE_NOTE = .*;$/m, () => `const UPDATE_NOTE = ${JSON.stringify(note)};`);
writeFileSync(swPath, nextSw, 'utf8');

// Синхронизируем ?v=newVer в public/index.html для гарантированного сброса кэша в Telegram WebView и iOS PWA
let idx = readFileSync(idxPath, 'utf8');
idx = idx
  .replace(/(\/app\/ui\/fonts\.css)(\?v=\d+)?/g, `$1?v=${newVer}`)
  .replace(/(\/app\/ui\/theme\/[\w.-]+\.css)(\?v=\d+)?/g, `$1?v=${newVer}`)
  .replace(/(\/app\/ui\/brand-tokens\.css)(\?v=\d+)?/g, `$1?v=${newVer}`)
  .replace(/(\.?\/?dist\/main\.bundle\.js)(\?v=\d+)?/g, `/dist/main.bundle.js?v=${newVer}`);
writeFileSync(idxPath, idx, 'utf8');

console.log(`✅ STATIC_CACHE и ассеты index.html обновлены: v${oldVer} → v${newVer}`);