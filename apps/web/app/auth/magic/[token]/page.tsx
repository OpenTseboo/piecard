import { Logo } from '@/components/ui';
import { getT } from '@/lib/i18n-server';
import { getWorkspace } from '@/lib/tenant';
import { MagicForm } from '../../Forms';

// A button instead of signing in on GET: mail scanners open links and would burn the token.
export default async function MagicPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [ws, t] = [await getWorkspace(), await getT()];
  return (
    <main className="auth">
      <div className="auth-card stack">
        <div><Logo size={40} /><h1>{t('magic.title')}</h1><div className="muted">{t('login.subtitle', { workspace: ws.name })}</div></div>
        <MagicForm token={token} />
      </div>
    </main>
  );
}
