'use client';
import { useActionState } from 'react';
import { useT } from '@/components/I18n';
import { acceptInvite, redeemMagicLink, verifyMfa, type FormState } from './actions';

const Err = ({ s }: { s: FormState }) => (s.error ? <div className="notice error" role="alert">{s.error}</div> : null);

export function InviteForm({ token }: { token: string }) {
  const t = useT();
  const [s, action, pending] = useActionState(acceptInvite.bind(null, token), {});
  return (
    <form className="stack" action={action}>
      <Err s={s} />
      <label className="field">{t('invite.password')}<input name="password" type="password" autoComplete="new-password" minLength={10} required /></label>
      <label className="field">{t('invite.password2')}<input name="password2" type="password" autoComplete="new-password" minLength={10} required /></label>
      <button className="btn primary" disabled={pending}>{t('invite.submit')}</button>
    </form>
  );
}

export function MagicForm({ token }: { token: string }) {
  const t = useT();
  const [s, action, pending] = useActionState(() => redeemMagicLink(token), {});
  return (
    <form className="stack" action={action}>
      <Err s={s} />
      <button className="btn primary" disabled={pending}>{t('magic.submit')}</button>
    </form>
  );
}

export function MfaForm({ secret }: { secret?: string }) {
  const t = useT();
  const [s, action, pending] = useActionState(verifyMfa, {});
  return (
    <form className="stack" action={action}>
      <Err s={s} />
      {secret && <input type="hidden" name="secret" value={secret} />}
      <label className="field">{t('mfa.code')}<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus /></label>
      <button className="btn primary" disabled={pending}>{t('mfa.submit')}</button>
    </form>
  );
}
