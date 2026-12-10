// Phone helpers: number normalisation (E.164), premium-destination block, vCard import.

export type ContactInput = {
  name: string; company?: string; role?: string; email?: string; note?: string;
  numbers: { number: string; label: string }[];
};

function e164Of(raw: string, country: string): string | null {
  const s = raw.trim().replace(/\(0\)/g, '');
  if (!s || /[^\d\s+()\-./]/.test(s)) return null;
  const d = s.replace(/\D/g, '');
  if (s.startsWith('+')) return trunkZero('+' + d);
  if (d.startsWith('00')) return trunkZero('+' + d.slice(2));
  if (d.startsWith('0')) return '+' + country + d.slice(1);
  return null; // ponytail: bare local numbers are ambiguous, rejected
}

// "+49 0900…": a 0 after +49 is the national trunk prefix and never part of the number (carriers strip it).
// ponytail: only +49, the country the premium list covers; Italy (+39) keeps its 0, so no generic rule.
const trunkZero = (e164: string) => e164.replace(/^\+490+/, '+49');

/** E.164 or null (service codes, letters, empty, too short/long). */
export function normalizeNumber(raw: string, country = '49'): string | null {
  const e164 = e164Of(raw, country);
  return e164 && /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : null;
}

/** First contact with a number that starts with what is typed so far (dialpad live match, at least 4 digits). */
export function matchContact<T extends { numbers: { number: string }[] }>(list: T[], typed: string): { contact: T; number: string } | undefined {
  const p = e164Of(typed, '49');
  if (!p || p.length < 6) return undefined;
  for (const contact of list) { const n = contact.numbers.find((x) => x.number.startsWith(p)); if (n) return { contact, number: n.number }; }
}

// German premium/service ranges, global satellite/network codes, and destinations common in toll fraud (IRSF, one-ring
// callbacks). ponytail: static list, a carrier rate table if it ever needs to be exact.
const BLOCKED = [
  '+49900', '+49137', '+49118', '+4919', '+49180', '+49700', '+4912', // DE: premium, mass calls, directory, service, personal, innovative
  '+870', '+881', '+882', '+883', // Inmarsat, global satellite, international networks
  '+53', '+224', '+231', '+232', '+239', '+246', '+252', // Cuba, Guinea, Liberia, Sierra Leone, São Tomé, Diego Garcia, Somalia
  '+674', '+675', '+677', '+678', '+681', '+682', '+683', '+686', '+688', '+690', // Pacific islands
  '+1268', '+1284', '+1345', '+1441', '+1473', '+1649', '+1664', '+1758', '+1767', '+1784', // NANP Caribbean (one-ring scams)
  '+1809', '+1829', '+1849', '+1868', '+1869', '+1876',
];
export const blockedDestination = (e164: string): boolean => BLOCKED.some((p) => trunkZero(e164).startsWith(p));

/** For log lines: hides anything that looks like a phone number (5+ digits, spaces, dashes and slashes inside). */
export const maskNumbers = (s: string): string => s.replace(/\+?\d[\d\s\-/]{3,}\d/g, '***');

const qp = (v: string) => Buffer.from(v.replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
const unescape = (v: string) => v.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

function label(params: string): string {
  if (/CELL|MOBILE/i.test(params)) return 'Mobil';
  if (/WORK/i.test(params)) return 'Geschäftlich';
  if (/HOME/i.test(params)) return 'Privat';
  return 'Sonstige';
}

export function parseVcards(text: string): ContactInput[] {
  // unfold (RFC folding), then QP soft line breaks
  const lines: string[] = [];
  for (const l of text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    const prev = lines[lines.length - 1];
    if (prev !== undefined && /QUOTED-PRINTABLE/i.test(prev) && prev.endsWith('=')) lines[lines.length - 1] = prev.slice(0, -1) + l;
    else lines.push(l);
  }
  const out: ContactInput[] = [];
  let cur: ContactInput | null = null;
  let fn = '', n = '';
  for (const line of lines) {
    const up = line.trim().toUpperCase();
    if (up === 'BEGIN:VCARD') { cur = { name: '', numbers: [] }; fn = n = ''; continue; }
    if (up === 'END:VCARD') {
      if (cur) { cur.name = fn || n; if (cur.name) out.push(cur); }
      cur = null; continue;
    }
    const i = line.indexOf(':');
    if (!cur || i < 0) continue;
    const [prop, ...p] = line.slice(0, i).split(';');
    const params = p.join(';');
    let v = line.slice(i + 1);
    v = /QUOTED-PRINTABLE/i.test(params) ? qp(v) : v;
    switch (prop.toUpperCase().replace(/^.*\./, '')) {
      case 'FN': fn = unescape(v).trim(); break;
      case 'N': { const [fam = '', giv = ''] = v.split(';').map((x) => unescape(x).trim()); n = [giv, fam].filter(Boolean).join(' '); break; }
      case 'ORG': cur.company = unescape(v.split(';')[0]).trim() || undefined; break;
      case 'TITLE': cur.role = unescape(v).trim() || undefined; break;
      case 'EMAIL': cur.email ??= v.trim() || undefined; break;
      case 'NOTE': cur.note = unescape(v).trim() || undefined; break;
      case 'TEL': {
        const number = normalizeNumber(v.replace(/^tel:/i, ''));
        if (number) cur.numbers.push({ number, label: label(params) });
        break;
      }
    }
  }
  return out;
}

export function findContact<T extends { numbers: { number: string }[] }>(list: T[], e164: string): T | undefined {
  return list.find((c) => c.numbers.some((n) => n.number === e164));
}

const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const CTRL = /[\x00-\x1f\x7f]/; // would break the Asterisk account file (and with it syncAll for every tenant)

/** Validated, trimmed SIP account fields, or null. Runs before anything is written to the DB. */
export function checkSipInput(i: { server: string; domain?: string; username: string; password?: string; displayName: string; number: string }) {
  const [server, domain, username, displayName] = [i.server, i.domain ?? '', i.username, i.displayName].map((v) => String(v ?? '').trim());
  const number = normalizeNumber(String(i.number ?? ''));
  const password = String(i.password ?? '');
  if ([server, domain, username, displayName, password].some((v) => CTRL.test(v))) return null;
  if (!HOST.test(server.toLowerCase()) || (domain && !HOST.test(domain.toLowerCase()))) return null;
  if (!username || username.length > 100 || !displayName || displayName.length > 80 || !number) return null;
  return { server: server.toLowerCase(), domain: domain.toLowerCase() || null, username, displayName, number, password };
}

/** "+49 221 4710552": German numbers split after a 3-digit area code (ponytail: no area-code table), others stay E.164. */
export const formatNumber = (e164: string): string => (/^\+49\d{8,}$/.test(e164) ? `+49 ${e164.slice(3, 6)} ${e164.slice(6)}` : e164);

export type StoredContact = { id: string; name: string; company: string | null; role: string | null; email: string | null; note: string | null; numbers: { number: string; label: string }[] };
export type ImportRow = Omit<StoredContact, 'id'> & { id: string | null };

/**
 * vCard import: a contact whose number already exists (in the DB or earlier in the file) is merged: missing numbers and
 * empty fields are filled, nothing is overwritten. Contacts without a valid number are skipped. `rows` = new (id null) or changed ones.
 */
export function planImport(existing: StoredContact[], parsed: ContactInput[]): { rows: ImportRow[]; added: number; merged: number; skipped: number } {
  const work = existing.map((c) => ({ c: { ...c, numbers: [...c.numbers] } as ImportRow, dirty: false }));
  let added = 0, merged = 0, skipped = 0;
  for (const p of parsed) {
    if (!p.numbers.length) { skipped++; continue; }
    const hit = work.find((w) => w.c.numbers.some((n) => p.numbers.some((m) => m.number === n.number)));
    const w = hit ?? { c: { id: null, name: p.name, company: null, role: null, email: null, note: null, numbers: [] } as ImportRow, dirty: true };
    if (hit) merged++; else { added++; work.push(w); }
    for (const k of ['company', 'role', 'email', 'note'] as const) if (!w.c[k] && p[k]) { w.c[k] = p[k]!; w.dirty = true; }
    for (const n of p.numbers) if (!w.c.numbers.some((x) => x.number === n.number)) { w.c.numbers.push(n); w.dirty = true; }
  }
  return { rows: work.filter((w) => w.dirty).map((w) => w.c), added, merged, skipped };
}

/** Contact search by number: national input ("0221 47") is mapped like normalizeNumber does, bare digits match anywhere. */
export function searchNumber(numbers: { number: string }[], q: string): boolean {
  const e = e164Of(q, '49');
  const d = e ? e.slice(1) : q.replace(/\D/g, '');
  return d.length > 1 && numbers.some((n) => n.number.includes(d));
}

// "After the call" reminders wait at this time (far future) until my running call ends; never show it as a time.
export const AFTER_CALL = Date.UTC(9999, 11, 31);
