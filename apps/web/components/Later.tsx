'use client';
import Link from 'next/link';
import { clearReminder } from '@/app/(app)/later';
import { plain } from '@/lib/markdown';
import { useT } from './I18n';
import { useWhen } from './Message';
import { useSounds } from './Sounds';
import { toast } from './Toast';
import { Avatar } from './ui';

export function LaterList() {
  const t = useT();
  const when = useWhen();
  const { reminders, now } = useSounds();
  const cut = Math.max(now, Date.now());
  if (!reminders.length) return <p className="faint">{t('later.empty')}</p>;
  const group = (label: string, list: typeof reminders) => list.length > 0 && (
    <section className="stack" style={{ gap: 8 }}>
      <div className="section-label" style={{ padding: 0 }}>{label}</div>
      {list.map((r) => (
        <div key={r.messageId} className="later-item">
          <Avatar id={r.authorId} name={r.author} size={32} />
          <Link href={r.href} className="grow later-text">
            <span className="row" style={{ gap: 6 }}><b>{r.author}</b><span className="faint" style={{ fontSize: 12 }}>{when(r.at)}</span></span>
            <span className="ellipsis">{plain(r.text)}</span>
          </Link>
          <button type="button" className="btn small" onClick={() => clearReminder(r.messageId).catch(() => toast(t('common.saveFailed'), true))}>{t('later.done')}</button>
        </div>
      ))}
    </section>
  );
  return <div className="stack" style={{ gap: 20 }}>
    {group(t('later.due'), reminders.filter((r) => Date.parse(r.at) <= cut))}
    {group(t('later.upcoming'), reminders.filter((r) => Date.parse(r.at) > cut))}
  </div>;
}
