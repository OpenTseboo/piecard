import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { withTenant, type Tx } from './db';
import { authToken, user } from './schema';
import { appearOffline, withDefaults } from './sounds';
import { getWorkspace, origin } from './tenant';

const COOKIE = 'pc_session';
export const DAY = 86_400_000;

const scryptAsync = (pw: string, salt: Buffer) =>
  new Promise<Buffer>((ok, fail) => scrypt(pw, salt, 64, (e, k) => (e ? fail(e) : ok(k))));

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scryptAsync(pw, salt)).toString('base64')}`;
}

const DUMMY = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(88);
// Always runs scrypt, also for unknown users, so timing does not reveal accounts.
export async function verifyPassword(pw: string, stored: string | null) {
  const [, salt, hash] = (stored ?? DUMMY).split('$');
  const k = await scryptAsync(pw, Buffer.from(salt, 'base64'));
  return !!stored && timingSafeEqual(k, Buffer.from(hash, 'base64'));
}

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export async function issueToken(tx: Tx, workspaceId: string, userId: string, kind: 'session' | 'invite' | 'magic' | 'mcp', ttlMs: number, extra: { mfaPassed?: boolean; userAgent?: string | null } = {}) {
  const token = randomBytes(32).toString('base64url');
  await tx.insert(authToken).values({ workspaceId, userId, kind, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttlMs), ...extra });
  return token;
}

export async function findToken(tx: Tx, kind: 'invite' | 'magic', token: string) {
  const [row] = await tx.select({ id: authToken.id, user }).from(authToken).innerJoin(user, eq(user.id, authToken.userId))
    .where(and(eq(authToken.tokenHash, hashToken(token)), eq(authToken.kind, kind), gt(authToken.expiresAt, new Date())));
  return row;
}

export const needsMfa = (u: { totpSecret: string | null; totpRequired: boolean }) => !!u.totpSecret || u.totpRequired;

export async function startSession(workspaceId: string, userId: string, mfaPassed: boolean, ttlMs = 30 * DAY) {
  const userAgent = (await headers()).get('user-agent');
  const token = await withTenant(workspaceId, (tx) => issueToken(tx, workspaceId, userId, 'session', ttlMs, { mfaPassed, userAgent }));
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: (await origin()).startsWith('https:'), path: '/', maxAge: Math.round(ttlMs / 1000) });
}

// The session's account in any status: a guest in the waiting room is not active yet.
export async function sessionAccount() {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const workspace = await getWorkspace();
  const [row] = await withTenant(workspace.id, (tx) => tx.select({ user }).from(authToken).innerJoin(user, eq(user.id, authToken.userId))
    .where(and(eq(authToken.tokenHash, hashToken(token)), eq(authToken.kind, 'session'), gt(authToken.expiresAt, new Date()))));
  return row ? { user: row.user, workspace } : null;
}

export async function endSession() {
  const c = await cookies();
  const token = c.get(COOKIE)?.value;
  if (token) {
    const ws = await getWorkspace();
    await withTenant(ws.id, (tx) => tx.delete(authToken).where(eq(authToken.tokenHash, hashToken(token))));
  }
  c.delete(COOKIE);
}

// The session cookie, or an MCP token as "Authorization: Bearer" (AI clients act with the user's rights; actions cannot tell the difference).
export const getSession = cache(async () => {
  const cookie = (await cookies()).get(COOKIE)?.value;
  const bearer = (await headers()).get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  const token = cookie ?? bearer;
  if (!token) return null;
  const workspace = await getWorkspace();
  return withTenant(workspace.id, async (tx) => {
    const [row] = await tx.select({ session: authToken, user }).from(authToken).innerJoin(user, eq(user.id, authToken.userId))
      .where(and(eq(authToken.tokenHash, hashToken(token)), eq(authToken.kind, cookie ? 'session' : 'mcp'), gt(authToken.expiresAt, new Date()), eq(user.status, 'active')));
    if (!row) return null;
    const stale = !row.user.lastActiveAt || Date.now() - row.user.lastActiveAt.getTime() > 5 * 60_000;
    if (stale && !appearOffline(withDefaults(row.user.sounds), new Date())) { // "appear offline" freezes "last active"
      await tx.update(user).set({ lastActiveAt: new Date() }).where(eq(user.id, row.user.id));
    }
    return { ...row, workspace };
  });
});

export async function requireUser() {
  const s = await getSession();
  if (!s) redirect('/login');
  if (!s.session.mfaPassed) redirect('/auth/2fa');
  return s;
}

export async function requireAdmin() {
  const s = await requireUser();
  if (s.user.role !== 'admin') notFound();
  return s;
}

export const clientIp = async () => (await headers()).get('x-forwarded-for')?.split(',')[0].trim() ?? 'local';
