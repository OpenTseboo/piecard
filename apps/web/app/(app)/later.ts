'use server';
import { and, eq, gte, isNull } from 'drizzle-orm';
import { requireUser } from '@/lib/auth';
import { isParticipant } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { publish } from '@/lib/redis';
import { message, phoneCall, reminder, user } from '@/lib/schema';
import { AFTER_CALL } from '@/lib/phone';
import { STATUS_MAX } from '@/lib/status';
import { declinePhone } from './phone';

const validTime = (iso: string | null) => iso === null || !Number.isNaN(Date.parse(iso));

// My status text; until null = until cleared. Empty text clears it. Other devices reload via the 'sounds' event.
export async function setStatus(text: string, until: string | null) {
  const { user: me, workspace: ws } = await requireUser();
  if (me.role === 'guest' || typeof text !== 'string' || !validTime(until)) throw new Error('invalid');
  const clean = text.trim().slice(0, STATUS_MAX) || null;
  await withTenant(ws.id, (tx) => tx.update(user).set({ statusText: clean, statusUntil: clean && until ? new Date(until) : null }).where(eq(user.id, me.id)));
  await publish(ws.id, [me.id], { type: 'sounds' });
}

// Remind me of a message I can see at the given time (device time, sent as ISO). Again on the same message moves it.
export async function setReminder(messageId: number, at: string) {
  const { user: me, workspace: ws } = await requireUser();
  if (!validTime(at)) throw new Error('invalid');
  await withTenant(ws.id, async (tx) => {
    const [m] = await tx.select().from(message).where(and(eq(message.id, messageId), isNull(message.deletedAt)));
    const p = m && await isParticipant(tx, m.conversationId, me.id);
    if (!p || messageId <= p.historyFrom) throw new Error('forbidden');
    await tx.insert(reminder).values({ workspaceId: ws.id, userId: me.id, messageId, at: new Date(at) })
      .onConflictDoUpdate({ target: [reminder.userId, reminder.messageId], set: { at: new Date(at) } });
  });
  await publish(ws.id, [me.id], { type: 'sounds' });
}

// Done or removed.
export async function clearReminder(messageId: number) {
  const { user: me, workspace: ws } = await requireUser();
  await withTenant(ws.id, (tx) => tx.delete(reminder).where(and(eq(reminder.userId, me.id), eq(reminder.messageId, messageId))));
  await publish(ws.id, [me.id], { type: 'sounds' });
}

const NEVER = new Date(AFTER_CALL); // "after the call": due once releaseAfterCall runs

// Decline a ringing phone call and remind me to call back: in 15 min, after my running call ends, or at `at`
// (evening: the client sends 18:00 of its own time zone as ISO). Again on the same call moves it.
export async function remindCallback(phoneCallId: string, when: 'in15' | 'afterCall' | 'evening', at?: string) {
  const { user: me, workspace: ws } = await requireUser();
  if (!['in15', 'afterCall', 'evening'].includes(when) || (when === 'evening' && (!at || !validTime(at)))) throw new Error('invalid');
  const due = when === 'in15' ? new Date(Date.now() + 15 * 60_000) : when === 'evening' ? new Date(at!) : NEVER;
  await declinePhone(phoneCallId); // stops the ringing on all devices; no-op when it is no longer ringing
  await withTenant(ws.id, async (tx) => {
    const [c] = await tx.select({ id: phoneCall.id }).from(phoneCall).where(and(eq(phoneCall.id, phoneCallId), eq(phoneCall.userId, me.id)));
    if (!c) throw new Error('forbidden');
    await tx.insert(reminder).values({ workspaceId: ws.id, userId: me.id, phoneCallId, at: due })
      .onConflictDoUpdate({ target: [reminder.userId, reminder.phoneCallId], set: { at: due } });
  });
  await publish(ws.id, [me.id], { type: 'sounds' });
}

// My running call (PieCard or phone) ended: the "after the call" reminders fall due now.
export async function releaseAfterCall() {
  const { user: me, workspace: ws } = await requireUser();
  const n = await withTenant(ws.id, (tx) => tx.update(reminder).set({ at: new Date() })
    .where(and(eq(reminder.userId, me.id), gte(reminder.at, NEVER))).returning({ id: reminder.id }));
  if (n.length) await publish(ws.id, [me.id], { type: 'sounds' });
}

export async function clearCallReminder(phoneCallId: string) {
  const { user: me, workspace: ws } = await requireUser();
  await withTenant(ws.id, (tx) => tx.delete(reminder).where(and(eq(reminder.userId, me.id), eq(reminder.phoneCallId, phoneCallId))));
  await publish(ws.id, [me.id], { type: 'sounds' });
}
