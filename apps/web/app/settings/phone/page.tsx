import { asc, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { getSipAccount, phoneAvailable, sipStatus } from '@/app/(app)/phone';
import { AccountForm, PhoneSounds, PhoneStatus } from '@/components/phone/AccountForm';
import { SetPage } from '@/components/SettingsUi';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { ringtone } from '@/lib/schema';
import { withDefaults } from '@/lib/sounds';

export default async function PhoneSettings() {
  if (!(await phoneAvailable())) notFound();
  const { user: me, workspace: ws } = await requireUser();
  const t = await getT();
  const account = await getSipAccount();
  const status = account ? await sipStatus().catch(() => 'unregistered' as const) : 'unregistered'; // Asterisk down: not connected
  const tones = await withTenant(ws.id, (tx) => tx.select({ id: ringtone.id, name: ringtone.name }).from(ringtone).where(eq(ringtone.userId, me.id)).orderBy(asc(ringtone.createdAt)));
  return (
    <SetPage title={t('settings.phone')} intro={t('phone.intro')}>
      <PhoneStatus account={account} status={status} />
      <AccountForm account={account} />
      <PhoneSounds initial={withDefaults(me.sounds)} tones={tones} />
    </SetPage>
  );
}
