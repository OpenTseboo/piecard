import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleOnline, pickLast, lastActive } from './online.ts';

const ws = () => ({}) as never;

test('online endpoint', () => {
  const s = ws();
  const sockets = new Map([['w1:u1', new Set([s])]]);
  const get = (u: string, auth?: string) => handleOnline(`/online?w=w1&u=${u}`, auth, sockets, 'sec');
  assert.equal(get('u1').status, 401);
  assert.equal(get('u1', 'Bearer nope').status, 401);
  assert.deepEqual(get('u2', 'Bearer sec'), { status: 200, body: { online: false } });
  assert.deepEqual(get('u1', 'Bearer sec'), { status: 200, body: { online: true } });
});

test('pickLast takes the most recently active socket', () => {
  const a = ws(), b = ws();
  lastActive.set(a, 100);
  lastActive.set(b, 200);
  assert.equal(pickLast(new Set([a, b])), b);
  assert.equal(pickLast(new Set()), undefined);
});
