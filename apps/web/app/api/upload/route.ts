// Raw-body upload (no server-action size limit). Query: c = conversation id, name, optional duration + waveform for voice.
import { eq } from 'drizzle-orm';
import { after } from 'next/server';
import { getSession } from '@/lib/auth';
import { isParticipant } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { cleanMime, filePath, kindOf, MAX_SIZE, parseVoice, saveFile, TooLarge } from '@/lib/files';
import { rateLimited } from '@/lib/redis';
import { runTranscript } from '@/lib/transcribe';
import { attachment } from '@/lib/schema';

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
