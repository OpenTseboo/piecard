import Link from 'next/link';
import { notFound } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getSipAccount, listPhoneCalls, phoneAvailable } from '@/app/(app)/phone';
import { PhoneDial } from '@/components/phone/PhoneDial';
import { Icon } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { phoneContact } from '@/lib/schema';

// Call history and dialpad. Opening it marks missed calls as seen (History does that on the client).
export default async function PhonePage() {
  if (!(await phoneAvailable())) notFound();
  const { user: me, workspace: ws } = await requireUser();
  const t = await getT();
  const [account, initial, contacts] = await Promise.all([
    getSipAccount(),
    listPhoneCalls('all'),
    withTenant(ws.id, (tx) => tx.select({ id: phoneContact.id, name: phoneContact.name, numbers: phoneContact.numbers }).from(phoneContact).where(eq(phoneContact.userId, me.id))),
  ]);
  return (
    <main className="main">
      <header className="main-head">
        <Link href="/" className="icon-btn mobile-only" aria-label={t('common.back')}><Icon name="back" size={20} /></Link>
        <div className="grow head-title">
          <h1>{t('phone.title')}</h1>
          <div className="faint hide-narrow" style={{ fontSize: 13 }}>{t('phone.subtitle')}</div>
          {account && <div className="faint mobile-only" style={{ fontSize: 13 }}>{account.provider === 'easybell' ? 'easybell' : account.server} · {account.number}</div>}
        </div>
        <nav className="tabs hide-narrow" aria-label={t('phone.title')}>
          <Link href="/phone" aria-current="page">{t('phone.tabHistory')}</Link>
          <Link href="/phone/contacts">{t('phone.contacts')}</Link>
        </nav>
      </header>
      <PhoneDial initial={initial} contacts={contacts} />
    </main>
  );
}
