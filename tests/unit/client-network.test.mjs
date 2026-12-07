import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientNetwork } from '../../server/utils/client-network.js';

test('IPv6 aliases and privacy addresses share the network budget',()=>{
  assert.equal(clientNetwork({ip:'2001:db8:0:1::1'}),clientNetwork({ip:'2001:0db8:0000:0001:abcd::2'}));
  assert.notEqual(clientNetwork({ip:'2001:db8:0:2::1'}),clientNetwork({ip:'2001:db8:0:1::1'}));
  assert.equal(clientNetwork({ip:'::ffff:192.0.2.1'}),'192.0.2.1');
  assert.equal(clientNetwork({ip:'::ffff:c000:201'}),'192.0.2.1');
  assert.equal(clientNetwork({ip:'192.0.2.1'}),'192.0.2.1');
});
