// MCP server (Streamable HTTP, stateless, JSON responses): AI clients act as the token's user.
// Every tool calls the same server actions as the web app, so rights, rate limits and realtime events are the user's own.
// ponytail: hand-rolled JSON-RPC instead of the SDK; no server-to-client streams (GET 405), no batches.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { addMembers, createConversation, deleteMessage, editMessage, fetchMessages, markRead, openDm, personCard, sendMessage, toggleReaction, toggleTask } from '@/app/(app)/actions';
import { AFTER_CALL } from '@/lib/phone';
import { clearReminder, setReminder, setStatus } from '@/app/(app)/later';
import { search } from '@/app/(app)/search';
import { getSession } from '@/lib/auth';
import { getMyConversations, isParticipant, listReminders, visibleAttachment } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { cleanMime, filePath, kindOf, MAX_SIZE, saveFile } from '@/lib/files';
import type { MessageDto } from '@/lib/redis';
import { rateLimited } from '@/lib/redis';
import { attachment } from '@/lib/schema';

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type Args = Record<string, unknown>;
type Content = { type: string; [k: string]: unknown };

const MAX_READ = 20 * 1024 * 1024; // larger files: download /api/files/<id> with the same Bearer token
const s = (description: string) => ({ type: 'string', description });
const n = (description: string) => ({ type: 'integer', description });
const tool = (name: string, description: string, properties: Args = {}, required: string[] = []) =>
  ({ name, description, inputSchema: { type: 'object', properties, required } });

const TOOLS = [
  tool('whoami', 'The account this token acts as, and its workspace.'),
  tool('list_conversations', 'All conversations I am a member of (DMs, group DMs, rooms), newest first, with members, unread count and last message.'),
  tool('read_messages', 'Messages of a conversation, oldest first. Default: the newest 50 of the main log. Page with before, catch up with after, open a thread with thread.', {
    conversation_id: s('Conversation id'), before: n('Only messages older than this id (50)'), after: n('Only messages newer than this id'),
    around: n('50 before this id and everything from it on'), thread: n('Id of a thread root: root and all replies'),
  }, ['conversation_id']),
  tool('send_message', 'Send a message (Markdown) as me, optionally with files, as a reply with quote or into a thread.', {
    conversation_id: s('Conversation id'), text: s('Markdown text, may be empty when files are attached'),
    reply_to: n('Quote this message'), thread_root: n('Post as a reply in this thread'), also_in_channel: { type: 'boolean', description: 'Thread reply also shown in the main log' },
    files: { type: 'array', description: 'Attachments', items: { type: 'object', required: ['name', 'data'], properties: {
      name: s('File name'), mime_type: s('e.g. image/png; default application/octet-stream'), data: s('File content, base64'),
    } } },
  }, ['conversation_id']),
  tool('edit_message', 'Replace the text of one of my messages.', { message_id: n('Message id'), text: s('New Markdown text') }, ['message_id', 'text']),
  tool('delete_message', 'Delete one of my messages (with its files).', { message_id: n('Message id') }, ['message_id']),
  tool('react', 'Toggle my emoji reaction on a message.', { message_id: n('Message id'), emoji: s('One emoji') }, ['message_id', 'emoji']),
  tool('toggle_task', 'Tick or untick a checklist item ("- [ ]") in a message.', { message_id: n('Message id'), index: n('0-based index of the checklist item in the message') }, ['message_id', 'index']),
  tool('mark_read', 'Mark a conversation as read up to a message.', { conversation_id: s('Conversation id'), message_id: n('Last read message id') }, ['conversation_id', 'message_id']),
  tool('search', 'Search messages, files and people I can see. At least one filter.', {
    query: s('Words; prefix match on the last one'), author: s('User id'), conversation_id: s('Conversation id'),
    has_file: { type: 'boolean', description: 'Only messages with files' }, after: s('YYYY-MM-DD, inclusive'), before: s('YYYY-MM-DD, inclusive'),
  }),
  tool('get_file', 'Read an attachment: images and audio as media, text files as text, everything else as a base64 blob.', { file_id: s('Attachment id') }, ['file_id']),
  tool('person', 'Profile of a person: role, last active, status text, shared conversations.', { user_id: s('User id') }, ['user_id']),
  tool('open_dm', 'Get or create the direct conversation with a person. Returns its id.', { user_id: s('User id') }, ['user_id']),
  tool('create_conversation', 'Create a room (with name) or a group DM (without). With one member and no name: their DM.', {
    name: s('Room name; empty for a group DM'), description: s('Room description'), member_ids: { type: 'array', items: { type: 'string' }, description: 'User ids, without me' },
  }, ['member_ids']),
  tool('add_members', 'Add people to a room or group DM (if my role allows it).', {
    conversation_id: s('Conversation id'), member_ids: { type: 'array', items: { type: 'string' }, description: 'User ids' },
  }, ['conversation_id', 'member_ids']),
  tool('set_status', 'Set or clear my status text.', { text: s('Status text; empty clears'), until: s('ISO time when it clears; omit for never') }, ['text']),
  tool('list_reminders', 'My "remind me later" reminders, oldest first.'),
  tool('set_reminder', 'Remind me of a message at a time (moves an existing one).', { message_id: n('Message id'), at: s('ISO time') }, ['message_id', 'at']),
  tool('clear_reminder', 'Remove a reminder (done).', { message_id: n('Message id') }, ['message_id']),
];

const int = (v: unknown) => (v == null || v === '' ? undefined : Number.isSafeInteger(Number(v)) ? Number(v) : (() => { throw new Error('invalid number'); })());
const str = (v: unknown) => (v == null ? '' : String(v));
const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
const json = (v: unknown): Content[] => [{ type: 'text', text: JSON.stringify(v, null, 1) }];

// Leaner messages for the model: no client ids or waveforms.
const slim = (m: MessageDto) => ({
  id: m.id, author: { id: m.authorId, name: m.authorName, guest: m.authorGuest }, text: m.text, created_at: m.createdAt, edited_at: m.editedAt, deleted: m.deleted || undefined,
  reply_to: m.replyTo ? { id: m.replyTo.id, author: m.replyTo.authorName, text: m.replyTo.text } : undefined,
  thread_root_id: m.threadRootId ?? undefined, also_in_channel: m.alsoInChannel || undefined, thread: m.thread ? { replies: m.thread.count, last_at: m.thread.lastAt } : undefined,
  reactions: m.reactions.length ? m.reactions.map((r) => ({ emoji: r.emoji, by: r.users.map((u) => u.name) })) : undefined,
  files: m.attachments.length ? m.attachments.map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, kind: a.kind, transcript: a.transcript ?? undefined })) : undefined,
  call: m.call ?? undefined,
});

// createConversation and addMembers end in redirect() for the web form; the target says what happened.
async function redirectTarget(run: Promise<unknown>) {
  try { await run; } catch (e) {
    const d = (e as { digest?: unknown }).digest;
    if (typeof d === 'string' && d.startsWith('NEXT_REDIRECT;')) return d.split(';').slice(2, -2).join(';');
    throw e;
  }
  return '';
}

// Same rules as POST /api/upload: member of the conversation, 60 uploads per hour.
async function upload(sess: Session, conversationId: string, files: unknown) {
  const out: string[] = [];
  for (const f of (Array.isArray(files) ? files : []).slice(0, 10) as Args[]) {
    if (!(await withTenant(sess.workspace.id, (tx) => isParticipant(tx, conversationId, sess.user.id)))) throw new Error('not a participant');
    if (await rateLimited(`upload:${sess.user.id}`, 60, 3600)) throw new Error('too many uploads, try again later');
    const data = Buffer.from(str(f.data), 'base64');
    if (data.length > MAX_SIZE) throw new Error('file too large');
    const name = str(f.name).trim().slice(0, 200) || 'file', mime = cleanMime(str(f.mime_type) || null);
    const saved = await saveFile(sess.workspace.id, new Blob([data]).stream());
    const [row] = await withTenant(sess.workspace.id, (tx) => tx.insert(attachment).values({
      workspaceId: sess.workspace.id, conversationId, uploaderId: sess.user.id, kind: kindOf(mime, false), storageKey: saved.key, name, mime, size: saved.size,
    }).returning({ id: attachment.id }));
    out.push(row.id);
  }
  return out;
}

async function getFile(sess: Session, id: string): Promise<Content[]> {
  const a = /^[0-9a-f-]{36}$/i.test(id) && await withTenant(sess.workspace.id, (tx) => visibleAttachment(tx, id, sess.user.id));
  if (!a) throw new Error('file not found');
  const meta = { type: 'text', text: JSON.stringify({ id: a.id, name: a.name, mime: a.mime, size: a.size, transcript: a.transcript ?? undefined }) };
  if (a.size > MAX_READ) return [meta, { type: 'text', text: `Too large to inline; GET /api/files/${a.id} with the same Bearer token.` }];
  const data = await readFile(filePath(a.storageKey));
  if (a.kind === 'image') return [meta, { type: 'image', data: data.toString('base64'), mimeType: a.mime }];
  if (a.mime.startsWith('audio/')) return [meta, { type: 'audio', data: data.toString('base64'), mimeType: a.mime }];
  if (/^text\/|[/+](json|xml|csv|yaml|markdown)$|javascript/.test(a.mime)) return [meta, { type: 'text', text: data.toString('utf8') }];
  return [meta, { type: 'resource', resource: { uri: `piecard:file/${a.id}`, mimeType: a.mime, blob: data.toString('base64') } }];
}

async function call(sess: Session, name: string, a: Args): Promise<Content[]> {
  const me = sess.user;
  switch (name) {
    case 'whoami': return json({ id: me.id, name: me.name, email: me.email, role: me.role, workspace: sess.workspace.name });
    case 'list_conversations': return json((await getMyConversations()).map((c) => ({
      id: c.id, kind: c.kind, title: c.title, description: c.description ?? undefined, my_role: c.myRole, unread: c.unread, call_running: !!c.call || undefined,
      members: c.members.map((m) => ({ id: m.id, name: m.name, role: m.role, guest: m.guest ?? undefined })), last: c.last ?? undefined,
    })));
    case 'read_messages': return json((await fetchMessages(str(a.conversation_id), { before: int(a.before), after: int(a.after), from: int(a.around), thread: int(a.thread) })).map(slim));
    case 'send_message': {
      const conv = str(a.conversation_id);
      const attachmentIds = await upload(sess, conv, a.files);
      return json(slim(await sendMessage(conv, randomUUID(), str(a.text), { replyToId: int(a.reply_to), threadRootId: int(a.thread_root), alsoInChannel: !!a.also_in_channel, attachmentIds })));
    }
    case 'edit_message': await editMessage(int(a.message_id)!, str(a.text)); return json({ ok: true });
    case 'delete_message': await deleteMessage(int(a.message_id)!); return json({ ok: true });
    case 'react': await toggleReaction(int(a.message_id)!, str(a.emoji)); return json({ ok: true });
    case 'toggle_task': await toggleTask(int(a.message_id)!, int(a.index)!); return json({ ok: true });
    case 'mark_read': await markRead(str(a.conversation_id), int(a.message_id)!); return json({ ok: true });
    case 'search': return json(await search({ q: str(a.query), author: str(a.author) || undefined, conversation: str(a.conversation_id) || undefined,
      hasFile: !!a.has_file, after: str(a.after) || undefined, before: str(a.before) || undefined }));
    case 'get_file': return getFile(sess, str(a.file_id));
    case 'person': return json(await personCard(str(a.user_id)));
    case 'open_dm': return json({ conversation_id: await openDm(str(a.user_id)) });
    case 'create_conversation': {
      const form = new FormData();
      form.set('name', str(a.name)); form.set('description', str(a.description));
      for (const id of ids(a.member_ids)) form.append('members', id);
      const to = await redirectTarget(createConversation(form));
      const err = to.match(/error=(\w+)/)?.[1];
      if (err) throw new Error(err);
      return json({ conversation_id: to.replace('/c/', '') });
    }
    case 'add_members': {
      const form = new FormData();
      for (const id of ids(a.member_ids)) form.append('members', id);
      await redirectTarget(addMembers(str(a.conversation_id), form));
      return json({ ok: true });
    }
    case 'set_status': await setStatus(str(a.text), str(a.until) || null); return json({ ok: true });
    case 'list_reminders': return json((await withTenant(sess.workspace.id, (tx) => listReminders(tx, me.id))).map((r) => (Date.parse(r.at) >= AFTER_CALL ? { ...r, at: null, afterCall: true } : r)));
    case 'set_reminder': await setReminder(int(a.message_id)!, str(a.at)); return json({ ok: true });
    case 'clear_reminder': await clearReminder(int(a.message_id)!); return json({ ok: true });
  }
  throw new Error(`unknown tool ${name}`);
}

const reply = (id: unknown, body: { result: unknown } | { error: { code: number; message: string } }) => Response.json({ jsonrpc: '2.0', id, ...body });

export async function POST(req: Request) {
  // Bearer only: a browser session cookie never reaches the tools.
  const sess = req.headers.get('authorization')?.startsWith('Bearer ') ? await getSession() : null;
  if (!sess?.session.mfaPassed || sess.session.kind !== 'mcp') return new Response('Bearer token required', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
  const msg = await req.json().catch(() => null) as { id?: unknown; method?: string; params?: Args } | null;
  if (!msg || Array.isArray(msg) || typeof msg.method !== 'string') return reply(null, { error: { code: -32600, message: 'invalid request' } });
  if (msg.id === undefined) return new Response(null, { status: 202 }); // notification
  const p = msg.params ?? {};
  switch (msg.method) {
    case 'initialize': return reply(msg.id, { result: {
      protocolVersion: typeof p.protocolVersion === 'string' ? p.protocolVersion : '2025-06-18',
      capabilities: { tools: {} }, serverInfo: { name: 'piecard', version: '1.0.0' },
      instructions: `PieCard chat of workspace "${sess.workspace.name}". You act as ${sess.user.name} with exactly their rights. Messages are Markdown. Start with list_conversations.`,
    } });
    case 'ping': return reply(msg.id, { result: {} });
    case 'tools/list': return reply(msg.id, { result: { tools: TOOLS } });
    case 'tools/call':
      try {
        return reply(msg.id, { result: { content: await call(sess, str(p.name), (p.arguments ?? {}) as Args) } });
      } catch (e) {
        return reply(msg.id, { result: { isError: true, content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }] } });
      }
  }
  return reply(msg.id, { error: { code: -32601, message: `method not found: ${msg.method}` } });
}

export const GET = () => new Response(null, { status: 405, headers: { Allow: 'POST' } });
