// Raw-body upload (no server-action size limit). Query: c = conversation id, name, optional duration + waveform for voice.
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { after } from 'next/server';
import { getSession } from '@/lib/auth';
import { getMessage, isParticipant } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { cleanMime, filePath, kindOf, MAX_SIZE, parseVoice, saveFile, TooLarge } from '@/lib/files';
import { publish, rateLimited } from '@/lib/redis';
import { attachment, participant } from '@/lib/schema';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const status = (s: number) => new Response(null, { status: s });

export async function POST(req: Request) {
  const s = await getSession();
  if (!s?.session.mfaPassed) return status(401);
  const q = new URL(req.url).searchParams;
  const conversationId = q.get('c') ?? '';
  const name = (q.get('name') ?? '').trim().slice(0, 200) || 'file';
  if (!UUID.test(conversationId) || !req.body) return status(400);
  if (Number(req.headers.get('content-length')) > MAX_SIZE) return status(413);
  const ws = s.workspace;
  const me = s.user.id;
  if (!(await withTenant(ws.id, (tx) => isParticipant(tx, conversationId, me)))) return status(403);
  if (await rateLimited(`upload:${me}`, 60, 3600)) return status(429);

  const voice = parseVoice(q.get('duration'), q.get('waveform'));
  const mime = cleanMime(req.headers.get('content-type'));
  const kind = kindOf(mime, !!voice);
  let saved;
  try {
    saved = await saveFile(ws.id, req.body);
  } catch (e) {
    if (e instanceof TooLarge) return status(413);
    throw e;
  }
  // transcript '' = none coming, null = pending (the UI shows "Transkript folgt").
  const transcribe = kind === 'voice' && !!process.env.TRANSCRIBE_URL && ws.transcripts;
  const [row] = await withTenant(ws.id, (tx) => tx.insert(attachment).values({
    workspaceId: ws.id, conversationId, uploaderId: me, kind, storageKey: saved.key, name, mime, size: saved.size,
    durationMs: voice?.durationMs, waveform: voice?.waveform, transcript: kind === 'voice' && !transcribe ? '' : null,
  }).returning({ id: attachment.id }));
  if (transcribe) after(() => runTranscript(ws.id, row.id));
  return Response.json({ id: row.id });
}

// ponytail: in-process via after(), lost on restart (transcript stays "pending"). Job queue if that matters.
// Whisper ASR webservice (onerahmet/openai-whisper-asr-webservice); language auto-detected.
async function runTranscript(workspaceId: string, id: string) {
  const [a] = await withTenant(workspaceId, (tx) => tx.select().from(attachment).where(eq(attachment.id, id)));
  if (!a) return;
  let text = '';
  try {
    const form = new FormData();
    form.append('audio_file', new Blob([await readFile(filePath(a.storageKey))], { type: a.mime }), a.name);
    const r = await fetch(`${process.env.TRANSCRIBE_URL}/asr?task=transcribe&output=txt&encode=true`, {
      method: 'POST', body: form, signal: AbortSignal.timeout(30 * 60_000),
    });
    if (r.ok) text = (await r.text()).trim();
    else console.error('transcribe', r.status, await r.text());
  } catch (e) {
    console.error('transcribe', e);
  }
  // Same statement stores and reads messageId: if the message was sent meanwhile, push the update; otherwise sendMessage picks it up.
  const out = await withTenant(workspaceId, async (tx) => {
    const [row] = await tx.update(attachment).set({ transcript: text }).where(eq(attachment.id, id))
      .returning({ messageId: attachment.messageId, conversationId: attachment.conversationId });
    if (!row?.messageId) return null;
    const message = await getMessage(tx, row.messageId);
    const users = await tx.select({ id: participant.userId }).from(participant).where(eq(participant.conversationId, row.conversationId));
    return message && { message, users: users.map((u) => u.id) };
  });
  if (out) await publish(workspaceId, out.users, { type: 'message', message: out.message });
}
