'use client';
import { useRouter } from 'next/navigation';
import { inDesktop, openCall } from '@/lib/desktop';
import { useEffect, useState } from 'react';
import { startCall } from '@/app/(app)/calls';
import type { CallDto } from '@/lib/calls';
import { useT } from '../I18n';
import { useRealtime } from '../Realtime';
import { Icon } from '../ui';

// Running call of one conversation, live via the "call" event.
export function useLiveCall(conversationId: string, initial: CallDto | null) {
  const [c, setC] = useState(initial);
  useEffect(() => setC(initial), [initial]);
  useRealtime((e) => { if (e.type === 'call' && e.conversationId === conversationId) setC(e.call); });
  return c;
}

// mm:ss (h:mm:ss after an hour) since start, ticking every second.
export function useElapsed(since: string | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return '';
  const s = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000));
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0'), ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

// Phone / camera buttons in the conversation header. Groups and rooms offer "ring everyone".
export function CallButtons({ conversationId, ringable }: { conversationId: string; ringable: boolean }) {
  const t = useT();
  const router = useRouter();
  const [ringAll, setRingAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async (video: boolean) => {
    setBusy(true);
    try { openCall(`/call/${await startCall(conversationId, { video, ringAll })}?video=${video ? 1 : 0}`, (p) => router.push(p)); }
    finally { setBusy(false); }
  };
  return (
    <div className="row" style={{ gap: 8 }}>
      {ringable && <label className="check hide-narrow" style={{ fontSize: 12 }}><input type="checkbox" checked={ringAll} onChange={(e) => setRingAll(e.target.checked)} />{t('call.ringAll')}</label>}
      <button type="button" className="icon-btn boxed" aria-label={t('call.audio')} disabled={busy} onClick={() => go(false)}><Icon name="phone" size={18} /></button>
      <button type="button" className="icon-btn boxed" aria-label={t('call.video')} disabled={busy} onClick={() => go(true)}><Icon name="video" size={18} /></button>
    </div>
  );
}

// Green "Call läuft · 34:12 · Beitreten" banner above the log.
export function CallBanner({ conversationId, initial, me }: { conversationId: string; initial: CallDto | null; me: string }) {
  const t = useT();
  const c = useLiveCall(conversationId, initial);
  const elapsed = useElapsed(c?.startedAt ?? null);
  if (!c) return null;
  const inCall = c.participants.some((p) => p.id === me);
  return (
    <div className="call-banner" role="status">
      <span className="live-dot" aria-hidden="true" />
      <div className="grow" style={{ minWidth: 200 }}>
        <div style={{ fontWeight: 600 }}>{t('call.running')} · {elapsed}</div>
        {c.participants.length > 0 && <div className="call-banner-sub">{c.participants.map((p) => p.name).join(', ')}</div>}
      </div>
      {!inCall && <a href={`/call/${c.id}?video=0`} className="btn-live" onClick={(e) => { if (inDesktop()) { e.preventDefault(); openCall(`/call/${c.id}?video=0`, (p) => location.assign(p)); } }}><Icon name="phone" />{t('call.join')}</a>}
    </div>
  );
}
