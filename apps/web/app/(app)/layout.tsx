import Link from 'next/link';
import { redirect } from 'next/navigation';
import { RealtimeConnection } from '@/components/Realtime';
import { IncomingCall } from '@/components/call/IncomingCall';
import { Sidebar } from '@/components/Sidebar';
import { Avatar, Icon, initials, Logo } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { getMyConversations } from '@/lib/chat';
import { getT } from '@/lib/i18n-server';
import { logout } from '../auth/actions';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { user: me, workspace: ws } = await requireUser();
  const [items, t] = [await getMyConversations(), await getT()];
  // A call-only guest has no app outside the call; room guests see just their room.
  if (me.role === 'guest' && !items.some((c) => c.myRole === 'guest')) redirect('/j/done');
  return (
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
            <span style={{ position: 'absolute', right: -1, bottom: -1, width: 11, height: 11, borderRadius: '50%', background: 'var(--live)', border: '2px solid var(--bg)' }} />
          </summary>
          <div className="menu-list up">
            <div style={{ padding: '6px 10px' }}><b>{me.name}</b><div className="faint" style={{ fontSize: 12 }}>{me.email}</div></div>
            <form action={logout}><button style={{ width: '100%' }}>{t('rail.logout')}</button></form>
          </div>
        </details>
      </nav>
      <IncomingCall />
      <Sidebar workspaceName={ws.name} me={me.id} items={items} canCreate={me.role !== 'guest'} />
      {children}
    </div>
  );
}
