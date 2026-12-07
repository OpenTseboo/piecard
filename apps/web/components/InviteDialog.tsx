'use client';
import { useEffect, useRef, useState } from 'react';
import { createInvite, inviteByMail, revokeInvite, type InviteResult } from '@/app/(app)/guests';
import { useT } from './I18n';
import { Icon } from './ui';

// "Externe einladen": a guest link with its rights, or personal one-time links by mail.
// ponytail: the dialog offers every validity; the server caps it by the workspace policy.
export function InviteDialog({ conversationId, room, callId, onClose }: { conversationId: string; room: string; callId?: string; onClose: () => void }) {
  const t = useT();
  const dlg = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'link' | 'mail'>('link');
  const [scope, setScope] = useState<'call' | 'room'>('call');
  const [res, setRes] = useState<InviteResult | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { dlg.current?.showModal(); }, []);

  const submit = async (form: FormData) => {
    setBusy(true);
    try {
      if (tab === 'link') setRes(await createInvite(conversationId, form));
      else { const r = await inviteByMail(conversationId, form); setSent('error' in r ? t('glink.emailsError') : t('glink.sent', { n: r.sent })); }
    } finally { setBusy(false); }
  };
  const link = res && !('error' in res) ? res : null;
  const sw = (name: string, label: 'glink.waitingRoom' | 'glink.draw' | 'glink.screen' | 'glink.passcode', hint: 'glink.waitingRoomHint' | 'glink.drawHint' | 'glink.screenHint' | 'glink.passcodeHint', on: boolean) => (
    <label className="switch-row">
      <span className="grow"><b>{t(label)}</b><span className="faint">{t(hint)}</span></span>
      <input type="checkbox" role="switch" name={name} defaultChecked={on} />
    </label>
  );

  return (
    <dialog ref={dlg} className="search-dialog invite-dialog" aria-labelledby="inv-title" onClose={onClose}>
      <div className="row" style={{ alignItems: 'flex-start', padding: '22px 24px 8px' }}>
        <div className="grow">
          <h2 id="inv-title" style={{ margin: 0, fontSize: 20 }}>{t('glink.title')}</h2>
          <div className="muted" style={{ marginTop: 4 }}>{t('glink.subtitle')}</div>
        </div>
        <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={() => dlg.current?.close()}><Icon name="x" /></button>
      </div>
      {link ? (
        <div className="stack" style={{ padding: '20px 24px' }}>
          <label className="field">{t('glink.tabLink')}
            <span className="row" style={{ gap: 8 }}>
              <input readOnly value={link.url} className="grow" onFocus={(e) => e.target.select()} />
              <button type="button" className="btn primary" onClick={() => navigator.clipboard.writeText(link.url).then(() => setCopied(true))}>{t(copied ? 'glink.copied' : 'glink.copy')}</button>
            </span>
          </label>
          {link.passcode && <div className="notice">{t('glink.passcodeIs', { code: link.passcode })}</div>}
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn small" style={{ color: 'var(--danger)' }} onClick={() => revokeInvite(link.id).then(() => dlg.current?.close())}>{t('glink.revoke')}</button>
            <span className="grow faint" style={{ fontSize: 13 }}>{link.expiresAt ? t('glink.expires', { date: new Date(link.expiresAt).toLocaleString() }) : t('glink.never')}</span>
            <button type="button" className="btn primary" onClick={() => dlg.current?.close()}>{t('glink.done')}</button>
          </div>
        </div>
      ) : (
        <form action={submit} className="stack" style={{ padding: '12px 24px 20px' }}>
          <div role="tablist" className="seg">
            {(['link', 'mail'] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} aria-pressed={tab === k} style={{ flex: 1 }} onClick={() => setTab(k)}>{t(k === 'link' ? 'glink.tabLink' : 'glink.tabMail')}</button>
            ))}
          </div>
          {tab === 'mail' && <label className="field">{t('glink.emails')}<textarea name="emails" rows={3} required /><span className="faint" style={{ fontWeight: 400 }}>{t('glink.emailsHint')}</span></label>}
          <fieldset className="scope-cards">
            {(['call', 'room'] as const).map((k) => (
              <label key={k} className={`card${scope === k ? ' on' : ''}`}>
                <span className="row" style={{ gap: 8 }}><input type="radio" name="scope" value={k} checked={scope === k} onChange={() => setScope(k)} /><b>{t(k === 'call' ? 'glink.scopeCall' : 'glink.scopeRoom')}</b></span>
                <span className="faint" style={{ fontSize: 13 }}>{k === 'call' ? t('glink.scopeCallHint') : t('glink.scopeRoomHint', { room })}</span>
              </label>
            ))}
          </fieldset>
          <div className="row" style={{ gap: 12, alignItems: 'stretch' }}>
            <label className="field grow">{t('glink.validity')}
              <select name="validity" defaultValue="24h">
                {callId && <option value="call">{t('glink.vCall')}</option>}
                <option value="24h">{t('glink.v24h')}</option>
                <option value="7d">{t('glink.v7d')}</option>
                <option value="revoked">{t('glink.vRevoked')}</option>
              </select>
            </label>
            {tab === 'link' && (
              <label className="field grow">{t('glink.maxUses')}
                <select name="maxUses" defaultValue="5"><option value="1">1</option><option value="5">5</option><option value="0">{t('glink.unlimited')}</option></select>
              </label>
            )}
          </div>
          {callId && <input type="hidden" name="callId" value={callId} />}
          {sw('waitingRoom', 'glink.waitingRoom', 'glink.waitingRoomHint', true)}
          {sw('allowDraw', 'glink.draw', 'glink.drawHint', true)}
          {sw('allowScreenshare', 'glink.screen', 'glink.screenHint', false)}
          {sw('passcode', 'glink.passcode', 'glink.passcodeHint', false)}
          {res && 'error' in res && <div className="notice error" role="alert">{t('error.generic')}</div>}
          {sent && <div className="notice" role="status">{sent}</div>}
          <button className="btn primary" disabled={busy}>{t(tab === 'link' ? 'glink.create' : 'glink.send')}</button>
        </form>
      )}
    </dialog>
  );
}

export function InviteButton({ conversationId, room }: { conversationId: string; room: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn small" aria-label={t('glink.open')} onClick={() => setOpen(true)}><Icon name="userPlus" /><span className="hide-narrow">{t('glink.open')}</span></button>
    {open && <InviteDialog conversationId={conversationId} room={room} onClose={() => setOpen(false)} />}
  </>;
}

export function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  return <button type="button" className="btn small" onClick={() => navigator.clipboard.writeText(text).then(() => setDone(true))}>{t(done ? 'glink.copied' : 'glink.copy')}</button>;
}
