'use client';
import { createContext, Fragment, useContext, useMemo, type ReactNode } from 'react';
import { parse, type MdNode } from '@/lib/markdown';

// Names that can be mentioned here (full names and first names), set by Conversation/Thread.
export const MentionNames = createContext<string[]>([]);
export const mentionNames = (members: { name: string }[]) => members.flatMap((m) => [m.name, m.name.split(/\s+/)[0]]);

function render(nodes: MdNode[]): ReactNode {
  return nodes.map((n, i) => {
    if (typeof n === 'string') return <Fragment key={i}>{n}</Fragment>;
    switch (n.t) {
      case 'pre': return <pre key={i}><code>{n.text}</code></pre>;
      case 'code': return <code key={i}>{n.text}</code>;
      case 'a': return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">{n.href}</a>;
      case 'at': return <span key={i} className="mention">@{n.name}</span>;
      case 'b': return <strong key={i}>{render(n.c)}</strong>;
      case 'i': return <em key={i}>{render(n.c)}</em>;
      case 's': return <del key={i}>{render(n.c)}</del>;
    }
  });
}

export function RichText({ text }: { text: string }) {
  const names = useContext(MentionNames);
  return <>{useMemo(() => render(parse(text, names)), [text, names])}</>;
}
