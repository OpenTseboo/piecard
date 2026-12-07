'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from 'react';
import { createConversation } from '@/app/(app)/actions';
import { search, type SearchFilters, type SearchResult } from '@/app/(app)/search';
import type { Conv } from '@/lib/chat';
import { splitMarks } from '@/lib/search';
import { useLocale, useT } from './I18n';
import { Avatar, Icon } from './ui';

type Opt = { go: () => void; body: ReactNode };

// Sidebar search field plus the ⌘K / Ctrl+K dialog. Combobox + listbox: arrows move, Enter opens, Esc closes
// (native <dialog>, which also returns focus to where it was).
export function Search({ items }: { items: Conv[] }) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const dlg = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [f, setF] = useState<SearchFilters>({ q: '' });
  const [res, setRes] = useState<SearchResult | null>(null);
  const [active, setActive] = useState(0);
  const [, start] = useTransition();
  const set = (p: Partial<SearchFilters>) => setF((x) => ({ ...x, ...p }));

  const open = () => {
    if (!dlg.current!.open) dlg.current!.showModal();
    input.current!.focus();
    input.current!.select();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const any = !!(f.q.trim() || f.author || f.conversation || f.hasFile || f.after || f.before);
  useEffect(() => { // debounced; stale answers are dropped
    if (!any) return setRes(null);
    if (!dlg.current?.open) return;
    let stale = false;
    const timer = setTimeout(() => search(f).then((r) => { if (!stale) { setRes(r); setActive(0); } }), 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [f, any]);

  const title = new Map(items.map((c) => [c.id, c.title]));
  const people = [...new Map(items.flatMap((c) => c.members).map((m) => [m.id, m])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const go = (href: string) => { dlg.current!.close(); router.push(href); };
  const href = (m: { id: number; conversationId: string; threadRootId: number | null; alsoInChannel: boolean }) =>
    m.threadRootId && !m.alsoInChannel ? `/c/${m.conversationId}?thread=${m.threadRootId}&m=${m.id}` : `/c/${m.conversationId}?m=${m.id}`;
  const meta = (conversationId: string, d: Date, extra?: string) =>
    <span className="faint">{[title.get(conversationId), extra, date.format(d)].filter(Boolean).join(' · ')}</span>;

  const groups: { label: string; opts: Opt[] }[] = res ? [
    { label: t('search.messages'), opts: res.messages.map((m) => ({
      go: () => go(href(m)),
      body: <span className="grow"><span className="row" style={{ gap: 6 }}><b>{m.authorName}</b>{meta(m.conversationId, m.createdAt, m.threadRootId && !m.alsoInChannel ? t('search.thread') : undefined)}</span>
        <span className="search-snippet">{splitMarks(m.snippet).map((p, i) => p.hit ? <mark key={i}>{p.text}</mark> : p.text)}</span></span>,
    })) },
    { label: t('search.files'), opts: res.files.map((a) => ({
      go: () => go(href({ ...a, id: a.messageId })),
      body: <><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H6v18h12V7zM14 3v4h4" /></svg><span className="grow"><span className="search-snippet">{a.name}</span>{meta(a.conversationId, a.createdAt)}</span></>,
    })) },
    { label: t('search.people'), opts: res.people.map((p) => ({
      go: () => { // opens or creates the DM (the action redirects)
        dlg.current!.close();
        const fd = new FormData();
        fd.set('members', p.id);
        start(() => createConversation(fd));
      },
      body: <><Avatar id={p.id} name={p.name} /><span className="grow">{p.name} <span className="faint">{p.email}</span></span></>,
    })) },
  ] : [];
  const opts = groups.flatMap((g) => g.opts);
  const optId = (i: number) => `${id}-o${i}`;
  useEffect(() => document.getElementById(optId(active))?.scrollIntoView({ block: 'nearest' }), [active]);

  let n = 0;
  return (
    <>
      <div className="sidebar-search">
        <button type="button" className="search-trigger" onClick={open} aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K">
          <Icon name="search" /><span className="grow">{t('search.open')}</span><kbd>⌘K</kbd>
        </button>
      </div>
      <dialog ref={dlg} className="search-dialog" aria-label={t('search.title')} onClick={(e) => e.target === dlg.current && dlg.current.close()}>
        <div className="search-box">
          <Icon name="search" />
          <input
            ref={input} type="text" enterKeyHint="search" autoComplete="off" spellCheck={false}
            role="combobox" aria-label={t('search.title')} aria-controls={`${id}-list`} aria-autocomplete="list"
            aria-expanded={opts.length > 0} aria-activedescendant={opts.length ? optId(active) : undefined}
            placeholder={t('search.placeholder')} value={f.q} onChange={(e) => set({ q: e.target.value })}
            onKeyDown={(e) => {
              if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && opts.length) {
                e.preventDefault();
                setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length);
              } else if (e.key === 'Enter' && opts[active]) { e.preventDefault(); opts[active].go(); }
            }}
          />
          <button type="button" className="icon-btn" aria-label={t('search.close')} onClick={() => dlg.current!.close()}><Icon name="x" /></button>
        </div>
        <div className="search-filters" role="group" aria-label={t('search.filters')}>
          <select aria-label={t('search.from')} value={f.author ?? ''} onChange={(e) => set({ author: e.target.value || undefined })}>
            <option value="">{t('search.fromAny')}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label={t('search.in')} value={f.conversation ?? ''} onChange={(e) => set({ conversation: e.target.value || undefined })}>
            <option value="">{t('search.inAny')}</option>
            {items.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
          <label><input type="checkbox" checked={!!f.hasFile} onChange={(e) => set({ hasFile: e.target.checked })} />{t('search.hasFile')}</label>
          <label>{t('search.after')} <input type="date" value={f.after ?? ''} max={f.before} onChange={(e) => set({ after: e.target.value || undefined })} /></label>
          <label>{t('search.before')} <input type="date" value={f.before ?? ''} min={f.after} onChange={(e) => set({ before: e.target.value || undefined })} /></label>
        </div>
        <p role="status" className="search-status faint">{res && (opts.length ? t('search.count', { n: opts.length }) : t('search.none'))}</p>
        <div id={`${id}-list`} role="listbox" aria-label={t('search.title')} className="search-results">
          {groups.map((g, gi) => g.opts.length > 0 && (
            <div key={gi} role="group" aria-labelledby={`${id}-g${gi}`}>
              <div id={`${id}-g${gi}`} className="section-label" role="presentation">{g.label}</div>
              {g.opts.map((o) => {
                const i = n++;
                return (
                  <div key={i} id={optId(i)} role="option" aria-selected={i === active} className="search-opt"
                    onClick={o.go} onMouseMove={() => i !== active && setActive(i)}>{o.body}</div>
                );
              })}
            </div>
          ))}
        </div>
      </dialog>
    </>
  );
}
