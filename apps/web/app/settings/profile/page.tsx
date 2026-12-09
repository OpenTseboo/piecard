import { and, eq, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { logout } from '@/app/auth/actions';
import { AutoForm } from '@/components/AutoForm';
import { Group, Row, SetPage } from '@/components/SettingsUi';
import { AvatarEdit } from '@/components/AvatarEdit';
import { hashPassword, requireUser, verifyPassword } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { rateLimited } from '@/lib/redis';
import { authToken, user } from '@/lib/schema';

async function saveName(form: FormData) {
  'use server';
  const { user: me, workspace: ws } = await requireUser();
  const name = String(form.get('name') ?? '').trim().slice(0, 80);
  if (!name) return 'profile.nameEmpty';
  await withTenant(ws.id, (tx) => tx.update(user).set({ name }).where(eq(user.id, me.id)));
  revalidatePath('/', 'layout');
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
  const { user: me, workspace: ws } = await requireUser();
  const [t, { saved, err }] = [await getT(), await searchParams];
  const role = me.role === 'guest' ? t('draw.guest') : me.role === 'admin' ? t('common.admin') : t('common.member');
  return (
    <SetPage title={t('settings.profile')} intro={t('profile.intro')}>
      {saved && <div className="notice" role="status">{t('profile.pwSaved')}</div>}
      {err && <div className="notice error" role="alert">{t(err === 'current' ? 'profile.wrongCurrent' : 'invite.mismatch')}</div>}
      <Group>
        <div className="profile-hero">
          <AvatarEdit id={me.id} name={me.name} has={!!me.avatarKey} />
          <div className="grow stack" style={{ gap: 2 }}>
            <h2>{me.name}</h2>
            <span className="muted">{[role, ws.name].join(' · ')}</span>
          </div>
        </div>
        <AutoForm action={saveName}>
          <Row label={t('profile.name')} hint={t('profile.nameHint')} htmlFor="name">
            <input id="name" name="name" defaultValue={me.name} maxLength={80} required autoComplete="name" />
          </Row>
        </AutoForm>
        <Row label={t('profile.email')} hint={t('profile.emailHint')}><span className="muted">{me.email}</span></Row>
      </Group>
      {me.role !== 'guest' && (
        <Group title={t('profile.password')} hint={t('profile.pwHint')}>
          <form action={savePassword}>
            <Row label={t('profile.current')} htmlFor="pw-current"><input id="pw-current" name="current" type="password" autoComplete="current-password" required /></Row>
            <Row label={t('invite.password')} htmlFor="pw-new"><input id="pw-new" name="password" type="password" autoComplete="new-password" minLength={10} required /></Row>
            <Row label={t('invite.password2')} htmlFor="pw-new2"><input id="pw-new2" name="password2" type="password" autoComplete="new-password" minLength={10} required /></Row>
            <div className="set-group-foot"><button className="btn">{t('profile.pwSubmit')}</button></div>
          </form>
        </Group>
      )}
      <Group danger>
        <Row label={t('profile.logout')} hint={t('profile.logoutHint')}>
          <form action={logout}><button className="btn" style={{ color: 'var(--danger)' }}>{t('profile.logout')}</button></form>
        </Row>
      </Group>
    </SetPage>
  );
}
