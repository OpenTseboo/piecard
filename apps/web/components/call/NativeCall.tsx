'use client';
// The call page inside the Linux desktop app: its webview (WebKitGTK) has no WebRTC, so the app joins the call
// itself (apps/desktop/src-tauri/src/call.rs, LiveKit Rust SDK) and this page draws people, shares and controls.
// Video arrives as JPEG frames (call_frame), data packets (drawing, cursors, reactions) through call_data/call_send.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { leaveCall, moderateCall, type joinInfo } from '@/app/(app)/calls';
import { releaseAfterCall } from '@/app/(app)/later';
import { admitGuest } from '@/app/(app)/guests';
import { closeCall, desktop, desktopOrThrow } from '@/lib/desktop';
import type { ReadState } from '@/lib/chat';
import type { Kind } from '@/lib/permissions';
import type { Knock, MessageDto } from '@/lib/redis';
import { Conversation } from '../Conversation';
import { Devices, currentDevices } from '../Devices';
import { InviteDialog } from '../InviteDialog';
import { useT } from '../I18n';
import { socketUrl, useRealtime } from '../Realtime';
import { Avatar, Icon } from '../ui';
import { Annotations, type Peer, type Wire } from './Annotations';
import { useElapsed } from './CallBanner';

export const REACTIONS = ['👍', '👏', '😂', '❤️', '🎉', '😮'];

type Info = NonNullable<Awaited<ReturnType<typeof joinInfo>>>;
type Person = Peer & { name: string; speaking: boolean; mic: boolean; cam: string | null; screen: string | null };
type Snap = { status: 'connecting' | 'failed' | 'full'; error?: string } | { status: 'ended'; reason: string } | { status: 'live'; people: Person[] };
type Packet = { from: string; topic: string | null; payload: number[] };
type Float = { key: number; identity: string; emoji: string };

const ENDED = { RoomDeleted: 'call.ended', ParticipantRemoved: 'call.removed', ClientInitiated: 'call.ended' } as Record<string, string>;
const enc = new TextEncoder(), dec = new TextDecoder();

export function NativeCall({ info, me, title, kind, chat }: {
  info: Info; me: { id: string; name: string }; title: string; kind: Kind;
  chat: { initial: MessageDto[]; hasMore: boolean; reads: ReadState[]; quick: string[]; receipts: boolean };
}) {
  const t = useT();
  const router = useRouter();
  const [snap, setSnap] = useState<Snap>({ status: 'connecting' });
  const [chatOpen, setChatOpen] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [knocks, setKnocks] = useState<Knock[]>(info.waiting);
  const [view, setView] = useState<'presentation' | 'gallery' | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [replace, setReplace] = useState<string | null>(null);
  const [floats, setFloats] = useState<Float[]>([]);
  const [screenEl, setScreenEl] = useState<HTMLCanvasElement | null>(null);
  const people = snap.status === 'live' ? snap.people : [];
  const peopleRef = useRef(people); peopleRef.current = people;
  const subs = useRef({ data: new Set<(p: Uint8Array, from: Peer, topic?: string) => void>(), join: new Set<(id: string) => void>() });
  const elapsed = useElapsed(info.startedAt);
  const exit = info.guest && !info.guest.room ? '/j/done' : `/c/${info.conversationId}`;

  const float = (identity: string, emoji: string) => {
    const key = Math.random();
    setFloats((l) => [...l, { key, identity, emoji }]);
    setTimeout(() => setFloats((l) => l.filter((f) => f.key !== key)), 3000);
  };

  const wire = useMemo<Wire>(() => ({
    me: me.id,
    send: (topic, data, { reliable, to }) => { desktop('call_send', { topic, payload: Array.from(data), reliable, to }); },
    setAttrs: (attrs) => { desktop('call_attrs', { attrs }); },
    onData: (cb) => { subs.current.data.add(cb); return () => { subs.current.data.delete(cb); }; },
    onJoin: (cb) => { subs.current.join.add(cb); return () => { subs.current.join.delete(cb); }; },
  }), [me.id]);

  useEffect(() => {
    let since = 0, dataSince = 0, stop = false, known = new Set<string>();
    currentDevices().then((a) => stop || desktopOrThrow('call_join', { url: socketUrl(info.url), token: info.token, key: info.key, input: a.input, output: a.output }))
      .catch((e) => { if (!stop) { stop = true; setSnap({ status: 'failed', error: String(e) }); } });
    // ponytail: polls the app at 4 Hz (state) and 12 Hz (data packets); events if it ever shows up in profiles.
    const poll = async () => {
      const r = await desktop('call_state', { since }) as [number, Snap] | null;
      if (stop) return;
      if (r) {
        since = r[0];
        setSnap(r[1]);
        if (r[1].status === 'live') {
          const ids = new Set(r[1].people.map((p) => p.identity));
          for (const id of ids) if (known.size && !known.has(id)) subs.current.join.forEach((cb) => cb(id));
          known = ids;
        }
      }
      setTimeout(poll, 250);
    };
    const pollData = async () => {
      if (!peopleRef.current.length) { if (!stop) setTimeout(pollData, 80); return; } // senders are known once live
      const r = await desktop('call_data', { since: dataSince }) as [number, Packet][] | null;
      if (stop) return;
      for (const [n, p] of r ?? []) {
        dataSince = n;
        const from = peopleRef.current.find((x) => x.identity === p.from);
        if (!from) continue;
        const payload = Uint8Array.from(p.payload);
        if (p.topic === 'reaction') float(from.identity, dec.decode(payload).slice(0, 8));
        subs.current.data.forEach((cb) => cb(payload, from, p.topic ?? undefined));
      }
      setTimeout(pollData, 80);
    };
    poll();
    pollData();
    return () => { stop = true; desktop('call_leave'); };
  }, [info.url, info.token, info.key]);

  // One share at a time: the newest wins, my older share stops.
  const sharers = people.filter((p) => p.screen).map((p) => p.identity).join();
  const prevSharers = useRef('');
  useEffect(() => {
    const before = prevSharers.current.split(',');
    prevSharers.current = sharers;
    const fresh = sharers.split(',').filter((id) => id && !before.includes(id));
    if (fresh.some((id) => id !== people[0]?.identity) && people[0]?.screen) desktop('call_share', { on: false }); // people[0] is me
  }, [sharers]); // eslint-disable-line react-hooks/exhaustive-deps

  useRealtime((e) => {
    if (e.type === 'declined' && e.callId === info.callId) {
      setNotice(t('call.declined', { name: e.name }) + (e.text ? `: „${e.text}“` : ''));
      setTimeout(() => setNotice(null), 6000);
    }
    if (e.type === 'callKey' && e.callId === info.callId) desktop('call_key', { key: e.key });
    if (e.type === 'knock' && e.callId === info.callId && info.moderator) setKnocks((l) => [...l.filter((k) => k.id !== e.guest.id), e.guest]);
    if (e.type === 'knockDone' && e.callId === info.callId) setKnocks((l) => l.filter((k) => k.id !== e.guestId));
  });

  if (snap.status !== 'live') {
    const msg = snap.status === 'ended' ? ENDED[snap.reason] ?? 'call.failed' : `call.${snap.status}` as const;
    return (
      <main className="call-gone" role={snap.status === 'connecting' ? 'status' : 'alert'}>
        <p>{t(msg as 'call.connecting')}</p>
        {'error' in snap && snap.error && <p className="muted" style={{ fontSize: 12 }}>{snap.error}</p>}
        {snap.status !== 'connecting' && (
          <div className="row" style={{ gap: 8 }}>
            {msg === 'call.failed' && <button className="btn" onClick={() => location.reload()}>{t('call.rejoin')}</button>}
            <Link className="btn primary" href={exit} onClick={() => desktop('call_window')}>{t('call.toChat')}</Link>
          </div>
        )}
      </main>
    );
  }

  const mine = people[0];
  const hand = mine?.attributes.hand === '1';
  const sharing = !!mine?.screen;
  const sharer = people.find((p) => p.screen);
  const mode = view ?? (sharer ? 'presentation' : 'gallery');
  const draw = drawing && !!sharer;
  const ringing = people.length === 1 && (kind === 'dm' || kind === 'group_dm') && Date.now() - new Date(info.startedAt).getTime() < 45_000;
  const leave = async () => { await desktop('call_leave'); await leaveCall(info.callId).catch(() => {}); await releaseAfterCall().catch(() => {}); closeCall(exit, (p) => router.push(p)); };
  const answer = (id: string, yes: boolean) => {
    setKnocks((l) => l.filter((k) => k.id !== id));
    admitGuest(info.callId, id, yes).catch(() => {});
  };
  const toggleShare = (force = false) => {
    if (sharing) return desktop('call_share', { on: false });
    if (sharer && !force) return setReplace(sharer.name);
    setReplace(null);
    desktop('call_share', { on: true });
  };
  const react = (emoji: string) => {
    float(me.id, emoji);
    wire.send('reaction', enc.encode(emoji), { reliable: true });
  };
  const close = (e: React.MouseEvent) => { const d = e.currentTarget.closest('details'); if (d) d.open = false; };
  const tile = (p: Person) => (
    <div key={p.identity} className={`tile${p.speaking ? ' speaking' : ''}`}>
      {p.cam ? <FrameView sid={p.cam} mirror={p.identity === me.id} /> : <div className="tile-avatar"><Avatar id={p.identity} name={p.name || '?'} size={64} /></div>}
      <div className="tile-label">
        {!p.mic && <span aria-label={t('call.muted')} title={t('call.muted')}><Icon name="micOff" size={13} /></span>}
        <span className="ellipsis">{p.identity === me.id ? t('call.you', { name: p.name || '?' }) : p.name || '?'}</span>
        {p.attributes.guest === '1' && <span className="guest-badge">{p.attributes.company ? t('guest.badge', { company: p.attributes.company }) : t('draw.guest')}</span>}
        {p.attributes.drawing === '1' && <span className="tile-status">{t('call.drawing')}</span>}
      </div>
      {p.attributes.hand === '1' && <span className="tile-hand" role="img" aria-label={t('call.handRaised')}>✋</span>}
      {floats.filter((f) => f.identity === p.identity).map((f) => <span key={f.key} className="float-emoji" aria-hidden="true">{f.emoji}</span>)}
    </div>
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

      {(notice || replace !== null || knocks.length > 0) && (
        <div className="call-notices">
          {knocks.map((k) => (
            <div key={k.id} className="notice row knock" role="alertdialog" aria-label={k.name} style={{ gap: 8 }}>
              <span className="grow">{t('knock.waiting', { name: k.company ? `${k.name} (${k.company})` : k.name, link: k.link })}</span>
              <button className="btn small" onClick={() => answer(k.id, false)}>{t('knock.decline')}</button>
              <button className="btn small live" onClick={() => answer(k.id, true)}>{t('knock.admit')}</button>
            </div>
          ))}
          {notice && <div className="notice" role="status">{notice}</div>}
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
        {mode === 'presentation' && sharer?.screen ? (
          <>
            <section className="stage" aria-label={t('call.shareOf', { name: sharer.name })}>
              <div className="stage-head">
                <Avatar id={sharer.identity} name={sharer.name} size={22} />
                <span className="grow">{t('call.sharing', { name: sharer.identity === me.id ? t('common.youCap') : sharer.name, title: t('call.screen') })}</span>
                <span className="stage-allowed">{t('call.drawAllowed')}</span>
              </div>
              <div className="stage-video">
                <FrameView sid={sharer.screen} onEl={setScreenEl} contain />
                <Annotations wire={wire} shareKey={sharer.screen} video={screenEl} drawing={draw}
                  canClear={info.moderator || sharer.identity === me.id} sharerId={sharer.identity} conversationId={info.conversationId} baked={sharer.attributes.overlay === '1'} />
              </div>
            </section>
            <div className="tiles side">{people.map(tile)}</div>
          </>
        ) : (
          <div className="tiles grid">
            {sharer?.screen && (
              <button type="button" className="tile screen-tile" onClick={() => setView('presentation')} aria-label={t('call.shareOf', { name: sharer.name })}>
                <FrameView sid={sharer.screen} contain />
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

      <div role="toolbar" aria-label={t('call.controls')} className="call-controls">
        <button type="button" className={`ctl${mine?.mic ? '' : ' off'}`} aria-pressed={!!mine?.mic} aria-label={t('call.mic')} onClick={() => desktop('call_mic', { on: !mine?.mic })}>
          <Icon name={mine?.mic ? 'mic' : 'micOff'} size={20} /><span>{t(mine?.mic ? 'call.mic' : 'call.micOff')}</span>
        </button>
        <button type="button" className={`ctl${mine?.cam ? '' : ' off'}`} aria-pressed={!!mine?.cam} aria-label={t('call.cam')} onClick={() => currentDevices().then((d) => desktopOrThrow('call_cam', { on: !mine?.cam, device: d.camera })).catch(() => { setNotice(t('call.noCam')); setTimeout(() => setNotice(null), 6000); })}>
          <Icon name={mine?.cam ? 'video' : 'videoOff'} size={20} /><span>{t(mine?.cam ? 'call.cam' : 'call.camOff')}</span>
        </button>
        {(!info.guest || info.guest.screenshare) && (
          <button type="button" className={`ctl${sharing ? ' on' : ''}`} aria-pressed={sharing} onClick={() => toggleShare()}>
            <Icon name="screen" size={20} /><span>{t(sharing ? 'call.stopShare' : 'call.share')}</span>
          </button>
        )}
        <button type="button" className={`ctl${draw ? ' on' : ''}`} aria-pressed={draw} disabled={!sharer || (!!info.guest && !info.guest.draw)} onClick={() => setDrawing(!drawing)}>
          <Icon name="pen" size={20} /><span>{t('call.draw')}</span>
        </button>
        <button type="button" className={`ctl${hand ? ' on' : ''}`} aria-pressed={hand} onClick={() => wire.setAttrs({ hand: hand ? '0' : '1' })}>
          <Icon name="hand" size={20} /><span>{t(hand ? 'call.handDown' : 'call.hand')}</span>
        </button>
        <details className="menu">
          <summary className="ctl"><Icon name="smilePlus" size={20} /><span>{t('call.react')}</span></summary>
          <div className="menu-list up react-menu">
            {REACTIONS.map((e) => <button key={e} type="button" className="emoji-btn" aria-label={e} onClick={(ev) => { react(e); close(ev); }}>{e}</button>)}
          </div>
        </details>
        {info.canInvite && <button type="button" className="ctl" onClick={() => setInviting(true)}><Icon name="userPlus" size={20} /><span>{t('call.invite')}</span></button>}
        <button type="button" className={`ctl${chatOpen ? ' on' : ''}`} aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
          <Icon name="thread" size={20} /><span>{t('call.chat')}</span>
        </button>
        <details className="menu">
            <summary className="ctl"><Icon name="more" size={20} /><span>{t('call.more')}</span></summary>
            <div className="menu-list up call-more">
              <div className="section-label" style={{ padding: 0 }}>{t('call.devices')}</div>
              <Devices />
              {info.moderator && people.length > 1 && <>
                <div className="section-label" style={{ padding: 0 }}>{t('call.manage')}</div>
                {people.slice(1).map((p) => (
                  <div key={p.identity} className="row" style={{ gap: 4 }}>
                    <span className="grow ellipsis">{p.name}</span>
                    <button type="button" className="icon-btn" aria-label={t('call.muteOther', { name: p.name })} disabled={!p.mic}
                      onClick={() => moderateCall(info.callId, 'mute', p.identity).catch(() => {})}><Icon name="micOff" /></button>
                    <button type="button" className="icon-btn" aria-label={t('call.removeOther', { name: p.name })}
                      onClick={() => moderateCall(info.callId, 'remove', p.identity).catch(() => {})}><Icon name="x" /></button>
                  </div>
                ))}
              </>}
              {info.moderator && <button type="button" style={{ color: 'var(--danger)' }} onClick={() => moderateCall(info.callId, 'end').catch(() => {})}>{t('call.endAll')}</button>}
            </div>
          </details>
        <button type="button" className="ctl leave" onClick={leave}><Icon name="phoneOff" size={20} /><span>{t('call.leave')}</span></button>
      </div>
      {inviting && <InviteDialog conversationId={info.conversationId} room={title} callId={info.callId} onClose={() => setInviting(false)} />}
    </div>
  );
}

// A video track of the native call: the app hands out the newest frame as JPEG (8 bytes frame number first).
// The canvas fires 'resize' when the frame size changes, like a <video>, for the drawing overlay.
function FrameView({ sid, onEl, contain, mirror }: { sid: string; onEl?: (el: HTMLCanvasElement | null) => void; contain?: boolean; mirror?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    onEl?.(c);
    let stop = false, since = 0n;
    const next = async () => {
      const buf = await desktopOrThrow('call_frame', { sid, since: Number(since) }).catch(() => null);
      if (stop) return;
      if (buf instanceof ArrayBuffer && buf.byteLength > 8) {
        since = new DataView(buf).getBigUint64(0, true);
        const img = await createImageBitmap(new Blob([buf.slice(8)], { type: 'image/jpeg' })).catch(() => null);
        if (img && !stop) {
          const resized = c.width !== img.width || c.height !== img.height;
          if (resized) { c.width = img.width; c.height = img.height; }
          c.getContext('2d')!.drawImage(img, 0, 0);
          img.close();
          if (resized) c.dispatchEvent(new Event('resize'));
        }
      }
      setTimeout(next, 66);
    };
    next();
    return () => { stop = true; onEl?.(null); };
  }, [sid]); // eslint-disable-line react-hooks/exhaustive-deps
  return <canvas ref={ref} className={`${contain ? 'contain' : ''}${mirror ? ' mirror' : ''}`} />;
}
