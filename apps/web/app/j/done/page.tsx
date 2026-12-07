import { Logo } from '@/components/ui';
import { getT } from '@/lib/i18n-server';

export default async function DonePage() {
  const t = await getT();
  return (
    <main className="auth">
      <div className="auth-card stack">
        <div><Logo size={40} /><h1>{t('join.doneTitle')}</h1></div>
        <div className="muted">{t('join.doneText')}</div>
      </div>
    </main>
  );
}
