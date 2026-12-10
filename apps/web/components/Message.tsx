'use client';
import { useRef, useState } from 'react';
import { deleteMessage, editMessage, toggleReaction, toggleTask } from '@/app/(app)/actions';
import { clearReminder, setReminder } from '@/app/(app)/later';
import { remindAt } from '@/lib/status';
import { inlineImageIds, plain } from '@/lib/markdown';
import type { MessageDto } from '@/lib/redis';
import { AttachmentList, QuoteAttachment } from './Attachments';
import { Editor } from './Editor';
import { EmojiPicker } from './EmojiPicker';
import { useLocale, useT } from './I18n';
import { PersonButton } from './Person';
import { RichText } from './RichText';
import { useSounds } from './Sounds';
import { toast } from './Toast';
import { Avatar, Icon } from './ui';

export type Item = MessageDto & { pending?: boolean };

// "Mi., 09:00": when a reminder falls due.
export function useWhen() {
  const locale = useLocale();
  return (iso: string) => new Date(iso).toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

export function useTime() {
  const locale = useLocale();
  return (iso: string) => new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

// Same id/class contract for log and thread panel: #m-<id> is the jump target.
export function Message({ m, me, quick, onReply, onThread, onJump, footer }: {
  m: Item; me: string; quick: string[];
  onReply: (m: Item) => void;
  onThread?: (m: Item) => void; // not inside the thread panel
  onJump: (id: number) => void;
  footer?: React.ReactNode; // "seen by" under the newest message
}) {
  const t = useT();
  const time = useTime();
  const when = useWhen();
  const rem = useSounds()?.reminders.find((r) => r.messageId === m.id); // the call page has no SoundsProvider
  const [picker, setPicker] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [touched, setTouched] = useState(false); // mobile: long press shows the action bar
  const touch = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const mine = m.authorId === me;
  const live = !m.pending && !m.deleted;
  const react = (emoji: string) => toggleReaction(m.id, emoji).catch(() => {});
  const inline = inlineImageIds(m.text), files = m.attachments.filter((a) => !inline.includes(a.id)); // inline images show in the text

  if (m.call) return (
    <div id={`m-${m.id}`} className="msg call-line">
      <span className="call-line-icon"><Icon name="phone" size={14} /></span>
      <span><b>{t('call.missed')}</b> · {m.authorName} · {time(m.createdAt)}</span>
    </div>
  );

  return (
    <div id={`m-${m.id}`} className={`msg${m.pending ? ' pending' : ''}${touched ? ' touched' : ''}`}
      onTouchStart={(e) => {
        const p = e.touches[0];
        touch.current = { x: p.clientX, y: p.clientY, timer: setTimeout(() => setTouched(true), 450) };
      }}
      onTouchMove={(e) => {
        const s = touch.current, p = e.touches[0];
        if (!s) return;
        if (Math.abs(p.clientX - s.x) > 10 || Math.abs(p.clientY - s.y) > 10) clearTimeout(s.timer);
        if (live && p.clientX - s.x > 70 && Math.abs(p.clientY - s.y) < 30) { touch.current = null; onReply(m); } // swipe right
      }}
      onTouchEnd={() => { if (touch.current) clearTimeout(touch.current.timer); touch.current = null; }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setTouched(false); setConfirm(false); } }}>
      {live && !editing && (
        <div role="toolbar" aria-label={t('msg.actions', { name: m.authorName })} className="msg-actions">
          {quick.map((e) => <button key={e} type="button" aria-label={t('msg.react', { emoji: e })} className="emoji-btn" onClick={() => react(e)}>{e}</button>)}
          <button type="button" className="icon-btn" aria-label={t('msg.moreReactions')} onClick={() => setPicker(true)}><Icon name="smilePlus" size={17} /></button>
          <span className="sep" />
          <button type="button" className="reply-btn" aria-label={t('msg.replyAria')} onClick={() => onReply(m)}><Icon name="reply" />{t('msg.reply')}</button>
          {onThread && <button type="button" className="icon-btn" aria-label={t('msg.thread')} onClick={() => onThread(m)}><Icon name="thread" size={17} /></button>}
          <details className="menu">
            <summary className="icon-btn" aria-label={t('msg.more')}><Icon name="more" size={17} /></summary>
            <div className="menu-list">
              <button type="button" onClick={(e) => {
                e.currentTarget.closest('details')!.open = false;
                navigator.clipboard?.writeText(`${location.origin}/c/${m.conversationId}?${m.threadRootId && !m.alsoInChannel ? `thread=${m.threadRootId}&` : ''}m=${m.id}`)
                  .then(() => toast(t('msg.linkCopied')), () => toast(t('common.saveFailed'), true));
              }}>{t('msg.copyLink')}</button>
              <div className="section-label" style={{ padding: '6px 10px 2px' }}>{rem ? t('later.set', { time: when(rem.at) }) : t('later.menu')}</div>
              {(['m20', 'h1', 'h3', 'tomorrow'] as const).map((k) => <button key={k} type="button" onClick={(e) => {
                e.currentTarget.closest('details')!.open = false;
                const at = remindAt(k);
                setReminder(m.id, at).then(() => toast(t('later.set', { time: when(at) })), () => toast(t('common.saveFailed'), true));
              }}>{t(`later.${k}`)}</button>)}
              {rem && <button type="button" onClick={(e) => { e.currentTarget.closest('details')!.open = false; clearReminder(m.id).catch(() => toast(t('common.saveFailed'), true)); }}>{t('later.remove')}</button>}
              {mine && <hr className="menu-sep" />}
              {mine && <button type="button" onClick={(e) => { e.currentTarget.closest('details')!.open = false; setEditing(true); }}>{t('msg.edit')}</button>}
              {mine && (confirm
                ? <button type="button" style={{ color: 'var(--danger)' }} onClick={() => deleteMessage(m.id).catch(() => {})}>{t('msg.deleteConfirm')}</button>
                : <button type="button" style={{ color: 'var(--danger)' }} onClick={() => setConfirm(true)}>{t('msg.delete')}</button>)}
            </div>
          </details>
          {picker && <EmojiPicker onPick={react} onClose={() => setPicker(false)} />}
        </div>
      )}
      <PersonButton id={m.authorId} name={m.authorName} decorative><Avatar id={m.authorId} name={m.authorName} size={36} /></PersonButton>
      <div className="grow msg-body">
        <div className="msg-head">
          <PersonButton id={m.authorId} name={m.authorName} className="person-name-btn"><b>{m.authorName}</b></PersonButton>
          {m.authorGuest != null && <span className="guest-badge">{m.authorGuest ? t('guest.badge', { company: m.authorGuest }) : t('draw.guest')}</span>}
          <span className="msg-time">{m.pending ? t('conv.sending') : time(m.createdAt)}</span>
          {m.editedAt && !m.deleted && <span className="msg-time">· {t('msg.edited')}</span>}
          {rem && <span className="msg-time msg-reminder"><Icon name="bell" size={12} />{when(rem.at)}</span>}
        </div>
        {m.replyTo && (
          <button type="button" className="quote" aria-label={t('msg.quoteFrom', { name: m.replyTo.authorName })} onClick={() => onJump(m.replyTo!.id)}>
            {m.replyTo.attachment && <QuoteAttachment a={m.replyTo.attachment} />}
            <span className="quote-text">
              <span className="quote-name"><Icon name="reply" size={12} />{m.replyTo.authorName}</span>
              <span className="ellipsis">{m.replyTo.deleted ? t('msg.deleted') : plain(m.replyTo.text)}</span>
            </span>
          </button>
        )}
        {m.deleted ? <div className="msg-text faint"><i>{t('msg.deleted')}</i></div>
          : editing ? <EditBox m={m} onDone={() => setEditing(false)} />
          : m.text && <div className="msg-text"><RichText text={m.text} onTask={live ? (i) => toggleTask(m.id, i).catch(() => toast(t('common.saveFailed'), true)) : undefined} /></div>}
        {files.length > 0 && <AttachmentList items={files} />}
        {(m.reactions.length > 0 || footer) && (
          <div className="reactions">
            {m.reactions.map((r) => {
              const own = r.users.some((u) => u.id === me);
              const names = r.users.map((u) => (u.id === me ? t('common.youCap') : u.name)).join(', ');
              return (
                <button key={r.emoji} type="button" className={`chip${own ? ' own' : ''}`} aria-pressed={own} title={names}
                  aria-label={`${r.emoji} ${r.users.length}: ${names}`} onClick={() => react(r.emoji)} disabled={!live}>{r.emoji} {r.users.length}</button>
              );
            })}
            {m.reactions.length > 0 && live && <button type="button" className="chip add" aria-label={t('msg.addReaction')} onClick={() => setPicker(true)}><Icon name="smilePlus" size={14} /></button>}
            <span className="grow" />
            {footer}
          </div>
        )}
        {onThread && m.thread && (
          <button type="button" className="thread-link" onClick={() => onThread(m)}>
            <span className="avatars">{m.thread.authors.map((a) => <Avatar key={a.id} id={a.id} name={a.name} size={20} />)}</span>
            {m.thread.count === 1 ? t('msg.replies1') : t('msg.replies', { n: m.thread.count })}
            <span className="faint" style={{ fontWeight: 400 }}>· {t('msg.lastReply', { time: time(m.thread.lastAt) })}</span>
          </button>
        )}
      </div>
    </div>
  );
}

function EditBox({ m, onDone }: { m: Item; onDone: () => void }) {
  const t = useT();
  const text = useRef(m.text);
  const save = () => { if (text.current.trim()) editMessage(m.id, text.current).then(onDone, () => {}); };
  return (
    <div className="edit-box">
      <Editor initial={m.text} label={t('msg.editLabel')} conversationId={m.conversationId} toolbar={false} images={false}
        onChange={(v) => { text.current = v; }} onEnter={save} onEscape={onDone} ref={(h) => { h?.focus(); }} />
      <div className="row" style={{ gap: 8 }}>
        <span className="faint grow" style={{ fontSize: 12 }}>{t('msg.editHint')}</span>
        <button type="button" className="btn small" onClick={onDone}>{t('common.cancel')}</button>
        <button type="button" className="btn small primary" onClick={save}>{t('common.save')}</button>
      </div>
    </div>
  );
}

// "Seen by" with up to three avatars and +N; the title lists everyone with time.
export function SeenBy({ readers }: { readers: { userId: string; name: string; at: string | null }[] }) {
  const t = useT();
  const time = useTime();
  if (!readers.length) return null;
  const all = readers.map((r) => `${r.name}${r.at ? ` · ${time(r.at)}` : ''}`).join('\n');
  return (
    <span className="seen" title={all} aria-label={`${t('msg.seenBy')}: ${readers.map((r) => r.name).join(', ')}`}>
      {t('msg.seenBy')}
      <span className="avatars">{readers.slice(0, 3).map((r) => <Avatar key={r.userId} id={r.userId} name={r.name} size={18} />)}</span>
      {readers.length > 3 && <span>+{readers.length - 3}</span>}
    </span>
  );
}
