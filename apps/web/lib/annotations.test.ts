import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, contentBox, decode, encode, fresh, hits, LASER_MS, type Stroke } from './annotations.ts';

const lena = { id: 'lena', canClear: false };
const sharer = { id: 'arvid', canClear: true };
const pen = (id: string, author: string): Stroke => ({ id, author, tool: 'pen', color: 'red', pts: [[0.1, 0.1]] });

test('add, append and replace points', () => {
  let s = apply([], { t: 'add', s: pen('a', 'lena') }, lena);
  s = apply(s, { t: 'pts', id: 'a', pts: [[0.2, 0.2], [0.3, 0.3]] }, lena);
  assert.equal(s[0].pts.length, 3);
  s = apply(s, { t: 'pts', id: 'a', pts: [[0.9, 0.9]], replace: true }, lena);
  assert.deepEqual(s[0].pts, [[0.1, 0.1], [0.9, 0.9]]);
  assert.equal(apply(s, { t: 'add', s: pen('a', 'lena') }, lena), s, 'duplicate add is ignored');
});

test('nobody adds or changes strokes in someone else\'s name', () => {
  const s = [pen('a', 'arvid')];
  assert.equal(apply([], { t: 'add', s: pen('x', 'arvid') }, lena).length, 0);
  assert.equal(apply(s, { t: 'pts', id: 'a', pts: [[0.5, 0.5]] }, lena), s);
  assert.equal(apply(s, { t: 'del', id: 'a' }, lena), s, 'undo/eraser only for own strokes');
  assert.equal(apply(s, { t: 'del', id: 'a' }, sharer).length, 0);
});

test('clear and snapshot need canClear', () => {
  const s = [pen('a', 'lena'), pen('b', 'arvid')];
  assert.equal(apply(s, { t: 'clear' }, lena), s);
  assert.equal(apply(s, { t: 'clear' }, sharer).length, 0);
  assert.equal(apply(s, { t: 'snap', strokes: [] }, lena), s);
  assert.deepEqual(apply([], { t: 'snap', strokes: s }, sharer), s);
});

test('letterboxing', () => {
  assert.deepEqual(contentBox(200, 100, 1920, 1080), { x: (200 - 1920 * (100 / 1080)) / 2, y: 0, w: 1920 * (100 / 1080), h: 100 });
  const tall = contentBox(100, 200, 1600, 900);
  assert.equal(tall.x, 0);
  assert.equal(tall.w, 100);
  assert.equal(tall.y, (200 - 56.25) / 2);
});

test('eraser hits lines and rectangle edges, not the inside', () => {
  const line: Stroke = { id: 'l', author: 'a', tool: 'pen', color: 'blue', pts: [[0, 0], [1, 1]] };
  assert.ok(hits(line, [0.5, 0.505]));
  assert.ok(!hits(line, [0.5, 0.2]));
  const rect: Stroke = { id: 'r', author: 'a', tool: 'rect', color: 'blue', pts: [[0.2, 0.2], [0.8, 0.8]] };
  assert.ok(hits(rect, [0.2, 0.5]));
  assert.ok(!hits(rect, [0.5, 0.5]));
});

test('wire format round trip, garbage is dropped', () => {
  assert.deepEqual(decode(encode({ t: 'del', id: 'a' })), { t: 'del', id: 'a' });
  assert.equal(decode(new TextEncoder().encode('nope')), null);
});

test('laser strokes are stamped on receipt and vanish after LASER_MS', () => {
  const s = apply([pen('p', 'lena')], { t: 'add', s: { ...pen('l', 'lena'), tool: 'laser' } }, lena);
  const at = s[1].at!;
  assert.ok(Math.abs(at - Date.now()) < 1000);
  assert.equal(fresh(s, at + LASER_MS - 1).length, 2);
  assert.deepEqual(fresh(s, at + LASER_MS).map((x) => x.id), ['p'], 'pen strokes stay');
});
