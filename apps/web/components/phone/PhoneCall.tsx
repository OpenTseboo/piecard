'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { DisconnectReason, isE2EESupported, Room, RoomEvent, Track } from 'livekit-client';
import { releaseAfterCall } from '@/app/(app)/later';
import { hangupPhone } from '@/app/(app)/phone';
import { callDtmf, desktop, desktopOrThrow, inDesktop } from '@/lib/desktop';
import { useT } from '../I18n';
import { socketUrl, useRealtime } from '../Realtime';
import { Avatar, Icon } from '../ui';
import { useElapsed } from '../call/CallBanner';
import { Dialpad, dtmfCode } from './Dialpad';

type State = 'connecting' | 'live' | 'ended' | 'failed';

// In-call view of a phone call (no E2EE: the call leaves PieCard anyway). The room token was stored by answerPhone's
// caller in sessionStorage; after a reload it is gone and the call cannot be rejoined.
// ponytail: the Linux desktop app joins itself (call_join) and has no audio device picker.
export function PhoneCall({ id, remote, name, company, outgoing, answeredAt: answered }: { id: string; remote: string; name: string | null; company: string | null; outgoing: boolean; answeredAt: string | null }) {
  const t = useT();
  const [state, setState] = useState<State>('connecting');
  const [room, setRoom] = useState<Room | null>(null);
  const [muted, setMuted] = useState(false);
  const [keypad, setKeypad] = useState(false);
  const [typed, setTyped] = useState('');
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const audioBox = useRef<HTMLDivElement>(null);
  const [answeredAt, setAnsweredAt] = useState(answered); // outgoing: null until the callee picks up
  const elapsed = useElapsed(answeredAt);
  const native = useRef(false);
  const mutedRef = useRef(false); // mute pressed while still connecting applies on connect
  const hung = useRef(false);
  const left = useRef<Room | null>(null); // the room being joined, so hang up can abort it
  const stored = 'pc.phone.' + id;

  useEffect(() => {
    let gone = false;
    const saved = sessionStorage.getItem(stored);
    if (!saved) { setState('failed'); return; }
    const { url, token } = JSON.parse(saved) as { url: string; token: string };
    if (inDesktop() && !isE2EESupported()) {
      native.current = true;
      desktopOrThrow('call_join', { url: socketUrl(url), token, key: '' }).catch(() => { if (!(gone || hung.current)) setState('failed'); });
      let since = 0;
      const poll = async () => {
        const r = await desktop('call_state', { since }) as [number, { status: string }] | null;
        if (gone || hung.current) return;
        if (r) { since = r[0]; if (r[1].status === 'live' && mutedRef.current) desktop('call_mic', { on: false }); setState(r[1].status === 'live' ? 'live' : r[1].status === 'ended' ? 'ended' : r[1].status === 'connecting' ? 'connecting' : 'failed'); }
        setTimeout(poll, 500);
      };
      poll();
      return () => { gone = true; desktop('call_leave'); };
    }
    const r = left.current = new Room();
    r.on(RoomEvent.TrackSubscribed, (track) => { if (track.kind === Track.Kind.Audio) audioBox.current?.appendChild(track.attach()); });
    r.on(RoomEvent.TrackUnsubscribed, (track) => { if (track.kind === Track.Kind.Audio) track.detach().forEach((el) => el.remove()); });
    r.on(RoomEvent.Disconnected, (reason) => { if (!(gone || hung.current)) setState(reason === DisconnectReason.CLIENT_INITIATED ? 'ended' : reason === DisconnectReason.ROOM_DELETED ? 'ended' : 'failed'); });
    (async () => {
      try {
        await r.connect(socketUrl(url), token);
        if (gone || hung.current) return r.disconnect();
        setRoom(r);
        setState('live');
        await r.localParticipant.setMicrophoneEnabled(!mutedRef.current).catch(() => {});
        const o = await Room.getLocalDevices('audiooutput').catch(() => []);
        if (!(gone || hung.current)) setOutputs(o);
      } catch { if (!(gone || hung.current)) setState('failed'); }
    })();
    return () => { gone = true; r.disconnect(); };
  }, [id]);

  useEffect(() => { if (state === 'ended' || state === 'failed') { sessionStorage.removeItem(stored); releaseAfterCall().catch(() => {}); } }, [state, stored]);

  // Leaving the view ends the call. While it runs: ask before an in-app link or a reload/close navigates away.
  const over = state === 'ended' || state === 'failed';
  useEffect(() => {
    if (over) return;
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const u = new URL(a.href, location.href);
      if (u.origin !== location.origin || u.pathname === location.pathname || confirm(t('phone.leaveConfirm'))) return;
      e.preventDefault(); e.stopPropagation(); // capture phase: Next's Link never sees the click
    };
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('click', click, true);
    addEventListener('beforeunload', unload);
    return () => { removeEventListener('click', click, true); removeEventListener('beforeunload', unload); };
  }, [over, t]);
  // Left anyway (confirmed, back button): hang up, so an answered call ends and a still ringing outgoing one is cancelled at
  // the provider. Deferred a tick, so React's dev double mount does not hang up a call that stays.
  const mounted = useRef(false);
  const overRef = useRef(over); overRef.current = over;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; setTimeout(() => { if (!mounted.current && !overRef.current && !hung.current) hangupPhone(id).catch(() => {}); }); };
  }, [id]);

  // An outgoing call reports pick-up and failure (no answer, busy) by event.
  useRealtime((e) => {
    if (e.type !== 'phoneCall' || e.call.id !== id) return;
    if (e.call.status === 'answered') setAnsweredAt(e.call.answeredAt);
    else if (e.call.status !== 'ringing') setState('ended');
  });

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    mutedRef.current = next;
    if (native.current) desktop('call_mic', { on: !next }); else room?.localParticipant.setMicrophoneEnabled(!next).catch(() => {});
  };
  const digit = (d: string) => {
    setTyped((s) => (s + d).slice(-20));
    if (native.current) callDtmf(dtmfCode(d), d); else room?.localParticipant.publishDtmf(dtmfCode(d), d).catch(() => {});
  };
  // hangupPhone ends the call and the provider leg for both directions, even when no LiveKit webhook follows.
  const hangup = async () => {
    setState('ended'); // also aborts a join still in progress: `hung` stops it from flipping back to live
    hung.current = true;
    await Promise.allSettled([native.current ? desktop('call_leave') : left.current?.disconnect(), hangupPhone(id)]);
  };

  if (state === 'ended' || state === 'failed') return (
    <main className="call-gone" role="alert">
      <p>{t(state === 'ended' ? 'call.ended' : 'call.failed')}</p>
      <Link className="btn primary" href="/">{t('call.toChat')}</Link>
    </main>
  );

  const title = name ?? remote;
  return (
    <main className="call-gone" aria-label={t('phone.inCall')}>
      <div ref={audioBox} hidden />
      <span className="phone-badge"><Icon name="phone" size={13} />{t('phone.inCall')}</span>
      <Avatar id={remote} name={title} size={84} />
      <div style={{ textAlign: 'center' }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>{title}</h1>
        <div className="muted">{[company, name ? remote : null].filter(Boolean).join(' · ')}</div>
        <div style={{ marginTop: 6, fontSize: 28, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{state !== 'live' ? t('call.connecting') : answeredAt ? elapsed : t('phone.ringing')}</div>
      </div>
      {keypad && <>
        <div aria-live="polite" style={{ minHeight: 24, fontSize: 20, letterSpacing: '.08em' }}>{typed}</div>
        <Dialpad onDigit={digit} label={t('phone.keypad')} />
      </>}
      {outputs.length > 0 && (
        <label className="row" style={{ gap: 8 }}>{t('phone.audioDevice')}
          <select defaultValue={room?.getActiveDevice('audiooutput')} onChange={(e) => room?.switchActiveDevice('audiooutput', e.target.value).catch(() => {})}>
            {outputs.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId}</option>)}
          </select>
        </label>
      )}
      <div className="call-controls">
        <button type="button" className={`ctl${muted ? ' off' : ''}`} aria-pressed={muted} onClick={toggleMute}><Icon name={muted ? 'micOff' : 'mic'} /><span>{t('phone.mute')}</span></button>
        <button type="button" className={`ctl${keypad ? ' on' : ''}`} aria-pressed={keypad} onClick={() => setKeypad(!keypad)}><Icon name="grid" /><span>{t('phone.keypad')}</span></button>
        <button type="button" className="ctl leave" onClick={hangup}><Icon name="phoneOff" /><span>{t('phone.hangup')}</span></button>
      </div>
    </main>
  );
}
