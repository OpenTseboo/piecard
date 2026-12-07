import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issue, verify } from './token.ts';

test('token round trip, tamper, expiry', () => {
  const t = issue({ u: 'u1', w: 'w1' }, 's');
  assert.equal(verify(t, 's')?.u, 'u1');
  assert.equal(verify(t, 'other'), null);
  assert.equal(verify(t.replace(/^./, 'x'), 's'), null);
  assert.equal(verify(issue({ u: 'u1', w: 'w1' }, 's', -1), 's'), null);
});
