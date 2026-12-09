'use client';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { setStatus } from '@/app/(app)/later';
import { setDnd, setOffline } from '@/app/(app)/sounds';
import type { ReminderDto } from '@/lib/chat';
import { STATUS_MAX, statusUntil } from '@/lib/status';
import { appearOffline, inDnd, mentions, messageLevel, type Sounds } from '@/lib/sounds';
import { plain } from '@/lib/markdown';
import type { Key, T } from '@/lib/i18n';
import { useLocale, useT } from './I18n';
import { toast } from './Toast';
import { setMyDnd, setMyOffline, useRealtime } from './Realtime';
import { audioReady, isBuiltin, playMessageSound } from './tones';

type Tone = { id: string; name: string };
type Status = { text: string | null; until: string | null };
// now: changes only when a reminder falls due (not on a clock), so consumers re-render rarely.
type Ctx = { sounds: Sounds; tones: Tone[]; status: Status; reminders: ReminderDto[]; now: number };
const SoundsCtx = createContext<Ctx | null>(null);
export const useSounds = () => useContext(SoundsCtx)!;

export const toneName = (t: T, tones: Tone[], id: string) =>
  isBuiltin(id) ? t(`tone.${id}`) : tones.find((x) => x.id === id)?.name ?? t('tone.nordlicht');

// Desktop notification, if the user allowed them. Returns close().
export function notify(title: string, body: string, tag: string, onClick?: () => void) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return () => {};
  const n = new Notification(title, { body, tag });
  n.onclick = () => { window.focus(); onClick?.(); n.close(); };
  return () => n.close();
}

// Holds my sound settings, status and reminders (synced across devices via the 'sounds' event), plays message sounds /
// notifications and fires reminders while a client is open.
export function SoundsProvider({ sounds, tones, status, reminders, me, convs, children }: {
  sounds: Sounds; tones: Tone[]; status: Status; reminders: ReminderDto[]; me: { id: string; name: string };
  convs: Record<string, { title: string; dm: boolean }>; children: React.ReactNode;
}) {
  const t = useT();
  const router = useRouter();
  const active = usePathname().match(/^\/c\/([^/]+)/)?.[1];
  const open = useRef(new Map<string, () => void>());
  const [now, setNow] = useState(() => Date.now());

  useRealtime((e) => {
    if (e.type === 'sounds') return router.refresh();
    if (e.type === 'read' && e.userId === me.id) { open.current.get(e.conversationId)?.(); open.current.delete(e.conversationId); return; }
    if (e.type !== 'message' || !e.new || e.message.authorId === me.id || e.message.call) return;
    const m = e.message, c = convs[m.conversationId];
    const level = messageLevel(sounds, m.conversationId, m.authorId, c?.dm ?? false);
    if (level === 'off' || (level === 'mentions' && !mentions(m.text, me.name)) || inDnd(sounds, new Date())) return;
    if (m.conversationId === active && !document.hidden) return; // already on screen
    playMessageSound(sounds.messageSound);
    if (document.hidden || !audioReady()) {
      const title = c && !c.dm ? t('notify.message', { name: m.authorName, title: c.title }) : m.authorName;
      open.current.set(m.conversationId, notify(title, plain(m.text).slice(0, 200), `msg-${m.conversationId}`, () => router.push(`/c/${m.conversationId}?m=${m.id}`)));
    }
  });

  // Others see my moon: tell realtime whenever dnd flips (schedule included, checked every 30 s).
  useEffect(() => {
    const tick = () => { const now = new Date(); setMyDnd(inDnd(sounds, now)); setMyOffline(appearOffline(sounds, now)); };
    tick();
    const i = setInterval(tick, 30_000);
    return () => clearInterval(i);
  }, [sounds]);

  // ponytail: a timer per reminder in every open client (several tabs: one notification thanks to the tag, a sound each).
  // Beyond ~24 days setTimeout overflows: those wait for a later page load.
  useEffect(() => {
    const timers = reminders.map((r) => [r, Date.parse(r.at) - Date.now()] as const).filter(([, ms]) => ms > 0 && ms < 2 ** 31 - 1)
      .map(([r, ms]) => setTimeout(() => {
        setNow(Date.now());
        const title = t('later.notify', { name: r.author });
        toast(title);
        if (!inDnd(sounds, new Date())) playMessageSound(sounds.messageSound);
        notify(title, plain(r.text).slice(0, 200), `later-${r.messageId}`, () => router.push(r.href));
      }, ms));
    return () => timers.forEach(clearTimeout);
  }, [reminders, sounds, t, router]);

  const value = useMemo(() => ({ sounds, tones, status, reminders, now }), [sounds, tones, status, reminders, now]);
  return <SoundsCtx.Provider value={value}>{children}</SoundsCtx.Provider>;
}

const tomorrow8 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.toISOString(); };

// Status dot on my avatar (moon during "do not disturb", hollow while appearing offline).
export function StatusDot() {
  const { sounds } = useSounds();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const i = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(i); }, []);
  if (appearOffline(sounds, now)) return <span className="status-dot off" aria-hidden />;
  return inDnd(sounds, now)
    ? <span className="status-dot moon" aria-hidden>☾</span>
    : <span className="status-dot" aria-hidden />;
}

const untilLabel = (iso: string, t: T, on: Key, until: Key) =>
  iso.startsWith('9999') ? t(on) : t(until, { time: new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) });

// "Appear offline" entries of the account menu: others see me offline, get no read receipts and no typing.
export function OfflineMenu() {
  const t = useT();
  const { sounds } = useSounds();
  const on = appearOffline(sounds, new Date());
  return <div role="group" aria-label={t('offline.label')}>
    <div className="section-label" style={{ padding: '6px 10px 2px' }}>{on ? untilLabel(sounds.offlineUntil!, t, 'offline.on', 'offline.until') : t('offline.label')}</div>
    {on
      ? <button type="button" onClick={() => setOffline(null)}>{t('offline.off')}</button>
      : <>
        <button type="button" onClick={() => setOffline(new Date(Date.now() + 3_600_000).toISOString())}>{t('dnd.h1')}</button>
        <button type="button" onClick={() => setOffline(tomorrow8())}>{t('dnd.tomorrow')}</button>
        <button type="button" onClick={() => setOffline('forever')}>{t('dnd.forever')}</button>
      </>}
  </div>;
}

// "Do not disturb" entries of the account menu.
export function DndMenu() {
  const t = useT();
  const { sounds } = useSounds();
  const manual = sounds.dndUntil && new Date(sounds.dndUntil) > new Date();
  const label = !manual ? (inDnd(sounds, new Date()) ? t('dnd.scheduled') : null)
    : untilLabel(sounds.dndUntil!, t, 'dnd.on', 'dnd.until');
  return <div role="group" aria-label={t('dnd.label')}>
    <div className="section-label" style={{ padding: '6px 10px 2px' }}>{label ?? t('dnd.label')}</div>
    {manual
      ? <button type="button" onClick={() => setDnd(null)}>{t('dnd.off')}</button>
      : <>
        <button type="button" onClick={() => setDnd(new Date(Date.now() + 3_600_000).toISOString())}>{t('dnd.h1')}</button>
        <button type="button" onClick={() => setDnd(tomorrow8())}>{t('dnd.tomorrow')}</button>
        <button type="button" onClick={() => setDnd('forever')}>{t('dnd.forever')}</button>
      </>}
  </div>;
}

// Status text entry of the account menu: free text (with suggestions) and when it clears itself.
export function StatusMenu() {
  const t = useT();
  const locale = useLocale();
  const { status } = useSounds();
  const [text, setText] = useState(status.text ?? '');
  const [after, setAfter] = useState('never');
  useEffect(() => setText(status.text ?? ''), [status.text]);
  const save = (v: string, until: string | null) => setStatus(v, until).catch(() => toast(t('common.saveFailed'), true));
  return <div role="group" aria-label={t('status.label')}>
    <div className="section-label" style={{ padding: '6px 10px 2px' }}>{t('status.label')}
      {status.text && status.until && <span className="faint"> · {t('status.until', { time: new Date(status.until).toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })}</span>}</div>
    <form className="status-form" onSubmit={(e) => { e.preventDefault(); save(text, statusUntil(after)); }}>
      <input aria-label={t('status.set')} placeholder={t('status.placeholder')} value={text} maxLength={STATUS_MAX} list="status-presets"
        onChange={(e) => setText(e.target.value)} />
      <datalist id="status-presets">{(['p1', 'p2', 'p3', 'p4', 'p5'] as const).map((k) => <option key={k} value={t(`status.${k}`)} />)}</datalist>
      <select aria-label={t('status.clearAfter')} value={after} onChange={(e) => setAfter(e.target.value)}>
        {(['never', 'h1', 'today', 'week'] as const).map((k) => <option key={k} value={k}>{t(`status.${k}`)}</option>)}
      </select>
      <button type="submit" className="btn small primary">{t('common.save')}</button>
    </form>
    {status.text && <button type="button" onClick={() => save('', null)}>{t('status.clear')}</button>}
  </div>;
}
