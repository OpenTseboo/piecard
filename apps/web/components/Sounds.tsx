'use client';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { setStatus } from '@/app/(app)/later';
import { setDnd, setOffline } from '@/app/(app)/sounds';
import type { ReminderDto } from '@/lib/chat';
import { STATUS_MAX, statusUntil } from '@/lib/status';
import { appearOffline, inDnd, mentions, messageLevel, type Sounds } from '@/lib/sounds';
import { AFTER_CALL } from '@/lib/phone';
import { plain } from '@/lib/markdown';
import type { Key, T } from '@/lib/i18n';
import { useLocale, useT } from './I18n';
import { toast } from './Toast';
import { Icon } from './ui';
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
    if (m.conversationId === active && document.hasFocus()) return; // already in front of me (a visible but unfocused window still rings)
    playMessageSound(sounds.messageSound);
    if (!document.hasFocus() || !audioReady()) {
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
  const fire = (r: ReminderDto) => {
    setNow(Date.now());
    const title = t(r.phoneCallId ? 'later.notifyCall' : 'later.notify', { name: r.author });
    toast(title);
    if (!inDnd(sounds, new Date())) playMessageSound(sounds.messageSound);
    notify(title, plain(r.text).slice(0, 200), `later-${r.messageId ?? r.phoneCallId}`, () => router.push(r.href));
  };
  useEffect(() => {
    const timers = reminders.filter((r) => Date.parse(r.at) < AFTER_CALL).map((r) => [r, Date.parse(r.at) - Date.now()] as const).filter(([, ms]) => ms > 0 && ms < 2 ** 31 - 1)
      .map(([r, ms]) => setTimeout(() => fire(r), ms));
    return () => timers.forEach(clearTimeout);
  }, [reminders, sounds, t, router]); // eslint-disable-line react-hooks/exhaustive-deps
  // "After the call" reminders were waiting and are due now (my call ended): fire right away, there is no timer for them.
  const waiting = useRef(new Set<string>());
  useEffect(() => {
    const was = waiting.current;
    waiting.current = new Set(reminders.filter((r) => r.phoneCallId && Date.parse(r.at) >= AFTER_CALL).map((r) => r.phoneCallId!));
    reminders.filter((r) => r.phoneCallId && was.has(r.phoneCallId) && Date.parse(r.at) < AFTER_CALL).forEach(fire);
  }, [reminders]); // eslint-disable-line react-hooks/exhaustive-deps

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

// One account-menu row for a timed mode: label + duration pills, or its state + "end".
function TimedRow({ label, state, end, set }: { label: string; state: string | null; end: string; set: (until: string | null) => void }) {
  const t = useT();
  return <div role="group" aria-label={label} className="acct-row">
    <span className="acct-grow">{state ?? label}</span>
    {state
      ? <button type="button" className="acct-pill" aria-label={end} onClick={() => set(null)}>{t('common.end')}</button>
      : <span className="acct-pills">
        <button type="button" className="acct-pill" onClick={() => set(new Date(Date.now() + 3_600_000).toISOString())}>{t('dnd.h1')}</button>
        <button type="button" className="acct-pill" onClick={() => set(tomorrow8())}>{t('dnd.tomorrow')}</button>
        <button type="button" className="acct-pill" onClick={() => set('forever')}>{t('dnd.forever')}</button>
      </span>}
  </div>;
}

// "Appear offline": others see me offline, get no read receipts and no typing.
export function OfflineMenu() {
  const t = useT();
  const { sounds } = useSounds();
  const on = appearOffline(sounds, new Date());
  return <TimedRow label={t('offline.label')} end={t('offline.off')} set={setOffline}
    state={on ? untilLabel(sounds.offlineUntil!, t, 'offline.on', 'offline.until') : null} />;
}

// "Do not disturb"; a schedule only shows as the label, the pills still start a manual one.
export function DndMenu() {
  const t = useT();
  const { sounds } = useSounds();
  const manual = sounds.dndUntil && new Date(sounds.dndUntil) > new Date();
  const label = inDnd(sounds, new Date()) && !manual ? t('dnd.scheduled') : t('dnd.label');
  return <TimedRow label={label} end={t('dnd.off')} set={setDnd}
    state={manual ? untilLabel(sounds.dndUntil!, t, 'dnd.on', 'dnd.until') : null} />;
}

// Status text: one row with the current status; click opens a small editor (presets, when it clears).
export function StatusMenu() {
  const t = useT();
  const locale = useLocale();
  const { status } = useSounds();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(status.text ?? '');
  const [after, setAfter] = useState('never');
  useEffect(() => setText(status.text ?? ''), [status.text]);
  const save = (v: string, until: string | null) =>
    setStatus(v, until).then(() => setEditing(false), () => toast(t('common.saveFailed'), true));
  const until = status.text && status.until
    ? t('status.until', { time: new Date(status.until).toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }) : null;
  return <div role="group" aria-label={t('status.label')}>
    {!editing
      ? <div className="acct-row">
        <button type="button" className="acct-status" onClick={() => setEditing(true)}>
          <Icon name="smilePlus" size={16} />
          {status.text ? <>{status.text}{until && <span className="faint"> · {until}</span>}</> : <span className="faint">{t('status.set')} …</span>}
        </button>
        {status.text && <button type="button" className="acct-x" aria-label={t('status.clear')} onClick={() => save('', null)}><Icon name="x" size={14} /></button>}
      </div>
      : <form className="status-form" onSubmit={(e) => { e.preventDefault(); save(text, statusUntil(after)); }}>
        <input className="field-input" autoFocus aria-label={t('status.set')} placeholder={t('status.placeholder')} value={text} maxLength={STATUS_MAX}
          onChange={(e) => setText(e.target.value)} />
        <div className="acct-pills wrap">{(['p1', 'p2', 'p3', 'p4', 'p5'] as const).map((k) =>
          <button key={k} type="button" className="acct-pill" onClick={() => setText(t(`status.${k}`))}>{t(`status.${k}`)}</button>)}</div>
        <div className="section-label" style={{ padding: '4px 0 0' }}>{t('status.clearAfter')}</div>
        <div className="acct-pills wrap" role="radiogroup" aria-label={t('status.clearAfter')}>
          {(['never', 'h1', 'today', 'week'] as const).map((k) =>
            <button key={k} type="button" role="radio" aria-checked={after === k} className="acct-pill" onClick={() => setAfter(k)}>{t(`status.${k}`)}</button>)}
        </div>
        <div className="acct-actions">
          <button type="button" className="btn small" onClick={() => { setEditing(false); setText(status.text ?? ''); }}>{t('common.cancel')}</button>
          <button type="submit" className="btn small primary">{t('common.save')}</button>
        </div>
      </form>}
  </div>;
}
