'use server';
import { rm } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { filePath } from '@/lib/files';
import { publish } from '@/lib/redis';
import { ringtone, user } from '@/lib/schema';
import { clean, dropTone, FOREVER, usesOf, withDefaults, type Sounds } from '@/lib/sounds';

// Saves my settings and tells my other devices to reload them.
async function store(update: (s: Sounds, tones: string[]) => Sounds) {
  const { user: me, workspace: ws } = await requireUser();
  const s = await withTenant(ws.id, async (tx) => {
    const tones = (await tx.select({ id: ringtone.id }).from(ringtone).where(eq(ringtone.userId, me.id))).map((r) => r.id);
    const [row] = await tx.select({ sounds: user.sounds }).from(user).where(eq(user.id, me.id));
    const next = clean(update(withDefaults(row.sounds), tones), tones);
    await tx.update(user).set({ sounds: next }).where(eq(user.id, me.id));
    return next;
  });
  await publish(ws.id, [me.id], { type: 'sounds' });
  return s;
}

export async function saveSounds(next: Sounds) {
  return store((cur) => ({ ...next, dndUntil: cur.dndUntil, offlineUntil: cur.offlineUntil })); // both have their own action (status menu)
}

// minutes: 60 = 1 h, 'tomorrow' = until 08:00 tomorrow (device time, sent as ISO), 'forever', null = off.
export async function setDnd(until: string | 'forever' | null) {
  return store((s) => ({ ...s, dndUntil: until === 'forever' ? FOREVER : until }));
}

// Same values as setDnd.
export async function setOffline(until: string | 'forever' | null) {
  return store((s) => ({ ...s, offlineUntil: until === 'forever' ? FOREVER : until }));
}

// A tone in use is only deleted with force: then it is reset to the default wherever it was assigned.
export async function deleteRingtone(id: string, force = false) {
  const { user: me, workspace: ws } = await requireUser();
  const [r] = await withTenant(ws.id, (tx) => tx.select().from(ringtone).where(and(eq(ringtone.id, id), eq(ringtone.userId, me.id))));
  if (!r) return { ok: true };
  const uses = usesOf(withDefaults(me.sounds), id);
  if (!force && (uses.default || uses.rules.length)) return { ok: false, uses };
  await withTenant(ws.id, (tx) => tx.delete(ringtone).where(eq(ringtone.id, id)));
  await store((s) => dropTone(s, id));
  await rm(filePath(r.storageKey), { force: true });
  return { ok: true };
}
