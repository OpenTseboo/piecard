import Link from 'next/link';
import { notFound } from 'next/navigation';
import { asc, eq } from 'drizzle-orm';
import { listContacts, phoneAvailable } from '@/app/(app)/phone';
import { Contacts } from '@/components/phone/Contacts';
import { Icon } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { ringtone } from '@/lib/schema';
import { withDefaults } from '@/lib/sounds';

export default async function ContactsPage() {
  if (!(await phoneAvailable())) notFound();
  const { user: me, workspace: ws } = await requireUser();
  const t = await getT();
  const [contacts, tones] = await Promise.all([
    listContacts(),
    withTenant(ws.id, (tx) => tx.select({ id: ringtone.id, name: ringtone.name }).from(ringtone).where(eq(ringtone.userId, me.id)).orderBy(asc(ringtone.createdAt))),
  ]);
  return (
    <main className="main">
      <header className="main-head">
        <Link href="/phone" className="icon-btn mobile-only" aria-label={t('phone.title')}><Icon name="back" size={20} /></Link>
        <div className="grow head-title"><h1>{t('phone.title')}</h1></div>
        <nav className="tabs hide-narrow" aria-label={t('phone.title')}>
          <Link href="/phone">{t('phone.tabHistory')}</Link>
          <Link href="/phone/contacts" aria-current="page">{t('phone.contacts')}</Link>
        </nav>
      </header>
      <Contacts initial={contacts} tones={tones} phoneTone={withDefaults(me.sounds).phoneTone} />
    </main>
  );
}
