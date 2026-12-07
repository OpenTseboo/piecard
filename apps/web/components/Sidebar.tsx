'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Conv } from '@/lib/chat';
import { useT } from './I18n';
import { PresenceDot, useRealtime } from './Realtime';
import { Search } from './Search';
import { Avatar, Icon } from './ui';

export function Sidebar({ workspaceName, me, items: initial, canCreate }: { workspaceName: string; me: string; items: Conv[]; canCreate: boolean }) {
  const t = useT();
  const router = useRouter();
  const path = usePathname();
  const active = path.match(/^\/c\/([^/]+)/)?.[1];
  const [items, setItems] = useState(initial);
  useEffect(() => setItems(initial), [initial]);
  const opened = useRef(false);

  useRealtime((e) => {
    if (e.type === 'conversation') return router.refresh();
    if (e.type === 'call') return setItems((list) => list.map((c) => (c.id === e.conversationId ? { ...c, call: e.call } : c)));
    if (e.type === 'open') { if (opened.current) router.refresh(); opened.current = true; return; }
    if (e.type !== 'message' || !e.new || (e.message.threadRootId && !e.message.alsoInChannel)) return; // edits, reactions, thread-only replies
    const { conversationId, authorId } = e.message;
    if (!items.some((c) => c.id === conversationId)) return router.refresh();
    setItems((list) => {
      const c = list.find((x) => x.id === conversationId)!;
      const bump = conversationId !== active && authorId !== me ? 1 : 0;
      return [{ ...c, unread: c.unread + bump }, ...list.filter((x) => x !== c)];
    });
  });

  const section = (label: string, list: Conv[]) => list.length > 0 && (
    <div>
      <div className="section-label">{label}</div>
      {list.map((c) => {
        const current = c.id === active;
        const unread = current ? 0 : c.unread;
        const other = c.kind === 'dm' ? c.members.find((m) => m.id !== me) : undefined;
        return (
          <Link key={c.id} href={`/c/${c.id}`} className={`nav-item${unread ? ' unread' : ''}`} aria-current={current ? 'page' : undefined}>
            {other ? <Avatar id={other.id} name={other.name}><PresenceDot id={other.id} /></Avatar>
              : c.kind === 'group_dm' ? <span className="avatar" style={{ width: 22, height: 22, background: 'var(--neutral)', color: 'var(--text-2)', fontSize: 10 }}>{c.members.length - 1}</span>
              : <Icon name={c.kind === 'guest_room' ? 'users' : 'lock'} />}
            <span className="grow">{c.title}</span>
            {c.call && <span className="live-badge" aria-label={t('call.liveAria')}><span className="live-dot small" aria-hidden="true" />{t('call.live')}</span>}
            {unread > 0 && <span className="badge" aria-label={t('sidebar.unread', { n: unread })}>{unread}</span>}
          </Link>
        );
      })}
    </div>
  );

  return (
    <aside className="sidebar" aria-label={t('sidebar.label')} data-home={path === '/' || undefined}>
      <div className="sidebar-head">
        <span>{workspaceName}</span>
        {canCreate && <Link href="/new" className="icon-btn raised" aria-label={t('sidebar.new')}><Icon name="edit" /></Link>}
      </div>
      <Search items={items} />
      <nav className="sidebar-list">
        {section(t('sidebar.dms'), items.filter((c) => c.kind === 'dm' || c.kind === 'group_dm'))}
        {section(t('sidebar.groups'), items.filter((c) => c.kind === 'group'))}
        {section(t('sidebar.guests'), items.filter((c) => c.kind === 'guest_room'))}
        {!items.length && <p className="faint" style={{ padding: '0 10px' }}>{t('sidebar.empty')}</p>}
      </nav>
    </aside>
  );
}

// ponytail: client-side, so wide screens see an empty main for a moment; a cookie with the layout could avoid it
export function WideRedirect({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => { if (matchMedia('(min-width: 701px)').matches) router.replace(href); }, [href, router]);
  return null;
}
