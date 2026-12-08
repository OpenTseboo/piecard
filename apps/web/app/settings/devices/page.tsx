import { and, desc, eq, gt, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { Group, SetPage } from '@/components/SettingsUi';
import { Icon } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { device } from '@/lib/device';
import { getLocale, getT } from '@/lib/i18n-server';
import { authToken } from '@/lib/schema';

async function signOut(id: string | null) {
  'use server';
  const { user: me, session, workspace: ws } = await requireUser();
  await withTenant(ws.id, (tx) => tx.delete(authToken).where(and(eq(authToken.userId, me.id), eq(authToken.kind, 'session'), ne(authToken.id, session.id),
    ...(id ? [eq(authToken.id, id)] : []))));
  revalidatePath('/settings/devices');
}

export default async function Devices() {
  const { user: me, session, workspace: ws } = await requireUser();
  const [t, locale] = [await getT(), await getLocale()];
  const rows = await withTenant(ws.id, (tx) => tx.select().from(authToken)
    .where(and(eq(authToken.userId, me.id), eq(authToken.kind, 'session'), gt(authToken.expiresAt, new Date()))).orderBy(desc(authToken.createdAt)));
  rows.sort((a, b) => Number(b.id === session.id) - Number(a.id === session.id)); // this device first
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const others = rows.length - 1;
  return (
    <SetPage title={t('settings.devices')} intro={t('devices.intro')}>
      <Group title={t('devices.sessions', { n: rows.length })}
        footer={others > 0 && <form action={signOut.bind(null, null)}><button className="btn" style={{ color: 'var(--danger)' }}>{t('devices.signOutAll')}</button></form>}>
        {rows.map((r) => {
          const mobile = /iOS|Android/.test(device(r.userAgent));
          return (
            <div key={r.id} className="set-row device-row">
              <span className="device-ic" aria-hidden><Icon name={mobile ? 'phone' : 'screen'} size={20} /></span>
              <div className="set-label">
                <span>{device(r.userAgent)}</span>
                <span className="faint">{t('devices.since', { date: fmt.format(r.createdAt) })}</span>
              </div>
              {r.id === session.id
                ? <span className="guest-badge" style={{ background: 'var(--selection)', color: 'var(--on-selection)' }}>{t('devices.this')}</span>
                : <form action={signOut.bind(null, r.id)}><button className="btn small">{t('devices.signOut')}</button></form>}
            </div>
          );
        })}
      </Group>
    </SetPage>
  );
}
