'use client';
import Link from 'next/link';
import { releaseAfterCall } from '@/app/(app)/later';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  DisconnectReason, ExternalE2EEKeyProvider, isE2EESupported, Room, RoomEvent, Track,
  type Participant, type RemoteTrack,
} from 'livekit-client';
import { leaveCall, moderateCall, type joinInfo } from '@/app/(app)/calls';
import { admitGuest } from '@/app/(app)/guests';
import { closeCall, desktop, inDesktop } from '@/lib/desktop';
import type { ReadState } from '@/lib/chat';
import type { Kind } from '@/lib/permissions';
import type { Knock, MessageDto } from '@/lib/redis';
import { InviteDialog } from '../InviteDialog';
import { socketUrl } from '../Realtime';
import { Conversation } from '../Conversation';
import { useT } from '../I18n';
import { useRealtime } from '../Realtime';
import { Avatar, Icon } from '../ui';
import { Annotations, liveKitWire } from './Annotations';
import { NativeCall, REACTIONS } from './NativeCall';
import { useElapsed } from './CallBanner';

type Info = NonNullable<Awaited<ReturnType<typeof joinInfo>>>;
type Me = { id: string; name: string; guest?: string | null };
type State = 'connecting' | 'live' | 'ended' | 'removed' | 'failed' | 'e2ee' | 'native' | 'full' | 'left';
type Float = { key: number; identity: string; emoji: string };

const enc = new TextEncoder(), dec = new TextDecoder();
const RERENDER = [
  RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed,
  RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.ActiveSpeakersChanged, RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished, RoomEvent.TrackPublished, RoomEvent.TrackUnpublished, RoomEvent.ParticipantAttributesChanged,
  RoomEvent.AudioPlaybackStatusChanged, RoomEvent.Reconnecting, RoomEvent.Reconnected,
] as const;

const screenOf = (p: Participant) => {
  const pub = p.getTrackPublication(Track.Source.ScreenShare);
  return pub?.track && !pub.isMuted ? pub : undefined;
};

export function CallRoom({ info, me, title, kind, video, chat }: {
  info: Info; me: Me; title: string; kind: Kind; video: boolean;
  chat: { initial: MessageDto[]; hasMore: boolean; reads: ReadState[]; quick: string[]; receipts: boolean };
}) {
  const t = useT();
  const router = useRouter();
  const [room, setRoom] = useState<Room | null>(null);
  const [state, setState] = useState<State>('connecting');
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [view, setView] = useState<'presentation' | 'gallery' | null>(null); // null: presentation while someone shares
  const [drawing, setDrawing] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [replace, setReplace] = useState<string | null>(null); // name of the current sharer while asking
  const [notice, setNotice] = useState<string | null>(null);
  const [mediaDenied, setMediaDenied] = useState(false);
  const [floats, setFloats] = useState<Float[]>([]);
  const [screenEl, setScreenEl] = useState<HTMLVideoElement | null>(null);
  const wire = useMemo(() => room && liveKitWire(room), [room]);
  const [knocks, setKnocks] = useState<Knock[]>(info.waiting);
  const [inviting, setInviting] = useState(false);
  const audioBox = useRef<HTMLDivElement>(null);
  const keys = useRef<ExternalE2EEKeyProvider | null>(null);
  const elapsed = useElapsed(info.startedAt);
  // Tells other tabs (phone call waiting, PhoneIncoming) that I am in a PieCard call.
  useEffect(() => {
    const beat = () => localStorage.setItem('pc.inCall', String(Date.now()));
    beat();
    const i = setInterval(beat, 5000);
    return () => { clearInterval(i); localStorage.removeItem('pc.inCall'); releaseAfterCall().catch(() => {}); }; // my call ended: "after the call" reminders fall due
  }, []);
  // Call-only guests have nothing to go back to.
  const exit = info.guest && !info.guest.room ? '/j/done' : `/c/${info.conversationId}`;

  const float = (identity: string, emoji: string) => {
    const key = Math.random();
    setFloats((l) => [...l, { key, identity, emoji }]);
    setTimeout(() => setFloats((l) => l.filter((f) => f.key !== key)), 3000);
  };

  useEffect(() => {
    if (!isE2EESupported()) {
      // The Linux desktop app (WebKitGTK, built without WebRTC) joins the call itself: NativeCall.
      setState(inDesktop() ? 'native' : 'e2ee');
      return;
    }
    const keyProvider = keys.current = new ExternalE2EEKeyProvider();
    const worker = new Worker(new URL('livekit-client/e2ee-worker', import.meta.url));
    // Devices picked on the guest page.
    const pref = JSON.parse(sessionStorage.getItem('pc.media') ?? '{}') as { mic?: boolean; audio?: string; video?: string };
    const r = new Room({
      adaptiveStream: true, dynacast: true, encryption: { keyProvider, worker },
      audioCaptureDefaults: { deviceId: pref.audio }, videoCaptureDefaults: { deviceId: pref.video },
    });
    let gone = false;
    for (const e of RERENDER) r.on(e, rerender);
    r.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) audioBox.current?.appendChild(track.attach());
    });
    r.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => { if (track.kind === Track.Kind.Audio) track.detach().forEach((el) => el.remove()); });
    // One share at a time: the newest wins, an older own share stops.
    r.on(RoomEvent.TrackPublished, (pub) => {
      if (pub.source === Track.Source.ScreenShare && r.localParticipant.isScreenShareEnabled) r.localParticipant.setScreenShareEnabled(false);
    });
    r.on(RoomEvent.DataReceived, (payload, p, _kind, topic) => { if (topic === 'reaction' && p) float(p.identity, dec.decode(payload).slice(0, 8)); });
    r.on(RoomEvent.Disconnected, (reason) => {
      if (gone) return;
      setState(reason === DisconnectReason.PARTICIPANT_REMOVED ? 'removed' : reason === DisconnectReason.ROOM_DELETED ? 'ended'
        : reason === DisconnectReason.CLIENT_INITIATED ? 'left' : 'failed');
    });
    (async () => {
      try {
        await keyProvider.setKey(info.key);
        await r.setE2EEEnabled(true);
        await r.connect(socketUrl(info.url), info.token);
        if (gone) return;
        setRoom(r);
        setState('live');
        if (pref.mic !== false) await r.localParticipant.setMicrophoneEnabled(true).catch(() => setMediaDenied(true));
        if (video) await r.localParticipant.setCameraEnabled(true).catch(() => setMediaDenied(true));
      } catch (e) {
        if (!gone) setState(/full/i.test(String(e)) ? 'full' : 'failed');
      }
    })();
    return () => { gone = true; r.disconnect(); worker.terminate(); };
  }, [info.key, info.url, info.token, video]);

  useRealtime((e) => {
    if (e.type === 'declined' && e.callId === info.callId) {
      setNotice(t('call.declined', { name: e.name }) + (e.text ? `: „${e.text}“` : ''));
      setTimeout(() => setNotice(null), 6000);
    }
    // A guest left: everyone switches to the new key, so the guest cannot decrypt the rest.
    if (e.type === 'callKey' && e.callId === info.callId) keys.current?.setKey(e.key);
    if (e.type === 'knock' && e.callId === info.callId && info.moderator) setKnocks((l) => [...l.filter((k) => k.id !== e.guest.id), e.guest]);
    if (e.type === 'knockDone' && e.callId === info.callId) setKnocks((l) => l.filter((k) => k.id !== e.guestId));
  });
  const answer = (id: string, yes: boolean) => {
    setKnocks((l) => l.filter((k) => k.id !== id));
    admitGuest(info.callId, id, yes).catch(() => {});
  };

  if (state === 'native') return <NativeCall info={info} me={me} title={title} kind={kind} chat={chat} />;
  if (state !== 'live' || !room) {
    const msg = { connecting: 'call.connecting', ended: 'call.ended', removed: 'call.removed', failed: 'call.failed', e2ee: 'call.e2eeUnsupported', full: 'call.full', left: 'call.ended', live: 'call.connecting' } as const;
    return (
      <main className="call-gone" role={state === 'connecting' ? 'status' : 'alert'}>
        <p>{t(msg[state])}</p>
        {state !== 'connecting' && (
          <div className="row" style={{ gap: 8 }}>
            {(state === 'failed' || state === 'left') && <button className="btn" onClick={() => location.reload()}>{t('call.rejoin')}</button>}
            <Link className="btn primary" href={exit} onClick={() => desktop('call_window')}>{t('call.toChat')}</Link>
          </div>
        )}
      </main>
    );
  }

  const lp = room.localParticipant;
  const people: Participant[] = [lp, ...room.remoteParticipants.values()];
  const sharer = people.find((p) => screenOf(p));
  const share = sharer && screenOf(sharer);
  const mode = view ?? (sharer ? 'presentation' : 'gallery');
  const alone = people.length === 1;
  const ringing = alone && (kind === 'dm' || kind === 'group_dm') && Date.now() - new Date(info.startedAt).getTime() < 45_000;
  const draw = drawing && !!share;

  const leave = async () => { await room.disconnect(); await leaveCall(info.callId).catch(() => {}); await releaseAfterCall().catch(() => {}); closeCall(exit, (p) => router.push(p)); };
  const toggleShare = async (force = false) => {
    if (lp.isScreenShareEnabled) return lp.setScreenShareEnabled(false);
    if (sharer && !force) return setReplace(sharer.name ?? '');
    setReplace(null);
    await lp.setScreenShareEnabled(true, { audio: true, systemAudio: 'include', selfBrowserSurface: 'exclude' }).catch(() => {});
  };
  const react = (emoji: string) => {
    float(lp.identity, emoji);
    lp.publishData(enc.encode(emoji), { reliable: true, topic: 'reaction' }).catch(() => {});
  };
  const tile = (p: Participant) => (
    <Tile key={p.identity} p={p} me={me.id} floats={floats.filter((f) => f.identity === p.identity)} />
  );

  return (
    <div className="call">
      <header className="call-head">
        <Link href={exit} onClick={(e) => { e.preventDefault(); leave(); }} className="icon-btn raised" aria-label={t('call.back')}><Icon name="back" /></Link>
        <div className="grow" style={{ minWidth: 220 }}>
          <h1>{title}</h1>
          <div className="muted" style={{ fontSize: 13 }}>
            {elapsed} · {people.length === 1 ? t('call.people1') : t('call.people', { n: people.length })}
            {ringing && <> · {t('call.ringing')}</>}
          </div>
        </div>
        <span className="e2ee-badge"><Icon name="lock" size={13} />{t('call.e2ee')}</span>
        <div role="group" aria-label={t('call.view')} className="seg">
          <button type="button" aria-pressed={mode === 'presentation'} onClick={() => setView('presentation')}>{t('call.presentation')}</button>
          <button type="button" aria-pressed={mode === 'gallery'} onClick={() => setView('gallery')}>{t('call.gallery')}</button>
        </div>
      </header>

      {(notice || replace !== null || mediaDenied || !room.canPlaybackAudio || knocks.length > 0) && (
        <div className="call-notices">
          {knocks.map((k) => (
            <div key={k.id} className="notice row knock" role="alertdialog" aria-label={k.name} style={{ gap: 8 }}>
              <span className="grow">{t('knock.waiting', { name: k.company ? `${k.name} (${k.company})` : k.name, link: k.link })}</span>
              <button className="btn small" onClick={() => answer(k.id, false)}>{t('knock.decline')}</button>
              <button className="btn small live" onClick={() => answer(k.id, true)}>{t('knock.admit')}</button>
            </div>
          ))}
          {notice && <div className="notice" role="status">{notice}</div>}
          {mediaDenied && <div className="notice" role="alert">{t('call.mediaDenied')}</div>}
          {!room.canPlaybackAudio && <button className="btn small" onClick={() => room.startAudio()}>{t('call.startAudio')}</button>}
          {replace !== null && (
            <div className="notice row" role="alertdialog" aria-label={t('call.share')} style={{ gap: 8 }}>
              <span className="grow">{t('call.replaceShare', { name: replace })}</span>
              <button className="btn small" onClick={() => setReplace(null)}>{t('common.cancel')}</button>
              <button className="btn small primary" autoFocus onClick={() => toggleShare(true)}>{t('call.replace')}</button>
            </div>
          )}
        </div>
      )}

      <div className="call-body">
        {mode === 'presentation' && sharer && share ? (
          <>
            <section className="stage" aria-label={t('call.shareOf', { name: sharer.name ?? '' })}>
              <div className="stage-head">
                <Avatar id={sharer.identity} name={sharer.name ?? ''} size={22} />
                <span className="grow">{t('call.sharing', { name: sharer.identity === me.id ? t('common.youCap') : sharer.name ?? '', title: t('call.screen') })}</span>
                <span className="stage-allowed">{t('call.drawAllowed')}</span>
              </div>
              <div className="stage-video">
                <TrackVideo track={share.track!} onEl={setScreenEl} contain />
                <Annotations wire={wire!} shareKey={share.trackSid} video={screenEl} drawing={draw}
                  canClear={info.moderator || sharer.identity === me.id} sharerId={sharer.identity} conversationId={info.conversationId} baked={sharer.attributes.overlay === '1'} />
              </div>
            </section>
            <div className="tiles side">{people.map(tile)}</div>
          </>
        ) : (
          <div className="tiles grid">
            {sharer && share && (
              <button type="button" className="tile screen-tile" onClick={() => setView('presentation')} aria-label={t('call.shareOf', { name: sharer.name ?? '' })}>
                <TrackVideo track={share.track!} contain />
              </button>
            )}
            {people.map(tile)}
          </div>
        )}
        {chatOpen && (
          <aside className="call-chat" aria-label={t('call.chat')}>
            <div className="row" style={{ padding: '12px 16px' }}>
              <h2 className="grow" style={{ margin: 0, fontSize: 15 }}>{t('call.chat')}</h2>
              <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={() => setChatOpen(false)}><Icon name="x" /></button>
            </div>
            <Conversation id={info.conversationId} me={me} quick={chat.quick} title={title} guests={kind === 'guest_room'}
              initial={chat.initial} hasMore={chat.hasMore} reads={chat.reads} receipts={chat.receipts} />
          </aside>
        )}
      </div>

      <Controls room={room} info={info} me={me} drawing={draw} setDrawing={setDrawing} canDraw={!!share}
        chatOpen={chatOpen} setChatOpen={setChatOpen} onShare={() => toggleShare()} onReact={react} onLeave={leave} people={people} onInvite={() => setInviting(true)} />
      {inviting && <InviteDialog conversationId={info.conversationId} room={title} callId={info.callId} onClose={() => setInviting(false)} />}
      <div ref={audioBox} hidden />
    </div>
  );
}

function TrackVideo({ track, onEl, contain, mirror }: { track: Track; onEl?: (el: HTMLVideoElement | null) => void; contain?: boolean; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current!;
    track.attach(el);
    onEl?.(el);
    return () => { track.detach(el); onEl?.(null); };
  }, [track]); // eslint-disable-line react-hooks/exhaustive-deps
  return <video ref={ref} muted playsInline className={`${contain ? 'contain' : ''}${mirror ? ' mirror' : ''}`} />;
}

function Tile({ p, me, floats }: { p: Participant; me: string; floats: Float[] }) {
  const t = useT();
  const cam = p.getTrackPublication(Track.Source.Camera);
  const camTrack = cam?.track && !cam.isMuted ? cam.track : undefined;
  const name = p.name || '?';
  const guest = p.attributes.guest === '1';
  return (
    <div className={`tile${p.isSpeaking ? ' speaking' : ''}`}>
      {camTrack ? <TrackVideo track={camTrack} mirror={p.identity === me} /> : <div className="tile-avatar"><Avatar id={p.identity} name={name} size={64} /></div>}
      <div className="tile-label">
        {!p.isMicrophoneEnabled && <span aria-label={t('call.muted')} title={t('call.muted')}><Icon name="micOff" size={13} /></span>}
        <span className="ellipsis">{p.identity === me ? t('call.you', { name }) : name}</span>
        {guest && <span className="guest-badge">{p.attributes.company ? t('guest.badge', { company: p.attributes.company }) : t('draw.guest')}</span>}
        {p.attributes.drawing === '1' && <span className="tile-status">{t('call.drawing')}</span>}
      </div>
      {p.attributes.hand === '1' && <span className="tile-hand" role="img" aria-label={t('call.handRaised')}>✋</span>}
      {floats.map((f) => <span key={f.key} className="float-emoji" aria-hidden="true">{f.emoji}</span>)}
    </div>
  );
}

function Controls({ room, info, me, drawing, setDrawing, canDraw, chatOpen, setChatOpen, onShare, onReact, onLeave, people, onInvite }: {
  room: Room; info: Info; me: Me; drawing: boolean; setDrawing: (v: boolean) => void; canDraw: boolean;
  chatOpen: boolean; setChatOpen: (v: boolean) => void; onShare: () => void; onReact: (e: string) => void; onLeave: () => void; people: Participant[]; onInvite: () => void;
}) {
  const t = useT();
  const lp = room.localParticipant;
  const [devices, setDevices] = useState<Record<'audioinput' | 'videoinput' | 'audiooutput', MediaDeviceInfo[]>>({ audioinput: [], videoinput: [], audiooutput: [] });
  const hand = lp.attributes.hand === '1';
  const mic = lp.isMicrophoneEnabled, cam = lp.isCameraEnabled, sharing = lp.isScreenShareEnabled;
  const close = (e: React.MouseEvent) => { const d = e.currentTarget.closest('details'); if (d) d.open = false; };
  const loadDevices = async () => {
    const [a, v, o] = await Promise.all((['audioinput', 'videoinput', 'audiooutput'] as const).map((k) => Room.getLocalDevices(k).catch(() => [])));
    setDevices({ audioinput: a, videoinput: v, audiooutput: o });
  };

  return (
    <div role="toolbar" aria-label={t('call.controls')} className="call-controls">
      <button type="button" className={`ctl${mic ? '' : ' off'}`} aria-pressed={mic} aria-label={t('call.mic')} onClick={() => lp.setMicrophoneEnabled(!mic).catch(() => {})}>
        <Icon name={mic ? 'mic' : 'micOff'} size={20} /><span>{t(mic ? 'call.mic' : 'call.micOff')}</span>
      </button>
      <button type="button" className={`ctl${cam ? '' : ' off'}`} aria-pressed={cam} aria-label={t('call.cam')} onClick={() => lp.setCameraEnabled(!cam).catch(() => {})}>
        <Icon name={cam ? 'video' : 'videoOff'} size={20} /><span>{t(cam ? 'call.cam' : 'call.camOff')}</span>
      </button>
      {(!info.guest || info.guest.screenshare) && (
        <button type="button" className={`ctl${sharing ? ' on' : ''}`} aria-pressed={sharing} onClick={onShare}>
          <Icon name="screen" size={20} /><span>{t(sharing ? 'call.stopShare' : 'call.share')}</span>
        </button>
      )}
      <button type="button" className={`ctl${drawing ? ' on' : ''}`} aria-pressed={drawing} disabled={!canDraw || (!!info.guest && !info.guest.draw)} onClick={() => setDrawing(!drawing)}>
        <Icon name="pen" size={20} /><span>{t('call.draw')}</span>
      </button>
      <button type="button" className={`ctl${hand ? ' on' : ''}`} aria-pressed={hand} onClick={() => lp.setAttributes({ hand: hand ? '0' : '1' }).catch(() => {})}>
        <Icon name="hand" size={20} /><span>{t(hand ? 'call.handDown' : 'call.hand')}</span>
      </button>
      <details className="menu">
        <summary className="ctl"><Icon name="smilePlus" size={20} /><span>{t('call.react')}</span></summary>
        <div className="menu-list up react-menu">
          {REACTIONS.map((e) => <button key={e} type="button" className="emoji-btn" aria-label={e} onClick={(ev) => { onReact(e); close(ev); }}>{e}</button>)}
        </div>
      </details>
      {info.canInvite && <button type="button" className="ctl" onClick={onInvite}><Icon name="userPlus" size={20} /><span>{t('call.invite')}</span></button>}
      <button type="button" className={`ctl${chatOpen ? ' on' : ''}`} aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
        <Icon name="thread" size={20} /><span>{t('call.chat')}</span>
      </button>
      <details className="menu" onToggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open) loadDevices(); }}>
        <summary className="ctl"><Icon name="more" size={20} /><span>{t('call.more')}</span></summary>
        <div className="menu-list up call-more">
          <div className="section-label" style={{ padding: 0 }}>{t('call.devices')}</div>
          {([['audioinput', 'call.micDevice'], ['videoinput', 'call.camDevice'], ['audiooutput', 'call.speakerDevice']] as const).map(([k, label]) => devices[k].length > 0 && (
            <label key={k} className="field">{t(label)}
              <select defaultValue={room.getActiveDevice(k)} onChange={(e) => room.switchActiveDevice(k, e.target.value).catch(() => {})}>
                {devices[k].map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId.slice(0, 8)}</option>)}
              </select>
            </label>
          ))}
          {info.moderator && people.length > 1 && <>
            <div className="section-label" style={{ padding: 0 }}>{t('call.manage')}</div>
            {people.filter((p) => p.identity !== me.id).map((p) => (
              <div key={p.identity} className="row" style={{ gap: 4 }}>
                <span className="grow ellipsis">{p.name}</span>
                <button type="button" className="icon-btn" aria-label={t('call.muteOther', { name: p.name ?? '' })} disabled={!p.isMicrophoneEnabled}
                  onClick={() => moderateCall(info.callId, 'mute', p.identity).catch(() => {})}><Icon name="micOff" /></button>
                <button type="button" className="icon-btn" aria-label={t('call.removeOther', { name: p.name ?? '' })}
                  onClick={() => moderateCall(info.callId, 'remove', p.identity).catch(() => {})}><Icon name="x" /></button>
              </div>
            ))}
          </>}
          {info.moderator && <button type="button" style={{ color: 'var(--danger)' }} onClick={() => moderateCall(info.callId, 'end').catch(() => {})}>{t('call.endAll')}</button>}
        </div>
      </details>
      <button type="button" className="ctl leave" onClick={onLeave}><Icon name="phoneOff" size={20} /><span>{t('call.leave')}</span></button>
    </div>
  );
}
