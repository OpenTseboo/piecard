'use client';
import { useEffect, useRef, useState } from 'react';
import { AttachButton, QuoteAttachment, UploadChips, useUploads, VoiceButton } from './Attachments';
import { useT } from './I18n';
import type { Item } from './Message';
import { Icon } from './ui';

export type ComposerSend = (text: string, opts: { attachmentIds: string[]; alsoInChannel?: boolean; replyTo: Item | null }) => void;

export function Composer({ conversationId, label, placeholder, reply, onCancelReply, onSend, thread }: {
  conversationId: string; label: string; placeholder: string;
  reply: Item | null; onCancelReply: () => void; onSend: ComposerSend;
  thread?: boolean; // shows "also send to conversation"
}) {
  const t = useT();
  const [text, setText] = useState('');
  const [also, setAlso] = useState(false);
  const [drag, setDrag] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const up = useUploads(conversationId);

  useEffect(() => { if (reply) area.current?.focus(); }, [reply]);

  function send() {
    const body = text.trim();
    if ((!body && !up.ids.length) || up.busy) return;
    onSend(body, { attachmentIds: up.ids, alsoInChannel: thread ? also : undefined, replyTo: reply });
    setText('');
    up.clear();
    onCancelReply();
  }

  return (
    <div className="composer-wrap">
      <form className={`composer${drag ? ' drag' : ''}`} onSubmit={(e) => { e.preventDefault(); send(); }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false); }}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) up.add([...e.dataTransfer.files]); }}>
        {drag && <div className="drop-hint" aria-hidden="true">{t('composer.drop')}</div>}
        {reply && (
          <div className="reply-bar">
            <Icon name="reply" />
            <div className="grow">
              <div className="reply-name">{t('composer.replyTo', { name: reply.authorName })}</div>
              <div className="ellipsis reply-snippet">
                {reply.attachments[0] && <QuoteAttachment a={reply.attachments[0]} />}
                {reply.text.split('\n')[0]}
              </div>
            </div>
            <button type="button" className="icon-btn" aria-label={t('composer.cancelReply')} onClick={onCancelReply}><Icon name="x" /></button>
          </div>
        )}
        <UploadChips uploads={up.uploads} remove={up.remove} />
        <label>
          <span className="sr">{label}</span>
          <textarea ref={area} rows={2} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
            onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); up.add([...e.clipboardData.files]); } }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && reply) { e.preventDefault(); onCancelReply(); }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
            }} />
        </label>
        <div className="composer-bar">
          <AttachButton onFiles={up.add} />
          <VoiceButton onRecorded={(file, voice) => up.add([file], voice)} />
          {thread && <label className="check" style={{ marginLeft: 6, fontSize: 12 }}><input type="checkbox" checked={also} onChange={(e) => setAlso(e.target.checked)} />{t('composer.alsoInChannel')}</label>}
          <div className="grow" />
          <span className="faint hide-narrow" style={{ fontSize: 12, paddingRight: 8 }}>{t('composer.newline')}</span>
          <button className="send" aria-label={t('composer.send')} disabled={up.busy}><Icon name="send" size={18} /></button>
        </div>
      </form>
    </div>
  );
}
