import test from 'node:test';
import assert from 'node:assert/strict';
import { loadActiveOrderQueue } from '../../public/app/core/order-queue.js';

test('loads all pages and preserves equal-number orders and old orders', async () => {
  const pages = [
    { orders: [{id:'z',no:51},{id:'b',no:50}], nextBeforeNo:50, nextBeforeId:'b' },
    { orders: [{id:'a',no:50},{id:'old',no:1}], nextBeforeNo:null, nextBeforeId:null },
  ];
  const paths = [];
  const result = await loadActiveOrderQueue(async path => { paths.push(path); return pages.shift(); }, () => true);
  assert.deepEqual(paths, ['/orders','/orders?beforeNo=50&beforeId=b']);
  assert.deepEqual(result.map(o => o.id), ['z','b','a','old']);
});

test('discards partial snapshot when session changes', async () => {
  let current = true, calls = 0;
  const result = await loadActiveOrderQueue(async () => {
    calls++;
    current = false;
    return { orders: [{id:'a',no:3}], nextBeforeNo:3, nextBeforeId:'a' };
  }, () => current);
  assert.equal(calls,1);
  assert.equal(result,null);
});

test('rejects repeated cursor and does not publish an incomplete snapshot on failure', async () => {
  let calls = 0;
  await assert.rejects(loadActiveOrderQueue(async () => {
    calls++;
    return { orders: [{id:'a',no:3}], nextBeforeNo:3, nextBeforeId:'a' };
  }, () => true), /cursor/i);
  assert.equal(calls,2);
  calls = 0;
  await assert.rejects(loadActiveOrderQueue(async () => {
    if (++calls === 2) throw Error('offline');
    return {orders:[{id:'a',no:3}], nextBeforeNo:3, nextBeforeId:'a'};
  }, () => true), /offline/);
});
