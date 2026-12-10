import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, decline, dial, hangup, ended, hookAuthorized, incoming, syncPhone, type Deps, type PhoneRow } from './phone-calls.ts';

function setup(o: { online?: boolean; phone?: boolean; allDevices?: boolean; premium?: boolean; clir?: boolean; sipFails?: boolean; sipHangs?: boolean; roomFails?: boolean } = {}) {
  const sips: { number: string; room: string; account: { id: string; clir: boolean } }[] = [];
  const hits: Record<string, number> = {};
  const rows: PhoneRow[] = [];
  const amis: Record<string, string>[] = [];
  const events: { to: string[]; event: any }[] = [];
  const rooms: string[] = [];
  const deps: Deps = {
    ami: async (a) => { amis.push(a); return []; },
    publish: async (_w, to, event) => { events.push({ to, event }); },
    isOnline: async () => o.online ?? true,
    createRoom: async (n) => { if (o.roomFails) throw new Error('lk down'); rooms.push('+' + n); },
    deleteRoom: async (n) => { rooms.push('-' + n); },
    rateLimited: async (k, max) => (hits[k] = (hits[k] ?? 0) + 1) > max,
    sipDial: async (number, room, account) => { sips.push({ number, room, account }); if (o.sipHangs) await new Promise(() => {}); if (o.sipFails) throw new Error('no answer'); },
    token: async () => ({ url: 'wss://lk', token: 'jwt' }),
    store: {
      outAccount: async () => ({ id: 'acc', clir: o.clir ?? false, allowPremium: o.premium ?? false }),
      activeCount: async () => rows.filter((r) => r.status === 'ringing' || r.status === 'answered').length,
      account: async (id) => (id === 'acc' ? { workspaceId: 'w', userId: 'u', phone: o.phone ?? true } : undefined),
      profile: async (_w, _u, remote) => ({ contact: remote === '+49221470' ? { id: 'c1', name: 'Erika', company: null, tone: null, ringThrough: false } : null, allDevices: o.allDevices ?? true }),
      insert: async (v) => { const r = { id: 'call' + rows.length, startedAt: new Date(), answeredAt: null, endedAt: null, ...v } as PhoneRow; rows.push(r); return r; },
      get: async (_w, id) => rows.find((r) => r.id === id),
      byChannel: async (chan) => rows.filter((r) => r.channel === chan && (r.status === 'ringing' || r.status === 'answered')).at(-1),
      transition: async (_w, id, from, set, userId) => {
        const r = rows.find((x) => x.id === id && x.status === from && (!userId || x.userId === userId));
        return r && Object.assign(r, set);
      },
    },
  };
  return { deps, rows, amis, events, rooms, sips };
}
const statuses = (events: { to: string[]; event: any }[]) => events.filter((e) => e.event.type === 'phoneCall').map((e) => e.event.call.status);
const p = { account: 'acc', from: '+49221470', chan: 'PJSIP/x-1' };

test('incoming busy when offline', async () => {
  const t = setup({ online: false });
  assert.equal(await incoming(p, t.deps), 'busy');
  assert.equal(t.rows[0].status, 'missed');
  assert.deepEqual(statuses(t.events), ['missed']); // the badge and history hear about it, nobody rings
});

test('incoming rings online user', async () => {
  const t = setup();
  assert.equal(await incoming(p, t.deps), 'ring');
  assert.equal(t.rows[0].status, 'ringing');
  assert.deepEqual(t.rooms, ['+w.call0']);
  assert.equal(t.events.length, 1);
  assert.equal(t.events[0].event.type, 'phoneRing');
  assert.equal(t.events[0].event.contact.name, 'Erika');
  assert.equal(t.events[0].event.onlyLast, undefined);
});

test('phoneAllDevices off rings only the last device', async () => {
  const t = setup({ allDevices: false });
  await incoming(p, t.deps);
  assert.equal(t.events[0].event.onlyLast, true);
});

test('phone disabled workspace is busy', async () => {
  const t = setup({ phone: false });
  assert.equal(await incoming(p, t.deps), 'busy');
  assert.equal(t.rows.length, 0);
  assert.equal(await incoming({ ...p, account: 'nope' }, t.deps), 'busy');
});

test('second answer loses', async () => {
  const t = setup();
  await incoming(p, t.deps);
  assert.deepEqual(await answer('w', 'u', 'call0', t.deps), { url: 'wss://lk', token: 'jwt' });
  assert.equal(await answer('w', 'u', 'call0', t.deps), 'taken');
  assert.equal(await answer('w', 'u', 'zzz', t.deps), 'gone');
  assert.equal(t.amis.filter((a) => a.Action === 'Redirect').length, 1);
  assert.deepEqual(t.amis[0], { Action: 'Setvar', Channel: 'PJSIP/x-1', Variable: 'PC_ROOM', Value: 'w.call0' });
  assert.equal(t.events.at(-1)!.event.type, 'phoneRingStop');
});

test('ended before answer marks missed and stops ring', async () => {
  const t = setup();
  await incoming(p, t.deps);
  await ended('PJSIP/x-1', 19, t.deps);
  await ended('PJSIP/x-1', 19, t.deps);
  assert.equal(t.rows[0].status, 'missed');
  assert.equal(t.events.filter((e) => e.event.type === 'phoneRingStop').length, 1);
  assert.equal(await answer('w', 'u', 'call0', t.deps), 'gone');
});

test('ended after answer deletes room', async () => {
  const t = setup();
  await incoming(p, t.deps);
  await answer('w', 'u', 'call0', t.deps);
  await ended('PJSIP/x-1', 16, t.deps);
  assert.equal(t.rows[0].status, 'ended');
  assert.ok(t.rooms.includes('-w.call0'));
});

test('decline hangs up with cause 17 for everyone', async () => {
  const t = setup();
  await incoming(p, t.deps);
  await decline('w', 'u', 'call0', t.deps);
  assert.equal(t.rows[0].status, 'declined');
  assert.deepEqual(t.amis[0], { Action: 'Hangup', Channel: 'PJSIP/x-1', Cause: '17' });
  assert.equal(t.events.at(-1)!.event.type, 'phoneRingStop');
});

test('syncPhone ends answered call when sip side leaves; unknown id is a normal call', async () => {
  const t = setup();
  await incoming(p, t.deps);
  await answer('w', 'u', 'call0', t.deps);
  assert.equal(await syncPhone('w', 'other', 'room_finished', undefined, t.deps), false);
  assert.equal(await syncPhone('w', 'call0', 'participant_left', 'someone', t.deps), true);
  assert.equal(t.rows[0].status, 'answered');
  assert.equal(await syncPhone('w', 'call0', 'participant_left', 'sip_123', t.deps), true);
  assert.equal(t.rows[0].status, 'ended');
});

test('hook rejects wrong secret', () => {
  process.env.SIP_HOOK_SECRET = 'good';
  const r = (s?: string) => new Request('http://x', { method: 'POST', headers: s ? { 'x-pc-secret': s } : {} });
  assert.ok(hookAuthorized(r('good')));
  assert.ok(!hookAuthorized(r('bad')));
  assert.ok(!hookAuthorized(r()));
  delete process.env.SIP_HOOK_SECRET;
  assert.ok(!hookAuthorized(r('')));
});

test('ended with a reused channel name hits the new call, not the old one', async () => {
  const t = setup();
  await incoming(p, t.deps);
  await ended('PJSIP/x-1', 19, t.deps); // call0 missed
  await incoming(p, t.deps); // call1, same channel name after an Asterisk restart
  await ended('PJSIP/x-1', 19, t.deps);
  assert.equal(t.rows[1].status, 'missed');
  assert.equal(t.events.filter((e) => e.event.type === 'phoneRingStop' && e.event.id === 'call1').length, 1);
});

test('caller number is normalised for contact match and history', async () => {
  for (const from of ['0221470', '49221470', '+49221470']) {
    const t = setup();
    await incoming({ ...p, from }, t.deps);
    assert.equal(t.rows[0].remote, '+49221470');
    assert.equal(t.events[0].event.contact.name, 'Erika');
  }
  const t = setup();
  await incoming({ ...p, from: 'anonymous' }, t.deps);
  assert.equal(t.rows[0].remote, 'anonymous');
});

const flush = () => new Promise((r) => setImmediate(r));

test('dial rejects premium', async () => {
  const t = setup();
  assert.deepEqual(await dial('w', 'u', '+499001234567', t.deps), { error: 'blocked' });
  assert.equal(t.sips.length, 0);
  assert.equal(t.rows.length, 0);
});

test('dial allows premium when enabled', async () => {
  const t = setup({ premium: true });
  assert.ok('token' in (await dial('w', 'u', '+499001234567', t.deps)));
  await flush();
  assert.equal(t.sips[0].number, '+499001234567');
});

test('dial rejects garbage', async () => {
  assert.deepEqual(await dial('w', 'u', 'abc', setup().deps), { error: 'invalid' });
});

test('dial rate limited', async () => {
  const t = setup();
  for (let i = 0; i < 10; i++) await dial('w', 'u', '+49221470', t.deps);
  assert.deepEqual(await dial('w', 'u', '+49221470', t.deps), { error: 'rate' });
});

test('dial busy with two calls running', async () => {
  const t = setup();
  await dial('w', 'u', '+49221470', t.deps);
  await dial('w', 'u', '+49221471', t.deps);
  assert.deepEqual(await dial('w', 'u', '+49221472', t.deps), { error: 'busy' });
});

test('dial creates sip participant with account header', async () => {
  const t = setup({ clir: true });
  const r = await dial('w', 'u', '0221470', t.deps);
  assert.deepEqual(r, { id: 'call0', url: 'wss://lk', token: 'jwt' });
  assert.equal(t.rows[0].direction, 'out');
  assert.equal(t.rows[0].remote, '+49221470');
  assert.deepEqual(t.rooms, ['+w.call0']);
  await flush();
  assert.equal(t.sips.length, 1);
  assert.deepEqual([t.sips[0].number, t.sips[0].room, t.sips[0].account.id, t.sips[0].account.clir], ['+49221470', 'w.call0', 'acc', true]);
  assert.equal(t.rows[0].status, 'answered');
});

test('failed dial marks failed', async () => {
  const t = setup({ sipFails: true });
  await dial('w', 'u', '+49221470', t.deps);
  await flush();
  assert.equal(t.rows[0].status, 'failed');
  assert.equal(t.events.at(-1)!.event.type, 'phoneCall');
  assert.equal(t.events.at(-1)!.event.call.status, 'failed');
});

test('hangup ends answered call, fails one that never connected', async () => {
  const ringing = setup({ sipHangs: true });
  await dial('w', 'u', '+49221470', ringing.deps);
  await hangup('w', 'u', 'call0', ringing.deps);
  assert.equal(ringing.rows[0].status, 'failed');
  const t = setup();
  await dial('w', 'u', '+49221470', t.deps);
  await flush(); // answered
  await hangup('w', 'u', 'call0', t.deps);
  assert.equal(t.rows[0].status, 'ended');
  assert.ok(t.rooms.includes('-w.call0'));
});

test('hangup ends an answered incoming call and leaves a later webhook harmless', async () => {
  const t = setup();
  await incoming(p, t.deps);
  await hangup('w', 'call0', 'call0', t.deps); // wrong user: nothing
  await hangup('w', 'u', 'call0', t.deps); // still ringing: that is decline's job
  assert.equal(t.rows[0].status, 'ringing');
  await answer('w', 'u', 'call0', t.deps);
  await hangup('w', 'u', 'call0', t.deps);
  assert.equal(t.rows[0].status, 'ended');
  assert.ok(t.rooms.includes('-w.call0'));
  assert.equal(await syncPhone('w', 'call0', 'room_finished', undefined, t.deps), true);
  assert.equal(t.rows[0].status, 'ended');
});

test('room_finished closes a ringing outgoing call as failed', async () => {
  const t = setup({ sipHangs: true });
  await dial('w', 'u', '+49221470', t.deps);
  assert.equal(await syncPhone('w', 'call0', 'room_finished', undefined, t.deps), true);
  assert.equal(t.rows[0].status, 'failed');
});

test('owner leaving a ringing outgoing call cancels it at the provider', async () => {
  const t = setup({ sipHangs: true });
  await dial('w', 'u', '+49221470', t.deps);
  assert.equal(await syncPhone('w', 'call0', 'participant_left', 'someone', t.deps), true);
  assert.equal(t.rows[0].status, 'ringing'); // not the owner
  assert.equal(await syncPhone('w', 'call0', 'participant_left', 'u', t.deps), true);
  assert.equal(t.rows[0].status, 'failed');
  assert.ok(t.rooms.includes('-w.call0')); // room gone: livekit-sip drops the SIP leg, the far phone stops ringing
  assert.deepEqual(statuses(t.events), ['failed']);
});

test('dial marks the row failed when the room cannot be created', async () => {
  const t = setup({ roomFails: true });
  await assert.rejects(dial('w', 'u', '+49221470', t.deps), /lk down/);
  assert.equal(t.rows[0].status, 'failed');
});

test('phoneCall event on every status change, to the owner only', async () => {
  const t = setup();
  await incoming(p, t.deps);
  await answer('w', 'u', 'call0', t.deps);
  await ended('PJSIP/x-1', 16, t.deps);
  await incoming({ ...p, chan: 'PJSIP/x-2' }, t.deps);
  await decline('w', 'u', 'call1', t.deps);
  await incoming({ ...p, chan: 'PJSIP/x-3' }, t.deps);
  await ended('PJSIP/x-3', 19, t.deps);
  await ended('PJSIP/x-3', 19, t.deps); // idempotent: no second event
  assert.deepEqual(statuses(t.events), ['answered', 'ended', 'declined', 'missed']);
  assert.ok(t.events.filter((e) => e.event.type === 'phoneCall').every((e) => e.to.join() === 'u'));
  assert.equal(t.events.filter((e) => e.event.type === 'phoneCall').at(-1)!.event.call.id, 'call2');
});

test('phoneCall events for webhook end, hangup and outgoing answer', async () => {
  const a = setup();
  await incoming(p, a.deps);
  await answer('w', 'u', 'call0', a.deps);
  await syncPhone('w', 'call0', 'participant_left', 'sip_1', a.deps);
  assert.deepEqual(statuses(a.events), ['answered', 'ended']);
  const o = setup();
  await dial('w', 'u', '+49221470', o.deps);
  await flush();
  assert.deepEqual(statuses(o.events), ['answered']);
  assert.ok(o.events[0].event.call.answeredAt);
  await hangup('w', 'u', 'call0', o.deps);
  assert.deepEqual(statuses(o.events), ['answered', 'ended']);
  const r = setup({ sipHangs: true });
  await dial('w', 'u', '+49221470', r.deps);
  await hangup('w', 'u', 'call0', r.deps);
  assert.deepEqual(statuses(r.events), ['failed']);
});
