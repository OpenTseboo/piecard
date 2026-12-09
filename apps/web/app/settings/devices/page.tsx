import { and, desc, eq, gt, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { Group, SetPage } from '@/components/SettingsUi';
import { Icon } from '@/components/ui';
import { DAY, issueToken, requireUser } from '@/lib/auth';
import { origin } from '@/lib/tenant';
import { McpForm } from './McpForm';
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

// MCP access for AI clients: a Bearer token with my rights (lib/auth.ts getSession), label in userAgent.
async function createMcp(_: { token?: string }, form: FormData) {
  'use server';
  const { user: me, workspace: ws } = await requireUser();
  if (me.role === 'guest') throw new Error('forbidden');
  const label = String(form.get('label') ?? '').trim().slice(0, 60) || 'MCP';
  const token = await withTenant(ws.id, (tx) => issueToken(tx, ws.id, me.id, 'mcp', 365 * DAY, { mfaPassed: true, userAgent: label }));
  revalidatePath('/settings/devices');
  return { token };
}

async function revokeMcp(id: string) {
  'use server';
  const { user: me, workspace: ws } = await requireUser();
  await withTenant(ws.id, (tx) => tx.delete(authToken).where(and(eq(authToken.userId, me.id), eq(authToken.kind, 'mcp'), eq(authToken.id, id))));
  revalidatePath('/settings/devices');
}

export default async function Devices() {
  const { user: me, session, workspace: ws } = await requireUser();
  const [t, locale] = [await getT(), await getLocale()];
  const rows = await withTenant(ws.id, (tx) => tx.select().from(authToken)
    .where(and(eq(authToken.userId, me.id), eq(authToken.kind, 'session'), gt(authToken.expiresAt, new Date()))).orderBy(desc(authToken.createdAt)));
  const mcp = await withTenant(ws.id, (tx) => tx.select().from(authToken)
    .where(and(eq(authToken.userId, me.id), eq(authToken.kind, 'mcp'), gt(authToken.expiresAt, new Date()))).orderBy(desc(authToken.createdAt)));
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
      {me.role !== 'guest' && <Group title={t('mcp.title')} hint={t('mcp.hint')}>
        {mcp.map((r) => (
          <div key={r.id} className="set-row">
            <div className="set-label">
              <span>{r.userAgent}</span>
              <span className="faint">{t('mcp.until', { date: fmt.format(r.expiresAt) })}</span>
            </div>
            <form action={revokeMcp.bind(null, r.id)}><button className="btn small">{t('mcp.revoke')}</button></form>
          </div>
        ))}
        <McpForm create={createMcp} url={`${await origin()}/api/mcp`} />
      </Group>}
    </SetPage>
  );
}
