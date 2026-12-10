'use server';
import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { endSession, findToken, getSession, hashPassword, needsMfa, startSession, clientIp } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { rateLimited } from '@/lib/redis';
import { authToken, user } from '@/lib/schema';
import { getWorkspace } from '@/lib/tenant';
import { verifyTotp } from '@/lib/totp';

export type FormState = { error?: string };

export async function acceptInvite(token: string, _: FormState, form: FormData): Promise<FormState> {
  const t = await getT();
  const pw = String(form.get('password') ?? '');
  if (pw.length < 10 || pw !== form.get('password2')) return { error: t('invite.mismatch') };
  const ws = await getWorkspace();
  const u = await withTenant(ws.id, async (tx) => {
    const row = await findToken(tx, 'invite', token);
    if (!row || row.user.status === 'disabled') return null;
    await tx.delete(authToken).where(eq(authToken.userId, row.user.id)); // after a reset: other devices are signed out
    await tx.update(user).set({ passwordHash: await hashPassword(pw), status: 'active' }).where(eq(user.id, row.user.id));
    return row.user;
  });
  if (!u) return { error: t('invite.invalid') };
  await startSession(ws.id, u.id, !needsMfa(u));
  redirect(needsMfa(u) ? '/auth/2fa' : '/');
}

export async function redeemMagicLink(token: string): Promise<FormState> {
  const ws = await getWorkspace();
  const u = await withTenant(ws.id, async (tx) => {
    const row = await findToken(tx, 'magic', token);
    if (!row || row.user.status !== 'active') return null;
    await tx.delete(authToken).where(eq(authToken.id, row.id));
    return row.user;
  });
  if (!u) return { error: (await getT())('magic.invalid') };
  await startSession(ws.id, u.id, !needsMfa(u));
  redirect(needsMfa(u) ? '/auth/2fa' : '/');
}

// Checks the code for an existing secret, or for the new secret during forced setup.
export async function verifyMfa(_: FormState, form: FormData): Promise<FormState> {
  const t = await getT();
  const s = await getSession();
  if (!s) redirect('/login');
  if (await rateLimited(`mfa:${s.user.id}:${await clientIp()}`, 10, 60)) return { error: t('error.rate') };
  const secret = s.user.totpSecret ?? String(form.get('secret') ?? '');
  if (!secret || !verifyTotp(secret, String(form.get('code') ?? ''))) return { error: t('mfa.wrong') };
  await withTenant(s.workspace.id, async (tx) => {
    if (!s.user.totpSecret) await tx.update(user).set({ totpSecret: secret }).where(eq(user.id, s.user.id));
    await tx.update(authToken).set({ mfaPassed: true }).where(eq(authToken.id, s.session.id));
  });
  redirect('/');
}

export async function logout() {
  await endSession();
  redirect('/login');
}
