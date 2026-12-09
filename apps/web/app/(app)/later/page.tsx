import Link from 'next/link';
import { LaterList } from '@/components/Later';
import { Icon } from '@/components/ui';
import { getT } from '@/lib/i18n-server';

// My reminders: due first, then upcoming. The list comes from the layout (SoundsProvider), so it updates with it.
export default async function LaterPage() {
  const t = await getT();
  return (
    <main className="main">
      <header className="main-head">
        <Link href="/" className="icon-btn mobile-only" aria-label={t('common.back')}><Icon name="back" size={20} /></Link>
        <div className="grow head-title"><h1>{t('later.title')}</h1></div>
      </header>
      <div className="page" style={{ maxWidth: 720 }}><LaterList /></div>
    </main>
  );
}
