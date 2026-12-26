import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

async function reservePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}

test('configured OIDC is still unavailable, current path and business rows untouched', { timeout: 35_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'zerno-oidc-status-'));
  const dbPath = path.join(directory, 'fixture.db');
  const port = await reservePort();
  const base = 'http://127.0.0.1:' + port;
  // Do not inherit provider credentials or real database configuration.
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(import.meta.dirname, '../..'),
    env: {
      PATH: process.env.PATH, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), DB_PATH: dbPath,
      TELEGRAM_BOT_TOKEN: '', TEST_TOKEN: '', TG_WEBHOOK_SECRET: '', PUBLIC_URL: '', SMS_AUTH_ENABLED: 'false',
      WEBAPP_URL: 'https://zerno.invalid', TG_OIDC_ENABLED: '1', TG_OIDC_CLIENT_ID: '123',
      TG_OIDC_CLIENT_SECRET: 'fictional-test-value',
      TG_OIDC_REDIRECT_URI: 'https://zerno.invalid/api/auth/telegram-oidc/callback',
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    await rm(directory, { recursive: true, force: true });
  });
  const deadline = Date.now() + 20_000;
  let ready = false;
  while (Date.now() < deadline && child.exitCode === null) {
    try { if ((await fetch(base + '/api/ready')).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, 'synthetic local server became ready');
  const readSnapshot = () => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return ['customers','tokens','bonus_grants','telegram_oidc_identities'].map(table =>
        db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all());
    } finally { db.close(); }
  };
  const before = readSnapshot();
  const status = await fetch(base + '/api/auth/telegram-oidc/status');
  assert.equal(status.status, 200);
  assert.match(status.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await status.json(), { available: false, fallback: 'telegram-contact-or-otp' });
  assert.equal((await fetch(base + '/api/config')).status, 200);
  // Configured credentials without the separate ownership switch do not expose a flow.
  assert.equal((await fetch(base + '/api/auth/telegram-oidc/start', {
    method:'POST', headers:{'content-type':'application/json'}, body:'{}'
  })).status, 404);
  assert.equal((await fetch(base + '/api/auth/telegram-oidc/callback')).status, 404);
  assert.deepEqual(readSnapshot(), before);
});
