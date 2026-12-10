'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { PhoneCallRow } from '@/app/(app)/phone';
import { matchContact } from '@/lib/phone';
import { useT } from '../I18n';
import { Icon } from '../ui';
import { ContactForm } from './ContactForm';
import { Dialpad } from './Dialpad';
import { History } from './History';
import { useDial } from './useDial';

type Contact = { id: string; name: string; numbers: { number: string; label: string }[] };

// The phone page: history and dialpad side by side, on narrow screens as tabs (Kontakte is its own page).
export function PhoneDial({ initial, contacts }: { initial: PhoneCallRow[]; contacts: Contact[] }) {
  const t = useT();
  const router = useRouter();
  const [tab, setTab] = useState<'history' | 'dial'>('history');
  const [number, setNumber] = useState('');
  const { call, busy, error, setError } = useDial();
  const [save, setSave] = useState<string | null>(null); // unknown number to save as a contact
  const [version, setVersion] = useState(0); // bumps History's reload after saving
  const match = matchContact(contacts, number);

  return (
    <div className="phone-page" data-tab={tab}>
      <nav className="tabs mobile-only" aria-label={t('phone.title')} style={{ alignSelf: 'stretch' }}>
        <a href="#" aria-current={tab === 'history' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setTab('history'); }}>{t('phone.tabHistory')}</a>
        <a href="#" aria-current={tab === 'dial' ? 'page' : undefined} onClick={(e) => { e.preventDefault(); setTab('dial'); }}>{t('phone.keypad')}</a>
        <Link href="/phone/contacts">{t('phone.contacts')}</Link>
      </nav>
      <History initial={initial} version={version} onCall={(remote) => call(remote)} onSave={setSave} />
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
      {save && <ContactForm initial={{ numbers: [{ number: save, label: 'Mobil' }] }} onClose={() => setSave(null)} onSaved={() => { setSave(null); setVersion((v) => v + 1); router.refresh(); }} />}
    </div>
  );
}
