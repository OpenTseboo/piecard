import { desc, eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { requireAdmin } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { policyOf } from '@/lib/invites';
import { auditLog, user, workspace } from '@/lib/schema';

async function save(form: FormData) {
  'use server';
  const { workspace: ws } = await requireAdmin();
  const days = Math.min(365, Math.max(1, Math.round(Number(form.get('max_link_days')) || 30)));
  await withTenant(ws.id, (tx) => tx.update(workspace).set({
    guestPolicy: { max_link_days: days, allow_unlimited: form.get('allow_unlimited') === 'on', guests_see_history: form.get('guests_see_history') === 'on' },
  }).where(eq(workspace.id, ws.id)));
  redirect('/settings/guests?saved=1');
}

// Guest policy and the audit log (links created and revoked, guests admitted).
// ponytail: the newest 200 entries, paging when someone needs older ones.
export default async function Guests({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const { workspace: ws } = await requireAdmin();
  const [t, { saved }] = [await getT(), await searchParams];
  const p = policyOf(ws.guestPolicy);
  const log = await withTenant(ws.id, (tx) => tx.select({ id: auditLog.id, action: auditLog.action, target: auditLog.target, at: auditLog.createdAt, actor: user.name })
    .from(auditLog).leftJoin(user, eq(user.id, auditLog.actorId)).orderBy(desc(auditLog.id)).limit(200));
  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <h1>{t('settings.guestsTitle')}</h1>
      {saved && <div className="notice" role="status">{t('appearance.saved')}</div>}
      <form className="stack" action={save}>
        <label className="field" style={{ maxWidth: 260 }}>{t('settings.maxLinkDays')}<input name="max_link_days" type="number" min={1} max={365} defaultValue={p.max_link_days} /></label>
        <label className="check"><input type="checkbox" name="allow_unlimited" defaultChecked={p.allow_unlimited} />{t('settings.allowUnlimited')}</label>
        <label className="check"><input type="checkbox" name="guests_see_history" defaultChecked={p.guests_see_history} />{t('settings.guestsSeeHistory')}</label>
        <button className="btn primary" style={{ alignSelf: 'flex-start' }}>{t('common.save')}</button>
      </form>
      <h2 style={{ marginTop: 32 }}>{t('settings.audit')}</h2>
      {log.length === 0 ? <p className="muted">{t('settings.auditEmpty')}</p> : (
        <div className="table-wrap">
          <table>
            <tbody>
              {log.map((e) => (
                <tr key={e.id}>
                  <td className="faint" style={{ whiteSpace: 'nowrap' }}>{e.at.toLocaleString()}</td>
                  <td>{t(`audit.${e.action}`)}</td>
                  <td>{e.target}</td>
                  <td className="muted">{e.actor ?? t('audit.system')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
