import process from 'node:process';
import test from 'node:test';
import assert from 'node:assert/strict';

test('holiday campaign replaces beer once and respects later edits and deactivation', async () => {
  process.env.DB_PATH = ':memory:';
  const { db } = await import('../../server/db/connection.js');
  const { initSchema } = await import('../../server/db/schema.js');
  try {
    db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)');
    const set = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)');
    const read = key => JSON.parse(db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? 'null');
    set.run('week_promo', JSON.stringify({ text: 'Каждые 2000 ₽ — 0,5 пива в подарок', gift: 'Пиво' }));
    set.run('pizza_month', JSON.stringify({ name: 'Старая', on: true }));
    initSchema();
    assert.equal(read('week_promo'), null);
    assert.deepEqual(read('pizza_month'), { name: 'Новогодняя', on: true });
    assert.equal(JSON.parse(read('new_year_pizza_2026').previous).name, 'Старая');
    set.run('pizza_month', JSON.stringify({ name: 'Новая', on: false }));
    set.run('week_promo', JSON.stringify({ text: 'Доставка до 22' }));
    initSchema();
    assert.deepEqual(read('pizza_month'), { name: 'Новая', on: false });
    assert.equal(read('week_promo').text, 'Доставка до 22');
  } finally { db.close(); }
});
