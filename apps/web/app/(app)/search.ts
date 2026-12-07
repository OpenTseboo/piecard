'use server';
import { and, desc, eq, ilike, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { attachment, message, participant, user } from '@/lib/schema';
import { likeEscape, MARK, prefixParts } from '@/lib/search';

export type SearchFilters = { q: string; author?: string; conversation?: string; hasFile?: boolean; after?: string; before?: string };
export type SearchHit = { id: number; conversationId: string; threadRootId: number | null; alsoInChannel: boolean; authorName: string; createdAt: Date; snippet: string };
export type FileHit = { id: string; name: string; kind: 'file' | 'image' | 'voice'; messageId: number; conversationId: string; threadRootId: number | null; alsoInChannel: boolean; createdAt: Date };
export type PersonHit = { id: string; name: string; email: string };
export type SearchResult = { messages: SearchHit[]; files: FileHit[]; people: PersonHit[] };

const uuid = (s?: string) => (s && /^[0-9a-f-]{36}$/i.test(s) ? s : undefined);
const day = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined);

// Messages, files and people the user may see: the participant join limits messages and files
// to conversations the user is a member of (guests only see their room), RLS limits everything to the workspace.
export async function search(f: SearchFilters): Promise<SearchResult> {
  const { user: me, workspace: ws } = await requireUser();
  const q = String(f.q ?? '').trim().slice(0, 200);
  const author = uuid(f.author), conv = uuid(f.conversation), after = day(f.after), before = day(f.before), hasFile = !!f.hasFile;
  if (!q && !author && !conv && !hasFile && !after && !before) return { messages: [], files: [], people: [] };

  // Shared by messages and files: visibility plus filters, applied to the message row.
  const scope: (SQL | undefined)[] = [isNull(message.deletedAt)];
  if (author) scope.push(eq(message.authorId, author));
  if (conv) scope.push(eq(message.conversationId, conv));
  // ponytail: dates are compared in the DB time zone; pass the client's zone if users span zones.
  if (after) scope.push(sql`${message.createdAt} >= ${after}::date`);
  if (before) scope.push(sql`${message.createdAt} < ${before}::date + 1`);
  const member = and(eq(participant.conversationId, message.conversationId), eq(participant.userId, me.id), sql`${message.id} > ${participant.historyFrom}`);

  const text = sql`${message.body}->>'text'`;
  const vec = sql`to_tsvector('german', ${text})`;
  const pre = q ? prefixParts(q) : null;
  const tsq = pre
    ? sql`(websearch_to_tsquery('german', ${q}) || (websearch_to_tsquery('german', ${pre[0]}) && to_tsquery('german', ${pre[1] + ':*'})))`
    : sql`websearch_to_tsquery('german', ${q})`;
  const like = `%${likeEscape(q)}%`;

  return withTenant(ws.id, async (tx) => {
    const [messages, files, people] = await Promise.all([
      tx.select({
        id: message.id, conversationId: message.conversationId, threadRootId: message.threadRootId, alsoInChannel: message.alsoInChannel,
        authorName: user.name, createdAt: message.createdAt,
        snippet: q
          ? sql<string>`ts_headline('german', ${text}, ${tsq}, ${`StartSel=${MARK[0]}, StopSel=${MARK[1]}, MaxWords=24, MinWords=10`})`
          : sql<string>`left(${text}, 200)`,
      }).from(message)
        .innerJoin(participant, member)
        .innerJoin(user, eq(user.id, message.authorId))
        .where(and(...scope,
          q ? sql`${vec} @@ ${tsq}` : undefined,
          hasFile ? sql`exists (select 1 from ${attachment} where ${attachment.messageId} = ${message.id})` : undefined))
        .orderBy(...(q ? [sql`ts_rank(${vec}, ${tsq}) desc`] : []), desc(message.id))
        .limit(20),
      q ? tx.select({
        id: attachment.id, name: attachment.name, kind: attachment.kind, messageId: message.id, conversationId: message.conversationId,
        threadRootId: message.threadRootId, alsoInChannel: message.alsoInChannel, createdAt: message.createdAt,
      }).from(attachment)
        .innerJoin(message, eq(message.id, attachment.messageId))
        .innerJoin(participant, member)
        .where(and(...scope, ilike(attachment.name, like)))
        .orderBy(desc(message.id))
        .limit(10) : [],
      // Filters narrow messages; people only match the text. Self excluded: no DM with yourself.
      // Guests find no people, and nobody finds guests (no DMs with them).
      q && me.role !== 'guest' ? tx.select({ id: user.id, name: user.name, email: user.email }).from(user)
        .where(and(eq(user.status, 'active'), ne(user.role, 'guest'), ne(user.id, me.id), or(ilike(user.name, like), ilike(user.email, like))))
        .orderBy(user.name)
        .limit(8) : [],
    ]);
    return { messages, files, people };
  });
}
