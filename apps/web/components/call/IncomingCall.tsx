'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { pickTone, shouldRing } from '@/lib/sounds';
import { declineCall } from '@/app/(app)/calls';
import type { RtEvent } from '@/lib/redis';
import { desktop, inDesktop, openCall } from '@/lib/desktop';
import { useT } from '../I18n';
import { useRealtime } from '../Realtime';
import { notify, toneName, useSounds } from '../Sounds';
import { audioReady, playTone } from '../tones';
import { Avatar, Icon } from '../ui';

type Ring = Extract<RtEvent, { type: 'ring' }>;
declare global { interface Window { __ring?: (a: 'video' | 'audio' | 'decline') => void } }

const RING_MS = 45_000; // same as lib/calls.ts (server-only module)

// When each person last rang this device (for "twice within 3 min rings through" during do not disturb).
function lastRing(from: string): number | undefined {
  let m: Record<string, number> = {};
  try { m = JSON.parse(localStorage.getItem('pc.rings') ?? '{}'); } catch {}
  const prev = m[from];
  m[from] = Date.now();
  localStorage.setItem('pc.rings', JSON.stringify(m));
  return prev;
}

// Shown on every device of a ringed member until someone answers, declines or 45 s pass. Silent and hidden during
// "do not disturb" unless a rule rings through. Tone: person rule, then room rule, then my default.
export function IncomingCall() {
  const t = useT();
  const router = useRouter();
  const [ring, setRing] = useState<Ring | null>(null);
  const [muted, setMuted] = useState(false);
  const [own, setOwn] = useState<string | null>(null);
  const accept = useRef<HTMLButtonElement>(null);
  const { sounds, tones } = useSounds();

  useRealtime((e) => {
    if (e.type === 'ring') {
      if (!shouldRing(sounds, e.from.id, e.call.conversationId, new Date(), lastRing(e.from.id))) return;
      setRing(e); setMuted(false); setOwn(null);
    }
    if (ring && ((e.type === 'ringStop' && e.callId === ring.call.id) || (e.type === 'call' && e.conversationId === ring.call.conversationId && !e.call))) setRing(null);
  });
  useEffect(() => {
    if (!ring) return;
    accept.current?.focus();
    const left = new Date(ring.call.startedAt).getTime() + RING_MS - Date.now();
    const timer = setTimeout(() => setRing(null), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [ring]);
  const answer = (video: boolean) => { setRing(null); openCall(`/call/${ring!.call.id}?video=${video ? 1 : 0}`, (p) => router.push(p)); };
  const decline = (text?: string) => { setRing(null); declineCall(ring!.call.id, text).catch(() => {}); };
  // Desktop app: while it is in the background, a small popup on top in the screen corner (apps/desktop, /ring).
  const act = useRef({ answer, decline }); act.current = { answer, decline };
  useEffect(() => {
    if (!ring || !inDesktop()) return;
    const q = new URLSearchParams({ id: ring.from.id, name: ring.from.name, title: ring.title !== ring.from.name ? ring.title : '', video: ring.video ? '1' : '' }).toString();
    let shown = false;
    const sync = () => { if (shown !== !document.hasFocus()) { shown = !shown; desktop('ring', { query: shown ? q : null }); } };
    window.__ring = (a) => (a === 'decline' ? act.current.decline() : act.current.answer(a === 'video'));
    sync();
    addEventListener('focus', sync); addEventListener('blur', sync);
    return () => { removeEventListener('focus', sync); removeEventListener('blur', sync); delete window.__ring; if (shown) desktop('ring', { query: null }); };
  }, [ring]);
  const tone = ring && pickTone(sounds, ring.from.id, ring.call.conversationId);
  useEffect(() => {
    if (!ring || !tone || muted) return;
    const stop = audioReady() ? playTone(tone.tone, sounds.volume) : () => {};
    const close = document.hidden || !audioReady() ? notify(t('notify.call', { name: ring.from.name }), ring.title, `call-${ring.call.id}`) : () => {};
    return () => { stop(); close(); };
  }, [ring, muted, tone?.tone]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ring) return null;
  const already = ring.call.participants.filter((p) => p.id !== ring.from.id).map((p) => p.name);

  return (
    <div className="incoming" role="alertdialog" aria-label={t('incoming.label')} aria-describedby="incoming-desc"
      onKeyDown={(e) => { if (e.key === 'Escape') decline(); }}>
      <div className="incoming-ring"><Avatar id={ring.from.id} name={ring.from.name} size={96} /></div>
      <div id="incoming-desc" style={{ textAlign: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 22 }}>{ring.from.name}</h2>
        <div style={{ color: 'var(--text-2)' }}>{t('incoming.from', { kind: ring.video ? 'Video' : 'Audio' })}{ring.title !== ring.from.name ? ` · ${ring.title}` : ''}</div>
        {already.length > 0 && <div className="muted" style={{ fontSize: 13 }}>{t('incoming.already', { names: already.join(', ') })}</div>}
      </div>
      <div className="ringtone-pill">
        <Icon name="bell" size={14} /><span>{t('incoming.ringtone', { name: toneName(t, tones, tone!.tone), source: t(tone!.source === 'person' ? 'incoming.srcPerson' : tone!.source === 'room' ? 'incoming.srcRoom' : 'incoming.srcDefault') })}</span>
        <button type="button" className="icon-btn" aria-label={t(muted ? 'incoming.unmute' : 'incoming.mute')} aria-pressed={muted} onClick={() => setMuted(!muted)}>
          <Icon name={muted ? 'bellOff' : 'bell'} size={14} />
        </button>
      </div>
      <div className="row" style={{ alignSelf: 'stretch', gap: 10 }}>
        <button type="button" className="btn-call danger" onClick={() => decline()}><Icon name="phoneOff" />{t('incoming.decline')}</button>
        <button type="button" className="btn-call" onClick={() => answer(false)}><Icon name="phone" />{t('incoming.audio')}</button>
        <button type="button" className="btn-call live" ref={accept} onClick={() => answer(true)}><Icon name="video" />{t('incoming.accept')}</button>
      </div>
      <div className="stack" style={{ alignSelf: 'stretch', gap: 8 }}>
        <div className="section-label" style={{ padding: 0 }}>{t('incoming.declineMsg')}</div>
        {own === null ? (
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {(['incoming.q1', 'incoming.q2'] as const).map((k) => <button key={k} type="button" className="pill" onClick={() => decline(t(k))}>{t(k)}</button>)}
            <button type="button" className="pill" onClick={() => setOwn('')}>{t('incoming.own')}</button>
          </div>
        ) : (
          <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); if (own.trim()) decline(own); }}>
            <input className="field-input grow" autoFocus aria-label={t('incoming.own')} value={own} maxLength={500} onChange={(e) => setOwn(e.target.value)} />
            <button className="btn small primary">{t('incoming.send')}</button>
          </form>
        )}
      </div>
    </div>
  );
}
