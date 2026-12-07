import { and, eq, ne } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { hashPassword, requireUser, verifyPassword } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { rateLimited } from '@/lib/redis';
import { authToken, user } from '@/lib/schema';

async function saveName(form: FormData) {
  'use server';
  const { user: me, workspace: ws } = await requireUser();
  const name = String(form.get('name') ?? '').trim().slice(0, 80);
  if (!name) redirect('/settings/profile?err=name');
  await withTenant(ws.id, (tx) => tx.update(user).set({ name }).where(eq(user.id, me.id)));
  redirect('/settings/profile?saved=1');
}

// A new password signs out every other device.
async function savePassword(form: FormData) {
  'use server';
  const { user: me, session, workspace: ws } = await requireUser();
  if (me.role === 'guest' || await rateLimited(`pw:${me.id}`, 10, 3600)) redirect('/settings/profile?err=pw');
  const pw = String(form.get('password') ?? '');
  if (!await verifyPassword(String(form.get('current') ?? ''), me.passwordHash)) redirect('/settings/profile?err=current');
  if (pw.length < 10 || pw !== form.get('password2')) redirect('/settings/profile?err=pw');
  await withTenant(ws.id, async (tx) => {
    await tx.update(user).set({ passwordHash: await hashPassword(pw) }).where(eq(user.id, me.id));
    await tx.delete(authToken).where(and(eq(authToken.userId, me.id), ne(authToken.id, session.id)));
  });
  redirect('/settings/profile?saved=pw');
}

export default async function Profile({ searchParams }: { searchParams: Promise<{ saved?: string; err?: string }> }) {
  const { user: me } = await requireUser();
  const [t, { saved, err }] = [await getT(), await searchParams];
  return (
    <main className="page" style={{ maxWidth: 560 }}>
      <h1>{t('settings.profile')}</h1>
      {saved && <div className="notice" role="status">{t(saved === 'pw' ? 'profile.pwSaved' : 'appearance.saved')}</div>}
      {err && <div className="notice error" role="alert">{t(err === 'current' ? 'profile.wrongCurrent' : err === 'name' ? 'profile.nameEmpty' : 'invite.mismatch')}</div>}
      <form className="stack" action={saveName}>
        <label className="field">{t('profile.name')}<input name="name" defaultValue={me.name} maxLength={80} required autoComplete="name" /></label>
        <div className="field">{t('profile.email')}<span className="muted" style={{ fontWeight: 400 }}>{me.email}</span></div>
        <button className="btn primary" style={{ alignSelf: 'flex-start' }}>{t('common.save')}</button>
      </form>
      {me.role !== 'guest' && (
        <form className="stack" action={savePassword}>
          <h2 style={{ margin: 0, fontSize: 16 }}>{t('profile.password')}</h2>
          <label className="field">{t('profile.current')}<input name="current" type="password" autoComplete="current-password" required /></label>
          <label className="field">{t('invite.password')}<input name="password" type="password" autoComplete="new-password" minLength={10} required /></label>
          <label className="field">{t('invite.password2')}<input name="password2" type="password" autoComplete="new-password" minLength={10} required /></label>
          <span className="faint" style={{ fontSize: 12 }}>{t('profile.pwHint')}</span>
          <button className="btn" style={{ alignSelf: 'flex-start' }}>{t('profile.pwSubmit')}</button>
        </form>
      )}
    </main>
  );
}
