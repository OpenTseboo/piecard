// Guest-link rules without DB or framework, unit-tested in invites.test.ts.
import { createHash, createHmac } from 'node:crypto';

export type Validity = 'call' | '24h' | '7d' | 'revoked';
export type GuestPolicy = { guests_see_history?: boolean; max_link_days?: number; allow_unlimited?: boolean };
export const policyOf = (p: unknown): Required<GuestPolicy> => ({ guests_see_history: true, max_link_days: 30, allow_unlimited: true, ...(p as GuestPolicy) });

const HOUR = 3_600_000;

// Expiry for the chosen validity, capped by the workspace policy. null = until revoked.
// "Only this call" also gets the cap, in case the call never ends cleanly.
export function expiryFor(v: Validity, policy: Required<GuestPolicy>, now = Date.now()): Date | null {
  const cap = now + policy.max_link_days * 24 * HOUR;
  if (v === 'revoked') return policy.allow_unlimited ? null : new Date(cap);
  const want = v === '24h' ? now + 24 * HOUR : v === '7d' ? now + 7 * 24 * HOUR : cap;
  return new Date(Math.min(want, cap));
}

type Link = { revokedAt: Date | null; expiresAt: Date | null; maxUses: number | null; uses: number; callId: string | null };

// A link is usable while not revoked, not expired, not used up and, for "only this call", while that call runs.
export const linkUsable = (l: Link, callRunning: boolean, now = Date.now()) =>
  !l.revokedAt && (!l.expiresAt || l.expiresAt.getTime() > now) && (l.maxUses == null || l.uses < l.maxUses) && (!l.callId || callRunning);

// The token is derived from the link id, so it never has to be stored and the link can be copied again.
// 128 bit, hex so the optional room slug in front can use dashes.
export const linkToken = (id: string, secret: string) => createHmac('sha256', secret).update(`invite:${id}`).digest('hex').slice(0, 32);
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

// "/j/relaunch-nordwerk-<token>": the slug is decoration and never checked.
export const parseLinkPath = (s: string) => s.match(/(?:^|-)([0-9a-f]{32})$/)?.[1] ?? null;

export const slugify = (name: string) =>
  name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

export const validName = (n: string) => n.trim().length >= 2 && n.trim().length <= 60;
export const validPasscode = (p: string) => /^\d{6}$/.test(p);
