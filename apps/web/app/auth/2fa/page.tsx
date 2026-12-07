import { redirect } from 'next/navigation';
import { Logo } from '@/components/ui';
import { getSession } from '@/lib/auth';
import { getT } from '@/lib/i18n-server';
import { newTotpSecret, totpUri } from '@/lib/totp';
import { logout } from '../actions';
import { MfaForm } from '../Forms';

export default async function MfaPage() {
  const s = await getSession();
  if (!s) redirect('/login');
  if (s.session.mfaPassed) redirect('/');
  const t = await getT();
  // ponytail: key as text + otpauth link, no QR image; every authenticator app accepts manual entry.
  const secret = s.user.totpSecret ? undefined : newTotpSecret();
  return (
    <main className="auth">
      <div className="auth-card stack">
        <div><Logo size={40} /><h1>{t('mfa.title')}</h1></div>
        {secret ? (
          <>
            <div className="muted">{t('mfa.setup')}</div>
            <div className="field">{t('mfa.secret')}<code className="secret">{secret.match(/.{1,4}/g)!.join(' ')}</code></div>
            <a href={totpUri(secret, s.user.email, s.workspace.name)}>{t('mfa.openApp')}</a>
          </>
        ) : <div className="muted">{t('mfa.enter')}</div>}
        <MfaForm secret={secret} />
        <form action={logout}><button className="btn small" style={{ border: 0, padding: 0 }}>{t('mfa.logout')}</button></form>
      </div>
    </main>
  );
}
