'use client';
import { useEffect, useRef, useState } from 'react';
import { saveContact, type PhoneContactDto } from '@/app/(app)/phone';
import { useT } from '../I18n';

export type ContactDraft = Partial<Pick<PhoneContactDto, 'id' | 'name' | 'company' | 'role' | 'email' | 'note' | 'tone' | 'ringThrough' | 'numbers'>>;

// New or edit; `initial` may be prefilled (a number from the call history). Tone, switch and note keep their values.
export function ContactForm({ initial, onSaved, onClose }: { initial: ContactDraft; onSaved: (id: string) => void; onClose: () => void }) {
  const t = useT();
  const dlg = useRef<HTMLDialogElement>(null);
  const [numbers, setNumbers] = useState(initial.numbers?.length ? initial.numbers : [{ number: '', label: 'Mobil' }]);
  const [error, setError] = useState('');
  useEffect(() => { dlg.current?.showModal(); }, []);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) ?? '');
    try {
      onSaved(await saveContact(initial.id ?? null, { name: v('name'), company: v('company'), role: v('role'), email: v('email'), note: initial.note ?? '',
        tone: initial.tone ?? null, ringThrough: initial.ringThrough ?? false, numbers }));
    } catch { setError(t('phone.formInvalid')); }
  };
  const setN = (i: number, k: 'number' | 'label', val: string) => setNumbers((l) => l.map((n, j) => (j === i ? { ...n, [k]: val } : n)));

  return (
    <dialog ref={dlg} className="search-dialog invite-dialog" aria-labelledby="cf-title" onClose={onClose}>
      <form className="set-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }} onSubmit={submit}>
        <h2 id="cf-title">{t(initial.id ? 'phone.edit' : 'phone.newContact')}</h2>
        <label className="field">{t('phone.formName')}<input name="name" defaultValue={initial.name ?? ''} required autoFocus /></label>
        <label className="field">{t('phone.formCompany')}<input name="company" defaultValue={initial.company ?? ''} /></label>
        <label className="field">{t('phone.formRole')}<input name="role" defaultValue={initial.role ?? ''} /></label>
        <label className="field">{t('phone.formEmail')}<input name="email" type="email" defaultValue={initial.email ?? ''} /></label>
        {numbers.map((n, i) => (
          <div key={i} style={{ display: 'flex', gap: 8 }}>
            <label className="field" style={{ width: 120 }}>{t('phone.formLabel')}<input value={n.label} onChange={(e) => setN(i, 'label', e.target.value)} /></label>
            <label className="field grow">{t('phone.formNumber')}<input value={n.number} inputMode="tel" onChange={(e) => setN(i, 'number', e.target.value)} /></label>
          </div>
        ))}
        <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setNumbers((l) => [...l, { number: '', label: 'Mobil' }])}>{t('phone.addNumber')}</button>
        <p className="phone-error" role="alert">{error}</p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" onClick={() => dlg.current?.close()}>{t('common.cancel')}</button>
          <button className="btn primary">{t('common.save')}</button>
        </div>
      </form>
    </dialog>
  );
}
