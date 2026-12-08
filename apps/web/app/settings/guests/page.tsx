import { desc, eq } from 'drizzle-orm';
import { AutoForm } from '@/components/AutoForm';
import { Group, Row, SetPage, Switch } from '@/components/SettingsUi';
import { requireAdmin } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getLocale, getT } from '@/lib/i18n-server';
import { policyOf } from '@/lib/invites';
import { auditLog, user, workspace } from '@/lib/schema';

async function save(form: FormData) {
  'use server';
  const { workspace: ws } = await requireAdmin();
  const days = Math.min(365, Math.max(1, Math.round(Number(form.get('max_link_days')) || 30)));
  await withTenant(ws.id, (tx) => tx.update(workspace).set({
    guestPolicy: { max_link_days: days, allow_unlimited: form.get('allow_unlimited') === 'on', guests_see_history: form.get('guests_see_history') === 'on' },
  }).where(eq(workspace.id, ws.id)));
}

// Guest policy and the audit log (links created and revoked, guests admitted).
// ponytail: the newest 200 entries, paging when someone needs older ones.
export default async function Guests() {
  const { workspace: ws } = await requireAdmin();
  const [t, locale] = [await getT(), await getLocale()];
  const p = policyOf(ws.guestPolicy);
  const log = await withTenant(ws.id, (tx) => tx.select({ id: auditLog.id, action: auditLog.action, target: auditLog.target, at: auditLog.createdAt, actor: user.name })
    .from(auditLog).leftJoin(user, eq(user.id, auditLog.actorId)).orderBy(desc(auditLog.id)).limit(200));
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <SetPage title={t('settings.guestsTitle')} intro={t('guests.intro')}>
      <AutoForm action={save}>
        <Group title={t('guests.links')}>
          <Row label={t('settings.maxLinkDays')} hint={t('guests.maxDaysHint')} htmlFor="max_link_days">
            <input id="max_link_days" name="max_link_days" type="number" min={1} max={365} defaultValue={p.max_link_days} style={{ width: 90 }} />
          </Row>
          <Row label={t('settings.allowUnlimited')} hint={t('guests.unlimitedHint')} htmlFor="allow_unlimited">
            <Switch id="allow_unlimited" name="allow_unlimited" defaultChecked={p.allow_unlimited} />
          </Row>
          <Row label={t('settings.guestsSeeHistory')} hint={t('guests.historyHint')} htmlFor="guests_see_history">
            <Switch id="guests_see_history" name="guests_see_history" defaultChecked={p.guests_see_history} />
          </Row>
        </Group>
      </AutoForm>
      <Group title={t('settings.audit')} hint={t('guests.auditHint')}>
        {log.length === 0 ? <Row label={t('settings.auditEmpty')} /> : log.map((e) => (
          <div key={e.id} className="set-row">
            <div className="set-label">
              <span>{t(`audit.${e.action}`)}: {e.target}</span>
              <span className="faint">{fmt.format(e.at)} · {e.actor ?? t('audit.system')}</span>
            </div>
          </div>
        ))}
      </Group>
    </SetPage>
  );
}
