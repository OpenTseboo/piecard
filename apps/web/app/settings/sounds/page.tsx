import { and, asc, eq, ne } from 'drizzle-orm';
import { AudioDevices } from '@/components/AudioDevices';
import { Group, SetPage } from '@/components/SettingsUi';
import { SoundsSettings } from '@/components/SoundsSettings';
import { requireUser } from '@/lib/auth';
import { getMyConversations } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { ringtone, user } from '@/lib/schema';
import { withDefaults } from '@/lib/sounds';

export default async function SoundsPage() {
  const { user: me, workspace: ws } = await requireUser();
  const t = await getT();
  const [tones, people] = await withTenant(ws.id, async (tx) => [
    await tx.select({ id: ringtone.id, name: ringtone.name, mime: ringtone.mime, size: ringtone.size }).from(ringtone)
      .where(eq(ringtone.userId, me.id)).orderBy(asc(ringtone.createdAt)),
    await tx.select({ id: user.id, name: user.name }).from(user)
      .where(and(eq(user.status, 'active'), ne(user.role, 'guest'), ne(user.id, me.id))).orderBy(asc(user.name)),
  ] as const);
  const rooms = (await getMyConversations()).filter((c) => c.kind !== 'dm').map((c) => ({ id: c.id, name: c.title }));
  return (
    <SetPage title={t('settings.sounds')} intro={t('sounds.intro')}>
      <Group title={t('audio.title')} hint={t('audio.hint')}><div className="set-row block"><AudioDevices /></div></Group>
      <SoundsSettings initial={withDefaults(me.sounds)} tones={tones} people={people} rooms={rooms} />
    </SetPage>
  );
}
