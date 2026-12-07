'use server';
import { randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { TrackType } from 'livekit-server-sdk';
import { after } from 'next/server';
import { requireUser } from '@/lib/auth';
import { getMessage, getMyConversations } from '@/lib/chat';
import { memberIds, MAX_PARTICIPANTS, RING_MS, roomName, roomService, roomToken, runningCalls, syncCall } from '@/lib/calls';
import { withTenant } from '@/lib/db';
import { linkName, waitingGuests } from '@/lib/guests';
import { getT } from '@/lib/i18n-server';
import { canInviteGuests, canModerateCall, canStartCall } from '@/lib/permissions';
import { publish } from '@/lib/redis';
import { call, conversation, inviteLink, message } from '@/lib/schema';
import { sendMessage } from './actions';

async function myConversation(id: string) {
  const s = await requireUser();
  const c = (await getMyConversations()).find((x) => x.id === id);
  if (!c) throw new Error('forbidden');
  return { ...s, c };
}

// Starts the conversation's call, or returns the running one. DMs and group DMs ring everyone;
// groups and rooms only show the banner unless ringAll.
export async function startCall(conversationId: string, opts: { video: boolean; ringAll?: boolean }) {
  const { user: me, workspace: ws, c } = await myConversation(conversationId);
  if (!canStartCall({ wsRole: me.role, roomRole: c.myRole })) throw new Error('forbidden');
  const { row, created, members } = await withTenant(ws.id, async (tx) => {
    const [created] = await tx.insert(call).values({ workspaceId: ws.id, conversationId, startedBy: me.id, e2eeKey: randomBytes(32).toString('base64url') })
      .onConflictDoNothing().returning();
    const [row] = created ? [created] : await tx.select().from(call).where(and(eq(call.conversationId, conversationId), isNull(call.endedAt)));
    return { row, created: !!created, members: await memberIds(tx, conversationId) };
  });
  if (!created) return row.id;

  await roomService().createRoom({ name: roomName(row), maxParticipants: MAX_PARTICIPANTS, emptyTimeout: 60, departureTimeout: 20 });
  const [dto] = await withTenant(ws.id, (tx) => runningCalls(tx, [conversationId]));
  await publish(ws.id, members, { type: 'call', conversationId, call: dto });
  const ring = c.kind === 'dm' || c.kind === 'group_dm' || !!opts.ringAll;
  const others = members.filter((id) => id !== me.id);
  if (ring) await publish(ws.id, others, { type: 'ring', call: dto, title: c.kind === 'dm' ? me.name : c.title, from: { id: me.id, name: me.name }, video: opts.video });

  // ponytail: in-process timer; a restart within 45 s loses the "missed call" line
  after(async () => {
    await new Promise((r) => setTimeout(r, RING_MS));
    const res = await withTenant(ws.id, async (tx) => {
      const [now] = await tx.select().from(call).where(eq(call.id, row.id));
      if (!now || now.answered) return null;
      if (!now.participants.length && !now.endedAt) await tx.update(call).set({ endedAt: new Date() }).where(eq(call.id, row.id)); // starter never connected
      if (!ring) return { ended: !now.participants.length };
      const [m] = await tx.insert(message).values({ workspaceId: ws.id, conversationId, authorId: me.id, clientId: `call-${row.id}`, body: { text: '', call: 'missed' } })
        .onConflictDoNothing().returning();
      if (m) await tx.update(conversation).set({ lastMessageAt: m.createdAt }).where(eq(conversation.id, conversationId));
      return { ended: !now.participants.length, missed: m && await getMessage(tx, m.id) };
    });
    if (!res) return;
    if (ring) await publish(ws.id, others, { type: 'ringStop', callId: row.id });
    if (res.missed) await publish(ws.id, members, { type: 'message', message: res.missed, new: true });
    if (res.ended) await publish(ws.id, members, { type: 'call', conversationId, call: null });
  });
  return row.id;
}

// Everything the call page needs to connect. Only for members of the conversation.
export async function joinInfo(callId: string) {
  const { user: me, workspace: ws } = await requireUser();
  const [row] = await withTenant(ws.id, (tx) => tx.select().from(call).where(and(eq(call.id, callId), isNull(call.endedAt))));
  if (!row) return null;
  const { c } = await myConversation(row.conversationId);
  const m = { wsRole: me.role, roomRole: c.myRole };
  const moderator = canModerateCall(m, row.startedBy === me.id);
  const t = await getT();
  // Guests get the rights of their link; moderators see who is waiting.
  const [link, waiting] = await withTenant(ws.id, async (tx) => [
    me.inviteLinkId ? (await tx.select().from(inviteLink).where(eq(inviteLink.id, me.inviteLinkId)))[0] : undefined,
    moderator ? await waitingGuests(tx, row.conversationId) : [],
  ] as const);
  const guest = me.role === 'guest' ? { company: me.company, draw: !!link?.allowDraw, screenshare: !!link?.allowScreenshare } : undefined;
  return {
    url: process.env.LIVEKIT_PUBLIC_URL!, token: await roomToken(row, me, moderator, guest), key: row.e2eeKey,
    callId: row.id, conversationId: row.conversationId, startedAt: row.startedAt.toISOString(), moderator,
    guest: guest ? { ...guest, room: c.myRole === 'guest' } : null, canInvite: canInviteGuests(c.kind, m),
    waiting: waiting.map((g) => ({ id: g.id, name: g.name, company: g.company, link: linkName(g, t) })),
  };
}

// Stops ringing on all my devices; optionally answers with a chat message.
export async function declineCall(callId: string, text?: string) {
  const { user: me, workspace: ws } = await requireUser();
  const [row] = await withTenant(ws.id, (tx) => tx.select().from(call).where(eq(call.id, callId)));
  if (!row) return;
  await myConversation(row.conversationId);
  await publish(ws.id, [me.id], { type: 'ringStop', callId });
  await publish(ws.id, row.participants, { type: 'declined', callId, name: me.name, text: text?.trim() || undefined });
  if (text?.trim()) await sendMessage(row.conversationId, crypto.randomUUID(), text);
}

// Leaving: update the call right away instead of waiting for the webhook.
export async function leaveCall(callId: string) {
  const { user: me, workspace: ws } = await requireUser();
  await syncCall(ws.id, callId, 'participant_left', me.id);
}

// mute: microphone of identity; remove: kick; end: closes the room for everyone (webhook ends the call).
export async function moderateCall(callId: string, action: 'mute' | 'remove' | 'end', identity?: string) {
  const info = await joinInfo(callId);
  if (!info?.moderator) throw new Error('forbidden');
  const { workspace: ws } = await requireUser();
  const room = roomName({ workspaceId: ws.id, id: callId });
  const svc = roomService();
  if (action === 'end') return svc.deleteRoom(room);
  if (!identity) throw new Error('identity required');
  if (action === 'remove') return svc.removeParticipant(room, identity);
  const p = await svc.getParticipant(room, identity);
  for (const t of p.tracks.filter((t) => t.type === TrackType.AUDIO && !t.muted)) await svc.mutePublishedTrack(room, identity, t.sid, true);
}
