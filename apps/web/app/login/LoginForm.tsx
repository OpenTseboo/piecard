'use client';
import { useActionState } from 'react';
import { useT } from '@/components/I18n';
import { login, sendMagicLink, type LoginState } from './actions';

export function LoginForm() {
  const t = useT();
  const [state, loginAction, p1] = useActionState(login, {} as LoginState);
  const [magic, magicAction, p2] = useActionState(sendMagicLink, {} as LoginState);
  const msg = state.error ?? magic.error ?? magic.info;
  return (
    <form className="stack" action={loginAction}>
      {msg && <div className={`notice${state.error || magic.error ? ' error' : ''}`} role="status">{msg}</div>}
      <label className="field">{t('login.email')}<input name="email" type="email" autoComplete="username" required /></label>
      <label className="field">{t('login.password')}<input name="password" type="password" autoComplete="current-password" /></label>
      <button className="btn primary" disabled={p1}>{t('login.submit')}</button>
      <div className="divider">{t('login.or')}</div>
      <button className="btn" formAction={magicAction} formNoValidate={false} disabled={p2}>{t('login.magic')}</button>
    </form>
  );
}
