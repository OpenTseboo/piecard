'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { useT } from '@/components/I18n';
import { Avatar, Icon } from '@/components/ui';
import { desktop, inDesktop } from '@/lib/desktop';

// Shown only by the desktop app: the incoming call in a small always-on-top window in the screen corner,
// while the app is in the background. The main window rings and acts on the buttons (IncomingCall).
// Windows/macOS pass the button through the app; on Linux this runs in a process without Tauri IPC,
// which reads the button from the URL fragment.
function Ring() {
  const t = useT();
  const q = useSearchParams();
  const act = (a: 'video' | 'audio' | 'decline') => { if (inDesktop()) desktop('ring_answer', { action: a }); else location.hash = a; };
  const phone = q.get('phone');
  if (phone) {
    const sub = [q.get('company'), q.get('number') !== q.get('name') ? q.get('number') : null].filter(Boolean).join(' · ');
    return (
      <div className="ring-popup phone" role="alertdialog" aria-label={t('incoming.label')}>
        <div className="row" style={{ gap: 14 }}>
          <div className="incoming-ring" style={{ width: 64, height: 64 }}><Avatar id={q.get('id') ?? ''} name={q.get('name') ?? '?'} size={48} /></div>
          <div style={{ minWidth: 0 }}>
            <span className="phone-badge"><Icon name="phone" size={13} />{t('phone.badge')}</span>
            <h2 style={{ margin: '4px 0 0', fontSize: 18, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{q.get('name')}</h2>
            {sub && <div style={{ color: 'var(--text-2)', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div>}
          </div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn-call danger" onClick={() => act('decline')}><Icon name="phoneOff" />{t('incoming.decline')}</button>
          <button type="button" className="btn-call live" onClick={() => act('audio')}><Icon name="phone" />{t('incoming.accept')}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="ring-popup" role="alertdialog" aria-label={t('incoming.label')}>
      <div className="row" style={{ gap: 14 }}>
        <div className="incoming-ring" style={{ width: 64, height: 64 }}><Avatar id={q.get('id') ?? ''} name={q.get('name') ?? '?'} size={48} /></div>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 18, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{q.get('name')}</h2>
          <div style={{ color: 'var(--text-2)', fontSize: 13 }}>{t('incoming.from', { kind: q.get('video') ? 'Video' : 'Audio' })}{q.get('title') ? ` · ${q.get('title')}` : ''}</div>
        </div>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn-call danger" onClick={() => act('decline')}><Icon name="phoneOff" />{t('incoming.decline')}</button>
        <button type="button" className="btn-call" onClick={() => act('audio')}><Icon name="phone" /></button>
        <button type="button" className="btn-call live" onClick={() => act('video')}><Icon name="video" />{t('incoming.accept')}</button>
      </div>
    </div>
  );
}

export default function RingPage() {
  return <>
    <style>{'html,body{background:transparent!important;overflow:hidden;margin:0}'}</style>
    <Suspense><Ring /></Suspense>
  </>;
}
