// My profile picture: POST raw image body (the browser crops and scales it to 256 px), DELETE removes it.
import { rm } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { filePath, saveFile, TooLarge } from '@/lib/files';
import { rateLimited } from '@/lib/redis';
import { user } from '@/lib/schema';

const MAX = 2 * 1024 * 1024;
const status = (s: number) => new Response(null, { status: s });

async function swap(key: string | null) {
  const s = await getSession();
  if (!s?.session.mfaPassed) return null;
  const old = s.user.avatarKey;
  await withTenant(s.workspace.id, (tx) => tx.update(user).set({ avatarKey: key }).where(eq(user.id, s.user.id)));
  if (old) await rm(filePath(old), { force: true });
  return s;
}

export async function POST(req: Request) {
  const s = await getSession();
  if (!s?.session.mfaPassed) return status(401);
  if (!/^image\/(jpeg|png|webp)$/.test(req.headers.get('content-type') ?? '') || !req.body) return status(415);
  if (Number(req.headers.get('content-length')) > MAX) return status(413);
  if (await rateLimited(`avatar:${s.user.id}`, 20, 3600)) return status(429);
  let saved;
  try { saved = await saveFile(s.workspace.id, req.body, MAX); } catch (e) { if (e instanceof TooLarge) return status(413); throw e; }
  await swap(saved.key);
  return status(204);
}

export async function DELETE() {
  return (await swap(null)) ? status(204) : status(401);
}
