import { createHmac } from 'node:crypto';
import { headers } from 'next/headers';
import { createClient } from 'redis';

type Client = ReturnType<typeof createClient>;
const g = globalThis as unknown as { pcRedis?: Promise<Client> };
export const redis = () => (g.pcRedis ??= createClient({ url: process.env.REDIS_URL }).connect() as Promise<Client>);

// Realtime fan-out, see apps/realtime/server.ts.
export type RtEvent =
  | { type: 'message'; message: MessageDto }
  | { type: 'conversation'; conversationId: string }
  | { type: 'logout' };

export type MessageDto = {
  id: number; conversationId: string; authorId: string; authorName: string; clientId: string; text: string; createdAt: string;
};

export async function publish(workspaceId: string, userIds: string[], event: RtEvent) {
  if (userIds.length) await (await redis()).publish('piecard:events', JSON.stringify({ workspaceId, userIds, event }));
}

// Same format as apps/realtime/token.ts (tested there). 60 s: only checked when the socket opens.
export function realtimeToken(u: string, w: string) {
  const data = Buffer.from(JSON.stringify({ u, w, exp: Date.now() + 60_000 })).toString('base64url');
  return `${data}.${createHmac('sha256', process.env.REALTIME_SECRET!).update(data).digest('base64url')}`;
}

// Fixed window per key. Behind Traefik the first X-Forwarded-For entry is the client.
export async function rateLimited(key: string, max: number, windowSec: number) {
  const r = await redis();
  const k = `rl:${key}`;
  const n = await r.incr(k);
  if (n === 1) await r.expire(k, windowSec);
  return n > max;
}

export const clientIp = async () => (await headers()).get('x-forwarded-for')?.split(',')[0].trim() ?? 'local';
