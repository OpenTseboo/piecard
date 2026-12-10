'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { deleteContact, importVcards, patchContact, type PhoneContactDto } from '@/app/(app)/phone';
import { BUILTIN } from '@/lib/sounds';
import { formatNumber, searchNumber } from '@/lib/phone';
import { useT } from '../I18n';
import { toneName } from '../Sounds';
import { Avatar, Icon } from '../ui';
import { ContactForm, type ContactDraft } from './ContactForm';
import { useDial } from './useDial';

type Tone = { id: string; name: string };
const MAX = 2 * 1024 * 1024;

// Contacts of the user: search, letter groups, detail with numbers (click = dial), ringtone, ring-through and note.
export function Contacts({ initial, tones, phoneTone }: { initial: PhoneContactDto[]; tones: Tone[]; phoneTone: string }) {
  const t = useT();
  const router = useRouter();
  const { call, error } = useDial();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null); // wide screens preselect the first contact (effect), narrow ones start on the list
  useEffect(() => { if (matchMedia('(min-width: 701px)').matches) setSel((s) => s ?? initial[0]?.id ?? null); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [noteKey, setNoteKey] = useState(0);
  const [form, setForm] = useState<ContactDraft | null>(null);
  const [msg, setMsg] = useState('');

  const list = initial.filter((c) => !q.trim() || [c.name, c.company ?? ''].some((x) => x.toLowerCase().includes(q.trim().toLowerCase())) || searchNumber(c.numbers, q));
  const cur = initial.find((c) => c.id === sel);

  const patch = async (c: PhoneContactDto, p: Parameters<typeof patchContact>[1]) => {
    try { await patchContact(c.id, p); setMsg(''); } catch { setMsg(t('phone.saveFailed')); setNoteKey((k) => k + 1); }
    router.refresh();
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX) return setMsg(t('phone.importTooBig'));
    try {
      const r = await importVcards(await file.text());
      setMsg('error' in r ? t('phone.importTooBig') : t('phone.importResult', { added: r.added, merged: r.merged }) + (r.skipped ? t('phone.importSkipped', { n: r.skipped }) : ''));
      router.refresh();
    } catch { setMsg(t('phone.importFailed')); }
  };
  const remove = async (c: PhoneContactDto) => { if (!confirm(t('phone.deleteConfirm', { name: c.name }))) return; await deleteContact(c.id); setSel(null); router.refresh(); };

  return (
    <div className="phone-page contacts" data-sel={cur ? '1' : undefined}>
      <section className="contact-list" aria-label={t('phone.contactList')}>
        <label className="field" style={{ padding: '4px 12px' }}>
          <input type="search" value={q} placeholder={t('phone.searchContacts')} aria-label={t('phone.searchContacts')} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="phone-filters">
          <button type="button" className="btn small" onClick={() => setForm({})}><Icon name="plus" size={16} />{t('phone.newContact')}</button>
          <label className="btn small" style={{ cursor: 'pointer' }}>{t('phone.import')}
            <input type="file" accept=".vcf,text/vcard,text/x-vcard" hidden aria-label={t('phone.importFile')} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
        <p role="status" className="faint" style={{ padding: '0 12px', margin: 0 }}>{msg}</p>
        {initial.length === 0 && <p className="faint" style={{ padding: '0 12px' }}>{t('phone.noContacts')}</p>}
        <ul className="phone-list">
          {list.map((c, i) => [
            (i === 0 || list[i - 1].name[0].toUpperCase() !== c.name[0].toUpperCase()) && <li key={'h' + c.id} className="section-label" style={{ padding: '12px 12px 4px' }}>{c.name[0].toUpperCase()}</li>,
            <li key={c.id}>
              <a href="#" className="phone-row" aria-current={c.id === sel ? 'true' : undefined} onClick={(e) => { e.preventDefault(); setSel(c.id); }}>
                <Avatar id={c.id} name={c.name} size={40} />
                <div className="grow"><b>{c.name}</b><div className="sub">{[c.company ?? (c.numbers[0] && formatNumber(c.numbers[0].number)), c.inPieCard && t('phone.alsoInPieCard')].filter(Boolean).join(' · ')}</div></div>
              </a>
            </li>,
          ])}
        </ul>
        <p className="faint" style={{ padding: '12px', fontSize: 13 }}>{t('phone.importHint')}</p>
      </section>

      {cur && (
        <section className="contact-detail" aria-label={cur.name}>
          <button type="button" className="icon-btn mobile-only" aria-label={t('phone.contacts')} onClick={() => setSel(null)}><Icon name="back" /></button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Avatar id={cur.id} name={cur.name} size={56} />
            <div className="grow"><h2 style={{ margin: 0 }}>{cur.name}</h2><div className="faint">{[cur.role, cur.company].filter(Boolean).join(' · ')}</div></div>
            <button type="button" className="btn small" onClick={() => setForm(cur)}><Icon name="edit" size={16} />{t('phone.edit')}</button>
            <button type="button" className="btn small" onClick={() => remove(cur)}>{t('phone.deleteContact')}</button>
          </div>
          <p className="phone-error" role="alert">{error}</p>
          <div className="contact-numbers">
            {cur.numbers.map((n) => (
              <button key={n.number} type="button" className="phone-row" aria-label={t('phone.callLabel', { label: n.label || formatNumber(n.number) })} onClick={() => call(n.number)}>
                <span className="grow" style={{ textAlign: 'left' }}><span className="faint">{n.label}</span><br /><span>{formatNumber(n.number)}</span></span>
                <Icon name="phone" />
              </button>
            ))}
            {cur.email && <div className="phone-row"><span className="grow"><span className="faint">{t('phone.formEmail')}</span><br />{cur.email}</span></div>}
          </div>
          <h3 className="section-label">{t('phone.ring')}</h3>
          <label className="field">{t('phone.ringtone')}
            <select aria-label={t('phone.ringtoneFor', { name: cur.name })} value={cur.tone ?? ''} onChange={(e) => patch(cur, { tone: e.target.value || null })}>
              <option value="">{t('phone.toneDefault', { tone: toneName(t, tones, phoneTone) })}</option>
              {BUILTIN.map((id) => <option key={id} value={id}>{t(`tone.${id}`)}</option>)}
              {tones.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <label className="switch-row">
            <span className="grow"><b>{t('phone.ringThrough')}</b><span className="faint">{t('phone.ringThroughHint')}</span></span>
            <input type="checkbox" role="switch" checked={cur.ringThrough} onChange={(e) => patch(cur, { ringThrough: e.target.checked })} />
          </label>
          <label className="field">{t('phone.note')}
            <textarea key={cur.id + ':' + noteKey} rows={3} defaultValue={cur.note ?? ''} onBlur={(e) => { if (e.target.value !== (cur.note ?? '')) patch(cur, { note: e.target.value }); }} />
          </label>
        </section>
      )}
      {form && <ContactForm initial={form} onClose={() => setForm(null)} onSaved={(id) => { setForm(null); setSel(id); router.refresh(); }} />}
    </div>
  );
}
