import { and, desc, eq, gt, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getLocale, getT } from '@/lib/i18n-server';
import { device } from '@/lib/device';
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
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <main className="page" style={{ maxWidth: 560 }}>
      <h1>{t('settings.devices')}</h1>
      <div className="muted">{t('devices.intro')}</div>
      <div className="stack" style={{ gap: 8 }}>
        {rows.map((r) => (
          <div key={r.id} className="card" style={{ flexDirection: 'row', alignItems: 'center' }}>
            <div className="grow stack" style={{ gap: 2 }}>
              <b>{device(r.userAgent)}</b>
              <span className="faint" style={{ fontSize: 12 }}>{t('devices.since', { date: fmt.format(r.createdAt) })}</span>
            </div>
            {r.id === session.id
              ? <span className="faint" style={{ fontSize: 12 }}>{t('devices.this')}</span>
              : <form action={signOut.bind(null, r.id)}><button className="btn small">{t('devices.signOut')}</button></form>}
          </div>
        ))}
      </div>
      {rows.length > 1 && <form action={signOut.bind(null, null)}><button className="btn" style={{ color: 'var(--danger)' }}>{t('devices.signOutAll')}</button></form>}
    </main>
  );
}
