'use server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { isParticipant, listMessages, toDto } from '@/lib/chat';
import { withTenant, type Tx } from '@/lib/db';
import { canAddMembers, canEditRoom, kindFor, validateNewConversation } from '@/lib/permissions';
import { publish, realtimeToken as issueRt } from '@/lib/redis';
import { conversation, message, participant, user } from '@/lib/schema';

export async function realtimeToken() {
  const s = await requireUser();
  return issueRt(s.user.id, s.workspace.id);
}

const memberIds = async (tx: Tx, conversationId: string) =>
  (await tx.select({ id: participant.userId }).from(participant).where(eq(participant.conversationId, conversationId))).map((r) => r.id);

export async function sendMessage(conversationId: string, clientId: string, text: string) {
  const { user: me, workspace: ws } = await requireUser();
  text = text.trim();
  if (!text || text.length > 20_000 || !clientId) throw new Error('invalid message');
  const res = await withTenant(ws.id, async (tx) => {
    if (!(await isParticipant(tx, conversationId, me.id))) throw new Error('not a participant');
    const [row] = await tx.insert(message).values({ workspaceId: ws.id, conversationId, authorId: me.id, clientId, body: { text } })
      .onConflictDoNothing({ target: [message.authorId, message.clientId] }).returning();
    if (!row) { // retry of an already stored message
      const [old] = await tx.select().from(message).where(and(eq(message.authorId, me.id), eq(message.clientId, clientId)));
      return { dto: toDto(old, me.name), recipients: [] as string[] };
    }
    await tx.update(conversation).set({ lastMessageAt: row.createdAt }).where(eq(conversation.id, conversationId));
    await tx.update(participant).set({ lastReadMessageId: row.id })
      .where(and(eq(participant.conversationId, conversationId), eq(participant.userId, me.id)));
    return { dto: toDto(row, me.name), recipients: await memberIds(tx, conversationId) };
  });
  await publish(ws.id, res.recipients, { type: 'message', message: res.dto });
  return res.dto;
}

export async function fetchMessages(conversationId: string, opts: { before?: number; after?: number }) {
  const { user: me, workspace: ws } = await requireUser();
  return withTenant(ws.id, async (tx) => {
    if (!(await isParticipant(tx, conversationId, me.id))) throw new Error('not a participant');
    return listMessages(tx, conversationId, opts);
  });
}

export async function markRead(conversationId: string, messageId: number) {
  const { user: me, workspace: ws } = await requireUser();
  await withTenant(ws.id, (tx) => tx.update(participant).set({ lastReadMessageId: sql`greatest(${participant.lastReadMessageId}, ${messageId})` })
    .where(and(eq(participant.conversationId, conversationId), eq(participant.userId, me.id))));
}

// Only active accounts of this workspace (RLS) can be added.
const activeUsers = async (tx: Tx, ids: string[]) =>
  ids.length ? (await tx.select({ id: user.id }).from(user).where(and(inArray(user.id, ids), eq(user.status, 'active')))).map((r) => r.id) : [];

export async function createConversation(form: FormData) {
  const { user: me, workspace: ws } = await requireUser();
  const name = String(form.get('name') ?? '').trim() || null;
  const description = String(form.get('description') ?? '').trim() || null;
  const id = await withTenant(ws.id, async (tx) => {
    const others = (await activeUsers(tx, form.getAll('members').map(String))).filter((x) => x !== me.id);
    const kind = kindFor(others.length, name);
    const err = validateNewConversation(kind, others.length + 1, name);
    if (err) return { err };
    if (kind === 'dm') { // reuse the existing DM between the two
      const [dm] = await tx.select({ id: conversation.id }).from(conversation)
        .innerJoin(participant, eq(participant.conversationId, conversation.id))
        .where(and(eq(conversation.kind, 'dm'), inArray(participant.userId, [me.id, others[0]])))
        .groupBy(conversation.id).having(sql`count(*) = 2`);
      if (dm) return { id: dm.id };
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
    return memberIds(tx, conversationId);
  });
  await publish(s.workspace.id, ids, { type: 'conversation', conversationId });
  redirect(`/c/${conversationId}`);
}
