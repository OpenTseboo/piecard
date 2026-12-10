'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Conv, Preview } from '@/lib/chat';
import { useLocale, useT } from './I18n';
import { PresenceDot, useRealtime } from './Realtime';
import { plain } from '@/lib/markdown';
import { Search } from './Search';
import { useSounds } from './Sounds';
import { Avatar, Icon } from './ui';

export function Sidebar({ workspaceName, me, items: initial, canCreate, phoneMissed }: { workspaceName: string; me: string; items: Conv[]; canCreate: boolean; phoneMissed?: number }) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const path = usePathname();
  const active = path.match(/^\/c\/([^/]+)/)?.[1];
  const [items, setItems] = useState(initial);
  useEffect(() => setItems(initial), [initial]);
  const [missed, setMissed] = useState(phoneMissed ?? 0);
  const onPhone = path === '/phone';
  useEffect(() => setMissed(onPhone ? 0 : phoneMissed ?? 0), [phoneMissed, onPhone]); // fresh server count after a reconnect refresh; on the page they are seen
  const opened = useRef(false);
  const { reminders, now } = useSounds();
  const due = reminders.filter((r) => Date.parse(r.at) <= Math.max(now, Date.now())).length;

  useRealtime((e) => {
    if (e.type === 'conversation') return router.refresh();
    if (e.type === 'call') return setItems((list) => list.map((c) => (c.id === e.conversationId ? { ...c, call: e.call } : c)));
    if (e.type === 'phoneCall') return setMissed((n) => (e.call.direction === 'in' && e.call.status === 'missed' && !onPhone ? n + 1 : n));
    if (e.type === 'open') { if (opened.current) router.refresh(); opened.current = true; return; }
    if (e.type !== 'message' || !e.new || (e.message.threadRootId && !e.message.alsoInChannel)) return; // edits, reactions, thread-only replies
    const { conversationId, authorId } = e.message;
    const m = e.message;
    // ponytail: edits and deletes of the newest message show after the next refresh
    const last: Preview = { text: m.text.slice(0, 200), authorId, author: m.authorName, at: m.createdAt, files: m.attachments.length > 0, call: !!m.call, deleted: false };
    if (!items.some((c) => c.id === conversationId)) return router.refresh();
    setItems((list) => {
      const c = list.find((x) => x.id === conversationId)!;
      const bump = conversationId !== active && authorId !== me ? 1 : 0;
      return [{ ...c, unread: c.unread + bump, last }, ...list.filter((x) => x !== c)];
    });
  });

  const section = (label: string, list: Conv[], extra?: React.ReactNode) => (list.length > 0 || !!extra) && (
    <div>
      <div className="section-label">{label}</div>
      {list.map((c) => {
        const current = c.id === active;
        const unread = current ? 0 : c.unread;
        const other = c.kind === 'dm' ? c.members.find((m) => m.id !== me) : undefined;
        return (
          <Link key={c.id} href={`/c/${c.id}`} className={`nav-item${unread ? ' unread' : ''}`} aria-current={current ? 'page' : undefined}>
            {other ? <Avatar id={other.id} name={other.name} size={32}><PresenceDot id={other.id} /></Avatar>
              : c.kind === 'group_dm' ? <span className="avatar" style={{ width: 32, height: 32, background: 'var(--neutral)', color: 'var(--text-2)', fontSize: 12 }}>{c.members.length - 1}</span>
              : <span className="nav-icon"><Icon name={c.kind === 'guest_room' ? 'users' : 'lock'} /></span>}
            <span className="grow nav-text">
              <span className="nav-line">
                <span className="grow nav-title">{c.title}</span>
                {c.call ? <span className="live-badge" aria-label={t('call.liveAria')}><span className="live-dot small" aria-hidden="true" />{t('call.live')}</span>
                  : c.last && <time className="nav-time" dateTime={c.last.at}>{when(c.last.at, locale, t)}</time>}
              </span>
              {c.last && <span className="nav-line">
                <span className="grow nav-preview">{preview(c.last, c.kind === 'dm', me, t)}</span>
                {unread > 0 && <span className="badge" aria-label={t('sidebar.unread', { n: unread })}>{unread}</span>}
              </span>}
            </span>
            {!c.last && unread > 0 && <span className="badge" aria-label={t('sidebar.unread', { n: unread })}>{unread}</span>}
          </Link>
        );
      })}
      {extra}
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
        {reminders.length > 0 && (
          <Link href="/later" className={`nav-item${due ? ' unread' : ''}`} aria-current={path === '/later' ? 'page' : undefined}>
            <span className="nav-icon"><Icon name="bell" /></span>
            <span className="grow nav-title">{t('later.title')}</span>
            {due > 0 && <span className="badge" aria-label={t('later.dueCount', { n: due })}>{due}</span>}
          </Link>
        )}
        {phoneMissed !== undefined && (
          <Link href="/phone" className={`nav-item${missed ? ' unread' : ''}`} aria-current={onPhone ? 'page' : undefined}>
            <span className="nav-icon"><Icon name="phone" /></span>
            <span className="grow nav-title">{t('phone.title')}</span>
            {missed > 0 && <span className="badge" aria-label={t('phone.missedCount', { n: missed })}>{missed}</span>}
          </Link>
        )}
        {section(t('sidebar.dms'), items.filter((c) => c.kind === 'dm' || c.kind === 'group_dm'), canCreate && (
          <Link href="/new" className="nav-item faint" aria-current={path === '/new' ? 'page' : undefined}>
            <span className="nav-icon"><Icon name="plus" /></span><span className="grow nav-title">{t('sidebar.newDm')}</span>
          </Link>
        ))}
        {section(t('sidebar.groups'), items.filter((c) => c.kind === 'group'))}
        {section(t('sidebar.guests'), items.filter((c) => c.kind === 'guest_room'))}
        {!items.length && !canCreate && <p className="faint" style={{ padding: '0 10px' }}>{t('sidebar.empty')}</p>}
      </nav>
    </aside>
  );
}

type T = ReturnType<typeof useT>;
// Time of the newest message: 14:05 today, "Gestern", weekday within a week, else the date.
function when(iso: string, locale: string, t: T) {
  const d = new Date(iso), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return t('conv.yesterday');
  return d.toLocaleDateString(locale, days < 7 ? { weekday: 'short' } : { day: 'numeric', month: 'numeric' });
}

// "Du: …" for my messages, "Lena: …" in groups, plain text in DMs. Markdown marks are dropped.
function preview(p: Preview, dm: boolean, me: string, t: T) {
  const body = p.deleted ? t('msg.deleted') : p.call ? t('call.missed')
    : plain(p.text) || (p.files ? t('sidebar.file') : '');
  const who = p.authorId === me ? t('common.youCap') : dm ? '' : p.author.split(' ')[0];
  return who ? `${who}: ${body}` : body;
}

// ponytail: client-side, so wide screens see an empty main for a moment; a cookie with the layout could avoid it
export function WideRedirect({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => { if (matchMedia('(min-width: 701px)').matches) router.replace(href); }, [href, router]);
  return null;
}
