'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { dialPhone, type PhoneCallRow } from '@/app/(app)/phone';
import { matchContact } from '@/lib/phone';
import { useT } from '../I18n';
import { Icon } from '../ui';
import { Dialpad } from './Dialpad';
import { History } from './History';

type Contact = { id: string; name: string; numbers: { number: string; label: string }[] };

// The phone page: history and dialpad side by side, on narrow screens as two tabs. Dialing stores the room token like
// PhoneIncoming does (the call page cannot fetch it twice) and opens /phone/call/<id>.
export function PhoneDial({ initial, contacts }: { initial: PhoneCallRow[]; contacts: Contact[] }) {
  const t = useT();
  const router = useRouter();
  const [tab, setTab] = useState<'history' | 'dial'>('history');
  const [number, setNumber] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const match = matchContact(contacts, number);

  const call = async (raw: string) => {
    if (busy || !raw.trim()) return;
    setBusy(true); setError('');
    try {
      const r = await dialPhone(raw);
      if ('error' in r) return setError(t(`phone.err.${r.error}`));
      sessionStorage.setItem('pc.phone.' + r.id, JSON.stringify({ url: r.url, token: r.token }));
      router.push(`/phone/call/${r.id}`);
    } catch { setError(t('phone.err.failed')); } finally { setBusy(false); }
  };

  return (
    <div className="phone-page" data-tab={tab}>
      <nav className="tabs mobile-only" aria-label={t('phone.title')} style={{ alignSelf: 'stretch' }}>
        <a href="#" aria-current={tab === 'history' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setTab('history'); }}>{t('phone.tabHistory')}</a>
        <a href="#" aria-current={tab === 'dial' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setTab('dial'); }}>{t('phone.keypad')}</a>
      </nav>
      <History initial={initial} onCall={(remote) => call(remote)} />
      <section className="phone-dial" aria-label={t('phone.keypad')}>
        <div className="phone-number">
          <input value={number} aria-label={t('phone.dialNumber')} inputMode="tel" autoComplete="off" onChange={(e) => { setNumber(e.target.value.slice(0, 30)); setError(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') call(number); }} />
          <button type="button" className="icon-btn" aria-label={t('phone.backspace')} onClick={() => setNumber((n) => n.slice(0, -1))}><Icon name="back" /></button>
        </div>
        <p className="phone-error" role="alert">{error}</p>
        {match && <button type="button" className="chip phone-match" onClick={() => setNumber(match.number)}>{match.contact.name} · {match.contact.numbers.find((n) => n.number === match.number)?.label}</button>}
        <Dialpad onDigit={(d) => setNumber((n) => (n + d).slice(0, 30))} label={t('phone.keypad')} />
        <button type="button" className="btn-call live" style={{ alignSelf: 'center', width: 220 }} disabled={busy} onClick={() => call(number)}><Icon name="phone" />{t('phone.call')}</button>
      </section>
    </div>
  );
}
