'use server';
import { and, count, eq, inArray } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { DAY, issueToken, requireAdmin } from '@/lib/auth';
import { withTenant, type Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n-server';
import { sendMail } from '@/lib/mail';
import { canChangeAccount, parseAccountsCsv, type AccountAction } from '@/lib/permissions';
import { publish } from '@/lib/redis';
import { authToken, conversation, participant, user } from '@/lib/schema';
import { origin } from '@/lib/tenant';

type Ws = { id: string; name: string };

async function invite(tx: Tx, ws: Ws, u: { id: string; name: string; email: string }, t: T) {
  await tx.delete(authToken).where(and(eq(authToken.userId, u.id), eq(authToken.kind, 'invite')));
  const token = await issueToken(tx, ws.id, u.id, 'invite', 7 * DAY);
  const link = `${await origin()}/auth/invite/${token}`;
  await sendMail(u.email, t('invite.mailSubject', { workspace: ws.name }), t('invite.mailBody', { name: u.name, workspace: ws.name, link }));
}

async function insertAccount(tx: Tx, ws: Ws, a: { name: string; email: string; role: 'admin' | 'member'; totpRequired?: boolean }, groups: string[]) {
  const [u] = await tx.insert(user).values({ workspaceId: ws.id, ...a }).onConflictDoNothing().returning();
  if (u && groups.length) {
    const valid = await tx.select({ id: conversation.id }).from(conversation).where(and(inArray(conversation.id, groups), eq(conversation.kind, 'group')));
    if (valid.length) await tx.insert(participant).values(valid.map((g) => ({ workspaceId: ws.id, conversationId: g.id, userId: u.id })));
  }
  return u;
}

export async function createAccount(form: FormData) {
  const { workspace: ws } = await requireAdmin();
  const t = await getT();
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  const name = String(form.get('name') ?? '').trim();
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) redirect('/settings/accounts?new=1');
  const u = await withTenant(ws.id, async (tx) => {
    const u = await insertAccount(tx, ws, { name, email, role: form.get('role') === 'admin' ? 'admin' : 'member', totpRequired: form.get('require2fa') === 'on' }, form.getAll('groups').map(String));
    if (u && form.get('sendInvite') === 'on') await invite(tx, ws, u, t);
    return u;
  });
  redirect(u ? `/settings/accounts?msg=created&email=${encodeURIComponent(email)}` : '/settings/accounts?new=1&msg=exists');
}

export async function importCsv(form: FormData) {
  const { workspace: ws } = await requireAdmin();
  const t = await getT();
  const file = form.get('file');
  const rows = file instanceof File && file.size < 1_000_000 ? parseAccountsCsv(await file.text()) : [];
  const created = await withTenant(ws.id, async (tx) => {
    let n = 0;
    for (const r of rows) {
      const u = await insertAccount(tx, ws, r, []);
      if (u) { await invite(tx, ws, u, t); n++; }
    }
    return n;
  });
  redirect(`/settings/accounts?msg=imported&n=${created}&skipped=${rows.length - created}`);
}

export async function accountAction(form: FormData) {
  const { user: me, workspace: ws } = await requireAdmin();
  const t = await getT();
  const action = String(form.get('action')) as AccountAction;
  const targetId = String(form.get('userId'));
  const result = await withTenant(ws.id, async (tx) => {
    const [target] = await tx.select().from(user).where(eq(user.id, targetId));
    if (!target || target.role === 'guest') return 'forbidden';
    const [{ n }] = await tx.select({ n: count() }).from(user).where(and(eq(user.role, 'admin'), eq(user.status, 'active')));
    const err = canChangeAccount(me, target, action, n);
    if (err) return err;
    const set = (v: Partial<typeof user.$inferInsert>) => tx.update(user).set(v).where(eq(user.id, target.id));
    if (action === 'disable') {
      await set({ status: 'disabled' });
      await tx.delete(authToken).where(eq(authToken.userId, target.id)); // ends all sessions and open links
    }
    if (action === 'enable') await set({ status: target.passwordHash ? 'active' : 'invited' });
    if (action === 'make_admin') await set({ role: 'admin' });
    if (action === 'make_member') await set({ role: 'member' });
    if (action === 'require_2fa') await set({ totpRequired: true });
    if (action === 'drop_2fa') await set({ totpRequired: false, totpSecret: null });
    if (action === 'resend') await invite(tx, ws, target, t);
    return null;
  });
  if (!result && action === 'disable') await publish(ws.id, [targetId], { type: 'logout' });
  redirect(`/settings/accounts?msg=${result ? `error.${result}` : 'done'}`);
}
