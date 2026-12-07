import { Logo } from '@/components/ui';
import { findToken } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { getWorkspace } from '@/lib/tenant';
import { InviteForm } from '../../Forms';

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [ws, t] = [await getWorkspace(), await getT()];
  const row = await withTenant(ws.id, (tx) => findToken(tx, 'invite', token));
  return (
    <main className="auth">
      <div className="auth-card stack">
        <div><Logo size={40} /><h1>{t('invite.title', { workspace: ws.name })}</h1></div>
        {row && row.user.status !== 'disabled'
          ? <><div className="muted">{t('invite.text', { email: row.user.email })}</div><InviteForm token={token} /></>
          : <div className="notice error">{t('invite.invalid')}</div>}
      </div>
    </main>
  );
}
