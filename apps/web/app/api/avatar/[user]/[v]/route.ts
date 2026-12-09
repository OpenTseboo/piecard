// Serves a profile picture to anyone signed in to the same workspace (RLS). v = the file's uuid, so it caches forever.
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { filePath } from '@/lib/files';
import { user } from '@/lib/schema';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_req: Request, { params }: { params: Promise<{ user: string; v: string }> }) {
  const { user: id, v } = await params;
  const s = await getSession();
  if (!s) return new Response(null, { status: 401 });
  if (!UUID.test(id) || !UUID.test(v)) return new Response(null, { status: 404 });
  const [u] = await withTenant(s.workspace.id, (tx) => tx.select({ key: user.avatarKey }).from(user).where(eq(user.id, id)));
  const body = u?.key?.endsWith(`/${v}`) ? await readFile(filePath(u.key)).catch(() => null) : null;
  if (!body) return new Response(null, { status: 404 });
  const type = body[0] === 0x89 ? 'image/png' : body[0] === 0xff ? 'image/jpeg' : 'image/webp'; // only these three are accepted
  return new Response(body, { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable' } });
}
