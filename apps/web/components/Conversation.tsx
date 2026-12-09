'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fetchMessages, markRead, sendMessage, type SendOpts } from '@/app/(app)/actions';
import type { ReadState } from '@/lib/chat';
import type { MessageDto } from '@/lib/redis';
import { Composer, type ComposerSend } from './Composer';
import { useLocale, useT } from './I18n';
import { Message, SeenBy, type Item } from './Message';
import { useOnline, useRealtime } from './Realtime';
import { MentionNames, mentionNames } from './RichText';

type Pending = Item & { opts?: SendOpts };
type Me = { id: string; name: string; guest?: string | null };

// Merge by id; a server copy replaces the pending copy with the same clientId.
function merge(list: Pending[], incoming: Pending[]) {
  const map = new Map(list.filter((m) => !incoming.some((i) => i.clientId === m.clientId && i.authorId === m.authorId)).map((m) => [m.pending ? m.clientId : m.id, m]));
  for (const m of incoming) map.set(m.pending ? m.clientId : m.id, m);
  return [...map.values()].sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0) || a.id - b.id);
}

const lastId = (items: Pending[]) => Math.max(0, ...items.filter((m) => !m.pending).map((m) => m.id));

// Message list of the log (thread undefined) or of one thread: realtime updates, offline queue, catch-up on reconnect.
export function useMessages(conversationId: string, initial: MessageDto[], me: Me, thread?: number) {
  const [items, setItems] = useState<Pending[]>(initial);
  const belongs = (m: MessageDto) => m.conversationId === conversationId
    && (thread ? m.id === thread || m.threadRootId === thread : !m.threadRootId || m.alsoInChannel);

  async function deliver(m: Pending) {
    try { const dto = await sendMessage(conversationId, m.clientId, m.text, m.opts); setItems((l) => merge(l, [dto])); }
    catch { /* stays pending, retried on reconnect */ }
  }

  useRealtime(async (e) => {
    if (e.type === 'message' && belongs(e.message)) {
      // Changes only replace what is loaded; new messages are appended.
      setItems((l) => (e.new || l.some((m) => m.id === e.message.id) ? merge(l, [e.message]) : l));
    }
    if (e.type === 'open') {
      const [missed, recent] = await Promise.all([
        thread ? [] : fetchMessages(conversationId, { after: lastId(items) }).catch(() => []),
        fetchMessages(conversationId, thread ? { thread } : {}).catch(() => []), // edits/reactions while offline
      ]);
      setItems((l) => merge(l, [...missed, ...recent]));
      items.filter((m) => m.pending).forEach(deliver);
    }
  });

  const send: ComposerSend = (text, { attachmentIds, alsoInChannel, replyTo }) => {
    const opts: SendOpts = { attachmentIds, replyToId: replyTo?.id, threadRootId: thread, alsoInChannel };
    const m: Pending = {
      id: Number.MAX_SAFE_INTEGER, conversationId, authorId: me.id, authorName: me.name, authorGuest: me.guest ?? null, clientId: crypto.randomUUID(), text,
      createdAt: new Date().toISOString(), editedAt: null, deleted: false, threadRootId: thread ?? null, alsoInChannel: !!alsoInChannel,
      replyTo: replyTo ? { id: replyTo.id, authorName: replyTo.authorName, text: replyTo.text.split('\n')[0], deleted: false, attachment: replyTo.attachments[0] ?? null } : null,
      thread: null, reactions: [], attachments: [], call: null, pending: true, opts,
    };
    setItems((l) => merge(l, [m]));
    deliver(m);
  };

  return { items, setItems, send };
}

// Scrolls to #m-<id> and highlights it for 2 s.
export function flash(id: number) {
  const el = document.getElementById(`m-${id}`);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth; // restart the animation
  el.classList.add('flash');
  return true;
}

const noMembers: { id: string; name: string }[] = [];

export function Conversation({ id, me, quick, title, guests, initial, hasMore: initialMore, reads: initialReads, focus, receipts, members = noMembers, intro }: {
  id: string; me: Me; quick: string[]; title: string; guests: boolean; initial: MessageDto[]; hasMore: boolean; members?: { id: string; name: string }[]; // for mentions; the call chat has none
  reads: ReadState[]; focus?: number; receipts: boolean;
  intro?: React.ReactNode; // "Start of your conversation with …", shown once the oldest message is loaded
}) {
  const t = useT();
  const locale = useLocale();
  const online = useOnline();
  const router = useRouter();
  const { items, setItems, send } = useMessages(id, initial, me);
  const [hasMore, setHasMore] = useState(initialMore);
  const [reads, setReads] = useState(initialReads);
  const [reply, setReply] = useState<Item | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(!focus);
  const lastTop = useRef(0);
  const jumpTo = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (jumpTo.current && flash(jumpTo.current)) { jumpTo.current = null; return; }
    if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [items]);

  // Things that grow the log after render (images, "seen by", a taller composer, the phone keyboard)
  // would leave a stuck view short of the bottom: follow them.
  useEffect(() => {
    const el = log.current!;
    const follow = () => { if (stick.current) el.scrollTop = el.scrollHeight; };
    const ro = new ResizeObserver(follow);
    ro.observe(el);
    const mo = new MutationObserver(follow);
    mo.observe(el, { childList: true, subtree: true });
    el.addEventListener('load', follow, true); // capture: load does not bubble
    return () => { ro.disconnect(); mo.disconnect(); el.removeEventListener('load', follow, true); };
  }, []);

  useEffect(() => {
    const read = () => {
      const last = lastId(items);
      if (last && document.visibilityState === 'visible') markRead(id, last).catch(() => {});
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [items, id]);

  useEffect(() => { if (focus) jump(focus); }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps

  useRealtime((e) => {
    if (e.type === 'read' && e.conversationId === id) {
      setReads((l) => l.map((r) => (r.userId === e.userId ? { ...r, messageId: Math.max(r.messageId, e.messageId), at: e.at } : r)));
    }
  });

  // Not loaded (older than the window): load from there on, then scroll.
  async function jump(target: number) {
    if (flash(target)) return;
    const page = await fetchMessages(id, { from: target }).catch(() => null);
    if (!page?.some((m) => m.id === target)) return;
    stick.current = false;
    jumpTo.current = target;
    setItems(page);
    setHasMore(true);
  }

  async function older() {
    const first = items.find((m) => !m.pending);
    if (!first) return;
    const el = log.current!, h = el.scrollHeight;
    const page = await fetchMessages(id, { before: first.id });
    stick.current = false;
    setItems((l) => [...page, ...l.filter((m) => !page.some((p) => p.id === m.id))]);
    setHasMore(page.length >= 50);
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - h; });
  }

  const day = (iso: string) => {
    const d = new Date(iso), today = new Date();
    const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
    return diff === 0 ? t('conv.today') : diff === 1 ? t('conv.yesterday') : d.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  };
  // "Seen by" sits under my newest message.
  const newest = [...items].reverse().find((m) => !m.pending && !m.deleted && m.authorId === me.id);
  const seen = receipts && newest ? reads.filter((r) => r.messageId >= newest.id) : [];

  return (
    <MentionNames.Provider value={useMemo(() => mentionNames(members), [members])}>
      {!online && <div className="notice" role="status" style={{ margin: '12px 20px 0' }}>{t('conv.offline')}</div>}
      <div className="log" role="log" aria-label={t('conv.messages')} ref={log}
        onScroll={(e) => {
          // Only scrolling up unsticks: content that grows after our scroll-to-bottom must not.
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) stick.current = true;
          else if (el.scrollTop < lastTop.current) stick.current = false;
          lastTop.current = el.scrollTop;
        }}>
        {hasMore && <button className="btn small" style={{ alignSelf: 'center' }} onClick={older}>{t('conv.loadOlder')}</button>}
        {!hasMore && intro}
        {!items.length && <p className="faint" style={{ margin: intro ? '0 auto' : 'auto' }}>{t('conv.empty')}</p>}
        {items.map((m, i) => {
          const d = day(m.createdAt);
          return (
            <div key={m.pending ? m.clientId : m.id} style={{ display: 'contents' }}>
              {(i === 0 || day(items[i - 1].createdAt) !== d) && <div className="day">{d}</div>}
              <Message m={m} me={me.id} quick={quick} onReply={setReply} onJump={jump}
                onThread={(x) => router.push(`/c/${id}?thread=${x.threadRootId ?? x.id}`, { scroll: false })}
                footer={m === newest && seen.length ? <SeenBy readers={seen} /> : undefined} />
            </div>
          );
        })}
      </div>
      <Composer conversationId={id} label={t('composer.label', { name: title })}
        placeholder={t(guests ? 'composer.placeholderGuests' : 'composer.placeholder', { name: title })}
        reply={reply} onCancelReply={() => setReply(null)} onSend={(...a) => { stick.current = true; send(...a); }}
        members={members.filter((x) => x.id !== me.id)} />
    </MentionNames.Provider>
  );
}
