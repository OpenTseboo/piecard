// Own ringtones are private: only the uploader gets the file.
import { readFile } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { filePath } from '@/lib/files';
import { ringtone } from '@/lib/schema';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await getSession();
  if (!s?.session.mfaPassed) return new Response(null, { status: 401 });
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  const [r] = await withTenant(s.workspace.id, (tx) => tx.select().from(ringtone).where(and(eq(ringtone.id, id), eq(ringtone.userId, s.user.id))));
  const body = r && await readFile(filePath(r.storageKey)).catch(() => null); // max 2 MB: no streaming or ranges needed
  if (!body) return new Response(null, { status: 404 });
  return new Response(body, { headers: { 'Content-Type': r.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' } });
}
