'use server';
import { and, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { getMessage, getMyConversations, isParticipant, listMessages } from '@/lib/chat';
import { withTenant, type Tx } from '@/lib/db';
import { removeFiles } from '@/lib/files';
import { canAddMembers, canCreateConversation, canEditRoom, kindFor, validateNewConversation } from '@/lib/permissions';
import { publish, rateLimited, realtimeToken as issueRt } from '@/lib/redis';
import { attachment, conversation, inviteLink, message, participant, reaction, user } from '@/lib/schema';
import { disableGuests } from '@/lib/guests';
import { appearOffline, inDnd, withDefaults } from '@/lib/sounds';
import { toggleTask as flipTask } from '@/lib/markdown';
import { liveStatus } from '@/lib/status';

export async function realtimeToken() {
  const s = await requireUser();
  return issueRt(s.user.id, s.workspace.id, s.user.role === 'guest');
}

// "X is typing": the client calls this at most every 3 s while typing.
export async function typing(conversationId: string, threadRootId: number | null) {
  const { user: me, workspace: ws } = await requireUser();
  if (appearOffline(withDefaults(me.sounds), new Date()) || await rateLimited(`typing:${me.id}`, 40, 60)) return;
  const ids = await withTenant(ws.id, async (tx) => (await isParticipant(tx, conversationId, me.id)) ? memberIds(tx, conversationId) : []);
  await publish(ws.id, ids.filter((x) => x !== me.id), { type: 'typing', conversationId, threadRootId, userId: me.id, name: me.name });
}

const memberIds = async (tx: Tx, conversationId: string) =>
  (await tx.select({ id: participant.userId }).from(participant).where(eq(participant.conversationId, conversationId))).map((r) => r.id);

export type SendOpts = { replyToId?: number; threadRootId?: number; alsoInChannel?: boolean; attachmentIds?: string[] };

// Message ids from the client must belong to this conversation and be visible to me (guests without history).
const inConversation = async (tx: Tx, conversationId: string, id: number, floor: number) =>
  id > floor && !!(await tx.select({ id: message.id }).from(message).where(and(eq(message.id, id), eq(message.conversationId, conversationId))))[0];

export async function sendMessage(conversationId: string, clientId: string, text: string, opts: SendOpts = {}) {
  const { user: me, workspace: ws } = await requireUser();
  text = text.trim();
  const attachmentIds = (opts.attachmentIds ?? []).slice(0, 40); // files plus inline images
  if ((!text && !attachmentIds.length) || text.length > 20_000 || !clientId) throw new Error('invalid message');
  const res = await withTenant(ws.id, async (tx) => {
    const p = await isParticipant(tx, conversationId, me.id);
    if (!p) throw new Error('not a participant');
    for (const id of [opts.replyToId, opts.threadRootId]) if (id && !(await inConversation(tx, conversationId, id, p.historyFrom))) throw new Error('invalid reference');
    const [row] = await tx.insert(message).values({
      workspaceId: ws.id, conversationId, authorId: me.id, clientId, body: { text },
      replyToId: opts.replyToId ?? null, threadRootId: opts.threadRootId ?? null, alsoInChannel: !!(opts.threadRootId && opts.alsoInChannel),
    }).onConflictDoNothing({ target: [message.authorId, message.clientId] }).returning();
    if (!row) { // retry of an already stored message
      const [old] = await tx.select({ id: message.id }).from(message).where(and(eq(message.authorId, me.id), eq(message.clientId, clientId)));
      return { dtos: [await getMessage(tx, old.id)], recipients: [] as string[] };
    }
    if (attachmentIds.length) {
      await tx.update(attachment).set({ messageId: row.id }).where(and(inArray(attachment.id, attachmentIds), eq(attachment.uploaderId, me.id),
        eq(attachment.conversationId, conversationId), isNull(attachment.messageId)));
    }
    await tx.update(conversation).set({ lastMessageAt: row.createdAt }).where(eq(conversation.id, conversationId));
    await tx.update(participant).set({ lastReadMessageId: row.id, seenMessageId: row.id, lastReadAt: row.createdAt }) // writing shows presence, even in DND
      .where(and(eq(participant.conversationId, conversationId), eq(participant.userId, me.id)));
    const dtos = [await getMessage(tx, row.id)];
    if (row.threadRootId) dtos.push(await getMessage(tx, row.threadRootId)); // new thread stats
    return { dtos, recipients: await memberIds(tx, conversationId) };
  });
  const [dto, root] = res.dtos;
  await publish(ws.id, res.recipients, { type: 'message', message: dto, new: true });
  if (root) await publish(ws.id, res.recipients, { type: 'message', message: root });
  return dto;
}

// Re-reads a changed message and pushes it to all members; also the thread root (stats) and messages quoting it.
async function changed(tx: Tx, wsId: string, id: number) {
  const dto = await getMessage(tx, id);
  const out = [dto];
  if (dto.threadRootId) out.push(await getMessage(tx, dto.threadRootId));
  // ponytail: one query per quoting message, fine for typical reply counts
  for (const q of await tx.select({ id: message.id }).from(message).where(eq(message.replyToId, id)).limit(50)) out.push(await getMessage(tx, q.id));
  return { out, recipients: await memberIds(tx, dto.conversationId), wsId };
}
const push = async (r: Awaited<ReturnType<typeof changed>>) => { for (const m of r.out) await publish(r.wsId, r.recipients, { type: 'message', message: m }); };

async function ownMessage(id: number) {
  const { user: me, workspace: ws } = await requireUser();
  return { me, ws, guard: async (tx: Tx) => {
    const [m] = await tx.select().from(message).where(and(eq(message.id, id), eq(message.authorId, me.id), isNull(message.deletedAt)));
    if (!m || !(await isParticipant(tx, m.conversationId, me.id))) throw new Error('forbidden');
    return m;
  } };
}

// Own messages only, no time limit.
export async function editMessage(id: number, text: string) {
  text = text.trim();
  if (!text || text.length > 20_000) throw new Error('invalid message');
  const { ws, guard } = await ownMessage(id);
  await push(await withTenant(ws.id, async (tx) => {
    const m = await guard(tx);
    if (m.body.text !== text) await tx.update(message).set({ body: { text }, editedAt: new Date() }).where(eq(message.id, id));
    return changed(tx, ws.id, id);
  }));
}

// Leaves "message deleted": body emptied, reactions and attachments (rows and files) removed.
export async function deleteMessage(id: number) {
  const { ws, guard } = await ownMessage(id);
  await push(await withTenant(ws.id, async (tx) => {
    await guard(tx);
    await tx.update(message).set({ body: { text: '' }, deletedAt: new Date() }).where(eq(message.id, id));
    await tx.delete(reaction).where(eq(reaction.messageId, id));
    await removeFiles(tx, id);
    return changed(tx, ws.id, id);
  }));
}

// Checklists are shared: every member who sees the message can tick a box. Not marked as edited.
export async function toggleTask(id: number, index: number) {
  const { user: me, workspace: ws } = await requireUser();
  if (!Number.isInteger(index) || index < 0) throw new Error('invalid task');
  await push(await withTenant(ws.id, async (tx) => {
    const [m] = await tx.select().from(message).where(and(eq(message.id, id), isNull(message.deletedAt))).for('update');
    const p = m && await isParticipant(tx, m.conversationId, me.id);
    if (!p || id <= p.historyFrom) throw new Error('forbidden');
    const text = flipTask(m.body.text, index);
    if (text != null) await tx.update(message).set({ body: { ...m.body, text } }).where(eq(message.id, id));
    return changed(tx, ws.id, id);
  }));
}

// Toggle. The primary key (message, user, emoji) makes double clicks harmless.
export async function toggleReaction(id: number, emoji: string) {
  const { user: me, workspace: ws } = await requireUser();
  if (!emoji || emoji.length > 16) throw new Error('invalid emoji');
  await push(await withTenant(ws.id, async (tx) => {
    const [m] = await tx.select().from(message).where(and(eq(message.id, id), isNull(message.deletedAt)));
    const p = m && await isParticipant(tx, m.conversationId, me.id);
    if (!p || id <= p.historyFrom) throw new Error('forbidden');
    const gone = await tx.delete(reaction).where(and(eq(reaction.messageId, id), eq(reaction.userId, me.id), eq(reaction.emoji, emoji))).returning();
    if (!gone.length) await tx.insert(reaction).values({ workspaceId: ws.id, messageId: id, userId: me.id, emoji }).onConflictDoNothing();
    return changed(tx, ws.id, id);
  }));
}

export async function fetchMessages(conversationId: string, opts: { before?: number; after?: number; from?: number; thread?: number }) {
  const { user: me, workspace: ws } = await requireUser();
  return withTenant(ws.id, async (tx) => {
    const p = await isParticipant(tx, conversationId, me.id);
    if (!p) throw new Error('not a participant');
    return listMessages(tx, conversationId, { ...opts, floor: p.historyFrom });
  });
}

// Receipts go out only when both sides have them on: readStates() filters the receiving side.
// Own unread state always moves; the "seen" others get only with receipts on, outside "do not disturb" and "appear offline".
export async function markRead(conversationId: string, messageId: number) {
  const { user: me, workspace: ws } = await requireUser();
  const s = withDefaults(me.sounds), now = new Date();
  const visible = me.readReceipts && !inDnd(s, now) && !appearOffline(s, now);
  const res = await withTenant(ws.id, async (tx) => {
    const mine = and(eq(participant.conversationId, conversationId), eq(participant.userId, me.id));
    await tx.update(participant).set({ lastReadMessageId: messageId }).where(and(mine, lt(participant.lastReadMessageId, messageId)));
    if (!visible) return null;
    const [p] = await tx.update(participant).set({ seenMessageId: messageId, lastReadAt: new Date() })
      .where(and(mine, lt(participant.seenMessageId, messageId))).returning();
    if (!p) return null;
    const others = await tx.select({ id: participant.userId }).from(participant).innerJoin(user, eq(user.id, participant.userId))
      .where(and(eq(participant.conversationId, conversationId), ne(participant.userId, me.id), eq(user.readReceipts, true)));
    return { at: p.lastReadAt!.toISOString(), ids: others.map((o) => o.id) };
  });
  if (res) await publish(ws.id, res.ids, { type: 'read', conversationId, userId: me.id, messageId, at: res.at });
}

// Only active members of this workspace (RLS) can be added: guests come in through links only.
const activeUsers = async (tx: Tx, ids: string[]) =>
  ids.length ? (await tx.select({ id: user.id }).from(user).where(and(inArray(user.id, ids), eq(user.status, 'active'), ne(user.role, 'guest')))).map((r) => r.id) : [];

export async function createConversation(form: FormData) {
  const { user: me, workspace: ws } = await requireUser();
  if (!canCreateConversation(me.role)) throw new Error('forbidden');
  const name = String(form.get('name') ?? '').trim() || null;
  const description = String(form.get('description') ?? '').trim() || null;
  const id = await withTenant(ws.id, async (tx) => {
    const others = (await activeUsers(tx, form.getAll('members').map(String))).filter((x) => x !== me.id);
    const kind = kindFor(others.length, name);
    const err = validateNewConversation(kind, others.length + 1, name);
    if (err) return { err };
    if (kind === 'dm') { // reuse the existing DM between the two
      const dm = await findDm(tx, me.id, others[0]);
      if (dm) return { id: dm };
    }
    const [c] = await tx.insert(conversation).values({ workspaceId: ws.id, kind, name, description, createdBy: me.id }).returning();
    await tx.insert(participant).values([me.id, ...others].map((userId) => ({
      workspaceId: ws.id, conversationId: c.id, userId, role: userId === me.id && kind === 'group' ? 'admin' as const : 'member' as const,
    })));
    return { id: c.id, notify: others };
  });
  if ('err' in id) redirect(`/new?error=${id.err}`);
  if ('notify' in id && id.notify) await publish(ws.id, id.notify, { type: 'conversation', conversationId: id.id });
  redirect(`/c/${id.id}`);
}

const findDm = async (tx: Tx, a: string, b: string) => (await tx.select({ id: conversation.id }).from(conversation)
  .innerJoin(participant, eq(participant.conversationId, conversation.id))
  .where(and(eq(conversation.kind, 'dm'), inArray(participant.userId, [a, b])))
  .groupBy(conversation.id).having(sql`count(*) = 2`))[0]?.id;

// DM with one person for the profile card's call button: existing one or a new one.
export async function openDm(other: string) {
  const { user: me, workspace: ws } = await requireUser();
  if (!canCreateConversation(me.role) || other === me.id) throw new Error('forbidden');
  const res = await withTenant(ws.id, async (tx) => {
    if (!(await activeUsers(tx, [other])).length) throw new Error('forbidden');
    const dm = await findDm(tx, me.id, other);
    if (dm) return { id: dm, created: false };
    const [c] = await tx.insert(conversation).values({ workspaceId: ws.id, kind: 'dm', createdBy: me.id }).returning();
    await tx.insert(participant).values([me.id, other].map((userId) => ({ workspaceId: ws.id, conversationId: c.id, userId, role: 'member' as const })));
    return { id: c.id, created: true };
  });
  if (res.created) await publish(ws.id, [me.id, other], { type: 'conversation', conversationId: res.id });
  return res.id;
}

// Profile card: who someone is, when they were last here, what we share. Guests only see people they share a conversation with.
export async function personCard(id: string) {
  const { user: me, workspace: ws } = await requireUser();
  const convs = (await getMyConversations()).filter((c) => c.members.some((m) => m.id === id));
  if (me.role === 'guest' && !convs.length) throw new Error('forbidden');
  const [u] = await withTenant(ws.id, (tx) => tx.select({ name: user.name, role: user.role, company: user.company, status: user.status, lastActiveAt: user.lastActiveAt,
    statusText: user.statusText, statusUntil: user.statusUntil })
    .from(user).where(eq(user.id, id)));
  if (!u) throw new Error('not found');
  return {
    id, self: id === me.id, name: u.name, role: u.role, company: u.company, disabled: u.status === 'disabled',
    lastActiveAt: u.lastActiveAt?.toISOString() ?? null,
    statusText: me.role === 'guest' ? null : liveStatus(u.statusText, u.statusUntil), // guests see no presence, so no status either
    dm: convs.find((c) => c.kind === 'dm')?.id ?? null,
    shared: convs.filter((c) => c.kind !== 'dm').map((c) => ({ id: c.id, title: c.title, kind: c.kind })),
    canMessage: canCreateConversation(me.role) && id !== me.id && u.status === 'active' && u.role !== 'guest',
  };
}
export type PersonCardDto = Awaited<ReturnType<typeof personCard>>;

async function roomContext(conversationId: string) {
  const s = await requireUser();
  return withTenant(s.workspace.id, async (tx) => {
    const [row] = await tx.select({ kind: conversation.kind, role: participant.role }).from(conversation)
      .innerJoin(participant, and(eq(participant.conversationId, conversation.id), eq(participant.userId, s.user.id)))
      .where(eq(conversation.id, conversationId));
    return { s, kind: row?.kind, m: { wsRole: s.user.role, roomRole: row?.role ?? null } };
  });
}

export async function addMembers(conversationId: string, form: FormData) {
  const { s, kind, m } = await roomContext(conversationId);
  if (!kind || !canAddMembers(kind, m)) throw new Error('forbidden');
  const added = await withTenant(s.workspace.id, async (tx) => {
    const ids = await activeUsers(tx, form.getAll('members').map(String));
    if (!ids.length) return [];
    return (await tx.insert(participant).values(ids.map((userId) => ({ workspaceId: s.workspace.id, conversationId, userId })))
      .onConflictDoNothing().returning()).map((p) => p.userId);
  });
  await publish(s.workspace.id, added, { type: 'conversation', conversationId });
  redirect(`/c/${conversationId}`);
}

export async function setGuestsAllowed(conversationId: string, form: FormData) {
  const { s, kind, m } = await roomContext(conversationId);
  if (!kind || !canEditRoom(kind, m)) throw new Error('forbidden');
  const allowed = form.get('allowed') === 'on';
  const ids = await withTenant(s.workspace.id, async (tx) => {
    await tx.update(conversation).set({ kind: allowed ? 'guest_room' : 'group' }).where(eq(conversation.id, conversationId));
    if (!allowed) { // no more guests: links stop working, guests are signed out
      await tx.update(inviteLink).set({ revokedAt: new Date() }).where(and(eq(inviteLink.conversationId, conversationId), isNull(inviteLink.revokedAt)));
      await disableGuests(tx, (await tx.select({ id: user.id }).from(user).innerJoin(inviteLink, eq(inviteLink.id, user.inviteLinkId))
        .where(eq(inviteLink.conversationId, conversationId))).map((g) => g.id));
    }
    return memberIds(tx, conversationId);
  });
  await publish(s.workspace.id, ids, { type: 'conversation', conversationId });
  redirect(`/c/${conversationId}`);
}
