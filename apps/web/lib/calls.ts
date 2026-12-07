// Calls on LiveKit. The web app is the only place that knows who may join: it signs room tokens,
// keeps call.participants up to date from the LiveKit webhook and fans changes out via Redis.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { withTenant, type Tx } from './db';
import { dropCallGuests } from './guests';
import { publish } from './redis';
import { call, participant, user } from './schema';

export type CallDto = {
  id: string; conversationId: string; startedAt: string; startedBy: string;
  participants: { id: string; name: string }[];
};

export const RING_MS = 45_000;
export const MAX_PARTICIPANTS = 25;
export const roomName = (c: { workspaceId: string; id: string }) => `${c.workspaceId}.${c.id}`;
export const parseRoom = (name: string) => {
  const [workspaceId, id] = name.split('.');
  return workspaceId && id ? { workspaceId, id } : null;
};

const env = () => ({ key: process.env.LIVEKIT_API_KEY!, secret: process.env.LIVEKIT_API_SECRET! });
export const roomService = () => new RoomServiceClient(process.env.LIVEKIT_URL!, env().key, env().secret);

export type GuestRights = { company: string | null; draw: boolean; screenshare: boolean };

// Attributes are signed: others trust admin for "clear all drawings" and guest/draw for the badge and for
// dropping strokes of guests without the right. Guests may publish only what their link allows, and their
// token is short-lived (LiveKit refreshes it while connected), so a removed guest cannot reuse it.
export async function roomToken(c: { workspaceId: string; id: string }, me: { id: string; name: string }, admin: boolean, guest?: GuestRights) {
  const at = new AccessToken(env().key, env().secret, {
    identity: me.id, name: me.name, ttl: guest ? '2m' : '12h',
    attributes: guest ? { admin: '', guest: '1', company: guest.company ?? '', draw: guest.draw ? '1' : '' } : { admin: admin ? '1' : '' },
  });
  const sources = guest && [TrackSource.CAMERA, TrackSource.MICROPHONE, ...(guest.screenshare ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : [])];
  at.addGrant({ roomJoin: true, room: roomName(c), canPublish: true, canSubscribe: true, canPublishData: true, canUpdateOwnMetadata: true, ...(sources && { canPublishSources: sources }) });
  return at.toJwt();
}

export const memberIds = async (tx: Tx, conversationId: string) =>
  (await tx.select({ id: participant.userId }).from(participant).where(eq(participant.conversationId, conversationId))).map((r) => r.id);

// Running calls of these conversations with participant names.
export async function runningCalls(tx: Tx, conversationIds: string[]): Promise<CallDto[]> {
  if (!conversationIds.length) return [];
  const rows = await tx.select().from(call).where(and(inArray(call.conversationId, conversationIds), isNull(call.endedAt)));
  const ids = [...new Set(rows.flatMap((r) => r.participants))];
  const names = new Map(ids.length ? (await tx.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))).map((u) => [u.id, u.name]) : []);
  return rows.map((r) => ({
    id: r.id, conversationId: r.conversationId, startedAt: r.startedAt.toISOString(), startedBy: r.startedBy,
    participants: r.participants.map((id) => ({ id, name: names.get(id) ?? '?' })),
  }));
}

// Applies a join/leave/room end to call.participants and fans the new state out. Called by the
// webhook and by leaveCall (so the page I go back to already sees the call ended). Idempotent.
export async function syncCall(workspaceId: string, callId: string, event: 'participant_joined' | 'participant_left' | 'room_finished', who?: string) {
  const res = await withTenant(workspaceId, async (tx) => {
    const [row] = await tx.select().from(call).where(eq(call.id, callId));
    if (!row || row.endedAt) return null;
    if (event === 'participant_joined' && who) {
      await tx.update(call).set({
        participants: sql`(select coalesce(jsonb_agg(distinct x), '[]') from jsonb_array_elements_text(${call.participants} || ${JSON.stringify([who])}::jsonb) x)`,
        answered: sql`${call.answered} or ${who !== row.startedBy}`,
      }).where(eq(call.id, row.id));
    } else if (event === 'participant_left' && who) {
      if (!row.participants.includes(who)) return null;
      await tx.update(call).set({ participants: sql`${call.participants} - ${who}::text` }).where(eq(call.id, row.id));
    } else if (event === 'room_finished') {
      await tx.update(call).set({ endedAt: new Date(), participants: [] }).where(eq(call.id, row.id));
    } else return null;
    const [now] = await tx.select().from(call).where(eq(call.id, row.id));
    // Last one out ends the call; LiveKit closes the empty room on its own.
    const ended = !!now.endedAt || (!now.participants.length && event === 'participant_left');
    if (!now.endedAt && ended) await tx.update(call).set({ endedAt: new Date() }).where(eq(call.id, row.id));
    // Call-only guests go with the call, or when they hang up.
    const dropped = ended ? await dropCallGuests(tx, row.conversationId, row.id)
      : event === 'participant_left' && who ? await dropCallGuests(tx, row.conversationId, row.id, who) : null;
    const [dto] = await runningCalls(tx, [row.conversationId]);
    return { conversationId: row.conversationId, dto: dto?.id === row.id ? dto : null, members: await memberIds(tx, row.conversationId), key: !ended && dropped?.key };
  });
  if (!res) return;
  if (res.key) await publish(workspaceId, res.members, { type: 'callKey', callId, key: res.key });
  await publish(workspaceId, res.members, { type: 'call', conversationId: res.conversationId, call: res.dto });
  if (event === 'participant_joined' && who) await publish(workspaceId, [who], { type: 'ringStop', callId }); // answered: stop on all my devices
}
