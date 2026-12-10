'use client';
import { useEffect, useState } from 'react';
import { listPhoneCalls, markPhoneSeen, type PhoneCallRow } from '@/app/(app)/phone';
import { useLocale, useT } from '../I18n';
import { useRealtime } from '../Realtime';
import { Avatar, Icon } from '../ui';

const PAGE = 50;
type Filter = 'all' | 'missed';

// Call history of the user, newest first. Reloads when any call changes (phoneCall event); opening it marks missed calls seen.
export function History({ initial, onCall }: { initial: PhoneCallRow[]; onCall: (remote: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const [filter, setFilter] = useState<Filter>('all');
  const [rows, setRows] = useState(initial);
  const [more, setMore] = useState(initial.length === PAGE);

  const reload = (f: Filter) => listPhoneCalls(f).then((r) => { setRows(r); setMore(r.length === PAGE); }).catch(() => {});
  const loadMore = () => listPhoneCalls(filter, rows.at(-1)?.startedAt).then((r) => { setRows((l) => [...l, ...r]); setMore(r.length === PAGE); }).catch(() => {});
  useEffect(() => { markPhoneSeen().catch(() => {}); }, []);
  useRealtime((e) => {
    if (e.type !== 'phoneCall') return;
    reload(filter);
    if (e.call.status === 'missed') markPhoneSeen().catch(() => {});
  });

  const label = (c: PhoneCallRow) => {
    if (c.status === 'missed') return t('phone.missed');
    if (c.status === 'declined') return t('phone.declined');
    if (c.status === 'failed') return t('phone.failed');
    if (c.status === 'ringing' || c.status === 'answered') return t('phone.ringingNow');
    const s = c.answeredAt && c.endedAt ? Math.max(0, Math.round((Date.parse(c.endedAt) - Date.parse(c.answeredAt)) / 1000)) : 0;
    const dir = t(c.direction === 'in' ? 'phone.dirIn' : 'phone.dirOut');
    return s ? `${dir} · ${t('phone.duration', { m: Math.floor(s / 60), s: String(s % 60).padStart(2, '0') })}` : dir;
  };
  const when = (iso: string) => {
    const d = new Date(iso);
    return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(locale, { day: 'numeric', month: 'numeric' });
  };
  const choose = (f: Filter) => { setFilter(f); reload(f); };

  return (
    <section className="phone-history" aria-label={t('phone.history')}>
      <div className="phone-filters">
        {(['all', 'missed'] as const).map((f) => <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => choose(f)}>{t(f === 'all' ? 'phone.all' : 'phone.missed')}</button>)}
      </div>
      {rows.length === 0 && <p className="faint" style={{ padding: '0 12px' }}>{t('phone.empty')}</p>}
      <ul className="phone-list" aria-label={t('phone.history')}>
        {rows.map((c) => {
          const name = c.contactName ?? c.remote;
          return (
            <li key={c.id} className={`phone-row${c.status === 'missed' ? ' missed' : ''}`}>
              {c.contactName ? <Avatar id={c.contactId ?? c.remote} name={name} size={40} /> : <span className="avatar" style={{ width: 40, height: 40, background: 'var(--neutral)', color: 'var(--text-2)' }}><Icon name="phone" /></span>}
              <div className="grow">
                <b>{name}</b>
                <div className="sub">{label(c)}</div>
              </div>
              <time dateTime={c.startedAt}>{when(c.startedAt)}</time>
              <button type="button" className="icon-btn" aria-label={t('phone.callAria', { name })} onClick={() => onCall(c.remote)}><Icon name="phone" /></button>
            </li>
          );
        })}
      </ul>
      {more && <button type="button" className="btn" style={{ margin: '8px 12px' }} onClick={loadMore}>{t('phone.more')}</button>}
    </section>
  );
}
