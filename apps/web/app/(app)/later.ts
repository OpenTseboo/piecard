'use server';
import { and, eq, isNull } from 'drizzle-orm';
import { requireUser } from '@/lib/auth';
import { isParticipant } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { publish } from '@/lib/redis';
import { message, reminder, user } from '@/lib/schema';
import { STATUS_MAX } from '@/lib/status';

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
