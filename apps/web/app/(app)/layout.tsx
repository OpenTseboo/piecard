import { asc, eq } from 'drizzle-orm';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { RealtimeConnection } from '@/components/Realtime';
import { IncomingCall } from '@/components/call/IncomingCall';
import { PhoneIncoming } from '@/components/phone/PhoneIncoming';
import { Sidebar } from '@/components/Sidebar';
import { DndMenu, OfflineMenu, SoundsProvider, StatusDot, StatusMenu } from '@/components/Sounds';
import { Avatar, Icon, initials, Logo } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { getMyConversations, listReminders } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { ringtone } from '@/lib/schema';
import { withDefaults } from '@/lib/sounds';
import { liveStatus } from '@/lib/status';
import { logout } from '../auth/actions';
import { missedCount, phoneAvailable } from './phone';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { user: me, workspace: ws } = await requireUser();
  const phone = await phoneAvailable();
  const [items, t] = [await getMyConversations(), await getT()];
  // A call-only guest has no app outside the call; room guests see just their room.
  if (me.role === 'guest' && !items.some((c) => c.myRole === 'guest')) redirect('/j/done');
  const [tones, reminders] = await withTenant(ws.id, async (tx) => [
    await tx.select({ id: ringtone.id, name: ringtone.name }).from(ringtone).where(eq(ringtone.userId, me.id)).orderBy(asc(ringtone.createdAt)),
    await listReminders(tx, me.id),
  ] as const);
  const statusText = liveStatus(me.statusText, me.statusUntil);
  const status = { text: statusText, until: statusText ? me.statusUntil?.toISOString() ?? null : null };
  const convs = Object.fromEntries(items.map((c) => [c.id, { title: c.title, dm: c.kind === 'dm' }]));
  return (
    <SoundsProvider sounds={withDefaults(me.sounds)} tones={tones} status={status} reminders={reminders} me={{ id: me.id, name: me.name }} convs={convs}>
    <div className="app">
      <RealtimeConnection url={process.env.REALTIME_URL ?? '/rt'} />
      {/* ponytail: one workspace per tenant domain in the web app; the multi-tenant rail comes with the desktop app (M5). */}
      <nav className="rail" aria-label={t('rail.workspaces')}>
        <span style={{ display: 'flex', paddingBottom: 6 }}><Logo /></span>
        <Link href="/" className="ws" aria-label={t('rail.workspace', { name: ws.name })} style={{ color: 'var(--text)', textDecoration: 'none' }}>{initials(ws.name)}</Link>
        <div style={{ flex: 1 }} />
        <Link href="/settings/appearance" className="icon-btn" aria-label={t('rail.settings')}><Icon name="settings" size={20} /></Link>
        <details className="menu">
          <summary aria-label={t('rail.account')} style={{ cursor: 'pointer', position: 'relative' }}>
            <Avatar id={me.id} name={me.name} size={36} />
            <StatusDot />
          </summary>
          <div className="menu-list up acct">
            <div className="acct-head"><Avatar id={me.id} name={me.name} size={36} /><div><b>{me.name}</b><div className="faint" style={{ fontSize: 12 }}>{me.email}</div></div></div>
            {me.role !== 'guest' && <><StatusMenu /><hr className="menu-sep" /><DndMenu /><OfflineMenu /></>}
            <hr className="menu-sep" />
            <form action={logout}><button style={{ width: '100%' }}>{t('rail.logout')}</button></form>
          </div>
        </details>
      </nav>
      <IncomingCall />
      {phone && <PhoneIncoming />}
      <Sidebar workspaceName={ws.name} me={me.id} items={items} canCreate={me.role !== 'guest'} phoneMissed={phone ? await missedCount() : undefined} />
      {children}
    </div>
    </SoundsProvider>
  );
}
