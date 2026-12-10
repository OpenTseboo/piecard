import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { cache } from 'react';
import { requireUser } from './auth';
import { runningCalls, type CallDto } from './calls';
import { withTenant, type Tx } from './db';
import type { Kind, RoomRole } from './permissions';
import type { AttachmentDto, MessageDto } from './redis';
import { formatNumber } from './phone';
import { attachment, conversation, message, participant, phoneCall, phoneContact, reaction, reminder, user } from './schema';

export type Conv = {
  id: string; kind: Kind; name: string | null; description: string | null; title: string;
  myRole: RoomRole; unread: number;
  historyFrom: number; // I see only messages after this id (guests without history)
  members: { id: string; name: string; role: RoomRole; guest: string | null }[]; // guest: company ('' without) for guests
  call: CallDto | null; // running call: LIVE badge, banner
  last: Preview | null; // newest message I can see, for the sidebar
};
export type Preview = { text: string; authorId: string; author: string; at: string; files: boolean; call: boolean; deleted: boolean };

const firstName = (n: string) => n.split(' ')[0];
// Company of a guest ('' without one), null for members: the "Guest · <company>" badge.
const guestLabel = sql<string | null>`case when ${user.role} = 'guest' then coalesce(${user.company}, '') end`;

// Only conversations the user takes part in: the participant join is the membership check.
export async function listConversations(tx: Tx, me: string): Promise<Conv[]> {
  const rows = await tx.select({
    c: conversation,
    myRole: participant.role,
    historyFrom: participant.historyFrom,
    unread: sql<number>`(select count(*)::int from message m where m.conversation_id = "conversation"."id" and m.id > "participant"."last_read_message_id" and m.author_id <> ${me} and m.deleted_at is null and (m.thread_root_id is null or m.also_in_channel))`,
    last: sql<Preview | null>`(select json_build_object('text', left(m.body->>'text', 200), 'authorId', m.author_id, 'author', u.name, 'at', m.created_at,
      'files', exists(select 1 from attachment a where a.message_id = m.id), 'call', m.body ? 'call', 'deleted', m.deleted_at is not null)
      from message m join "user" u on u.id = m.author_id where m.conversation_id = "conversation"."id" and m.id > "participant"."history_from"
      and (m.thread_root_id is null or m.also_in_channel) order by m.id desc limit 1)`,
  }).from(participant).innerJoin(conversation, eq(conversation.id, participant.conversationId))
    .where(eq(participant.userId, me)).orderBy(desc(conversation.lastMessageAt));
  if (!rows.length) return [];
  const members = await tx.select({ conversationId: participant.conversationId, id: user.id, name: user.name, role: participant.role, guest: guestLabel })
    .from(participant).innerJoin(user, eq(user.id, participant.userId))
    .where(inArray(participant.conversationId, rows.map((r) => r.c.id))).orderBy(asc(user.name));
  const calls = await runningCalls(tx, rows.map((r) => r.c.id));
  return rows.map(({ c, myRole, historyFrom, unread, last }) => {
    const m = members.filter((x) => x.conversationId === c.id);
    const others = m.filter((x) => x.id !== me);
    const title = c.name ?? (c.kind === 'dm' ? others[0]?.name ?? '?' : others.map((x) => firstName(x.name)).join(', '));
    return { id: c.id, kind: c.kind, name: c.name, description: c.description, title, myRole, historyFrom, unread, members: m, call: calls.find((x) => x.conversationId === c.id) ?? null, last };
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

// An attachment I may open: in my conversation and after my history floor; unsent uploads only for the uploader.
export async function visibleAttachment(tx: Tx, id: string, me: string) {
  const [a] = await tx.select().from(attachment).where(eq(attachment.id, id));
  if (!a) return null;
  const p = a.messageId === null ? null : await isParticipant(tx, a.conversationId, me);
  const ok = a.messageId === null ? a.uploaderId === me : !!p && a.messageId > p.historyFrom; // guests: not from before they joined
  return ok ? a : null;
}

const attDto = (a: typeof attachment.$inferSelect): AttachmentDto => ({
  id: a.id, kind: a.kind, name: a.name, mime: a.mime, size: a.size, durationMs: a.durationMs, waveform: a.waveform, transcript: a.transcript,
});

// Message rows → DTOs with reactions, attachments, quoted message and thread stats, in five batched queries.
async function hydrate(tx: Tx, rows: { m: typeof message.$inferSelect; name: string; guest: string | null }[]): Promise<MessageDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.m.id);
  const replyIds = [...new Set(rows.map((r) => r.m.replyToId).filter((x): x is number => !!x))];
  const [reacts, atts, quoted, threads] = await Promise.all([
    tx.select({ messageId: reaction.messageId, emoji: reaction.emoji, id: user.id, name: user.name }).from(reaction)
      .innerJoin(user, eq(user.id, reaction.userId)).where(inArray(reaction.messageId, ids)).orderBy(asc(reaction.createdAt)),
    tx.select().from(attachment).where(inArray(attachment.messageId, [...ids, ...replyIds])).orderBy(asc(attachment.createdAt)),
    replyIds.length ? tx.select({ m: message, name: user.name }).from(message).innerJoin(user, eq(user.id, message.authorId)).where(inArray(message.id, replyIds)) : [],
    tx.select({
      root: message.threadRootId, count: sql<number>`count(*)::int`, lastAt: sql<string>`max(${message.createdAt})`,
      authors: sql<string[]>`(array_agg(distinct ${message.authorId}))[1:3]`,
    }).from(message).where(and(inArray(message.threadRootId, ids), isNull(message.deletedAt))).groupBy(message.threadRootId),
  ]);
  const names = new Map<string, string>(rows.map((r) => [r.m.authorId, r.name]));
  const missing = [...new Set(threads.flatMap((t) => t.authors))].filter((id) => !names.has(id));
  if (missing.length) for (const u of await tx.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, missing))) names.set(u.id, u.name);

  return rows.map(({ m, name, guest }) => {
    const reactions: MessageDto['reactions'] = [];
    for (const r of reacts.filter((x) => x.messageId === m.id)) {
      const chip = reactions.find((c) => c.emoji === r.emoji);
      if (chip) chip.users.push({ id: r.id, name: r.name }); else reactions.push({ emoji: r.emoji, users: [{ id: r.id, name: r.name }] });
    }
    const q = quoted.find((x) => x.m.id === m.replyToId);
    const t = threads.find((x) => x.root === m.id);
    const gone = !!m.deletedAt;
    return {
      id: m.id, conversationId: m.conversationId, authorId: m.authorId, authorName: name, authorGuest: guest, clientId: m.clientId,
      text: gone ? '' : m.body.text, createdAt: m.createdAt.toISOString(), editedAt: m.editedAt?.toISOString() ?? null, deleted: gone,
      replyTo: q ? {
        id: q.m.id, authorName: q.name, deleted: !!q.m.deletedAt, text: q.m.deletedAt ? '' : q.m.body.text.split('\n')[0].slice(0, 200),
        attachment: q.m.deletedAt ? null : (atts.find((a) => a.messageId === q.m.id) && attDto(atts.find((a) => a.messageId === q.m.id)!)) ?? null,
      } : null,
      threadRootId: m.threadRootId, alsoInChannel: m.alsoInChannel,
      thread: t ? { count: t.count, lastAt: new Date(t.lastAt).toISOString(), authors: t.authors.map((id) => ({ id, name: names.get(id) ?? '?' })) } : null,
      reactions: gone ? [] : reactions,
      attachments: gone ? [] : atts.filter((a) => a.messageId === m.id).map(attDto),
      call: m.body.call ?? null,
    };
  });
}

const selectRows = (tx: Tx) => tx.select({ m: message, name: user.name, guest: guestLabel }).from(message).innerJoin(user, eq(user.id, message.authorId));

export async function getMessage(tx: Tx, id: number) {
  const [dto] = await hydrate(tx, await selectRows(tx).where(eq(message.id, id)));
  return dto;
}

export const PAGE = 50;

// Main log: messages without thread, plus thread replies posted "also in channel". Ascending.
//   before: PAGE older ones · after: everything newer (catch-up after reconnect)
//   from: PAGE before this id and everything from it on (jump to a message: search, quote)
//   thread: root plus all its replies
//   floor: only ids above it (the reader's participant.historyFrom)
export async function listMessages(tx: Tx, conversationId: string, opts: { before?: number; after?: number; from?: number; thread?: number; floor?: number } = {}) {
  const conv = and(eq(message.conversationId, conversationId), opts.floor ? gt(message.id, opts.floor) : undefined);
  if (opts.thread) {
    return hydrate(tx, await selectRows(tx).where(and(conv, or(eq(message.id, opts.thread), eq(message.threadRootId, opts.thread)))).orderBy(asc(message.id)));
  }
  const log = and(conv, or(isNull(message.threadRootId), eq(message.alsoInChannel, true)));
  if (opts.from) {
    const older = await selectRows(tx).where(and(log, lt(message.id, opts.from))).orderBy(desc(message.id)).limit(PAGE);
    const newer = await selectRows(tx).where(and(log, gte(message.id, opts.from))).orderBy(asc(message.id)).limit(500);
    return hydrate(tx, [...older.reverse(), ...newer]);
  }
  const where = [log];
  if (opts.before) where.push(lt(message.id, opts.before));
  if (opts.after) where.push(gt(message.id, opts.after));
  const rows = await selectRows(tx).where(and(...where)).orderBy(opts.after ? asc(message.id) : desc(message.id)).limit(opts.after ? 500 : PAGE);
  return hydrate(tx, opts.after ? rows : rows.reverse());
}

// "Seen by": read position of every other participant. Empty for users who switched receipts off, and those users are left out.
export async function readStates(tx: Tx, conversationId: string, me: { id: string; readReceipts: boolean }) {
  if (!me.readReceipts) return [];
  return tx.select({ userId: participant.userId, name: user.name, messageId: participant.seenMessageId, at: participant.lastReadAt })
    .from(participant).innerJoin(user, eq(user.id, participant.userId))
    .where(and(eq(participant.conversationId, conversationId), ne(participant.userId, me.id), eq(user.readReceipts, true)))
    .then((rows) => rows.map((r) => ({ ...r, at: r.at?.toISOString() ?? null })));
}
export type ReadState = Awaited<ReturnType<typeof readStates>>[number];

// My reminders, oldest first, only for messages I still see (member, not deleted, after my history floor).
export async function listReminders(tx: Tx, me: string) {
  const rows = await tx.select({ messageId: message.id, at: reminder.at, conversationId: message.conversationId, text: message.body,
    threadRootId: message.threadRootId, alsoInChannel: message.alsoInChannel, authorId: message.authorId, author: user.name })
    .from(reminder).innerJoin(message, eq(message.id, reminder.messageId)).innerJoin(user, eq(user.id, message.authorId))
    .innerJoin(participant, and(eq(participant.conversationId, message.conversationId), eq(participant.userId, me), gt(message.id, participant.historyFrom)))
    .where(and(eq(reminder.userId, me), isNull(message.deletedAt))).orderBy(asc(reminder.at));
  const msgs = rows.map((r) => ({
    messageId: r.messageId as number | null, phoneCallId: null as string | null, number: null as string | null,
    at: r.at.toISOString(), conversationId: r.conversationId as string | null, text: r.text.text.slice(0, 300), authorId: r.authorId, author: r.author,
    href: `/c/${r.conversationId}?${r.threadRootId && !r.alsoInChannel ? `thread=${r.threadRootId}&` : ''}m=${r.messageId}`,
  }));
  // Callback reminders of declined phone calls: "author" is the contact name or the formatted number.
  const calls = await tx.select({ id: phoneCall.id, at: reminder.at, remote: phoneCall.remote, name: phoneContact.name })
    .from(reminder).innerJoin(phoneCall, eq(phoneCall.id, reminder.phoneCallId)).leftJoin(phoneContact, eq(phoneContact.id, phoneCall.contactId))
    .where(and(eq(reminder.userId, me), eq(phoneCall.userId, me)));
  const cbs = calls.map((c) => ({
    messageId: null as number | null, phoneCallId: c.id as string | null, number: c.remote as string | null,
    at: c.at.toISOString(), conversationId: null as string | null, text: '', authorId: c.id, author: c.name ?? formatNumber(c.remote), href: '/phone',
  }));
  return [...msgs, ...cbs].sort((a, b) => a.at.localeCompare(b.at));
}
export type ReminderDto = Awaited<ReturnType<typeof listReminders>>[number];
