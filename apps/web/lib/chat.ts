import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { cache } from 'react';
import { requireUser } from './auth';
import { withTenant, type Tx } from './db';
import type { Kind } from './permissions';
import type { MessageDto } from './redis';
import { conversation, message, participant, user } from './schema';

export type Conv = {
  id: string; kind: Kind; name: string | null; description: string | null; title: string;
  myRole: 'admin' | 'member'; unread: number;
  members: { id: string; name: string; role: 'admin' | 'member' }[];
};

const firstName = (n: string) => n.split(' ')[0];

// Only conversations the user takes part in: the participant join is the membership check.
export async function listConversations(tx: Tx, me: string): Promise<Conv[]> {
  const rows = await tx.select({
    c: conversation,
    myRole: participant.role,
    unread: sql<number>`(select count(*)::int from message m where m.conversation_id = "conversation"."id" and m.id > "participant"."last_read_message_id" and m.author_id <> ${me})`,
  }).from(participant).innerJoin(conversation, eq(conversation.id, participant.conversationId))
    .where(eq(participant.userId, me)).orderBy(desc(conversation.lastMessageAt));
  if (!rows.length) return [];
  const members = await tx.select({ conversationId: participant.conversationId, id: user.id, name: user.name, role: participant.role })
    .from(participant).innerJoin(user, eq(user.id, participant.userId))
    .where(inArray(participant.conversationId, rows.map((r) => r.c.id))).orderBy(asc(user.name));
  return rows.map(({ c, myRole, unread }) => {
    const m = members.filter((x) => x.conversationId === c.id);
    const others = m.filter((x) => x.id !== me);
    const title = c.name ?? (c.kind === 'dm' ? others[0]?.name ?? '?' : others.map((x) => firstName(x.name)).join(', '));
    return { id: c.id, kind: c.kind, name: c.name, description: c.description, title, myRole, unread, members: m };
  });
}

export const getMyConversations = cache(async () => {
  const s = await requireUser();
  return withTenant(s.workspace.id, (tx) => listConversations(tx, s.user.id));
});

export async function isParticipant(tx: Tx, conversationId: string, userId: string) {
  const [p] = await tx.select().from(participant).where(and(eq(participant.conversationId, conversationId), eq(participant.userId, userId)));
  return p;
}

export const toDto = (m: typeof message.$inferSelect, authorName: string): MessageDto => ({
  id: m.id, conversationId: m.conversationId, authorId: m.authorId, authorName, clientId: m.clientId,
  text: m.body.text, createdAt: m.createdAt.toISOString(),
});

export const PAGE = 50;

// Newest PAGE messages before `before`, or everything after `after` (catch-up after reconnect). Ascending.
export async function listMessages(tx: Tx, conversationId: string, opts: { before?: number; after?: number } = {}) {
  const where = [eq(message.conversationId, conversationId)];
  if (opts.before) where.push(lt(message.id, opts.before));
  if (opts.after) where.push(gt(message.id, opts.after));
  const rows = await tx.select({ m: message, name: user.name }).from(message).innerJoin(user, eq(user.id, message.authorId))
    .where(and(...where)).orderBy(opts.after ? asc(message.id) : desc(message.id)).limit(opts.after ? 500 : PAGE);
  const list = rows.map((r) => toDto(r.m, r.name));
  return opts.after ? list : list.reverse();
}
