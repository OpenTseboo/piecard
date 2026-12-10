'use client';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { remindCallback } from '@/app/(app)/later';
import { answerPhone, declinePhone } from '@/app/(app)/phone';
import type { RtEvent } from '@/lib/redis';
import { desktop, inDesktop, openCall } from '@/lib/desktop';
import { phoneRing } from '@/lib/sounds';
import { useT } from '../I18n';
import { useRealtime } from '../Realtime';
import { notify, toneName, useSounds } from '../Sounds';
import { toast } from '../Toast';
import { audioReady, playTone } from '../tones';
import { Avatar, Icon } from '../ui';

type Ring = Extract<RtEvent, { type: 'phoneRing' }> & { ring: boolean; tone: string; inCall: boolean };
declare global { interface Window { __ring?: (a: 'video' | 'audio' | 'decline') => void } }

const RING_MS = 45_000; // same as lib/phone-calls.ts (server-only module)

// When each number last rang this device ("twice within 3 min rings through" during do not disturb).
function lastRing(from: string): number | undefined {
  let m: Record<string, number> = {};
  try { m = JSON.parse(localStorage.getItem('pc.phoneRings') ?? '{}'); } catch {}
  const prev = m[from];
  m[from] = Date.now();
  localStorage.setItem('pc.phoneRings', JSON.stringify(m));
  return prev;
}

// Incoming phone call on every device of the callee until someone answers, declines or 45 s pass. The decision whether it
// rings is made here (phoneRing); a silent call only shows the popup, without tone, notification or desktop corner window.
// own: sounds and tones on /call/<id>, which renders outside the app shell and its SoundsProvider.
export function PhoneIncoming({ own }: { own?: Pick<ReturnType<typeof useSounds>, 'sounds' | 'tones'> } = {}) {
  const t = useT();
  const router = useRouter();
  const path = usePathname();
  const [ring, setRing] = useState<Ring | null>(null);
  const [muted, setMuted] = useState(false);
  const [remind, setRemind] = useState(false);
  const accept = useRef<HTMLButtonElement>(null);
  const { sounds, tones } = useSounds() ?? own!;

  useRealtime((e) => {
    if (e.type === 'phoneRing') {
      const inCall = /^\/(phone\/)?call\//.test(path) || Date.now() - Number(localStorage.getItem('pc.inCall')) < 15_000; // my PieCard or phone call runs
      const r = phoneRing(sounds, e.contact, new Date(), { lastRing: lastRing(e.call.remote), inCall });
      setRing({ ...e, ...r, inCall }); setMuted(false); setRemind(false);
    }
    if (e.type === 'phoneRingStop' && ring?.call.id === e.id) setRing(null);
  });
  useEffect(() => {
    if (!ring) return;
    accept.current?.focus();
    const left = new Date(ring.call.startedAt).getTime() + RING_MS - Date.now();
    const timer = setTimeout(() => setRing(null), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [ring]);

  const name = ring && (ring.contact?.name ?? (/^\+?\d/.test(ring.call.remote) ? ring.call.remote : t('phone.unknownCaller')));
  const answer = async () => {
    const id = ring!.call.id;
    setRing(null);
    const r = await answerPhone(id).catch(() => null); // the server marked the call failed
    if (!r) return toast(t('phone.answerFailed'), true);
    if (r === 'taken') return toast(t('phone.taken'));
    if (r === 'gone') return;
    localStorage.setItem('pc.phone.' + id, JSON.stringify(r)); // the call page needs the room token; it cannot be fetched twice
    openCall(`/phone/call/${id}`, (p) => router.push(p));
  };
  const decline = () => { setRing(null); declinePhone(ring!.call.id).catch(() => {}); };
  // Declines (remindCallback does it on the server, so the ringing stops everywhere) and creates the callback reminder.
  const later = (when: 'in15' | 'afterCall' | 'evening') => {
    const id = ring!.call.id;
    setRing(null);
    const d = new Date(); d.setHours(18, 0, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); // 18:00 device time
    remindCallback(id, when, d.toISOString()).catch(() => toast(t('common.saveFailed'), true));
  };
  // Desktop app: while it is in the background, a small popup on top in the screen corner (apps/desktop, /ring).
  const act = useRef({ answer, decline }); act.current = { answer, decline };
  useEffect(() => {
    if (!ring?.ring || !inDesktop()) return;
    const q = new URLSearchParams({ phone: '1', id: ring.call.id, name: name!, company: ring.contact?.company ?? '', number: ring.call.remote }).toString();
    let shown = false;
    const sync = () => { if (shown !== !document.hasFocus()) { shown = !shown; desktop('ring', { query: shown ? q : null }); } };
    const prev = window.__ring; // ponytail: replaces the PieCard-call handler while a phone call rings (rare overlap)
    window.__ring = (a) => (a === 'decline' ? act.current.decline() : act.current.answer());
    sync();
    addEventListener('focus', sync); addEventListener('blur', sync);
    return () => { removeEventListener('focus', sync); removeEventListener('blur', sync); window.__ring = prev; if (shown) desktop('ring', { query: null }); };
  }, [ring]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ring?.ring || muted) return;
    const stop = audioReady() ? playTone(ring.tone, sounds.volume) : () => {};
    const close = document.hidden || !audioReady() ? notify(t('phone.notify', { name: name! }), ring.call.remote, `phone-${ring.call.id}`) : () => {};
    return () => { stop(); close(); };
  }, [ring, muted]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ring) return null;
  const loud = ring.ring;
  const sub = [ring.contact?.company, name !== ring.call.remote ? ring.call.remote : null].filter(Boolean).join(' · ');

  return (
    <div className="incoming phone" role="alertdialog" aria-label={t('incoming.label')} aria-describedby="incoming-desc" data-silent={loud ? undefined : 'true'}
      onKeyDown={(e) => { if (e.key === 'Escape') decline(); }}>
      <div className="incoming-ring"><Avatar id={ring.contact?.id ?? ring.call.remote} name={name!} size={96} /></div>
      <div id="incoming-desc" style={{ textAlign: 'center' }}>
        <span className="phone-badge"><Icon name="phone" size={13} />{t('phone.badge')}</span>
        <h2 style={{ margin: '6px 0 0', fontSize: 22 }}>{name}</h2>
        {sub && <div style={{ color: 'var(--text-2)' }}>{sub}</div>}
      </div>
      <div className="ringtone-pill">
        <Icon name={loud ? 'bell' : 'bellOff'} size={14} />
        <span>{loud ? t('phone.ringtone', { name: toneName(t, tones, ring.tone) }) : t('phone.silent')}</span>
        {loud && <button type="button" className="icon-btn" aria-label={t(muted ? 'incoming.unmute' : 'incoming.mute')} aria-pressed={muted} onClick={() => setMuted(!muted)}>
          <Icon name={muted ? 'bellOff' : 'bell'} size={14} />
        </button>}
      </div>
      <div className="row" style={{ alignSelf: 'stretch', gap: 10 }}>
        <button type="button" className="btn-call danger" onClick={decline}><Icon name="phoneOff" />{t('incoming.decline')}</button>
        <button type="button" className="btn-call live" ref={accept} onClick={answer}><Icon name="phone" />{t('incoming.accept')}</button>
      </div>
      {remind ? (
        <div className="row" style={{ alignSelf: 'stretch', gap: 8 }}>
          {(ring.inCall ? ['in15', 'afterCall', 'evening'] as const : ['in15', 'evening'] as const).map((w) => <button key={w} type="button" className="btn small grow" onClick={() => later(w)}>{t(`incoming.${w}`)}</button>)}
        </div>
      ) : <button type="button" className="btn small" style={{ alignSelf: 'center' }} onClick={() => setRemind(true)}>{t('incoming.remind')}</button>}
    </div>
  );
}
