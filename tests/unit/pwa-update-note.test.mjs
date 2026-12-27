import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';

const bump = fileURLToPath(new URL('../../scripts/bump-sw.mjs', import.meta.url));

test('SW version bump reads only the checked-out release trailer, clears missing note, handles rollback', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'zerno-note-build-'));
  try {
    mkdirSync(join(cwd, 'public'));
    writeFileSync(join(cwd, 'public/sw.js'), 'const STATIC_CACHE = \'zerno-static-v90\';\nconst UPDATE_NOTE = "stale";\n');
    writeFileSync(join(cwd, 'public/index.html'), '<script src="/dist/main.bundle.js?v=90"></script>');
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    git('add', 'public');
    git('commit', '-m', 'Release', '-m', 'Zerno-Update: Улучшили профиль');
    const release = git('rev-parse', 'HEAD');
    const build = () => {
      execFileSync(process.execPath, [bump], { cwd, env: { ...process.env, BUILD_NUM: '10' } });
      return readFileSync(join(cwd, 'public/sw.js'), 'utf8');
    };
    assert.match(build(), /zerno-static-v100/);
    assert.match(readFileSync(join(cwd, 'public/sw.js'), 'utf8'), /UPDATE_NOTE = "Улучшили профиль"/);
    git('commit', '--allow-empty', '-m', 'Another release without a trailer');
    const next = build();
    assert.match(next, /zerno-static-v110/);
    assert.match(next, /UPDATE_NOTE = ""/);
    git('commit', '--allow-empty', '-m', 'Invalid release', '-m', 'Zerno-Update: First\nZerno-Update: Second');
    assert.match(build(), /UPDATE_NOTE = ""/);
    git('commit', '--allow-empty', '-m', 'List release', '-m', 'Zerno-Update: Вход проще. Теперь быстрее | Удобнее профиль | Заказ по телефону');
    assert.match(build(), /UPDATE_NOTE = "Вход проще\. Теперь быстрее \| Удобнее профиль \| Заказ по телефону"/);
    for (const invalid of ['А | Б | В | Г', 'А |  | В', 'А|Б', 'А'.repeat(97)]) {
      git('commit', '--allow-empty', '-m', 'Invalid release', '-m', 'Zerno-Update: ' + invalid);
      assert.match(build(), /UPDATE_NOTE = ""/);
    }
    git('reset', '--hard', release);
    const rollback = build();
    assert.match(rollback, /zerno-static-v100/);
    assert.match(rollback, /UPDATE_NOTE = "Улучшили профиль"/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
