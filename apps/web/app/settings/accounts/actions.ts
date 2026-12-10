'use server';
import { and, count, eq, inArray, ne, notLike } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { DAY, hashPassword, issueToken, requireAdmin } from '@/lib/auth';
import { DELETED_EMAIL } from '@/lib/cleanup';
import { withTenant, type Tx } from '@/lib/db';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n-server';
import { sendMail } from '@/lib/mail';
import { canChangeAccount, canEditAccount, parseAccountsCsv, type AccountAction } from '@/lib/permissions';
import { publish } from '@/lib/redis';
import { authToken, conversation, participant, user } from '@/lib/schema';
import { origin } from '@/lib/tenant';

type Ws = { id: string; name: string };

// Set-password link. A reset reuses it: the old password keeps working until the new one is set.
async function invite(tx: Tx, ws: Ws, u: { id: string; name: string; email: string }, t: T, reset = false) {
  await tx.delete(authToken).where(and(eq(authToken.userId, u.id), eq(authToken.kind, 'invite')));
  const token = await issueToken(tx, ws.id, u.id, 'invite', reset ? DAY : 7 * DAY);
  const link = `${await origin()}/auth/invite/${token}`;
  const vars = { name: u.name, workspace: ws.name, link };
  if (reset) await sendMail(u.email, t('accounts.resetMailSubject', vars), t('accounts.resetMailBody', vars));
  else await sendMail(u.email, t('invite.mailSubject', vars), t('invite.mailBody', vars));
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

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
  if (!name || !EMAIL.test(email)) redirect('/settings/accounts?new=1');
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
    const [target] = await tx.select().from(user).where(and(eq(user.id, targetId), notLike(user.email, DELETED_EMAIL)));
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
    if (action === 'reset_password') await invite(tx, ws, target, t, true);
    if (action === 'logout') await tx.delete(authToken).where(and(eq(authToken.userId, target.id), inArray(authToken.kind, ['session', 'mcp'])));
    return null;
  });
  if (!result && (action === 'disable' || action === 'logout')) await publish(ws.id, [targetId], { type: 'logout' });
  redirect(`/settings/accounts?msg=${result ? `error.${result}` : 'done'}`);
}

// Everything an admin may change in one form. Role and status follow the row-menu rules (canEditAccount).
// A password set here makes the account usable right away, without an invite mail.
export async function editAccount(form: FormData) {
  const { user: me, workspace: ws } = await requireAdmin();
  const id = String(form.get('userId'));
  const back = (msg: string) => redirect(`/settings/accounts?edit=${id}&msg=${msg}`);
  const name = String(form.get('name') ?? '').trim().slice(0, 80);
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  const password = String(form.get('password') ?? '');
  if (!name || !EMAIL.test(email)) back('error.invalid');
  if (password && password.length < 10) back('error.short_password');
  const next = {
    role: form.get('role') === 'admin' ? 'admin' : 'member',
    status: (['invited', 'active', 'disabled'] as const).find((s) => s === form.get('status')) ?? 'invited',
  } as const;
  const opt = (k: string) => String(form.get(k) ?? '').trim().slice(0, 80) || null;
  const result = await withTenant(ws.id, async (tx) => {
    const [target] = await tx.select().from(user).where(and(eq(user.id, id), ne(user.role, 'guest'), notLike(user.email, DELETED_EMAIL)));
    if (!target) return 'error.forbidden';
    const [taken] = await tx.select({ id: user.id }).from(user).where(and(eq(user.email, email), ne(user.id, id)));
    if (taken) return 'exists';
    const [{ n }] = await tx.select({ n: count() }).from(user).where(and(eq(user.role, 'admin'), eq(user.status, 'active')));
    const err = canEditAccount(me, target, next, n, !!(password || target.passwordHash));
    if (err) return `error.${err}`;
    const statusText = opt('statusText');
    await tx.update(user).set({
      name, email, ...next, statusText,
      company: opt('company'),
      totpRequired: form.get('totpRequired') === 'on',
      readReceipts: form.get('readReceipts') === 'on',
      ...(statusText ? {} : { statusUntil: null }),
      ...(form.get('resetTotp') === 'on' ? { totpSecret: null } : {}),
      ...(password ? { passwordHash: await hashPassword(password) } : {}),
    }).where(eq(user.id, id));
    // Disabling ends all sessions and open links; a new password voids pending set-password links.
    if (next.status === 'disabled' && target.status !== 'disabled') await tx.delete(authToken).where(eq(authToken.userId, id));
    else if (password) await tx.delete(authToken).where(and(eq(authToken.userId, id), inArray(authToken.kind, ['invite', 'magic'])));
    return next.status === 'disabled' && target.status !== 'disabled' ? 'logout' : null;
  });
  if (result === 'logout') await publish(ws.id, [id], { type: 'logout' });
  if (result && result !== 'logout') back(result);
  redirect('/settings/accounts?msg=done');
}
