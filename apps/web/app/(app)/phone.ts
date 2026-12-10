'use server';
import { and, desc, eq, gt, lt } from 'drizzle-orm';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { audit } from '@/lib/guests';
import { answer, decline, dial, hangup, type DialResult } from '@/lib/phone-calls';
import { checkSipInput } from '@/lib/phone';
import { sealPassword, registrationState, removeAccount, writeAccount } from '@/lib/sip';
import type { PhoneCallDto } from '@/lib/phone-types';
import { phoneCall, phoneContact, sipAccount, user, workspace } from '@/lib/schema';

export type SipAccountDto = Omit<typeof sipAccount.$inferSelect, 'password' | 'workspaceId' | 'userId' | 'createdAt'> & { hasPassword: true };
export type SipAccountInput = {
  provider: 'easybell' | 'custom'; server: string; domain?: string; username: string; password?: string; displayName: string; number: string;
  transport: 'tls' | 'udp' | 'tcp'; clir: boolean; allowPremium: boolean;
};

const available = (s: Awaited<ReturnType<typeof requireUser>>) => process.env.PHONE_ENABLED === '1' && s.workspace.phone && s.user.role !== 'guest';

export async function phoneAvailable(): Promise<boolean> {
  return available(await requireUser());
}

async function allowed() {
  const s = await requireUser();
  if (!available(s)) throw new Error('forbidden');
  return s;
}

async function mine(ws: string, userId: string) {
  const [a] = await withTenant(ws, (tx) => tx.select().from(sipAccount).where(eq(sipAccount.userId, userId)));
  return a ?? null;
}

export async function getSipAccount(): Promise<SipAccountDto | null> {
  const { user: me, workspace: ws } = await allowed();
  const a = await mine(ws.id, me.id);
  if (!a) return null;
  const { password: _, workspaceId: _w, userId: _u, createdAt: _c, ...dto } = a; // the password never leaves the server
  return { ...dto, hasPassword: true };
}

// 'invalid': nothing was written. 'sync': the account is saved but Asterisk could not be updated (reconnect retries).
export async function saveSipAccount(input: SipAccountInput): Promise<'ok' | 'invalid' | 'sync'> {
  const { user: me, workspace: ws } = await allowed();
  const c = checkSipInput(input);
  if (!c || !['easybell', 'custom'].includes(input.provider) || !['tls', 'udp', 'tcp'].includes(input.transport)) return 'invalid';
  const { server, domain, username, displayName, number } = c;
  const old = await mine(ws.id, me.id);
  const password = c.password ? sealPassword(c.password) : old?.password; // empty = keep
  if (!password) return 'invalid';
  const v = { provider: input.provider, server, domain, username, password, displayName, number, transport: input.transport, clir: !!input.clir, allowPremium: !!input.allowPremium };
  const id = await withTenant(ws.id, async (tx) => {
    const [a] = old
      ? await tx.update(sipAccount).set(v).where(eq(sipAccount.id, old.id)).returning({ id: sipAccount.id })
      : await tx.insert(sipAccount).values({ ...v, workspaceId: ws.id, userId: me.id }).returning({ id: sipAccount.id });
    await audit(tx, ws.id, me.id, 'sip_saved', `${input.provider} ${server} ${number}`); // never the password
    return a.id;
  });
  try { await writeAccount(id); } catch { return 'sync'; }
  return 'ok';
}

export async function deleteSipAccount(): Promise<void> {
  const { user: me, workspace: ws } = await allowed();
  const a = await mine(ws.id, me.id);
  if (!a) return;
  await withTenant(ws.id, async (tx) => {
    await tx.delete(sipAccount).where(eq(sipAccount.id, a.id));
    await audit(tx, ws.id, me.id, 'sip_deleted', `${a.provider} ${a.server} ${a.number}`);
  });
  await removeAccount(a.id);
}

export async function sipStatus(): Promise<'registered' | 'rejected' | 'unregistered'> {
  const { user: me, workspace: ws } = await allowed();
  const a = await mine(ws.id, me.id);
  return a ? registrationState(a.id) : 'unregistered';
}

export async function reconnectSip(): Promise<void> {
  const { user: me, workspace: ws } = await allowed();
  const a = await mine(ws.id, me.id);
  if (a) await writeAccount(a.id); // rewrites the file and reloads Asterisk
}

// Calls my own number: the provider rings my phone, which shows that outgoing calls work.
export async function testCall(): Promise<{ id: string } | Extract<DialResult, { error: string }>> {
  const { user: me, workspace: ws } = await allowed();
  const a = await mine(ws.id, me.id);
  if (!a) return { error: 'noAccount' };
  const r = await dial(ws.id, me.id, a.number);
  return 'error' in r ? r : { id: r.id };
}

export async function dialPhone(raw: string): Promise<DialResult> {
  const { user: me, workspace: ws } = await allowed();
  return dial(ws.id, me.id, raw);
}

export async function answerPhone(id: string) {
  const { user: me, workspace: ws } = await allowed();
  return answer(ws.id, me.id, id);
}

export async function declinePhone(id: string): Promise<void> {
  const { user: me, workspace: ws } = await allowed();
  return decline(ws.id, me.id, id);
}

export async function hangupPhone(id: string): Promise<void> {
  const { user: me, workspace: ws } = await allowed();
  return hangup(ws.id, me.id, id);
}

export type PhoneCallRow = PhoneCallDto & { contactName: string | null; numberLabel: string | null };

// Newest first, 50 per page; `before` is the startedAt of the last row of the previous page.
export async function listPhoneCalls(filter: 'all' | 'missed', before?: string): Promise<PhoneCallRow[]> {
  const { user: me, workspace: ws } = await allowed();
  const cursor = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : undefined;
  const rows = await withTenant(ws.id, (tx) => tx.select({ c: phoneCall, name: phoneContact.name, numbers: phoneContact.numbers }).from(phoneCall)
    .leftJoin(phoneContact, eq(phoneContact.id, phoneCall.contactId))
    .where(and(eq(phoneCall.userId, me.id), filter === 'missed' ? eq(phoneCall.status, 'missed') : undefined, cursor ? lt(phoneCall.startedAt, cursor) : undefined))
    .orderBy(desc(phoneCall.startedAt)).limit(50));
  return rows.map(({ c, name, numbers }) => ({
    id: c.id, direction: c.direction, remote: c.remote, status: c.status, startedAt: c.startedAt.toISOString(),
    answeredAt: c.answeredAt?.toISOString() ?? null, endedAt: c.endedAt?.toISOString() ?? null, contactId: c.contactId, contactName: name,
    numberLabel: numbers?.find((n) => n.number === c.remote)?.label || null, // only what the contact stores
  }));
}

export async function markPhoneSeen(): Promise<void> {
  const { user: me, workspace: ws } = await allowed();
  await withTenant(ws.id, (tx) => tx.update(user).set({ phoneSeenAt: new Date() }).where(eq(user.id, me.id)));
}

// Missed incoming calls since the user last opened the phone page.
export async function missedCount(): Promise<number> {
  const { user: me, workspace: ws } = await allowed();
  const seen = me.phoneSeenAt;
  return (await withTenant(ws.id, (tx) => tx.select({ id: phoneCall.id }).from(phoneCall)
    .where(and(eq(phoneCall.userId, me.id), eq(phoneCall.status, 'missed'), seen ? gt(phoneCall.startedAt, seen) : undefined)))).length;
}

export async function setPhoneWorkspace(on: boolean): Promise<void> {
  const { user: me, workspace: ws } = await requireUser();
  if (me.role !== 'admin') throw new Error('forbidden');
  await withTenant(ws.id, (tx) => tx.update(workspace).set({ phone: !!on }).where(eq(workspace.id, ws.id)));
}
