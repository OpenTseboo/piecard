import { timingSafeEqual } from 'node:crypto';

// Epoch ms of the last {type:'active'} (or connect) per socket; "last active device" = highest value.
export const lastActive = new WeakMap<object, number>();

export const pickLast = <T extends object>(set: Set<T>): T | undefined =>
  [...set].reduce<T | undefined>((best, s) => (!best || (lastActive.get(s) ?? 0) >= (lastActive.get(best) ?? 0) ? s : best), undefined);

// GET /online?w=&u= for web (internal). Any open socket counts, also guests and "appear offline": they still ring.
export function handleOnline(url: string, auth: string | undefined, sockets: Map<string, Set<object>>, secret: string) {
  const a = Buffer.from(auth ?? ''), b = Buffer.from(`Bearer ${secret}`);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { status: 401, body: { error: 'unauthorized' } };
  const q = new URL(url, 'http://x').searchParams;
  return { status: 200, body: { online: !!sockets.get(`${q.get('w')}:${q.get('u')}`)?.size } };
}
