'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/components/I18n';
import { Avatar, Icon, initials, Logo } from '@/components/ui';
import { inDesktop } from '@/lib/desktop';
import { cancelKnock, guestStatus, joinAsGuest } from '../actions';

type Props = {
  token: string; waiting: boolean; canJoin: boolean; inviter: string; workspace: string; room: string;
  present: { id: string; name: string }[]; scope: 'call' | 'room'; waitingRoom: boolean; passcode: boolean;
};

// Camera preview, name, "Beitritt anfragen", then the waiting room until a moderator answers.
// ponytail: no background blur yet (the design shows the button), add with LiveKit's track processors.
export function GuestJoin(p: Props) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [mic, setMic] = useState(true);
  const [cam, setCam] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [audio, setAudio] = useState('');
  const [videoId, setVideoId] = useState('');
  const [name, setName] = useState('');
  const [state, setState] = useState<'form' | 'waiting' | 'declined' | 'expired'>(p.waiting ? 'waiting' : 'form');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Preview follows the camera switch and the chosen devices.
  useEffect(() => {
    let off = false;
    navigator.mediaDevices?.getUserMedia({ video: cam && (videoId ? { deviceId: videoId } : true), audio: audio ? { deviceId: audio } : true })
      .then(async (s) => {
        if (off) return s.getTracks().forEach((x) => x.stop());
        stream.current = s;
        if (video.current) video.current.srcObject = cam ? s : null;
        setDevices(await navigator.mediaDevices.enumerateDevices());
      }).catch(() => {});
    return () => { off = true; stream.current?.getTracks().forEach((x) => x.stop()); };
  }, [cam, audio, videoId]);

  const go = (to: string) => {
    stream.current?.getTracks().forEach((x) => x.stop());
    sessionStorage.setItem('pc.media', JSON.stringify({ mic, audio: audio || undefined, video: videoId || undefined }));
    location.href = to.startsWith('/call/') ? `${to}?video=${cam ? 1 : 0}` : to;
  };

  useEffect(() => {
    if (state !== 'waiting') return;
    const iv = setInterval(async () => {
      const s = await guestStatus().catch(() => null);
      if (s?.state === 'admitted') go(s.to);
      else if (s && s.state !== 'waiting') setState(s.state === 'expired' ? 'expired' : 'declined');
    }, 2000);
    return () => clearInterval(iv);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (form: FormData) => {
    setBusy(true); setError(null);
    const r = await joinAsGuest(p.token, form).catch(() => ({ error: t('error.generic') }));
    setBusy(false);
    if ('error' in r) return setError(r.error);
    if (r.waiting) setState('waiting'); else go(r.to);
  };
  // "Open in PieCard" for desktop browsers; set after mount (needs location and the pointer type).
  const [appLink, setAppLink] = useState<string | null>(null);
  useEffect(() => {
    if (!inDesktop() && matchMedia('(pointer: fine)').matches) setAppLink(`piecard://join/${location.pathname.split('/')[2]}?domain=${location.host}`);
  }, []);
  const names = p.present.map((x) => x.name.split(' ')[0]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} & ${names.at(-1)}` : names[0];

  return (
    <div className="guest-page">
      <header className="guest-head"><Logo size={26} /><b>PieCard</b><span className="grow" /><span className="muted" style={{ fontSize: 13 }}>{t('join.header')}</span>{appLink && <a href={appLink} style={{ fontSize: 13, marginLeft: 12 }}>{t('join.openApp')}</a>}</header>
      <main className="guest-main">
        <div className="guest-preview">
          <div className="guest-video">
            {cam ? <video ref={video} autoPlay muted playsInline className="mirror" /> : <span className="avatar-xl">{initials(name)}</span>}
            <div className="guest-toggles">
              <button type="button" className={`ctl${mic ? '' : ' off'}`} aria-pressed={mic} aria-label={t('call.mic')} onClick={() => setMic(!mic)}><Icon name={mic ? 'mic' : 'micOff'} size={20} /></button>
              <button type="button" className={`ctl${cam ? '' : ' off'}`} aria-pressed={cam} aria-label={t('call.cam')} onClick={() => setCam(!cam)}><Icon name={cam ? 'video' : 'videoOff'} size={20} /></button>
            </div>
          </div>
          <div className="row" style={{ gap: 10 }}>
            {([['audioinput', 'call.micDevice', audio, setAudio], ['videoinput', 'call.camDevice', videoId, setVideoId]] as const).map(([k, label, v, set]) => (
              <label key={k} className="field grow">{t(label)}
                <select value={v} onChange={(e) => set(e.target.value)}>
                  {devices.filter((d) => d.kind === k).map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId.slice(0, 8)}</option>)}
                </select>
              </label>
            ))}
          </div>
        </div>

        <div className="stack guest-panel">
          <div>
            <div className="guest-from">{t('join.invitedBy', { name: p.inviter, workspace: p.workspace })}</div>
            <h1>{t('join.title', { room: p.room })}</h1>
          </div>
          {p.present.length > 0 ? (
            <div className="row" style={{ gap: 10 }}>
              <span className="avatars">{p.present.slice(0, 4).map((x) => <Avatar key={x.id} id={x.id} name={x.name} size={30} />)}</span>
              <span className="muted">{t(names.length > 1 ? 'join.present' : 'join.present1', { names: list })}</span>
            </div>
          ) : <div className="muted">{t('join.noCall')}</div>}

          {state === 'form' && (
            <form action={submit} className="stack">
              <label className="field">{t('join.name')}<input name="name" required minLength={2} maxLength={60} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>
              <label className="field">{t('join.company')}<input name="company" maxLength={60} autoComplete="organization" /></label>
              {p.scope === 'room' && <label className="field">{t('join.email')}<input name="email" type="email" required autoComplete="email" /><span className="faint" style={{ fontWeight: 400 }}>{t('join.emailHint')}</span></label>}
              {p.passcode && <label className="field">{t('join.passcode')}<input name="passcode" inputMode="numeric" pattern="\d{6}" maxLength={6} required autoComplete="off" /></label>}
              {error && <div className="notice error" role="alert">{error}</div>}
              <button className="btn primary big" disabled={busy || !p.canJoin}>{t(p.waitingRoom ? 'join.request' : 'join.enter')}</button>
              <p className="faint" style={{ margin: 0, fontSize: 13 }}>{t(p.scope === 'room' ? 'join.noteRoom' : 'join.noteCall')}</p>
            </form>
          )}
          {state === 'waiting' && (
            <div className="card" role="status">
              <b>{t('join.waiting')}</b>
              <span className="muted">{t('join.notified', { name: p.inviter })}</span>
              <button type="button" className="btn" onClick={async () => { await cancelKnock(); setState('form'); }}>{t('join.cancel')}</button>
            </div>
          )}
          {(state === 'declined' || state === 'expired') && <div className="notice" role="alert">{t(state === 'declined' ? 'join.declined' : 'join.expired')}</div>}
        </div>
      </main>
    </div>
  );
}
