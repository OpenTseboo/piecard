'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { openCall } from '@/lib/desktop';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { openDm, personCard, type PersonCardDto } from '@/app/(app)/actions';
import { startCall } from '@/app/(app)/calls';
import { ago } from '@/lib/ago';
import { useLocale, useT } from './I18n';
import { PresenceDot, usePresence } from './Realtime';
import { toast } from './Toast';
import { Avatar, Icon } from './ui';

// One profile card for the whole app: any PersonButton opens it next to itself.
type Open = { id: string; name: string; anchor: HTMLElement } | null;
let open: Open = null;
const subs = new Set<() => void>();
const set = (v: Open) => { open = v; subs.forEach((f) => f()); };

export function PersonButton({ id, name, className = '', children, decorative }: {
  id: string; name: string; className?: string; children: React.ReactNode;
  decorative?: boolean; // the avatar next to a name button: mouse only, the name carries the label
}) {
  return (
    <button type="button" className={`person-btn ${className}`} aria-haspopup="dialog"
      {...(decorative ? { tabIndex: -1, 'aria-hidden': true } : {})}
      onClick={(e) => { e.stopPropagation(); set(open?.id === id ? null : { id, name, anchor: e.currentTarget }); }}>
      {children}
    </button>
  );
}

// "Online", "Nicht stören" or "Zuletzt aktiv vor 5 Minuten".
export function usePersonStatus(id: string, lastActiveAt: string | null) {
  const t = useT();
  const locale = useLocale();
  const p = usePresence(id);
  if (p !== 'offline') return t(p === 'online' ? 'person.online' : 'person.dnd');
  if (!lastActiveAt) return t('person.never');
  return Date.now() - new Date(lastActiveAt).getTime() < 60_000 ? t('person.justNow') : t('person.lastActive', { ago: ago(lastActiveAt, locale) });
}

export function PersonStatus({ id, lastActiveAt }: { id: string; lastActiveAt: string | null }) {
  const p = usePresence(id);
  return <span className={`person-status ${p}`}>{usePersonStatus(id, lastActiveAt)}</span>;
}

export function PersonPopover() {
  const t = useT();
  const router = useRouter();
  const path = usePathname();
  const cur = useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => open, () => null);
  const [card, setCard] = useState<PersonCardDto | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    setCard(null);
    if (!cur) return;
    let live = true;
    personCard(cur.id).then((c) => live && setCard(c)).catch(() => live && set(null));
    return () => { live = false; };
  }, [cur]);

  useEffect(() => { set(null); }, [path]);

  // Right of the anchor when there is room, else below; always inside the window.
  useLayoutEffect(() => {
    if (!cur || !box.current) return;
    const a = cur.anchor.getBoundingClientRect(), w = box.current.offsetWidth, h = box.current.offsetHeight;
    const right = a.right + 8 + w < innerWidth;
    const x = right ? a.right + 8 : a.left;
    const y = right ? a.top : a.bottom + 6;
    setPos({ x: Math.max(8, Math.min(x, innerWidth - w - 8)), y: Math.max(8, Math.min(y, innerHeight - h - 8)) });
  }, [cur, card]);

  useEffect(() => {
    if (!cur) return;
    const anchor = cur.anchor;
    box.current?.focus();
    const down = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) set(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { set(null); anchor.focus(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [cur]);

  if (!cur) return null;

  async function call() {
    setBusy(true);
    try {
      const dm = card!.dm ?? await openDm(card!.id);
      openCall(`/call/${await startCall(dm, { video: false })}?video=0`, (p) => router.push(p));
      setBusy(false);
    } catch { toast(t('person.callFailed'), true); setBusy(false); }
  }
  async function write() {
    setBusy(true);
    try { router.push(`/c/${card!.dm ?? await openDm(card!.id)}`); }
    catch { toast(t('common.saveFailed'), true); setBusy(false); }
  }

  const canTalk = card && !card.disabled && (card.canMessage || !!card.dm);
  const role = card && (card.role === 'guest' ? (card.company ? t('guest.badge', { company: card.company }) : t('draw.guest'))
    : card.role === 'admin' ? t('common.admin') : t('common.member'));

  return (
    <div ref={box} className="person-card" role="dialog" aria-label={cur.name} tabIndex={-1}
      style={{ '--x': `${pos.x}px`, '--y': `${pos.y}px` } as React.CSSProperties}>
      <div className="person-top">
        <Avatar id={cur.id} name={cur.name} size={56}><PresenceDot id={cur.id} /></Avatar>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="person-name ellipsis">{cur.name}</div>
          {card && <div className="muted" style={{ fontSize: 13 }}>{role}{card.disabled && ` · ${t('person.disabled')}`}</div>}
          {card && <PersonStatus id={cur.id} lastActiveAt={card.lastActiveAt} />}
        </div>
      </div>
      {card?.statusText && <div className="status-text person-status-text">{card.statusText}</div>}
      {!card ? <div className="person-loading" aria-busy="true" /> : <>
        {card.shared.length > 0 && (
          <div className="person-shared">
            <div className="faint" style={{ fontSize: 12 }}>{t('person.shared', { n: card.shared.length })}</div>
            {card.shared.slice(0, 4).map((c) => (
              <Link key={c.id} href={`/c/${c.id}`} className="person-room"><Icon name={c.kind === 'group' ? 'lock' : 'users'} size={14} /><span className="ellipsis">{c.title}</span></Link>
            ))}
            {card.shared.length > 4 && <span className="faint" style={{ fontSize: 12, paddingLeft: 22 }}>{t('person.more', { n: card.shared.length - 4 })}</span>}
          </div>
        )}
        <div className="person-actions">
          {card.self ? <Link href="/settings/profile" className="btn small">{t('person.editProfile')}</Link>
            : canTalk && <>
              <button type="button" className="btn primary small" disabled={busy} onClick={write}><Icon name="send" size={15} />{t('person.message')}</button>
              <button type="button" className="btn small" disabled={busy} onClick={call}><Icon name="phone" size={15} />{t('person.call')}</button>
            </>}
        </div>
      </>}
    </div>
  );
}
