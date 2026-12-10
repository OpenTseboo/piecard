// Incoming phone calls. Asterisk asks /api/sip/incoming, PieCard rings, and the provider only gets an answer when a
// human takes the call here (answer -> AMI redirect into the LiveKit room). State lives in phone_call.status.
import { timingSafeEqual } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { SipClient } from 'livekit-server-sdk';
import postgres from 'postgres';
import { ami } from './ami.ts';
import { blockedDestination, findContact, normalizeNumber } from './phone.ts';
import type { PhoneCallDto, PhoneCallStatus } from './phone-types.ts';
import { phoneCall, phoneContact, sipAccount, user, workspace } from './schema.ts';

export type PhoneRow = typeof phoneCall.$inferSelect;
type Contact = { id: string; name: string; company: string | null; tone: string | null; ringThrough: boolean };
type Change = Partial<Pick<PhoneRow, 'status' | 'answeredAt' | 'endedAt'>>;

export type Deps = {
  ami: typeof ami;
  publish(workspaceId: string, userIds: string[], event: any): Promise<void>;
  isOnline(workspaceId: string, userId: string): Promise<boolean>;
  createRoom(name: string): Promise<unknown>;
  deleteRoom(name: string): Promise<unknown>;
  rateLimited(key: string, max: number, windowSec: number): Promise<boolean>;
  /** Resolves when the callee picks up, rejects when not (no answer, busy, error). */
  sipDial(e164: string, room: string, account: { id: string; clir: boolean }): Promise<void>;
  token(workspaceId: string, userId: string, id: string): Promise<{ url: string; token: string }>;
  store: {
    account(accountId: string): Promise<{ workspaceId: string; userId: string; phone: boolean } | undefined>;
    profile(workspaceId: string, userId: string, remote: string): Promise<{ contact: Contact | null; allDevices: boolean }>;
    outAccount(workspaceId: string, userId: string): Promise<{ id: string; clir: boolean; allowPremium: boolean } | undefined>;
    /** Calls of the user that are ringing or running. */
    activeCount(workspaceId: string, userId: string): Promise<number>;
    insert(v: { workspaceId: string; userId: string; direction: 'in' | 'out'; remote: string; contactId?: string | null; status: 'ringing'; channel?: string }): Promise<PhoneRow>;
    get(workspaceId: string, id: string): Promise<PhoneRow | undefined>;
    byChannel(chan: string): Promise<PhoneRow | undefined>;
    /** Atomic: only changes the row while it still has status `from` (and belongs to userId, if given). */
    transition(workspaceId: string, id: string, from: PhoneCallStatus, set: Change, userId?: string): Promise<PhoneRow | undefined>;
  };
};

const owner = async <T>(fn: (q: ReturnType<typeof drizzle>) => Promise<T>) => {
  const sql = postgres(process.env.DATABASE_OWNER_URL!, { max: 1 });
  try { return await fn(drizzle(sql, { casing: 'snake_case' })); } finally { await sql.end(); }
};

let outTrunk: string | undefined; // ponytail: cached per process; restart after recreating the trunk
const sipClient = () => new SipClient(process.env.LIVEKIT_URL!, process.env.LIVEKIT_API_KEY!, process.env.LIVEKIT_API_SECRET!);

async function realDeps(): Promise<Deps> {
  const [{ withTenant }, calls, redis] = await Promise.all([import('./db'), import('./calls'), import('./redis')]);
  return {
    ami, publish: redis.publish, isOnline: redis.isOnline,
    // ponytail: no E2EE for phone rooms, the call leaves PieCard anyway
    createRoom: (name) => calls.roomService().createRoom({ name, maxParticipants: 2, emptyTimeout: 60, departureTimeout: 20 }),
    deleteRoom: (name) => calls.roomService().deleteRoom(name),
    rateLimited: redis.rateLimited,
    sipDial: async (e164, room, account) => {
      // createSipParticipant wants the trunk's id, not its name
      outTrunk ??= (await sipClient().listSipOutboundTrunk()).find((t) => t.name === 'piecard-out')?.sipTrunkId;
      if (!outTrunk) throw new Error('outbound trunk piecard-out missing');
      await sipClient().createSipParticipant(outTrunk, e164, room, {
        participantIdentity: 'sip_' + e164, ringingTimeout: 45, playDialtone: true, waitUntilAnswered: true,
        headers: { 'X-PC-Account': account.id, ...(account.clir ? { 'X-PC-Clir': '1' } : {}) },
      });
    },
    token: async (workspaceId, userId, id) => {
      const [me] = await withTenant(workspaceId, (tx) => tx.select({ id: user.id, name: user.name }).from(user).where(eq(user.id, userId)));
      return { url: process.env.LIVEKIT_PUBLIC_URL!, token: await calls.roomToken({ workspaceId, id }, me, false) };
    },
    store: {
      outAccount: (w, u) => withTenant(w, async (tx) => (await tx.select({ id: sipAccount.id, clir: sipAccount.clir, allowPremium: sipAccount.allowPremium })
        .from(sipAccount).where(eq(sipAccount.userId, u)))[0]),
      activeCount: (w, u) => withTenant(w, async (tx) => (await tx.select({ id: phoneCall.id }).from(phoneCall)
        .where(and(eq(phoneCall.userId, u), inArray(phoneCall.status, ['ringing', 'answered'])))).length),
      account: (id) => owner(async (q) => (await q.select({ workspaceId: sipAccount.workspaceId, userId: sipAccount.userId, phone: workspace.phone })
        .from(sipAccount).innerJoin(workspace, eq(workspace.id, sipAccount.workspaceId)).where(eq(sipAccount.id, id)))[0]),
      profile: (w, u, remote) => withTenant(w, async (tx) => {
        const contacts = await tx.select().from(phoneContact).where(eq(phoneContact.userId, u));
        const c = findContact(contacts, remote);
        const [me] = await tx.select({ sounds: user.sounds }).from(user).where(eq(user.id, u));
        return { contact: c ? { id: c.id, name: c.name, company: c.company, tone: c.tone, ringThrough: c.ringThrough } : null, allDevices: me?.sounds.phoneAllDevices !== false };
      }),
      insert: (v) => withTenant(v.workspaceId, async (tx) => (await tx.insert(phoneCall).values(v).returning())[0]),
      get: (w, id) => withTenant(w, async (tx) => (await tx.select().from(phoneCall).where(eq(phoneCall.id, id)))[0]),
      byChannel: (chan) => owner(async (q) => (await q.select().from(phoneCall)
        .where(and(eq(phoneCall.channel, chan), inArray(phoneCall.status, ['ringing', 'answered']))).orderBy(desc(phoneCall.startedAt)).limit(1))[0]),
      transition: (w, id, from, set, userId) => withTenant(w, async (tx) =>
        (await tx.update(phoneCall).set(set).where(and(eq(phoneCall.id, id), eq(phoneCall.status, from), userId ? eq(phoneCall.userId, userId) : undefined)).returning())[0]),
    },
  };
}

const roomOf = (c: { workspaceId: string; id: string }) => `${c.workspaceId}.${c.id}`; // = lib/calls.ts roomName
const dto = (r: PhoneRow): PhoneCallDto => ({
  id: r.id, direction: r.direction, remote: r.remote, status: r.status, startedAt: r.startedAt.toISOString(),
  answeredAt: r.answeredAt?.toISOString() ?? null, endedAt: r.endedAt?.toISOString() ?? null, contactId: r.contactId,
});
// Every status change goes to the owner's devices: History and the missed badge update live, an outgoing call page learns it was answered.
const changed = <T extends PhoneRow | undefined>(d: Deps, r: T): Promise<unknown> => (r ? d.publish(r.workspaceId, [r.userId], { type: 'phoneCall', call: dto(r) }) : Promise.resolve());
const stopRing = (d: Deps, r: PhoneRow) => d.publish(r.workspaceId, [r.userId], { type: 'phoneRingStop', id: r.id });

export function hookAuthorized(req: Request): boolean {
  const want = process.env.SIP_HOOK_SECRET;
  const got = req.headers.get('x-pc-secret') ?? '';
  return !!want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function incoming(p: { account: string; from: string; chan: string }, d?: Deps): Promise<'ring' | 'busy'> {
  d ??= await realDeps();
  const acc = await d.store.account(p.account);
  if (!acc?.phone) return 'busy';
  // E.164 for contact match and history; providers send 0221…, 49221… or +49221…; anonymous stays as sent
  const from = normalizeNumber(p.from) ?? normalizeNumber('+' + p.from) ?? p.from;
  const { contact, allDevices } = await d.store.profile(acc.workspaceId, acc.userId, from);
  const row = await d.store.insert({ workspaceId: acc.workspaceId, userId: acc.userId, direction: 'in', remote: from, contactId: contact?.id ?? null, status: 'ringing', channel: p.chan });
  if (!(await d.isOnline(acc.workspaceId, acc.userId))) {
    await changed(d, await d.store.transition(row.workspaceId, row.id, 'ringing', { status: 'missed', endedAt: new Date() }));
    return 'busy';
  }
  await d.createRoom(roomOf(row));
  await d.publish(row.workspaceId, [row.userId], { type: 'phoneRing', call: dto(row), contact, ...(allDevices ? {} : { onlyLast: true }) });
  return 'ring';
}

export async function answer(workspaceId: string, userId: string, id: string, d?: Deps): Promise<{ url: string; token: string } | 'taken' | 'gone'> {
  d ??= await realDeps();
  const row = await d.store.transition(workspaceId, id, 'ringing', { status: 'answered', answeredAt: new Date() }, userId);
  if (!row) {
    const was = await d.store.get(workspaceId, id);
    return was?.userId === userId && was.status === 'answered' ? 'taken' : 'gone';
  }
  try {
    await d.ami({ Action: 'Setvar', Channel: row.channel!, Variable: 'PC_ROOM', Value: roomOf(row) });
    await d.ami({ Action: 'Redirect', Channel: row.channel!, Context: 'to-livekit', Exten: 's', Priority: '1' });
  } catch (e) {
    await changed(d, await d.store.transition(workspaceId, id, 'answered', { status: 'failed', endedAt: new Date() }));
    await stopRing(d, row);
    throw e;
  }
  await changed(d, row);
  await stopRing(d, row);
  return d.token(workspaceId, userId, id);
}

// Declining on one device ends the call for all (always the same person); Asterisk hangs up with "busy".
export async function decline(workspaceId: string, userId: string, id: string, d?: Deps): Promise<void> {
  d ??= await realDeps();
  const row = await d.store.transition(workspaceId, id, 'ringing', { status: 'declined', endedAt: new Date() }, userId);
  if (!row) return;
  await d.ami({ Action: 'Hangup', Channel: row.channel!, Cause: '17' }).catch(() => {}); // channel may be gone already
  await changed(d, row);
  await stopRing(d, row);
}

// Asterisk hangup hook (both dialplan contexts). Idempotent.
export async function ended(chan: string, _cause: number, d?: Deps): Promise<void> {
  d ??= await realDeps();
  const row = await d.store.byChannel(chan);
  if (!row) return;
  const now = new Date();
  const missed = await d.store.transition(row.workspaceId, row.id, 'ringing', { status: 'missed', endedAt: now });
  if (missed) { await changed(d, missed); await stopRing(d, row); return; }
  const done = await d.store.transition(row.workspaceId, row.id, 'answered', { status: 'ended', endedAt: now });
  if (done) { await changed(d, done); await d.deleteRoom(roomOf(row)).catch(() => {}); }
}

// LiveKit webhook. false: not a phone call (normal call room).
export async function syncPhone(workspaceId: string, id: string, event: 'participant_left' | 'room_finished', identity?: string, d?: Deps): Promise<boolean> {
  d ??= await realDeps();
  const row = await d.store.get(workspaceId, id);
  if (!row) return false;
  if (event === 'room_finished' || identity?.startsWith('sip_') || identity === row.userId) {
    const now = new Date();
    const done = await d.store.transition(workspaceId, id, 'answered', { status: 'ended', endedAt: now });
    if (done) { await changed(d, done); await d.deleteRoom(roomOf(row)).catch(() => {}); }
    // never connected (e.g. web restarted while it rang): do not leave it counting as active
    else if (event === 'room_finished') await changed(d, await d.store.transition(workspaceId, id, 'ringing', { status: row.direction === 'out' ? 'failed' : 'missed', endedAt: now }));
    // I left my outgoing call while it still rings (tab closed, navigated away): cancel it like hangup(). Deleting the room
    // drops the SIP participant, so livekit-sip cancels the INVITE and nobody answers into silence.
    else if (identity === row.userId && row.direction === 'out') {
      const cancelled = await d.store.transition(workspaceId, id, 'ringing', { status: 'failed', endedAt: now });
      if (cancelled) { await changed(d, cancelled); await d.deleteRoom(roomOf(row)).catch(() => {}); }
    }
  }
  return true;
}

export type DialResult = { id: string; url: string; token: string } | { error: 'invalid' | 'blocked' | 'rate' | 'busy' | 'noAccount' };

// Outgoing: the row and room exist at once, the call itself rings in the background and the client hears about failure by event.
export async function dial(workspaceId: string, userId: string, raw: string, d?: Deps): Promise<DialResult> {
  d ??= await realDeps();
  const e164 = normalizeNumber(raw);
  if (!e164) return { error: 'invalid' };
  const acc = await d.store.outAccount(workspaceId, userId);
  if (!acc) return { error: 'noAccount' };
  if (blockedDestination(e164) && !acc.allowPremium) return { error: 'blocked' };
  if (await d.rateLimited('phone:' + userId, 10, 60)) return { error: 'rate' };
  if ((await d.store.activeCount(workspaceId, userId)) >= 2) return { error: 'busy' };
  const row = await d.store.insert({ workspaceId, userId, direction: 'out', remote: e164, status: 'ringing' });
  let t;
  try {
    await d.createRoom(roomOf(row));
    t = await d.token(workspaceId, userId, row.id);
  } catch (e) {
    await changed(d, await d.store.transition(workspaceId, row.id, 'ringing', { status: 'failed', endedAt: new Date() }));
    throw e;
  }
  void d.sipDial(e164, roomOf(row), acc).then(
    async () => { await changed(d, await d.store.transition(workspaceId, row.id, 'ringing', { status: 'answered', answeredAt: new Date() })); },
    async () => {
      await changed(d, await d.store.transition(workspaceId, row.id, 'ringing', { status: 'failed', endedAt: new Date() }));
      await d.deleteRoom(roomOf(row)).catch(() => {});
    },
  ).catch(() => {});
  return { id: row.id, ...t };
}

export async function hangup(workspaceId: string, userId: string, id: string, d?: Deps): Promise<void> {
  d ??= await realDeps();
  const row = await d.store.get(workspaceId, id);
  if (!row || row.userId !== userId) return;
  // An incoming call that still rings is declined, not hung up. An answered one (either direction) ends here even
  // when no LiveKit webhook follows (e.g. the client left before it reached the room); syncPhone is idempotent.
  if (row.direction === 'in' && row.status !== 'answered') return;
  await d.deleteRoom(roomOf(row)).catch(() => {});
  const set = { endedAt: new Date() };
  await changed(d, await d.store.transition(workspaceId, id, 'ringing', { ...set, status: 'failed' }, userId)
    ?? await d.store.transition(workspaceId, id, 'answered', { ...set, status: 'ended' }, userId));
}
