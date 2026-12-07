import { redirect } from 'next/navigation';
import { Logo } from '@/components/ui';
import { getSession } from '@/lib/auth';
import { getT } from '@/lib/i18n-server';
import { getWorkspace } from '@/lib/tenant';
import { LoginForm } from './LoginForm';

export default async function LoginPage() {
  if ((await getSession())?.session.mfaPassed) redirect('/');
  const [ws, t] = [await getWorkspace(), await getT()];
  return (
    <main className="auth">
      <div className="auth-card stack">
        <div><Logo size={40} /><h1>{t('login.title')}</h1><div className="muted">{t('login.subtitle', { workspace: ws.name })}</div></div>
        <LoginForm />
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>{t('login.noSignup')}</p>
      </div>
    </main>
  );
}
