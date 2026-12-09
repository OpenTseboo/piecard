import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveStatus, remindAt, statusUntil } from './status.ts';

const now = new Date(2026, 11, 9, 15, 30); // Wednesday

test('status expires', () => {
  assert.equal(liveStatus('Urlaub', null, now), 'Urlaub');
  assert.equal(liveStatus('Urlaub', new Date(2026, 11, 9, 16), now), 'Urlaub');
  assert.equal(liveStatus('Urlaub', new Date(2026, 11, 9, 15), now), null);
  assert.equal(liveStatus(null, null, now), null);
});

test('status durations', () => {
  assert.equal(statusUntil('never', now), null);
  assert.equal(new Date(statusUntil('h1', now)!).getHours(), 16);
  assert.deepEqual(new Date(statusUntil('today', now)!), new Date(2026, 11, 10));
  assert.deepEqual(new Date(statusUntil('week', now)!), new Date(2026, 11, 14)); // Monday
  assert.deepEqual(new Date(statusUntil('week', new Date(2026, 11, 14, 9))!), new Date(2026, 11, 21)); // Monday → next Monday
});

test('reminder times', () => {
  assert.equal(new Date(remindAt('m20', now)).getMinutes(), 50);
  assert.deepEqual(new Date(remindAt('h3', now)), new Date(2026, 11, 9, 18, 30));
  assert.deepEqual(new Date(remindAt('tomorrow', now)), new Date(2026, 11, 10, 9));
});
