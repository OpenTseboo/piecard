import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expiryFor, linkToken, linkUsable, parseLinkPath, policyOf, slugify, validName, validPasscode } from './invites.ts';

const now = Date.UTC(2026, 0, 1);
const day = 86_400_000;

test('expiry follows the choice and the workspace cap', () => {
  const p = policyOf({});
  assert.equal(expiryFor('24h', p, now)!.getTime(), now + day);
  assert.equal(expiryFor('7d', p, now)!.getTime(), now + 7 * day);
  assert.equal(expiryFor('revoked', p, now), null);
  assert.equal(expiryFor('call', p, now)!.getTime(), now + 30 * day);
  const strict = policyOf({ max_link_days: 3, allow_unlimited: false });
  assert.equal(expiryFor('7d', strict, now)!.getTime(), now + 3 * day);
  assert.equal(expiryFor('revoked', strict, now)!.getTime(), now + 3 * day);
});

test('link usability', () => {
  const ok = { revokedAt: null, expiresAt: new Date(now + 1000), maxUses: 5, uses: 4, callId: null };
  assert.ok(linkUsable(ok, false, now));
  assert.ok(!linkUsable({ ...ok, revokedAt: new Date(now) }, false, now));
  assert.ok(!linkUsable({ ...ok, expiresAt: new Date(now) }, false, now));
  assert.ok(!linkUsable({ ...ok, uses: 5 }, false, now));
  assert.ok(linkUsable({ ...ok, maxUses: null, uses: 99, expiresAt: null }, false, now));
  assert.ok(!linkUsable({ ...ok, callId: 'c' }, false, now), 'only this call: call over');
  assert.ok(linkUsable({ ...ok, callId: 'c' }, true, now));
});

test('token and path', () => {
  const t = linkToken('3f1c', 'secret');
  assert.match(t, /^[0-9a-f]{32}$/);
  assert.equal(t, linkToken('3f1c', 'secret'));
  assert.notEqual(t, linkToken('3f1c', 'other'));
  assert.equal(parseLinkPath(`relaunch-nordwerk-${t}`), t);
  assert.equal(parseLinkPath(t), t);
  assert.equal(parseLinkPath(`x${t}`), null);
  assert.equal(parseLinkPath('nope'), null);
  assert.equal(slugify('Relaunch Nordwerk – Größe!'), 'relaunch-nordwerk-grosse');
});

test('guest input', () => {
  assert.ok(validName('Al'));
  assert.ok(!validName(' A '));
  assert.ok(!validName('x'.repeat(61)));
  assert.ok(validPasscode('012345'));
  assert.ok(!validPasscode('12345'));
});
