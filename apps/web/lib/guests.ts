// Guest links and guest accounts on the server. Pure rules live in invites.ts.
import { randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNull, max } from 'drizzle-orm';
import type { Tx } from './db';
import { linkToken, policyOf, slugify } from './invites';
import { auditLog, authToken, call, conversation, inviteLink, message, participant, user, type workspace } from './schema';

export const KNOCK_MS = 15 * 60_000; // a waiting guest gives up after this

const secret = () => process.env.REALTIME_SECRET!;
export const tokenFor = (linkId: string) => linkToken(linkId, secret());
export const linkUrl = (origin: string, linkId: string, room: string | null) =>
  `${origin}/j/${[slugify(room ?? ''), tokenFor(linkId)].filter(Boolean).join('-')}`;

export const audit = (tx: Tx, workspaceId: string, actorId: string | null, action: 'link_created' | 'link_revoked' | 'guest_admitted', target: string) =>
  tx.insert(auditLog).values({ workspaceId, actorId, action, target });

// Signs a guest out everywhere: sessions gone, account disabled, no longer in the room.
export async function disableGuests(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  await tx.delete(authToken).where(inArray(authToken.userId, ids));
  await tx.delete(participant).where(inArray(participant.userId, ids));
  await tx.update(user).set({ status: 'disabled' }).where(and(inArray(user.id, ids), eq(user.role, 'guest')));
}

// Call-only guests leave with the call (or when they hang up). The E2EE key changes, so a guest who
// kept it cannot decrypt the rest of the call. Returns the new key when someone was dropped.
export async function dropCallGuests(tx: Tx, conversationId: string, callId: string, onlyUser?: string) {
  const gone = (await tx.select({ id: participant.userId }).from(participant).where(and(
    eq(participant.conversationId, conversationId), eq(participant.role, 'call_guest'), onlyUser ? eq(participant.userId, onlyUser) : undefined,
  ))).map((r) => r.id);
  if (!gone.length) return null;
  await disableGuests(tx, gone);
  const key = randomBytes(32).toString('base64url');
  await tx.update(call).set({ e2eeKey: key }).where(eq(call.id, callId));
  return { key, gone };
}

export const roomTitle = async (tx: Tx, conversationId: string) =>
  (await tx.select({ name: conversation.name }).from(conversation).where(eq(conversation.id, conversationId)))[0]?.name ?? '?';

// "über Link <name>": the invited address for personal links, otherwise the kind.
export const linkName = (l: Pick<typeof inviteLink.$inferSelect, 'label' | 'scope'>, t: (k: 'guest.linkCall' | 'guest.linkRoom') => string) =>
  l.label ?? t(l.scope === 'call' ? 'guest.linkCall' : 'guest.linkRoom');

// Admits a waiting guest into the room (or, for call-only guests, the call). Shared with the guest page
// for links without a waiting room (actor null).
export async function admit(tx: Tx, ws: typeof workspace.$inferSelect, guestId: string, actorId: string | null) {
  const [g] = await tx.select({ u: user, link: inviteLink }).from(user).innerJoin(inviteLink, eq(inviteLink.id, user.inviteLinkId)).where(eq(user.id, guestId));
  if (!g) return null;
  const [{ top }] = await tx.select({ top: max(message.id) }).from(message).where(eq(message.conversationId, g.link.conversationId));
  const room = g.link.scope === 'room';
  await tx.update(user).set({ status: 'active' }).where(eq(user.id, guestId));
  await tx.insert(participant).values({
    workspaceId: ws.id, conversationId: g.link.conversationId, userId: guestId, role: room ? 'guest' : 'call_guest',
    historyFrom: room && policyOf(ws.guestPolicy).guests_see_history ? 0 : top ?? 0,
  }).onConflictDoNothing();
  await audit(tx, ws.id, actorId, 'guest_admitted', `${g.u.name}${g.u.company ? ` (${g.u.company})` : ''} → ${await roomTitle(tx, g.link.conversationId)}`);
  return g;
}

// Pending guests for a conversation's moderators.
export async function waitingGuests(tx: Tx, conversationId: string) {
  return tx.select({ id: user.id, name: user.name, company: user.company, label: inviteLink.label, scope: inviteLink.scope }).from(user)
    .innerJoin(inviteLink, eq(inviteLink.id, user.inviteLinkId))
    .where(and(eq(inviteLink.conversationId, conversationId), eq(user.status, 'invited'), eq(user.role, 'guest'), gt(user.createdAt, new Date(Date.now() - KNOCK_MS))));
}

// The running call a link leads into: the link's own call for "only this call", otherwise any call of the room.
export async function runningCall(tx: Tx, link: typeof inviteLink.$inferSelect) {
  const [c] = await tx.select().from(call).where(and(eq(call.conversationId, link.conversationId), isNull(call.endedAt), link.callId ? eq(call.id, link.callId) : undefined));
  return c ?? null;
}

// Joining needs a running call, except for room guests without a waiting room: nobody would be there to let them in.
export const canJoinNow = (link: typeof inviteLink.$inferSelect, running: boolean) => running || (link.scope === 'room' && !link.waitingRoom);
