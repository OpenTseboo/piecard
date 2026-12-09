import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answer, decline, ended, hookAuthorized, incoming, syncPhone, type Deps, type PhoneRow } from './phone-calls.ts';

function setup(o: { online?: boolean; phone?: boolean; allDevices?: boolean } = {}) {
  const rows: PhoneRow[] = [];
  const amis: Record<string, string>[] = [];
  const events: { to: string[]; event: any }[] = [];
  const rooms: string[] = [];
  const deps: Deps = {
    ami: async (a) => { amis.push(a); return []; },
    publish: async (_w, to, event) => { events.push({ to, event }); },
    isOnline: async () => o.online ?? true,
    createRoom: async (n) => { rooms.push('+' + n); },
    deleteRoom: async (n) => { rooms.push('-' + n); },
    token: async () => ({ url: 'wss://lk', token: 'jwt' }),
    store: {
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
  return { deps, rows, amis, events, rooms };
}
const p = { account: 'acc', from: '+49221470', chan: 'PJSIP/x-1' };

test('incoming busy when offline', async () => {
  const t = setup({ online: false });
  assert.equal(await incoming(p, t.deps), 'busy');
  assert.equal(t.rows[0].status, 'missed');
  assert.equal(t.events.length, 0);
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
