'use server';
import { eq } from 'drizzle-orm';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { audit } from '@/lib/guests';
import { answer, decline, dial, hangup, type DialResult } from '@/lib/phone-calls';
import { normalizeNumber } from '@/lib/phone';
import { sealPassword, registrationState, removeAccount, writeAccount } from '@/lib/sip';
import { sipAccount, workspace } from '@/lib/schema';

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

const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

export async function saveSipAccount(input: SipAccountInput): Promise<void> {
  const { user: me, workspace: ws } = await allowed();
  const server = String(input.server ?? '').trim().toLowerCase();
  const domain = String(input.domain ?? '').trim().toLowerCase() || null;
  const username = String(input.username ?? '').trim();
  const displayName = String(input.displayName ?? '').trim();
  const number = normalizeNumber(String(input.number ?? ''));
  if (!['easybell', 'custom'].includes(input.provider) || !['tls', 'udp', 'tcp'].includes(input.transport)) throw new Error('invalid');
  if (!HOST.test(server) || (domain && !HOST.test(domain)) || !username || username.length > 100 || !displayName || displayName.length > 80 || !number) throw new Error('invalid');
  const old = await mine(ws.id, me.id);
  const password = input.password ? sealPassword(input.password) : old?.password; // empty = keep
  if (!password) throw new Error('invalid');
  const v = { provider: input.provider, server, domain, username, password, displayName, number, transport: input.transport, clir: !!input.clir, allowPremium: !!input.allowPremium };
  const id = await withTenant(ws.id, async (tx) => {
    const [a] = old
      ? await tx.update(sipAccount).set(v).where(eq(sipAccount.id, old.id)).returning({ id: sipAccount.id })
      : await tx.insert(sipAccount).values({ ...v, workspaceId: ws.id, userId: me.id }).returning({ id: sipAccount.id });
    await audit(tx, ws.id, me.id, 'sip_saved', `${input.provider} ${server} ${number}`); // never the password
    return a.id;
  });
  await writeAccount(id);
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

export async function setPhoneWorkspace(on: boolean): Promise<void> {
  const { user: me, workspace: ws } = await requireUser();
  if (me.role !== 'admin') throw new Error('forbidden');
  await withTenant(ws.id, (tx) => tx.update(workspace).set({ phone: !!on }).where(eq(workspace.id, ws.id)));
}
