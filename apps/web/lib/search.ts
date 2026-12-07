// Pure search helpers, shared by the server action and the dialog.

// ts_headline markers: private-use chars, so user text never needs HTML.
export const MARK = ['', ''] as const;

// Splits ts_headline output into plain and highlighted parts.
export function splitMarks(s: string): { text: string; hit: boolean }[] {
  return s.split(MARK[0]).flatMap((chunk, i) => {
    if (i === 0) return [{ text: chunk, hit: false }];
    const [hit, ...rest] = chunk.split(MARK[1]);
    return [{ text: hit, hit: true }, { text: rest.join(''), hit: false }];
  }).filter((p) => p.text);
}

// Last plain word as prefix term ("Proj" finds "Projekt"). Plain letters/digits only, so to_tsquery can't fail;
// "-word" (exclusion) and quoted phrases are left to websearch_to_tsquery.
export function prefixParts(q: string): [head: string, last: string] | null {
  const m = q.match(/^(|.*\s)([\p{L}\p{N}]+)$/u);
  return m ? [m[1].trim(), m[2]] : null;
}

// For ilike: % and _ match literally.
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, '\\$&');
