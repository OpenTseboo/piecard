// Upload of an own ringtone (raw body, like /api/upload). Query: name. MP3/M4A/WAV/OGG, max 2 MB, max 10 per user.
import { count, eq } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { saveFile, TooLarge } from '@/lib/files';
import { publish, rateLimited } from '@/lib/redis';
import { ringtone } from '@/lib/schema';

const MAX_TONE = 2 * 1024 * 1024;
const MIMES = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg'];
const status = (s: number) => new Response(null, { status: s });

export async function POST(req: Request) {
  const s = await getSession();
  if (!s?.session.mfaPassed || s.user.role === 'guest') return status(401);
  const mime = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!MIMES.includes(mime) || !req.body) return status(415);
  if (Number(req.headers.get('content-length')) > MAX_TONE) return status(413);
  const name = (new URL(req.url).searchParams.get('name') ?? '').replace(/\.[a-z0-9]+$/i, '').trim().slice(0, 60) || 'Klingelton';
  const ws = s.workspace, me = s.user.id;
  if (await rateLimited(`ringtone:${me}`, 30, 3600)) return status(429);
  const [{ n }] = await withTenant(ws.id, (tx) => tx.select({ n: count() }).from(ringtone).where(eq(ringtone.userId, me)));
  if (n >= 10) return status(409);
  let saved;
  try { saved = await saveFile(ws.id, req.body, MAX_TONE); } catch (e) { if (e instanceof TooLarge) return status(413); throw e; }
  const [row] = await withTenant(ws.id, (tx) => tx.insert(ringtone).values({ workspaceId: ws.id, userId: me, name, storageKey: saved.key, mime, size: saved.size }).returning());
  await publish(ws.id, [me], { type: 'sounds' });
  return Response.json({ id: row.id, name: row.name });
}
