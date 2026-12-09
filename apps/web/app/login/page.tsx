import { redirect } from 'next/navigation';
import { Logo } from '@/components/ui';
import { getSession, sessionAccount } from '@/lib/auth';
import { getT } from '@/lib/i18n-server';
import { getWorkspace } from '@/lib/tenant';
import { LoginForm } from './LoginForm';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  if ((await getSession())?.session.mfaPassed) redirect('/');
  if ((await sessionAccount())?.user.role === 'guest') redirect('/j/done'); // a call guest after the call
  const [ws, t] = [await getWorkspace(), await getT()];
  return (
    <main className="auth">
      <div className="auth-card stack">
        <div><Logo size={40} /><h1>{t('login.title')}</h1><div className="muted">{t('login.subtitle', { workspace: ws.name })}</div></div>
        {(await searchParams).deleted && <div className="notice" role="status">{t('profile.deleted')}</div>}
        <LoginForm />
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>{t('login.noSignup')}</p>
      </div>
    </main>
  );
}
