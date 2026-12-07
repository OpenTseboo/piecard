import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getMyConversations } from '@/lib/chat';
import { getT } from '@/lib/i18n-server';

export default async function Home() {
  const [first] = await getMyConversations();
  if (first) redirect(`/c/${first.id}`);
  const t = await getT();
  return (
    <main className="main" style={{ alignItems: 'center', justifyContent: 'center', gap: 12 }}>
      <p className="muted">{t('sidebar.empty')}</p>
      <Link className="btn primary" href="/new">{t('sidebar.new')}</Link>
    </main>
  );
}
