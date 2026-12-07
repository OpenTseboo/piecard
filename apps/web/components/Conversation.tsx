'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchMessages, markRead, sendMessage } from '@/app/(app)/actions';
import type { MessageDto } from '@/lib/redis';
import { useLocale, useT } from './I18n';
import { useOnline, useRealtime } from './Realtime';
import { Avatar, Icon } from './ui';

type Item = MessageDto & { pending?: boolean };

// Merge by id; a server copy replaces the pending copy with the same clientId.
function merge(list: Item[], incoming: Item[]) {
  const map = new Map(list.filter((m) => !incoming.some((i) => i.clientId === m.clientId && i.authorId === m.authorId)).map((m) => [m.pending ? m.clientId : m.id, m]));
  for (const m of incoming) map.set(m.pending ? m.clientId : m.id, m);
  return [...map.values()].sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || a.id - b.id);
}

export function Conversation({ id, me, title, guests, initial, hasMore: initialMore }: {
  id: string; me: { id: string; name: string }; title: string; guests: boolean; initial: MessageDto[]; hasMore: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const online = useOnline();
  const [items, setItems] = useState<Item[]>(initial);
  const [hasMore, setHasMore] = useState(initialMore);
  const [text, setText] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastId = () => Math.max(0, ...items.filter((m) => !m.pending).map((m) => m.id));

  useLayoutEffect(() => {
    if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [items]);

  useEffect(() => {
    const last = lastId();
    if (last && document.visibilityState === 'visible') markRead(id, last).catch(() => {});
  }, [items, id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function deliver(m: Item) {
    try { const dto = await sendMessage(id, m.clientId, m.text); setItems((l) => merge(l, [dto])); }
    catch { /* stays pending, retried on reconnect */ }
  }

  useRealtime(async (e) => {
    if (e.type === 'message' && e.message.conversationId === id) setItems((l) => merge(l, [e.message]));
    if (e.type === 'open') {
      const missed = await fetchMessages(id, { after: lastId() }).catch(() => []);
      setItems((l) => merge(l, missed));
      items.filter((m) => m.pending).forEach(deliver);
    }
  });

  function send() {
    const body = text.trim();
    if (!body) return;
    const m: Item = { id: Number.MAX_SAFE_INTEGER, conversationId: id, authorId: me.id, authorName: me.name, clientId: crypto.randomUUID(), text: body, createdAt: new Date().toISOString(), pending: true };
    setText('');
    stick.current = true;
    setItems((l) => merge(l, [m]));
    deliver(m);
  }

  async function older() {
    const first = items.find((m) => !m.pending);
    if (!first) return;
    const el = log.current!, h = el.scrollHeight;
    const page = await fetchMessages(id, { before: first.id });
    stick.current = false;
    setItems((l) => merge(l, page));
    setHasMore(page.length >= 50);
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - h; });
  }

  const time = (iso: string) => new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const day = (iso: string) => {
    const d = new Date(iso), today = new Date();
    const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
    return diff === 0 ? t('conv.today') : diff === 1 ? t('conv.yesterday') : d.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  };

  const placeholder = t(guests ? 'composer.placeholderGuests' : 'composer.placeholder', { name: title });
  return (
    <>
      {!online && <div className="notice" role="status" style={{ margin: '12px 20px 0' }}>{t('conv.offline')}</div>}
      <div className="log" role="log" aria-label={t('conv.messages')} ref={log}
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {hasMore && <button className="btn small" style={{ alignSelf: 'center' }} onClick={older}>{t('conv.loadOlder')}</button>}
        {!items.length && <p className="faint" style={{ margin: 'auto' }}>{t('conv.empty')}</p>}
        {items.map((m, i) => {
          const d = day(m.createdAt);
          return (
            <div key={m.pending ? m.clientId : m.id} style={{ display: 'contents' }}>
              {(i === 0 || day(items[i - 1].createdAt) !== d) && <div className="day">{d}</div>}
              <div className={`msg${m.pending ? ' pending' : ''}`}>
                <Avatar id={m.authorId} name={m.authorName} size={36} />
                <div className="grow">
                  <div className="msg-head"><b>{m.authorName}</b><span className="msg-time">{m.pending ? t('conv.sending') : time(m.createdAt)}</span></div>
                  <div className="msg-text">{m.text}</div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="composer-wrap">
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <label>
            <span className="sr">{t('composer.label', { name: title })}</span>
            <textarea rows={2} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          </label>
          <div className="composer-bar">
            <div className="grow" />
            <span className="faint" style={{ fontSize: 12, paddingRight: 8 }}>{t('composer.newline')}</span>
            <button className="send" aria-label={t('composer.send')}><Icon name="send" size={18} /></button>
          </div>
        </form>
      </div>
    </>
  );
}
