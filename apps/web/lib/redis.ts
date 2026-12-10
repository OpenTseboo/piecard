import { createHmac } from 'node:crypto';
import { headers } from 'next/headers.js'; // .js: lets node --test load this file
import { createClient } from 'redis';
import type { CallDto } from './calls';
import type { PhoneCallDto } from './phone-types';

type Client = ReturnType<typeof createClient>;
const g = globalThis as unknown as { pcRedis?: Promise<Client> };
export const redis = () => (g.pcRedis ??= createClient({ url: process.env.REDIS_URL }).connect() as Promise<Client>);

// Realtime fan-out, see apps/realtime/server.ts.
export type RtEvent =
  | { type: 'message'; message: MessageDto; new?: true } // new, or changed (edit, delete, reaction, thread stats, transcript): replaces by id
  | { type: 'read'; conversationId: string; userId: string; messageId: number; at: string }
  | { type: 'conversation'; conversationId: string }
  | { type: 'logout' }
  | { type: 'call'; conversationId: string; call: CallDto | null } // started, someone joined/left, ended
  | { type: 'ring'; call: CallDto; title: string; from: { id: string; name: string }; video: boolean }
  | { type: 'ringStop'; callId: string } // answered on another device, declined, or timed out
  | { type: 'declined'; callId: string; name: string; text?: string }
  | { type: 'knock'; callId: string; guest: Knock } // a guest waits; moderators in the call see it
  | { type: 'knockDone'; callId: string; guestId: string } // admitted, declined, cancelled or timed out
  | { type: 'callKey'; callId: string; key: string } // E2EE key rotated after a guest left
  | { type: 'phoneRing'; call: PhoneCallDto; contact: { id: string; name: string; company: string | null; tone: string | null; ringThrough: boolean } | null; onlyLast?: true }
  | { type: 'phoneRingStop'; id: string }
  | { type: 'phoneCall'; call: PhoneCallDto }
  | { type: 'sounds' } // my sound settings or ringtones changed: other devices reload them
  | { type: 'typing'; conversationId: string; threadRootId: number | null; userId: string; name: string }
  | { type: 'presence'; states: Record<string, 'online' | 'dnd' | 'offline'> }; // sent by realtime itself: snapshot on connect, then changes

export type Knock = { id: string; name: string; company: string | null; link: string };

export type AttachmentDto = {
  id: string; kind: 'file' | 'image' | 'voice'; name: string; mime: string; size: number;
  durationMs: number | null; waveform: number[] | null; transcript: string | null;
};

export type MessageDto = {
  id: number; conversationId: string; authorId: string; authorName: string; authorGuest: string | null; clientId: string; text: string; createdAt: string;
  editedAt: string | null; deleted: boolean;
  replyTo: { id: number; authorName: string; text: string; deleted: boolean; attachment: AttachmentDto | null } | null;
  threadRootId: number | null; alsoInChannel: boolean;
  thread: { count: number; lastAt: string; authors: { id: string; name: string }[] } | null; // only on thread roots
  reactions: { emoji: string; users: { id: string; name: string }[] }[];
  attachments: AttachmentDto[];
  call: 'missed' | null; // system line instead of text
};

export async function publish(workspaceId: string, userIds: string[], event: RtEvent) {
  if (userIds.length) await (await redis()).publish('piecard:events', JSON.stringify({ workspaceId, userIds, event }));
}

// Any open socket of the user (guests and "appear offline" included), asked from realtime's internal HTTP.
// Bounded: Asterisk waits on this answer (CURL httptimeout 5 s); a hung or unreachable realtime counts as offline.
export async function isOnline(workspaceId: string, userId: string, ms = 2000): Promise<boolean> {
  const base = process.env.REALTIME_INTERNAL_URL ?? 'http://realtime:3001';
  try {
    const signal = AbortSignal.timeout(ms);
    const res = await fetch(`${base}/online?w=${encodeURIComponent(workspaceId)}&u=${encodeURIComponent(userId)}`, { headers: { authorization: `Bearer ${process.env.REALTIME_SECRET}` }, signal });
    return res.ok && (await res.json()).online === true;
  } catch (e) {
    console.error('phone: realtime online check failed, treating as offline:', (e as Error).message);
    return false;
  }
}

// Same format as apps/realtime/token.ts (tested there). 60 s: only checked when the socket opens.
export function realtimeToken(u: string, w: string, guest = false) {
  const data = Buffer.from(JSON.stringify({ u, w, ...(guest ? { g: 1 } : {}), exp: Date.now() + 60_000 })).toString('base64url');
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
