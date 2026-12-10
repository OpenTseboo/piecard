'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { deleteSipAccount, reconnectSip, saveSipAccount, testCall, type SipAccountDto } from '@/app/(app)/phone';
import { saveSounds } from '@/app/(app)/sounds';
import { BUILTIN, type Sounds } from '@/lib/sounds';
import { useT } from '../I18n';
import { Group, Row, Switch } from '../SettingsUi';
import { toast } from '../Toast';
import { playTone } from '../tones';
import { Icon } from '../ui';

const META = { nordlicht: 'tone.metaNordlicht', glas: 'tone.metaGlas', puls: 'tone.metaPuls', welle: 'tone.metaWelle', retro: 'tone.metaRetro', klassik: 'phone.toneMetaKlassik' } as const;
const EASYBELL = { server: 'pbx.easybell.de', domain: 'sip.easybell.de', transport: 'tls' } as const;

export function PhoneStatus({ account, status }: { account: SipAccountDto | null; status: 'registered' | 'rejected' | 'unregistered' }) {
  const t = useT();
  const router = useRouter();
  const run = (f: () => Promise<string | void>) => f().then((m) => { if (m) toast(m); router.refresh(); }, () => toast(t('common.saveFailed'), true));
  const key = !account ? 'None' : status === 'registered' ? 'Registered' : status === 'rejected' ? 'Rejected' : 'Unregistered';
  const hint = !account ? t('phone.noneHint') : status === 'registered'
    ? t('phone.reachable', { number: account.number, transport: account.transport === 'tls' ? t('phone.tlsEncrypted') : account.transport.toUpperCase() })
    : t(status === 'rejected' ? 'phone.rejectedHint' : 'phone.unregisteredHint');
  return (
    <section className="set-group">
      <div className="set-row" role="status">
        <span className="dot" style={{ background: status === 'registered' && account ? 'var(--live)' : 'var(--danger)' }} />
        <div className="set-label"><b>{t(`phone.status${key}` as 'phone.statusNone', { server: account?.server ?? '' })}</b><span className="faint">{hint}</span></div>
        {account && (
          <div className="set-control">
            <button type="button" className="btn small" onClick={() => run(async () => {
              const r = await testCall();
              return 'error' in r ? t('phone.testCallFailed') : t('phone.testCallStarted');
            })}>{t('phone.testCall')}</button>
            <button type="button" className="btn small" onClick={() => run(async () => { await reconnectSip(); return t('phone.reconnected'); })}>{t('phone.reconnect')}</button>
          </div>
        )}
      </div>
    </section>
  );
}

// The password is never sent to the page: empty means "keep" (placeholder "gespeichert").
export function AccountForm({ account }: { account: SipAccountDto | null }) {
  const t = useT();
  const router = useRouter();
  const [f, setF] = useState({
    provider: account?.provider ?? 'easybell', server: account?.server ?? EASYBELL.server, domain: account?.domain ?? EASYBELL.domain,
    username: account?.username ?? '', password: '', displayName: account?.displayName ?? '', number: account?.number ?? '',
    transport: account?.transport ?? 'tls', clir: account?.clir ?? false, allowPremium: account?.allowPremium ?? false,
  });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const easybell = f.provider === 'easybell';
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    saveSipAccount(f).then((r) => {
      if (r === 'invalid') return toast(t('phone.invalid'), true);
      set({ password: '' });
      router.refresh();
      toast(r === 'sync' ? t('phone.syncFailed') : t('appearance.saved'), r === 'sync');
    }, () => toast(t('common.saveFailed'), true));
  };
  return (
    <form onSubmit={submit}>
      <Group title={t('phone.account')} footer={
        <>
          <button className="btn primary">{t('common.save')}</button>
          {account && <button type="button" className="btn" style={{ color: 'var(--danger)' }} onClick={() => confirm(t('phone.confirmDelete')) && deleteSipAccount().then(() => router.refresh(), () => toast(t('common.saveFailed'), true))}>{t('phone.delete')}</button>}
        </>
      }>
        <Row label={t('phone.provider')}>
          <div className="seg" role="group" aria-label={t('phone.provider')}>
            {(['easybell', 'custom'] as const).map((p) => (
              <button key={p} type="button" aria-pressed={f.provider === p} onClick={() => set(p === 'easybell' ? { provider: p, ...EASYBELL } : { provider: p })}>
                {t(p === 'easybell' ? 'phone.providerEasybell' : 'phone.providerCustom')}
              </button>
            ))}
          </div>
        </Row>
        <Row label={t('phone.server')} hint={easybell ? t('phone.serverAuto') : undefined} htmlFor="sip-server">
          <input id="sip-server" className="field-input" required value={f.server} onChange={(e) => set({ server: e.target.value })} />
        </Row>
        <Row label={t('phone.domain')} hint={t('phone.domainHint')} htmlFor="sip-domain">
          <input id="sip-domain" className="field-input" value={f.domain} onChange={(e) => set({ domain: e.target.value })} />
        </Row>
        <Row label={t('phone.username')} htmlFor="sip-user">
          <input id="sip-user" className="field-input" required autoComplete="off" value={f.username} onChange={(e) => set({ username: e.target.value })} />
        </Row>
        <Row label={t('phone.password')} htmlFor="sip-pass">
          <input id="sip-pass" className="field-input" type="password" autoComplete="new-password" required={!account} value={f.password}
            placeholder={account?.hasPassword ? t('phone.passwordSaved') : ''} onChange={(e) => set({ password: e.target.value })} />
        </Row>
        <Row label={t('phone.displayName')} hint={t('phone.displayNameHint')} htmlFor="sip-name">
          <input id="sip-name" className="field-input" required maxLength={80} value={f.displayName} onChange={(e) => set({ displayName: e.target.value })} />
        </Row>
        <Row label={t('phone.number')} hint={t('phone.numberHint')} htmlFor="sip-number">
          <input id="sip-number" className="field-input" type="tel" required value={f.number} onChange={(e) => set({ number: e.target.value })} />
        </Row>
        <Row label={t('phone.transport')}>
          <div className="seg" role="group" aria-label={t('phone.transport')}>
            {(['tls', 'udp', 'tcp'] as const).map((x) => (
              <button key={x} type="button" aria-pressed={f.transport === x} onClick={() => set({ transport: x })}>{x.toUpperCase()}</button>
            ))}
          </div>
        </Row>
        {easybell
          ? <Row label={t('phone.clir')} hint={t('phone.clirEasybell')} />
          : <Row label={t('phone.clir')} hint={t('phone.clirHint')} htmlFor="sip-clir"><Switch id="sip-clir" checked={f.clir} onChange={(clir) => set({ clir })} /></Row>}
        <Row label={t('phone.premium')} hint={t('phone.premiumHint')} htmlFor="sip-premium"><Switch id="sip-premium" checked={f.allowPremium} onChange={(allowPremium) => set({ allowPremium })} /></Row>
      </Group>
    </form>
  );
}

type Tone = { id: string; name: string };

// phoneTone and the four switches live in the user's sounds; saved right away like in Sounds settings.
export function PhoneSounds({ initial, tones }: { initial: Sounds; tones: Tone[] }) {
  const t = useT();
  const [s, setS] = useState(initial);
  useEffect(() => setS(initial), [initial]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = (next: Sounds) => { setS(next); clearTimeout(timer.current); timer.current = setTimeout(() => saveSounds(next).then(() => toast(t('appearance.saved')), () => toast(t('common.saveFailed'), true)), 300); };
  const [playing, setPlaying] = useState<string | null>(null);
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  const preview = (id: string) => {
    stop.current();
    if (playing === id) return setPlaying(null);
    setPlaying(id);
    stop.current = playTone(id, s.volume, false);
    setTimeout(() => setPlaying((p) => (p === id ? null : p)), 8000);
  };
  // Klassik first: it is the phone default.
  const all = [...['klassik', ...BUILTIN.filter((x) => x !== 'klassik')].map((id) => ({ id, name: t(`tone.${id}` as 'tone.klassik'), meta: t(META[id as keyof typeof META]) })), ...tones.map((x) => ({ id: x.id, name: x.name, meta: '' }))];
  const sw = (k: 'phoneDnd' | 'phoneWaiting' | 'phoneAllDevices' | 'phoneUnknownSilent', label: string, hint: string) => (
    <Row label={label} hint={hint} htmlFor={k}><Switch id={k} checked={s[k]} onChange={(on) => save({ ...s, [k]: on })} /></Row>
  );
  return (
    <>
      <Group title={t('phone.tone')} hint={t('phone.toneHint')} footer={<Link href="/settings/sounds">{t('phone.toneChange')}</Link>}>
        <div className="tone-grid set-pad" role="radiogroup" aria-label={t('phone.tone')}>
          {all.map((x) => (
            <label key={x.id} className={`tone-card${s.phoneTone === x.id ? ' on' : ''}`}>
              <input type="radio" name="phoneTone" checked={s.phoneTone === x.id} onChange={() => save({ ...s, phoneTone: x.id })} />
              <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><b className="ellipsis">{x.name}</b>{x.meta && <span className="faint" style={{ fontSize: 12 }}>{x.meta}</span>}</span>
              <button type="button" className="play-btn" aria-pressed={playing === x.id} aria-label={t(playing === x.id ? 'sounds.stop' : 'sounds.play', { name: x.name })}
                onClick={(ev) => { ev.preventDefault(); preview(x.id); }}><Icon name={playing === x.id ? 'pause' : 'play'} size={14} /></button>
            </label>
          ))}
        </div>
        <p className="faint set-pad" style={{ fontSize: 12 }}>{t('phone.toneNote')}</p>
      </Group>
      <Group title={t('phone.behaviour')}>
        {sw('phoneDnd', t('phone.dnd'), t('phone.dndHint'))}
        {sw('phoneWaiting', t('phone.waiting'), t('phone.waitingHint'))}
        {sw('phoneAllDevices', t('phone.allDevices'), t('phone.allDevicesHint'))}
        {sw('phoneUnknownSilent', t('phone.unknownSilent'), t('phone.unknownSilentHint'))}
      </Group>
    </>
  );
}
