import Link from 'next/link';
import { WideRedirect } from '@/components/Sidebar';
import { getMyConversations } from '@/lib/chat';
import { getT } from '@/lib/i18n-server';

export default async function Home() {
  const [first] = await getMyConversations();
  const t = await getT();
  // Wide screens open the newest conversation; phones show the list (sidebar) here.
  if (first) return <main className="main"><WideRedirect href={`/c/${first.id}`} /></main>;
  return (
    <main className="main" style={{ alignItems: 'center', justifyContent: 'center', gap: 12 }}>
      <p className="muted">{t('sidebar.empty')}</p>
      <Link className="btn primary" href="/new">{t('sidebar.new')}</Link>
    </main>
  );
}
