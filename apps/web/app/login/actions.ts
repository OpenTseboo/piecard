'use server';
import { and, eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { DAY, issueToken, needsMfa, startSession, verifyPassword, clientIp } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { sendMail } from '@/lib/mail';
import { rateLimited } from '@/lib/redis';
import { user } from '@/lib/schema';
import { getWorkspace, origin } from '@/lib/tenant';

export type LoginState = { error?: string; info?: string };

const findActive = (wsId: string, email: string) =>
  withTenant(wsId, async (tx) => (await tx.select().from(user).where(and(eq(user.email, email), eq(user.status, 'active'))))[0]);

export async function login(_: LoginState, form: FormData): Promise<LoginState> {
  const t = await getT();
  if (await rateLimited(`login:${await clientIp()}`, 10, 60)) return { error: t('error.rate') };
  const ws = await getWorkspace();
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  const u = await findActive(ws.id, email);
  if (!(await verifyPassword(String(form.get('password') ?? ''), u?.passwordHash ?? null)) || !u) return { error: t('login.failed') };
  await startSession(ws.id, u.id, !needsMfa(u));
  redirect(needsMfa(u) ? '/auth/2fa' : '/');
}

export async function sendMagicLink(_: LoginState, form: FormData): Promise<LoginState> {
  const t = await getT();
  if (await rateLimited(`login:${await clientIp()}`, 10, 60)) return { error: t('error.rate') };
  const ws = await getWorkspace();
  const u = await findActive(ws.id, String(form.get('email') ?? '').trim().toLowerCase());
  if (u) {
    const token = await withTenant(ws.id, (tx) => issueToken(tx, ws.id, u.id, 'magic', DAY / 96));
    const link = `${await origin()}/auth/magic/${token}`;
    await sendMail(u.email, t('magic.mailSubject', { workspace: ws.name }), t('magic.mailBody', { name: u.name, workspace: ws.name, link }));
  }
  return { info: t('login.magicSent') };
}
