'use client';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MessageDto } from '@/lib/redis';
import { Composer } from './Composer';
import { flash, useMessages } from './Conversation';
import { useT } from './I18n';
import { Message, type Item } from './Message';
import { Icon } from './ui';

// Right panel (replaces Details). Root first, then replies.
export function Thread({ conversationId, root, me, quick, initial, guests, focus }: {
  conversationId: string; root: number; me: { id: string; name: string }; quick: string[]; initial: MessageDto[]; guests: boolean; focus?: number;
}) {
  const t = useT();
  const { items, send } = useMessages(conversationId, initial, me, root);
  const [reply, setReply] = useState<Item | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [items.length]);
  useEffect(() => { if (focus) flash(focus); }, [focus]);
  const head = items.find((m) => m.id === root);

  return (
    <aside className="details thread" aria-label={t('thread.title')}>
      <div className="row">
        <h2 className="grow">{t('thread.title')}</h2>
        <Link href={`/c/${conversationId}`} scroll={false} className="icon-btn" aria-label={t('thread.close')}><Icon name="x" /></Link>
      </div>
      <div className="thread-log" ref={box}>
        {items.map((m) => (
          <div key={m.pending ? m.clientId : m.id} className={m.id === root ? 'thread-root' : undefined}>
            <Message m={m} me={me.id} quick={quick} onReply={setReply} onJump={flash} />
          </div>
        ))}
      </div>
      {head && !head.deleted && (
        <Composer conversationId={conversationId} label={t('thread.placeholder')}
          placeholder={guests ? t('composer.placeholderGuests', { name: t('thread.title') }) : t('thread.placeholder')}
          reply={reply} onCancelReply={() => setReply(null)} onSend={send} thread={root} />
      )}
    </aside>
  );
}
