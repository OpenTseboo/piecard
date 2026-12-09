import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clean, dropTone, inDnd, mentions, messageLevel, phoneRing, pickTone, shouldRing, usesOf, withDefaults, FOREVER } from './sounds.ts';

const at = (iso: string) => new Date(iso); // local time (TZ of the test run)
const base = withDefaults({ rules: { lena: { kind: 'person', tone: 'glas' }, room: { kind: 'room', tone: 'own1', messages: 'off' } } });

test('tone: person before room before default', () => {
  assert.deepEqual(pickTone(base, 'lena', 'room'), { tone: 'glas', source: 'person' });
  assert.deepEqual(pickTone(base, 'tom', 'room'), { tone: 'own1', source: 'room' });
  assert.deepEqual(pickTone(base, 'tom', 'dm'), { tone: 'nordlicht', source: 'default' });
});

test('do not disturb: manual and schedule', () => {
  const tue = (hm: string) => at(`2026-12-08T${hm}:00`);
  assert.equal(inDnd(base, tue('22:00')), false);
  assert.equal(inDnd({ ...base, dndUntil: tue('23:00').toISOString() }, tue('22:00')), true);
  assert.equal(inDnd({ ...base, dndUntil: tue('21:00').toISOString() }, tue('22:00')), false);
  const sched = { ...base, schedule: { on: true, from: '19:00', to: '08:00', weekend: true } };
  assert.equal(inDnd(sched, tue('22:00')), true);
  assert.equal(inDnd(sched, tue('07:59')), true);
  assert.equal(inDnd(sched, tue('08:00')), false);
  assert.equal(inDnd(sched, at('2026-12-12T12:00:00')), true); // Saturday
  assert.equal(inDnd({ ...sched, schedule: { ...sched.schedule, from: '12:00', to: '13:00' } }, tue('12:30')), true);
});

test('ring through: rule or second call within 3 min', () => {
  const now = at('2026-12-08T22:00:00');
  const dnd = { ...base, dndUntil: '9999-12-31T00:00:00.000Z', rules: { ...base.rules, vip: { kind: 'person' as const, ringThrough: true } } };
  assert.equal(shouldRing(dnd, 'tom', 'x', now), false);
  assert.equal(shouldRing(dnd, 'vip', 'x', now), true);
  assert.equal(shouldRing(dnd, 'tom', 'x', now, now.getTime() - 60_000), true);
  assert.equal(shouldRing(dnd, 'tom', 'x', now, now.getTime() - 4 * 60_000), false);
  assert.equal(shouldRing({ ...dnd, repeatThrough: false }, 'tom', 'x', now, now.getTime() - 60_000), false);
  assert.equal(shouldRing(base, 'tom', 'x', now), true);
});

test('message level and mentions', () => {
  assert.equal(messageLevel(base, 'dm1', 'tom', true), 'all');
  assert.equal(messageLevel(base, 'g1', 'tom', false), 'mentions');
  assert.equal(messageLevel(base, 'room', 'tom', false), 'off');
  assert.equal(mentions('Hi @lena kannst du?', 'Lena Hoffmann'), true);
  assert.equal(mentions('Hi Lena', 'Lena Hoffmann'), false);
  assert.equal(mentions('@Raum bitte lesen', 'Lena Hoffmann'), true);
  assert.equal(mentions('@room', 'Lena Hoffmann'), true);
  assert.equal(mentions('@raumplan', 'Lena Hoffmann'), false);
});

test('drop a tone everywhere', () => {
  assert.deepEqual(usesOf(base, 'own1'), { default: false, phone: false, rules: [{ id: 'room', kind: 'room' }] });
  const s = dropTone({ ...base, tone: 'own1' }, 'own1');
  assert.equal(s.tone, 'nordlicht');
  assert.equal(s.rules.room.tone, undefined);
  assert.equal(s.rules.room.messages, 'off');
});

test('clean drops unknown tones, bad values and foreign keys', () => {
  const id = '00000000-0000-0000-0000-000000000001';
  const s = clean({ tone: 'evil', volume: 300, messageSound: 'x', dndUntil: 'nope', schedule: { on: true, from: '25:00' },
    rules: { [id]: { kind: 'person', tone: 'own1', messages: 'all', ringThrough: 'yes' }, bad: { kind: 'person' } }, extra: 1 }, ['own1']);
  assert.equal(s.tone, 'nordlicht');
  assert.equal(s.volume, 100);
  assert.equal(s.messageSound, 'tropfen');
  assert.equal(s.dndUntil, null);
  assert.deepEqual(s.schedule, { on: true, from: '19:00', to: '08:00', weekend: true });
  assert.deepEqual(Object.keys(s.rules), [id]);
  assert.deepEqual(s.rules[id], { kind: 'person', tone: 'own1', messages: 'all', ringThrough: undefined });
  assert.equal('extra' in s, false);
});

const now = at('2026-12-08T22:00:00');
const dndOn = { ...base, dndUntil: FOREVER };

test('phone: contact tone before phone default', () => {
  assert.deepEqual(phoneRing(base, { tone: 'glas', ringThrough: false }, now, { inCall: false }), { ring: true, tone: 'glas' });
  assert.deepEqual(phoneRing(base, { tone: null, ringThrough: false }, now, { inCall: false }), { ring: true, tone: 'klassik' });
});

test('phone: dnd silences unless ringThrough', () => {
  assert.equal(phoneRing(dndOn, { tone: null, ringThrough: false }, now, { inCall: false }).ring, false);
  assert.equal(phoneRing(dndOn, { tone: null, ringThrough: true }, now, { inCall: false }).ring, true);
  assert.equal(phoneRing(dndOn, null, now, { inCall: false }).ring, false);
});

test('phone: phoneDnd off rings in dnd', () => {
  assert.equal(phoneRing({ ...dndOn, phoneDnd: false }, null, now, { inCall: false }).ring, true);
});

test('phone: unknown silent', () => {
  assert.equal(phoneRing({ ...base, phoneUnknownSilent: true }, null, now, { inCall: false }).ring, false);
  assert.equal(phoneRing({ ...base, phoneUnknownSilent: true }, { tone: null, ringThrough: false }, now, { inCall: false }).ring, true);
});

test('phone: waiting off while in call', () => {
  assert.equal(phoneRing({ ...base, phoneWaiting: false }, null, now, { inCall: true }).ring, false);
  assert.equal(phoneRing(base, null, now, { inCall: true }).ring, true);
});

test('phone: repeat within 3 min rings through', () => {
  assert.equal(phoneRing(dndOn, null, now, { inCall: false, lastRing: now.getTime() - 60_000 }).ring, true);
  assert.equal(phoneRing(dndOn, null, now, { inCall: false, lastRing: now.getTime() - 4 * 60_000 }).ring, false);
});

test('dropTone resets phoneTone to klassik', () => {
  assert.equal(dropTone({ ...base, phoneTone: 'own1' }, 'own1').phoneTone, 'klassik');
  assert.equal(usesOf({ ...base, phoneTone: 'own1' }, 'own1').phone, true);
});

test('clean keeps and sanitises phone fields', () => {
  const s = clean({ phoneTone: 'evil', phoneDnd: false, phoneWaiting: 'x', phoneAllDevices: false, phoneUnknownSilent: true }, []);
  assert.deepEqual([s.phoneTone, s.phoneDnd, s.phoneWaiting, s.phoneAllDevices, s.phoneUnknownSilent], ['klassik', false, true, false, true]);
  assert.equal(clean({ phoneTone: 'own1' }, ['own1']).phoneTone, 'own1');
});
