'use client';
// The call page inside the Linux desktop app: its webview (WebKitGTK) has no WebRTC, so the app joins the call
// itself (apps/desktop/src-tauri/src/call.rs, LiveKit Rust SDK) and this page only draws people and controls.
// ponytail: audio only; camera, screen share, drawing and reactions need the browser engines (Windows, macOS, browsers).
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { leaveCall, moderateCall, type joinInfo } from '@/app/(app)/calls';
import { admitGuest } from '@/app/(app)/guests';
import { desktop, desktopOrThrow } from '@/lib/desktop';
import type { ReadState } from '@/lib/chat';
import type { Kind } from '@/lib/permissions';
import type { Knock, MessageDto } from '@/lib/redis';
import { Conversation } from '../Conversation';
import { InviteDialog } from '../InviteDialog';
import { useT } from '../I18n';
import { socketUrl, useRealtime } from '../Realtime';
import { Avatar, Icon } from '../ui';
import { useElapsed } from './CallBanner';

type Info = NonNullable<Awaited<ReturnType<typeof joinInfo>>>;
type Person = { identity: string; name: string; attributes: Record<string, string>; speaking: boolean; mic: boolean };
type Snap = { status: 'connecting' | 'failed' | 'full'; error?: string } | { status: 'ended'; reason: string } | { status: 'live'; people: Person[] };

const ENDED = { RoomDeleted: 'call.ended', ParticipantRemoved: 'call.removed', ClientInitiated: 'call.ended' } as Record<string, string>;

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
  const elapsed = useElapsed(info.startedAt);
  const exit = info.guest && !info.guest.room ? '/j/done' : `/c/${info.conversationId}`;

  useEffect(() => {
    let since = 0, stop = false;
    desktopOrThrow('call_join', { url: socketUrl(info.url), token: info.token, key: info.key })
      .catch((e) => { if (!stop) { stop = true; setSnap({ status: 'failed', error: String(e) }); } });
    // ponytail: polls the app's call state at 4 Hz, like the overlay strokes; events if it ever shows up in profiles.
    const poll = async () => {
      const r = await desktop('call_state', { since }) as [number, Snap] | null;
      if (stop) return;
      if (r) { since = r[0]; setSnap(r[1]); }
      setTimeout(poll, 250);
    };
    poll();
    return () => { stop = true; desktop('call_leave'); };
  }, [info.url, info.token, info.key]);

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
            <Link className="btn primary" href={exit}>{t('call.toChat')}</Link>
          </div>
        )}
      </main>
    );
  }

  const people = snap.people;
  const mine = people[0];
  const hand = mine?.attributes.hand === '1';
  const ringing = people.length === 1 && (kind === 'dm' || kind === 'group_dm') && Date.now() - new Date(info.startedAt).getTime() < 45_000;
  const leave = async () => { await desktop('call_leave'); await leaveCall(info.callId).catch(() => {}); router.push(exit); };
  const answer = (id: string, yes: boolean) => {
    setKnocks((l) => l.filter((k) => k.id !== id));
    admitGuest(info.callId, id, yes).catch(() => {});
  };

  return (
    <div className="call">
      <header className="call-head">
        <Link href={exit} onClick={() => { desktop('call_leave'); leaveCall(info.callId).catch(() => {}); }} className="icon-btn raised" aria-label={t('call.back')}><Icon name="back" /></Link>
        <div className="grow" style={{ minWidth: 220 }}>
          <h1>{title}</h1>
          <div className="muted" style={{ fontSize: 13 }}>
            {elapsed} · {people.length === 1 ? t('call.people1') : t('call.people', { n: people.length })}
            {ringing && <> · {t('call.ringing')}</>}
          </div>
        </div>
        <span className="e2ee-badge"><Icon name="lock" size={13} />{t('call.e2ee')}</span>
      </header>

      {(notice || knocks.length > 0) && (
        <div className="call-notices">
          {knocks.map((k) => (
            <div key={k.id} className="notice row knock" role="alertdialog" aria-label={k.name} style={{ gap: 8 }}>
              <span className="grow">{t('knock.waiting', { name: k.company ? `${k.name} (${k.company})` : k.name, link: k.link })}</span>
              <button className="btn small" onClick={() => answer(k.id, false)}>{t('knock.decline')}</button>
              <button className="btn small live" onClick={() => answer(k.id, true)}>{t('knock.admit')}</button>
            </div>
          ))}
          {notice && <div className="notice" role="status">{notice}</div>}
        </div>
      )}

      <div className="call-body">
        <div className="tiles grid">
          {people.map((p) => (
            <div key={p.identity} className={`tile${p.speaking ? ' speaking' : ''}`}>
              <div className="tile-avatar"><Avatar id={p.identity} name={p.name || '?'} size={64} /></div>
              <div className="tile-label">
                {!p.mic && <span aria-label={t('call.muted')} title={t('call.muted')}><Icon name="micOff" size={13} /></span>}
                <span className="ellipsis">{p.identity === me.id ? t('call.you', { name: p.name || '?' }) : p.name || '?'}</span>
                {p.attributes.guest === '1' && <span className="guest-badge">{p.attributes.company ? t('guest.badge', { company: p.attributes.company }) : t('draw.guest')}</span>}
              </div>
              {p.attributes.hand === '1' && <span className="tile-hand" role="img" aria-label={t('call.handRaised')}>✋</span>}
            </div>
          ))}
        </div>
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
        <button type="button" className={`ctl${hand ? ' on' : ''}`} aria-pressed={hand} onClick={() => desktop('call_attrs', { attrs: { hand: hand ? '0' : '1' } })}>
          <Icon name="hand" size={20} /><span>{t(hand ? 'call.handDown' : 'call.hand')}</span>
        </button>
        {info.canInvite && <button type="button" className="ctl" onClick={() => setInviting(true)}><Icon name="userPlus" size={20} /><span>{t('call.invite')}</span></button>}
        <button type="button" className={`ctl${chatOpen ? ' on' : ''}`} aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
          <Icon name="thread" size={20} /><span>{t('call.chat')}</span>
        </button>
        {info.moderator && (
          <details className="menu">
            <summary className="ctl"><Icon name="more" size={20} /><span>{t('call.more')}</span></summary>
            <div className="menu-list up call-more">
              {people.length > 1 && <>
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
              <button type="button" style={{ color: 'var(--danger)' }} onClick={() => moderateCall(info.callId, 'end').catch(() => {})}>{t('call.endAll')}</button>
            </div>
          </details>
        )}
        <button type="button" className="ctl leave" onClick={leave}><Icon name="phoneOff" size={20} /><span>{t('call.leave')}</span></button>
      </div>
      {inviting && <InviteDialog conversationId={info.conversationId} room={title} callId={info.callId} onClose={() => setInviting(false)} />}
    </div>
  );
}
