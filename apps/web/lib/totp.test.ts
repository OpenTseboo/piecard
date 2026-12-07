import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32, totp, verifyTotp } from './totp.ts';

const secret = base32(Buffer.from('12345678901234567890')); // RFC 6238 test key

test('RFC 6238 vectors (last 6 digits)', () => {
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(totp(secret, 59_000), '287082');
  assert.equal(totp(secret, 1111111109_000), '081804');
  assert.equal(totp(secret, 20000000000_000), '353130');
});

test('verify accepts ±1 step, rejects others', () => {
  const t = 1111111109_000;
  assert.ok(verifyTotp(secret, totp(secret, t - 30_000), t));
  assert.ok(!verifyTotp(secret, totp(secret, t - 90_000), t));
  assert.ok(!verifyTotp(secret, 'abcdef', t));
});
