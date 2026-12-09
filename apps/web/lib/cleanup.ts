// Hourly housekeeping, started from instrumentation.ts in every web process.
// ponytail: setInterval in the web process instead of a job runner; all steps are idempotent, so several instances only repeat work.
import { readdir, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray, isNull, lt, notLike, sql } from 'drizzle-orm';
import { db, withTenant } from './db';
import { DIR, filePath } from './files';
import { attachment, authToken, participant, ringtone, user, workspace } from './schema';

const HOUR = 3600_000;
export const FORMER_GUEST = 'Ehemaliger Gast'; // ponytail: stored as the name, so every view shows it without lookups; not translated
export const DELETED_ACCOUNT = 'Gelöschtes Konto'; // same for members who deleted their own account
export const DELETED_EMAIL = '%@deleted.invalid'; // LIKE pattern; the address becomes deleted-<id>@deleted.invalid, the real one is free again

export async function cleanup(now = Date.now()) {
  for (const ws of await db.select({ id: workspace.id, transcripts: workspace.transcripts }).from(workspace)) {
    const stuck = await withTenant(ws.id, async (tx) => {
      // Uploads never sent: row and file go after 24 h.
      const gone = await tx.delete(attachment).where(and(isNull(attachment.messageId), lt(attachment.createdAt, new Date(now - 24 * HOUR))))
        .returning({ key: attachment.storageKey });
      await Promise.all(gone.map((r) => rm(filePath(r.key), { force: true })));
      // Guests 30 days after the end (declined, revoked, call over): name and address go, messages stay as "Ehemaliger Gast".
      const old = tx.select({ id: user.id }).from(user).where(and(eq(user.role, 'guest'), eq(user.status, 'disabled'),
        notLike(user.email, 'former-%'), lt(sql`coalesce(${user.lastActiveAt}, ${user.createdAt})`, sql`${new Date(now - 30 * 24 * HOUR).toISOString()}::timestamptz`)));
      const ids = (await old).map((u) => u.id);
      if (ids.length) {
        await tx.delete(authToken).where(inArray(authToken.userId, ids));
        await tx.delete(participant).where(inArray(participant.userId, ids));
        const pics = await tx.select({ key: user.avatarKey }).from(user).where(inArray(user.id, ids));
        await tx.update(user).set({ name: FORMER_GUEST, email: sql`'former-' || ${user.id} || '@guest.invalid'`, company: null,
          passwordHash: null, totpSecret: null, inviteLinkId: null, avatarKey: null }).where(inArray(user.id, ids));
        await Promise.all(pics.map((p) => p.key && rm(filePath(p.key), { force: true })));
      }
      // Voice transcripts left pending by a restart (a run times out after 30 min).
      return tx.select({ id: attachment.id }).from(attachment).where(and(eq(attachment.kind, 'voice'), isNull(attachment.transcript),
        lt(attachment.createdAt, new Date(now - 35 * 60_000))));
    });
    for (const a of stuck) {
      if (process.env.TRANSCRIBE_URL && ws.transcripts) await (await import('./transcribe')).runTranscript(ws.id, a.id); // lazy: keeps next/* out of e2e
      else await withTenant(ws.id, (tx) => tx.update(attachment).set({ transcript: '' }).where(eq(attachment.id, a.id)));
    }
  }
  await sweepFiles(now);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Files on disk that no row points to (crash between write and insert, deleted workspace): gone after 24 h.
// Only <uuid>/<uuid> entries are touched, so a misconfigured UPLOAD_DIR cannot lose foreign files.
// ponytail: all keys of a workspace in one Set; page through the dir if a workspace holds millions of files.
export async function sweepFiles(now = Date.now()) {
  for (const ws of (await readdir(DIR).catch(() => [])).filter((d) => UUID.test(d))) {
    const keys = await withTenant(ws, async (tx) => new Set([
      ...(await tx.select({ k: attachment.storageKey }).from(attachment)),
      ...(await tx.select({ k: ringtone.storageKey }).from(ringtone)),
      ...(await tx.select({ k: user.avatarKey }).from(user)),
    ].map((r) => r.k)));
    for (const f of (await readdir(path.join(DIR, ws))).filter((n) => UUID.test(n))) {
      const key = `${ws}/${f}`;
      if (keys.has(key)) continue;
      const s = await stat(filePath(key)).catch(() => null);
      if (s?.isFile() && s.mtimeMs < now - 24 * HOUR) await rm(filePath(key), { force: true });
    }
    await rmdir(path.join(DIR, ws)).catch(() => {}); // only succeeds once empty (deleted workspace)
  }
}

let running = false;
export function startCleanup() {
  const run = async () => {
    if (running) return; // a transcript run can outlast the hour
    running = true;
    await cleanup().catch((e) => console.error('cleanup', e));
    running = false;
  };
  setTimeout(run, 60_000);
  setInterval(run, HOUR);
}
