import { createHmac, randomBytes } from 'node:crypto';

// RFC 6238 TOTP (SHA-1, 6 digits, 30 s), the default every authenticator app supports.
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf: Buffer): string {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += A[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}

function unbase32(s: string): Buffer {
  let bits = '';
  for (const c of s.replace(/[=\s]/g, '').toUpperCase()) bits += A.indexOf(c).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secret: string, now = Date.now()): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest();
  const code = (h.readUInt32BE(h[h.length - 1] & 0xf) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

// ponytail: no replay guard inside the 90 s window; store last used step per user if that matters.
export const verifyTotp = (secret: string, code: string, now = Date.now()) =>
  /^\d{6}$/.test(code.trim()) && [-1, 0, 1].some((w) => totp(secret, now + w * 30_000) === code.trim());

export const newTotpSecret = () => base32(randomBytes(20));

export const totpUri = (secret: string, account: string, issuer: string) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
