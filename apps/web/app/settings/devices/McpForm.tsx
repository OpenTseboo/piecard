'use client';
import { useActionState } from 'react';
import { useT } from '@/components/I18n';
import { CopyButton } from '@/components/InviteDialog';

// Shows a new token once: only its hash is stored.
export function McpForm({ create, url }: { create: (prev: { token?: string }, form: FormData) => Promise<{ token?: string }>; url: string }) {
  const t = useT();
  const [s, action, pending] = useActionState(create, {});
  const cmd = s.token && `claude mcp add --transport http piecard ${url} --header "Authorization: Bearer ${s.token}"`;
  return (
    <form className="set-row block stack" action={action}>
      <label className="field">{t('mcp.label')}<input name="label" maxLength={60} placeholder="Claude" required /></label>
      <button className="btn" disabled={pending}>{t('mcp.create')}</button>
      {cmd && <div className="notice" role="status">
        <p>{t('mcp.once')}</p>
        <p><code>{s.token}</code> <CopyButton text={s.token!} /></p>
        <p className="faint">{t('mcp.claude')}</p>
        <p><code>{cmd}</code> <CopyButton text={cmd} /></p>
      </div>}
    </form>
  );
}
