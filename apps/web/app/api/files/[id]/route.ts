// Serves an attachment to participants of its conversation (unsent uploads: only the uploader). Supports single Range requests.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { isParticipant } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { disposition, filePath, isInline, parseRange } from '@/lib/files';
import { attachment } from '@/lib/schema';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await getSession();
  if (!s?.session.mfaPassed) return new Response(null, { status: 401 });
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  const a = await withTenant(s.workspace.id, async (tx) => {
    const [a] = await tx.select().from(attachment).where(eq(attachment.id, id));
    if (!a) return null;
    const p = a.messageId === null ? null : await isParticipant(tx, a.conversationId, s.user.id);
    const ok = a.messageId === null ? a.uploaderId === s.user.id : !!p && a.messageId > p.historyFrom; // guests: not from before they joined
    return ok ? a : null;
  });
  const size = a && (await stat(filePath(a.storageKey)).catch(() => null))?.size;
  if (!a || size == null) return new Response(null, { status: 404 });

  const range = parseRange(req.headers.get('range'), size);
  if (range === 'invalid') return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const inline = isInline(a.mime);
  const headers: Record<string, string> = {
    'Content-Type': inline ? a.mime : 'application/octet-stream',
    'Content-Length': String(end - start + 1),
    'Content-Disposition': disposition(inline, a.name),
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=86400',
  };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  const body = size ? (Readable.toWeb(createReadStream(filePath(a.storageKey), { start, end })) as ReadableStream) : null;
  return new Response(body, { status: range ? 206 : 200, headers });
}
