// Small Markdown subset for messages, parsed into a tree (rendered by components/RichText, never as HTML):
// ```code block```, `code`, **bold**, *italic* / _italic_, ~~strike~~, http(s) links and @mentions of known names.
// ponytail: no lists, quotes or headings; add when people ask for them
export type MdNode =
  | string
  | { t: 'pre' | 'code'; text: string }
  | { t: 'a'; href: string }
  | { t: 'at'; name: string }
  | { t: 'b' | 'i' | 's'; c: MdNode[] };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parse(text: string, names: string[] = []): MdNode[] {
  return text.split(/```(?:[a-z0-9+-]*\n)?([\s\S]*?)```/).flatMap((part, i) =>
    i % 2 ? [{ t: 'pre' as const, text: part.replace(/\n$/, '') }] : inline(part, matcher(names)));
}

function matcher(names: string[]) {
  const sorted = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length).map(esc);
  const at = sorted.length ? `|@(?<at>${sorted.join('|')})(?![\\p{L}\\p{N}])` : '';
  return new RegExp(
    '`(?<code>[^`\\n]+)`'
    + '|\\*\\*(?<b>.+?)\\*\\*'
    + '|~~(?<s>.+?)~~'
    + '|(?<![\\p{L}\\p{N}_*])(?<im>[*_])(?![\\s*_])(?<i>.+?)(?<![\\s*_])\\k<im>(?![\\p{L}\\p{N}_*])'
    + '|(?<url>https?:\\/\\/[^\\s<>]*[^\\s<>.,:;"\')\\]!?])'
    + at,
    'gu',
  );
}

function inline(s: string, re: RegExp): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of s.matchAll(new RegExp(re))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const g = m.groups!;
    if (g.code != null) out.push({ t: 'code', text: g.code });
    else if (g.b != null) out.push({ t: 'b', c: inline(g.b, re) });
    else if (g.s != null) out.push({ t: 's', c: inline(g.s, re) });
    else if (g.i != null) out.push({ t: 'i', c: inline(g.i, re) });
    else if (g.url != null) out.push({ t: 'a', href: g.url });
    else out.push({ t: 'at', name: g.at });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
