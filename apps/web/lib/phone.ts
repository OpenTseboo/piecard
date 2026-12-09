// Phone helpers: number normalisation (E.164), premium-destination block, vCard import.

export type ContactInput = {
  name: string; company?: string; role?: string; email?: string; note?: string;
  numbers: { number: string; label: string }[];
};

/** E.164 or null (service codes, letters, empty, too short/long). */
export function normalizeNumber(raw: string, country = '49'): string | null {
  const s = raw.trim().replace(/\(0\)/g, '');
  if (!s || /[^\d\s+()\-./]/.test(s)) return null;
  const d = s.replace(/\D/g, '');
  let e164: string;
  if (s.startsWith('+')) e164 = '+' + d;
  else if (d.startsWith('00')) e164 = '+' + d.slice(2);
  else if (d.startsWith('0')) e164 = '+' + country + d.slice(1);
  else return null; // ponytail: bare local numbers are ambiguous, rejected
  return /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : null;
}

const BLOCKED = ['+49900', '+49137', '+49118', '+4919', '+881', '+882', '+883', '+870'];
export const blockedDestination = (e164: string): boolean => BLOCKED.some((p) => e164.startsWith(p));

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
