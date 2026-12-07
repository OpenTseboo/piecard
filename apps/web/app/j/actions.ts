'use server';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { DAY, endSession, issueToken, sessionAccount, startSession, verifyPassword } from '@/lib/auth';
import { memberIds } from '@/lib/calls';
import { withTenant } from '@/lib/db';
import { admit, canJoinNow, disableGuests, KNOCK_MS, linkName, roomTitle, runningCall } from '@/lib/guests';
import { getT } from '@/lib/i18n-server';
import { linkUsable, tokenHash, validName } from '@/lib/invites';
import { sendMail } from '@/lib/mail';
import { clientIp, publish, rateLimited } from '@/lib/redis';
import { inviteLink, user } from '@/lib/schema';
import { getWorkspace, origin } from '@/lib/tenant';

export type JoinResult = { error: string } | { waiting: boolean; to: string };

export async function joinAsGuest(token: string, form: FormData): Promise<JoinResult> {
  const t = await getT();
  if (await rateLimited(`link:${await clientIp()}`, 30, 60)) return { error: t('error.rate') };
  const ws = await getWorkspace();
  const name = String(form.get('name') ?? '').trim();
  const company = String(form.get('company') ?? '').trim().slice(0, 60) || null;
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  if (!validName(name)) return { error: t('join.badName') };
  const r = await withTenant(ws.id, async (tx) => {
    const [link] = await tx.select().from(inviteLink).where(eq(inviteLink.tokenHash, tokenHash(token)));
    const running = link && await runningCall(tx, link);
    if (!link || !linkUsable(link, !!running) || !canJoinNow(link, !!running)) return { error: t('join.invalid') };
    if (link.passcodeHash && !(await verifyPassword(String(form.get('passcode') ?? ''), link.passcodeHash))) return { error: t('join.badPasscode') };
    const room = link.scope === 'room';
    if (room && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || (await tx.select({ id: user.id }).from(user).where(eq(user.email, email))).length)) {
      return { error: t('join.badEmail') }; // ponytail: a returning room guest needs a new address or a "known guest" flow
    }
    const [used] = await tx.update(inviteLink).set({ uses: sql`${inviteLink.uses} + 1` })
      .where(and(eq(inviteLink.id, link.id), or(isNull(inviteLink.maxUses), lt(inviteLink.uses, inviteLink.maxUses)))).returning({ id: inviteLink.id });
    if (!used) return { error: t('join.invalid') };
    const id = crypto.randomUUID();
    await tx.insert(user).values({
      id, workspaceId: ws.id, email: room ? email : `guest-${id}@guest.invalid`, name, company, role: 'guest', status: 'invited', inviteLinkId: link.id,
    });
    if (!link.waitingRoom) await admit(tx, ws, id, null);
    const magic = room ? await issueToken(tx, ws.id, id, 'magic', 7 * DAY) : null;
    const notify = running && link.waitingRoom ? await memberIds(tx, link.conversationId) : [];
    return { id, link, running, magic, notify, title: await roomTitle(tx, link.conversationId) };
  });
  if (r.error !== undefined) return { error: r.error };
  const { id, link, running, magic, notify, title } = r;
  // The session lives as long as the link, at most 30 days. Call-only guests lose it when the call ends.
  await startSession(ws.id, id, true, Math.min(30 * DAY, link.expiresAt ? link.expiresAt.getTime() - Date.now() : 30 * DAY));
  if (running && notify.length) await publish(ws.id, notify, { type: 'knock', callId: running.id, guest: { id, name, company, link: linkName(link, t) } });
  if (magic) await sendMail(email, t('guest.loginSubject', { room: title }), t('guest.loginBody', { room: title, link: `${await origin()}/auth/magic/${magic}` }));
  return { waiting: link.waitingRoom, to: running ? `/call/${running.id}` : `/c/${link.conversationId}` };
}

export type GuestStatus = { state: 'waiting' | 'declined' | 'expired' | 'gone' } | { state: 'admitted'; to: string };

// Polled by the waiting guest. The session cookie works before the account is active.
export async function guestStatus(): Promise<GuestStatus> {
  const a = await sessionAccount();
  if (!a || a.user.role !== 'guest' || !a.user.inviteLinkId) return { state: 'gone' };
  const u = a.user;
  if (u.status === 'disabled') return { state: 'declined' };
  if (u.status === 'invited') return { state: u.createdAt.getTime() < Date.now() - KNOCK_MS ? 'expired' : 'waiting' };
  return withTenant(a.workspace.id, async (tx) => {
    const [link] = await tx.select().from(inviteLink).where(eq(inviteLink.id, u.inviteLinkId!));
    const running = link && await runningCall(tx, link);
    if (running) return { state: 'admitted', to: `/call/${running.id}` } as const;
    return link?.scope === 'room' ? { state: 'admitted', to: `/c/${link.conversationId}` } as const : { state: 'gone' } as const;
  });
}

export async function cancelKnock() {
  const a = await sessionAccount();
  if (!a || a.user.role !== 'guest' || a.user.status !== 'invited') return;
  const ws = a.workspace.id;
  const r = await withTenant(ws, async (tx) => {
    const [link] = await tx.select().from(inviteLink).where(eq(inviteLink.id, a.user.inviteLinkId!));
    const running = link && await runningCall(tx, link);
    await disableGuests(tx, [a.user.id]);
    return running && { callId: running.id, ids: await memberIds(tx, link.conversationId) };
  });
  await endSession();
  if (r) await publish(ws, r.ids, { type: 'knockDone', callId: r.callId, guestId: a.user.id });
}
