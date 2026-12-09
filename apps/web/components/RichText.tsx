'use client';
import { createContext, Fragment, useContext, useMemo, type ReactNode } from 'react';
import { blocks, type Block, type MdNode } from '@/lib/markdown';
import { ROOM } from '@/lib/sounds';

// Names that can be mentioned here (full names, first names, @raum), set by Conversation/Thread.
export const MentionNames = createContext<string[]>([]);
export const mentionNames = (members: { name: string }[]) =>
  [...members.flatMap((m) => [m.name, m.name.split(/\s+/)[0]]), ...ROOM, ...ROOM.map((r) => r[0].toUpperCase() + r.slice(1))];

function render(nodes: MdNode[]): ReactNode {
  return nodes.map((n, i) => {
    if (typeof n === 'string') return <Fragment key={i}>{n}</Fragment>;
    switch (n.t) {
      case 'pre': return <pre key={i}><code>{n.text}</code></pre>;
      case 'code': return <code key={i}>{n.text}</code>;
      case 'a': return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">{n.c ? render(n.c) : n.href}</a>;
      case 'img': return <a key={i} href={n.src} target="_blank" rel="noopener noreferrer" className="md-img"><img src={n.src} alt={n.alt} loading="lazy" /></a>;
      case 'at': return <span key={i} className="mention">@{n.name}</span>;
      case 'b': return <strong key={i}>{render(n.c)}</strong>;
      case 'i': return <em key={i}>{render(n.c)}</em>;
      case 's': return <del key={i}>{render(n.c)}</del>;
    }
  });
}

// onTask: flips a checkbox (index in document order); without it checkboxes are read-only.
function renderBlocks(bs: Block[], onTask?: (i: number) => void): ReactNode {
  return bs.map((b, i) => {
    switch (b.t) {
      case 'p': return <p key={i}>{render(b.c)}</p>;
      case 'h': { const H = `h${b.level + 2}` as 'h3'; return <H key={i} className="md-h">{render(b.c)}</H>; }
      case 'quote': return <blockquote key={i}>{renderBlocks(b.c, onTask)}</blockquote>;
      case 'pre': return <pre key={i}><code>{b.text}</code></pre>;
      case 'list': {
        const items = b.items.map((it, j) => it.task
          ? <li key={j} className="task"><input type="checkbox" checked={it.task.checked} disabled={!onTask}
              onChange={() => onTask?.(it.task!.index)} aria-label={plainLabel(it.c)} /><div>{renderBlocks(it.c, onTask)}</div></li>
          : <li key={j}>{renderBlocks(it.c, onTask)}</li>);
        const tasks = b.items.some((it) => it.task);
        return b.ordered ? <ol key={i} start={b.start}>{items}</ol> : <ul key={i} className={tasks ? 'tasks' : undefined}>{items}</ul>;
      }
    }
  });
}

// Accessible name of a checkbox: the text of its first paragraph.
function plainLabel(bs: Block[]) {
  const first = bs[0];
  const text = (ns: MdNode[]): string => ns.map((n) => (typeof n === 'string' ? n : 'c' in n && n.c ? text(n.c) : 'text' in n ? n.text : 'name' in n ? `@${n.name}` : '')).join('');
  return first && (first.t === 'p' || first.t === 'h') ? text(first.c) : '';
}

export function RichText({ text, onTask }: { text: string; onTask?: (i: number) => void }) {
  const names = useContext(MentionNames);
  const tree = useMemo(() => blocks(text, names), [text, names]);
  return <div className="md">{renderBlocks(tree, onTask)}</div>;
}
