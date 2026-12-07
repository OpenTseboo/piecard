import { createHmac, timingSafeEqual } from 'node:crypto';

// Socket token: base64url(json).base64url(hmac). Issued by web, checked here. Same code in apps/web/lib/realtime.ts.
export type Claims = { u: string; w: string; g?: 1; exp: number }; // g: guest

const sign = (data: string, secret: string) => createHmac('sha256', secret).update(data).digest('base64url');

export function issue(claims: Omit<Claims, 'exp'>, secret: string, ttlSec = 60): string {
  const data = Buffer.from(JSON.stringify({ ...claims, exp: Date.now() + ttlSec * 1000 })).toString('base64url');
  return `${data}.${sign(data, secret)}`;
}

export function verify(token: string, secret: string): Claims | null {
  const [data, mac] = token.split('.');
  if (!data || !mac) return null;
  const a = Buffer.from(mac), b = Buffer.from(sign(data, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const claims = JSON.parse(Buffer.from(data, 'base64url').toString()) as Claims;
  return claims.exp > Date.now() ? claims : null;
}
