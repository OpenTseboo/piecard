'use server';
import { randomInt } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { and, eq, isNull } from 'drizzle-orm';
import { hashPassword, requireUser } from '@/lib/auth';
import { getMyConversations } from '@/lib/chat';
import { memberIds, roomName, roomService } from '@/lib/calls';
import { withTenant, type Tx } from '@/lib/db';
import { admit, audit, disableGuests, linkUrl, tokenFor, waitingGuests } from '@/lib/guests';
import { getT } from '@/lib/i18n-server';
import { expiryFor, policyOf, tokenHash, type Validity } from '@/lib/invites';
import { sendMail } from '@/lib/mail';
import { canInviteGuests } from '@/lib/permissions';
import { publish } from '@/lib/redis';
import { joinInfo } from './calls';
import { call, inviteLink, user, workspace } from '@/lib/schema';
import { origin } from '@/lib/tenant';

async function inviter(conversationId: string) {
  const s = await requireUser();
  const c = (await getMyConversations()).find((x) => x.id === conversationId);
  if (!c || !canInviteGuests(c.kind, { wsRole: s.user.role, roomRole: c.myRole })) throw new Error('forbidden');
  return { ...s, c };
}

export type InviteResult = { url: string; id: string; expiresAt: string | null; passcode: string | null } | { error: string };

async function insertLink(tx: Tx, ws: typeof workspace.$inferSelect, me: string, conversationId: string, form: FormData, extra: { label?: string; maxUses?: number } = {}) {
  const validity = (['call', '24h', '7d', 'revoked'] as const).find((v) => v === form.get('validity')) ?? '24h';
  const callId = String(form.get('callId') ?? '') || null;
  const running = callId && (await tx.select({ id: call.id }).from(call).where(and(eq(call.id, callId), eq(call.conversationId, conversationId), isNull(call.endedAt))))[0];
  const v: Validity = validity === 'call' && !running ? '24h' : validity;
  const uses = Number(form.get('maxUses'));
  const passcode = form.get('passcode') === 'on' ? String(randomInt(0, 1_000_000)).padStart(6, '0') : null;
  const id = crypto.randomUUID();
  const [link] = await tx.insert(inviteLink).values({
    id, workspaceId: ws.id, conversationId, createdBy: me, tokenHash: tokenHash(tokenFor(id)), label: extra.label ?? null,
    scope: form.get('scope') === 'room' ? 'room' : 'call', callId: v === 'call' ? callId : null,
    expiresAt: expiryFor(v, policyOf(ws.guestPolicy)), maxUses: extra.maxUses ?? ([1, 5].includes(uses) ? uses : null),
    waitingRoom: form.get('waitingRoom') === 'on', allowDraw: form.get('allowDraw') === 'on', allowScreenshare: form.get('allowScreenshare') === 'on',
    passcodeHash: passcode && await hashPassword(passcode),
  }).returning();
  return { link, passcode };
}

export async function createInvite(conversationId: string, form: FormData): Promise<InviteResult> {
  const { user: me, workspace: ws, c } = await inviter(conversationId);
  const { link, passcode } = await withTenant(ws.id, async (tx) => {
    const r = await insertLink(tx, ws, me.id, conversationId, form);
    await audit(tx, ws.id, me.id, 'link_created', `${c.title} · ${r.link.scope === 'room' ? 'Call + Raum' : 'Call'}`);
    return r;
  });
  return { url: linkUrl(await origin(), link.id, c.name), id: link.id, expiresAt: link.expiresAt?.toISOString() ?? null, passcode };
}

// "Per E-Mail": one personal link per address, usable once.
export async function inviteByMail(conversationId: string, form: FormData): Promise<{ sent: number } | { error: string }> {
  const { user: me, workspace: ws, c } = await inviter(conversationId);
  const emails = [...new Set(String(form.get('emails') ?? '').toLowerCase().split(/[\s,;]+/).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))].slice(0, 20);
  if (!emails.length) return { error: 'emails' };
  const t = await getT();
  const base = await origin();
  for (const email of emails) {
    const { link, passcode } = await withTenant(ws.id, async (tx) => {
      const r = await insertLink(tx, ws, me.id, conversationId, form, { label: email, maxUses: 1 });
      await audit(tx, ws.id, me.id, 'link_created', `${c.title} · ${email}`);
      return r;
    });
    const body = t('guest.mailBody', { inviter: me.name, room: c.title, workspace: ws.name, link: linkUrl(base, link.id, c.name) })
      + (passcode ? `\n\n${t('guest.mailPasscode', { code: passcode })}` : '');
    await sendMail(email, t('guest.mailSubject', { room: c.title }), body);
  }
  return { sent: emails.length };
}

// Ends every session that came through the link, right away (also in a running call).
export async function revokeInvite(linkId: string) {
  const { workspace: ws } = await requireUser();
  const [link] = await withTenant(ws.id, (tx) => tx.select().from(inviteLink).where(eq(inviteLink.id, linkId)));
  if (!link) throw new Error('forbidden');
  const { user: me, c } = await inviter(link.conversationId);
  const { guests, running } = await withTenant(ws.id, async (tx) => {
    await tx.update(inviteLink).set({ revokedAt: new Date() }).where(eq(inviteLink.id, linkId));
    const guests = (await tx.select({ id: user.id }).from(user).where(eq(user.inviteLinkId, linkId))).map((g) => g.id);
    await disableGuests(tx, guests);
    await audit(tx, ws.id, me.id, 'link_revoked', `${c.title} · ${link.label ?? (link.scope === 'room' ? 'Call + Raum' : 'Call')}`);
    const [running] = await tx.select().from(call).where(and(eq(call.conversationId, link.conversationId), isNull(call.endedAt)));
    return { guests, running };
  });
  if (running) for (const id of guests.filter((g) => running.participants.includes(g))) await roomService().removeParticipant(roomName(running), id).catch(() => {});
  await publish(ws.id, guests, { type: 'logout' });
  revalidatePath(`/c/${link.conversationId}`);
}

export async function admitGuest(callId: string, guestId: string, yes: boolean) {
  const info = await joinInfo(callId);
  if (!info?.moderator) throw new Error('forbidden');
  const { user: me, workspace: ws } = await requireUser();
  const res = await withTenant(ws.id, async (tx) => {
    if (!(await waitingGuests(tx, info.conversationId)).some((g) => g.id === guestId)) return null;
    if (yes) await admit(tx, ws, guestId, me.id); else await disableGuests(tx, [guestId]);
    return memberIds(tx, info.conversationId);
  });
  if (res) await publish(ws.id, res, { type: 'knockDone', callId, guestId });
}
