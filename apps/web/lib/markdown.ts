// Markdown for messages, parsed into a tree (rendered by components/RichText, never as HTML). Written by the Tiptap
// composer, but old plain-text messages parse the same way.
// Blocks: paragraphs (single newlines stay line breaks), # to ### headings, > quotes, - / 1. lists (nested by indent),
// - [ ] tasks, ``` code blocks. Inline: `code`, **bold**, *italic* / _italic_, ~~strike~~, [text](url), <url>, bare
// http(s) links, ![alt](/api/files/<id>) images, \-escapes and @mentions of known names.
export type MdNode =
  | string
  | { t: 'pre' | 'code'; text: string }
  | { t: 'a'; href: string; c?: MdNode[] }
  | { t: 'img'; src: string; alt: string }
  | { t: 'at'; name: string }
  | { t: 'b' | 'i' | 's'; c: MdNode[] };

export type ListItem = { task: { checked: boolean; index: number } | null; c: Block[] };
export type Block =
  | { t: 'p'; c: MdNode[] }
  | { t: 'h'; level: number; c: MdNode[] }
  | { t: 'quote'; c: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'pre'; text: string };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Only our own uploads are shown inline: no remote images (tracking pixels).
export const IMAGE_SRC = /^\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

// Inline-only parse (code fences become 'pre'): previews, quotes and the tests of the inline rules.
export function parse(text: string, names: string[] = []): MdNode[] {
  return text.split(/```(?:[a-z0-9+-]*\n)?([\s\S]*?)```/).flatMap((part, i) =>
    i % 2 ? [{ t: 'pre' as const, text: part.replace(/\n$/, '') }] : inline(part, matcher(names)));
}

function matcher(names: string[]) {
  const sorted = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length).map(esc);
  const at = sorted.length ? `|@(?<at>${sorted.join('|')})(?![\\p{L}\\p{N}])` : '';
  return new RegExp(
    '\\\\(?<esc>[!-/:-@\\[-`{-~])'
    + '|`(?<code>[^`\\n]+)`'
    + '|!\\[(?<alt>[^\\]\\n]*)\\]\\((?<src>[^)\\s]+)\\)'
    + '|\\[(?<lt>[^\\]\\n]+)\\]\\((?<lh>[^)\\s]+)\\)'
    + '|<(?<au>https?:\\/\\/[^\\s<>]+)>'
    + '|\\*\\*(?<b>.+?)\\*\\*'
    + '|~~(?<s>.+?)~~'
    + '|(?<![\\p{L}\\p{N}_*\\\\])(?<im>[*_])(?![\\s*_])(?<i>.+?)(?<![\\s*_\\\\])\\k<im>(?![\\p{L}\\p{N}_*])'
    + '|(?<url>https?:\\/\\/[^\\s<>]*[^\\s<>.,:;"\')\\]!?])'
    + at,
    'gu',
  );
}

function inline(s: string, re: RegExp): MdNode[] {
  const out: MdNode[] = [];
  const text = (v: string) => (typeof out.at(-1) === 'string' ? (out[out.length - 1] += v) : out.push(v));
  let last = 0;
  for (const m of s.matchAll(new RegExp(re))) {
    if (m.index > last) text(s.slice(last, m.index));
    const g = m.groups!;
    if (g.esc != null) text(g.esc);
    else if (g.code != null) out.push({ t: 'code', text: g.code });
    else if (g.src != null) out.push(IMAGE_SRC.test(g.src) ? { t: 'img', src: g.src, alt: g.alt } : SAFE_HREF.test(g.src) ? { t: 'a', href: g.src, c: [g.alt || g.src] } : m[0]);
    else if (g.lh != null) out.push(SAFE_HREF.test(g.lh) ? { t: 'a', href: g.lh, c: inline(g.lt, re) } : m[0]);
    else if (g.au != null) out.push({ t: 'a', href: g.au });
    else if (g.b != null) out.push({ t: 'b', c: inline(g.b, re) });
    else if (g.s != null) out.push({ t: 's', c: inline(g.s, re) });
    else if (g.i != null) out.push({ t: 'i', c: inline(g.i, re) });
    else if (g.url != null) out.push({ t: 'a', href: g.url });
    else out.push({ t: 'at', name: g.at });
    last = m.index + m[0].length;
  }
  if (last < s.length) text(s.slice(last));
  return out;
}

const FENCE = /^ {0,3}```/;
const HEADING = /^ {0,3}(#{1,3})\s+(.*?)\s*#*\s*$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+/;
const indent = (l: string) => l.match(/^ */)![0].length;

export function blocks(text: string, names: string[] = []): Block[] {
  const re = matcher(names), tasks = { n: 0 };
  return parseBlocks(text.replace(/\r\n?/g, '\n').split('\n'), re, tasks);
}

function parseBlocks(lines: string[], re: RegExp, tasks: { n: number }): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ t: 'p', c: inline(para.map((l) => l.replace(/(\\| {2,})$/, '')).join('\n'), re) }); // hard breaks
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) { flush(); continue; }
    if (FENCE.test(l)) {
      const end = lines.findIndex((x, j) => j > i && FENCE.test(x));
      if (end > 0) { flush(); out.push({ t: 'pre', text: lines.slice(i + 1, end).join('\n') }); i = end; continue; }
    }
    const h = l.match(HEADING);
    if (h) { flush(); out.push({ t: 'h', level: h[1].length, c: inline(h[2], re) }); continue; }
    if (QUOTE.test(l)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) q.push(lines[i++].replace(QUOTE, ''));
      i--;
      out.push({ t: 'quote', c: parseBlocks(q, re, tasks) });
      continue;
    }
    const it = l.match(ITEM);
    if (it && (!para.length || /^[-*+]|^1[.)]/.test(it[2]))) { // "2. " inside a sentence stays text
      flush();
      const ordered = /\d/.test(it[2]);
      const list: Block & { t: 'list' } = { t: 'list', ordered, start: ordered ? parseInt(it[2], 10) : 1, items: [] };
      while (i < lines.length) {
        const m = lines[i].match(ITEM);
        if (!m || /\d/.test(m[2]) !== ordered || indent(lines[i]) > 3) break;
        const width = m[1].length + m[2].length + 1;
        const body = [m[3]];
        // Continuation: indented lines, also across blank lines while the next one is still indented.
        for (i++; i < lines.length; i++) {
          if (lines[i].trim() && indent(lines[i]) >= 2) body.push(lines[i].slice(Math.min(width, indent(lines[i]))));
          else if (!lines[i].trim() && i + 1 < lines.length && indent(lines[i + 1]) >= 2 && lines[i + 1].trim()) body.push('');
          else break;
        }
        const tm = body[0].match(TASK);
        const task = tm ? { checked: tm[1] !== ' ', index: tasks.n++ } : null;
        if (tm) body[0] = body[0].slice(tm[0].length);
        list.items.push({ task, c: parseBlocks(body, re, tasks) });
        while (i < lines.length && !lines[i].trim() && lines[i + 1]?.match(ITEM)) i++; // loose list
      }
      i--;
      out.push(list);
      continue;
    }
    para.push(l);
  }
  flush();
  return out;
}

// Flips the n-th task checkbox (document order, same count as blocks()); null if there is none.
export function toggleTask(text: string, n: number): string | null {
  const lines = text.split('\n');
  let k = 0, fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i].replace(/^(\s*>\s?)+/, ''))) { fence = !fence; continue; }
    if (fence) continue;
    const m = lines[i].match(/^((?:\s*>\s?)*\s*(?:[-*+]|\d{1,9}[.)])\s+\[)([ xX])(\]\s)/);
    if (m && k++ === n) {
      lines[i] = m[1] + (m[2] === ' ' ? 'x' : ' ') + m[3] + lines[i].slice(m[0].length);
      return lines.join('\n');
    }
  }
  return null;
}

// One line of plain text for previews, notifications and quotes.
export function plain(text: string): string {
  return text
    .replace(/```[a-z0-9+-]*\n?/g, '')
    .replace(/!\[([^\]\n]*)\]\([^)\s]+\)/g, (_, alt) => `🖼 ${alt}`.trim())
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '$1')
    .replace(/^(?:\s*>\s?)*\s*(?:#{1,3}\s+|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?/gm, '')
    .replace(/\*\*|~~|`/g, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
}

// Upload ids shown inline in the text (sent with the message, hidden from the attachment list).
export const inlineImageIds = (text: string) =>
  [...text.matchAll(/!\[[^\]\n]*\]\((\/api\/files\/[0-9a-f-]{36})\)/gi)].map((m) => m[1].slice('/api/files/'.length));
