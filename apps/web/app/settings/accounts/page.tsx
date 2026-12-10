import { ago } from '@/lib/ago';
import { and, asc, eq, ne, notLike } from 'drizzle-orm';
import Link from 'next/link';
import { Avatar, Icon } from '@/components/ui';
import { requireAdmin } from '@/lib/auth';
import { DELETED_EMAIL } from '@/lib/cleanup';
import { withTenant } from '@/lib/db';
import type { Key } from '@/lib/i18n';
import { getLocale, getT } from '@/lib/i18n-server';
import { conversation, user } from '@/lib/schema';
import { setPhoneWorkspace } from '@/app/(app)/phone';
import { AutoForm } from '@/components/AutoForm';
import { Group, Row, Switch } from '@/components/SettingsUi';
import { accountAction, createAccount, editAccount, importCsv } from './actions';
import { FixedMenus } from './FixedMenus';

async function savePhone(form: FormData) {
  'use server';
  await setPhoneWorkspace(form.get('phone') === 'on');
}

type Sp = { q?: string; filter?: string; new?: string; edit?: string; msg?: string; email?: string; n?: string; skipped?: string };

export default async function Accounts({ searchParams }: { searchParams: Promise<Sp> }) {
  const { user: me, workspace: ws } = await requireAdmin();
  const sp = await searchParams;
  const [t, locale] = [await getT(), await getLocale()];
  const [all, groups] = await withTenant(ws.id, async (tx) => [
    await tx.select().from(user).where(and(ne(user.role, 'guest'), notLike(user.email, DELETED_EMAIL))).orderBy(asc(user.name)),
    await tx.select({ id: conversation.id, name: conversation.name }).from(conversation).where(eq(conversation.kind, 'group')).orderBy(asc(conversation.name)),
  ] as const);
  const q = (sp.q ?? '').toLowerCase();
  const filter = sp.filter ?? 'all';
  const rows = all
    .filter((u) => filter === 'all' || (filter === 'admins' ? u.role === 'admin' : u.status === 'disabled'))
    .filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.includes(q))
    // Like the design: you first, then admins, deactivated last; by name within (query order).
    .sort((a, b) => +(b.id === me.id) - +(a.id === me.id) || +(a.status === 'disabled') - +(b.status === 'disabled') || +(b.role === 'admin') - +(a.role === 'admin'));
  const href = (p: Partial<Sp>) => `/settings/accounts?${new URLSearchParams(Object.entries({ q: sp.q, filter, ...p }).filter(([, v]) => v) as [string, string][])}`;
  const tab = (key: string, label: string) => <Link href={href({ filter: key })} aria-current={filter === key ? 'page' : undefined}>{label}</Link>;
  const editing = sp.edit ? all.find((u) => u.id === sp.edit) : undefined;
  const msg = sp.msg === 'created' ? t('accounts.created', { email: sp.email ?? '' })
    : sp.msg === 'imported' ? t('accounts.imported', { n: sp.n ?? 0, skipped: sp.skipped ?? 0 })
    : sp.msg ? t(`accounts.${sp.msg}` as Key) : null;

  return (
    <main className="page">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end', gap: 16 }}>
        <div className="grow" style={{ minWidth: 260 }}>
          <h1>{t('accounts.title')}</h1>
          <div className="muted" style={{ marginTop: 4 }}>{t('accounts.tenant')} <strong style={{ color: 'var(--text)', fontWeight: 600 }}>{ws.tenantDomain}</strong> · {t('accounts.summary', { n: all.length })}</div>
        </div>
        <details className="menu">
          <summary className="btn">{t('accounts.importCsv')}</summary>
          <form className="menu-list stack" action={importCsv} style={{ width: 320, padding: 14, gap: 10 }}>
            <span className="muted" style={{ fontSize: 13 }}>{t('accounts.importHint')}</span>
            <input type="file" name="file" accept=".csv,text/csv,text/plain" required aria-label={t('accounts.importCsv')} />
            <button className="btn primary">{t('accounts.importSubmit')}</button>
          </form>
        </details>
        <Link className="btn primary" href={href({ new: '1' })}>{t('accounts.create')}</Link>
      </div>

      {msg && <div className={`notice${sp.msg?.startsWith('error') || sp.msg === 'exists' ? ' error' : ''}`} role="status">{msg}</div>}

      <div className="row" style={{ flexWrap: 'wrap' }}>
        <form className="search" action="/settings/accounts">
          <Icon name="search" />
          <input type="search" name="q" defaultValue={sp.q} placeholder={t('accounts.searchPlaceholder')} aria-label={t('accounts.search')} />
          <input type="hidden" name="filter" value={filter} />
        </form>
        <nav className="tabs" aria-label={t('accounts.filter')}>
          {tab('all', t('accounts.all', { n: all.length }))}
          {tab('admins', t('accounts.admins', { n: all.filter((u) => u.role === 'admin').length }))}
          {tab('disabled', t('accounts.disabledTab', { n: all.filter((u) => u.status === 'disabled').length }))}
        </nav>
      </div>

      <div className="row" style={{ flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <div className="table-wrap"><FixedMenus />
          <table className="accounts">
            <thead><tr>
              <th>{t('accounts.colName')}</th><th>{t('accounts.colRole')}</th><th>{t('accounts.colStatus')}</th>
              <th>{t('accounts.col2fa')}</th><th>{t('accounts.colActive')}</th><th><span className="sr">{t('accounts.colActions')}</span></th>
            </tr></thead>
            <tbody>
              {rows.map((u) => {
                const off = u.status === 'disabled';
                const act = (action: string, label: string) => <button name="action" value={action}>{label}</button>;
                return (
                  <tr key={u.id} className={off ? 'off' : undefined}>
                    <td><span className="row">
                      {off ? <span className="avatar" style={{ width: 30, height: 30, borderRadius: 9, background: 'var(--raised)', color: 'var(--muted)', fontSize: 11 }}>{u.name.slice(0, 2).toUpperCase()}</span>
                        : <span style={{ display: 'flex', borderRadius: 9, overflow: 'hidden' }}><Avatar id={u.id} name={u.name} size={30} /></span>}
                      <span><b style={{ display: 'block', fontWeight: 600 }}>{u.name}{u.id === me.id && <span className="muted" style={{ fontWeight: 400 }}> ({t('common.you')})</span>}</b>
                        <span className="muted" style={{ display: 'block', fontSize: 12 }}>{u.email}</span></span>
                    </span></td>
                    <td>{t(u.role === 'admin' ? 'common.admin' : 'common.member')}</td>
                    <td>{off ? t('accounts.disabled') : (
                      <span className="row" style={{ gap: 6, display: 'inline-flex' }}>
                        <span className="dot" style={{ background: u.status === 'active' ? 'var(--live)' : 'var(--accent-text)' }} />
                        {t(u.status === 'active' ? 'accounts.active' : 'accounts.invited')}
                      </span>)}
                    </td>
                    <td style={!off && !u.totpSecret && u.status === 'active' ? { color: 'var(--guest-fg)' } : undefined}>
                      {off || u.status === 'invited' ? (u.totpRequired ? t('accounts.required') : '–')
                        : u.totpSecret ? t('accounts.on') : `${t('accounts.off')}${u.totpRequired ? ` · ${t('accounts.required')}` : ''}`}
                    </td>
                    <td className="muted">{u.status === 'invited'
                      ? <form action={accountAction}><input type="hidden" name="userId" value={u.id} /><button className="btn small" name="action" value="resend">{t('accounts.resend')}</button></form>
                      : ago(u.lastActiveAt, locale)}</td>
                    <td>
                      {off ? (
                        <form className="row" style={{ gap: 6 }} action={accountAction}><input type="hidden" name="userId" value={u.id} /><button className="btn small" name="action" value="enable">{t('accounts.reactivate')}</button>
                          <Link className="icon-btn" href={href({ edit: u.id })} aria-label={t('accounts.editFor', { name: u.name })}><Icon name="edit" /></Link></form>
                      ) : u.id === me.id ? (
                        <Link className="icon-btn" href={href({ edit: u.id })} aria-label={t('accounts.editFor', { name: u.name })}><Icon name="edit" /></Link>
                      ) : (
                        <details className="menu">
                          <summary className="icon-btn" aria-label={t('accounts.actionsFor', { name: u.name })}><Icon name="more" /></summary>
                          <form className="menu-list" action={accountAction}>
                            <input type="hidden" name="userId" value={u.id} />
                            <Link href={href({ edit: u.id })}>{t('accounts.edit')}</Link>
                            {u.role === 'admin' ? act('make_member', t('accounts.makeMember')) : act('make_admin', t('accounts.makeAdmin'))}
                            {!u.totpRequired && act('require_2fa', t('accounts.require2fa'))}
                            {(u.totpRequired || u.totpSecret) && act('drop_2fa', t('accounts.drop2fa'))}
                            {u.status === 'invited' && act('resend', t('accounts.resend'))}
                            {u.status === 'active' && act('reset_password', t('accounts.resetPassword'))}
                            {u.status === 'active' && act('logout', t('accounts.logout'))}
                            {act('disable', t('accounts.disable'))}
                          </form>
                        </details>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {editing && (
          <section className="panel" aria-labelledby="edit-acc">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 id="edit-acc">{t('accounts.editTitle')}</h2>
              <Link href={href({})} className="icon-btn" aria-label={t('common.close')}><Icon name="x" /></Link>
            </div>
            <form className="stack" action={editAccount}>
              <input type="hidden" name="userId" value={editing.id} />
              <label className="field">{t('accounts.name')}<input name="name" required maxLength={80} defaultValue={editing.name} /></label>
              <label className="field">{t('accounts.email')}<input name="email" type="email" required defaultValue={editing.email} /></label>
              <label className="field">{t('accounts.company')}<input name="company" maxLength={80} defaultValue={editing.company ?? ''} /></label>
              <label className="field">{t('accounts.statusText')}<input name="statusText" maxLength={80} defaultValue={editing.statusText ?? ''} /></label>
              <label className="field">{t('accounts.role')}
                <select name="role" defaultValue={editing.role}><option value="member">{t('common.member')}</option><option value="admin">{t('common.admin')}</option></select>
              </label>
              <label className="field">{t('accounts.colStatus')}
                <select name="status" defaultValue={editing.status}>
                  <option value="active">{t('accounts.active')}</option>
                  <option value="invited">{t('accounts.invited')}</option>
                  <option value="disabled">{t('accounts.disabled')}</option>
                </select>
              </label>
              <label className="field">{t('accounts.newPassword')}<input name="password" type="password" autoComplete="new-password" minLength={10} /></label>
              <label className="check"><input type="checkbox" name="totpRequired" defaultChecked={editing.totpRequired} />{t('accounts.totpRequired')}</label>
              {editing.totpSecret && <label className="check"><input type="checkbox" name="resetTotp" />{t('accounts.resetTotp')}</label>}
              <label className="check"><input type="checkbox" name="readReceipts" defaultChecked={editing.readReceipts} />{t('accounts.readReceipts')}</label>
              <span className="muted" style={{ fontSize: 13 }}>{t('accounts.editHint')}</span>
              <button className="btn primary" style={{ height: 42 }}>{t('accounts.save')}</button>
            </form>
          </section>
        )}

        {sp.new && (
          <section className="panel" aria-labelledby="new-acc">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 id="new-acc">{t('accounts.newTitle')}</h2>
              <Link href={href({})} className="icon-btn" aria-label={t('common.close')}><Icon name="x" /></Link>
            </div>
            <form className="stack" action={createAccount}>
              <label className="field">{t('accounts.name')}<input name="name" required maxLength={80} /></label>
              <label className="field">{t('accounts.email')}<input name="email" type="email" required /></label>
              <label className="field">{t('accounts.role')}
                <select name="role"><option value="member">{t('common.member')}</option><option value="admin">{t('common.admin')}</option></select>
              </label>
              <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend style={{ marginBottom: 6 }}>{t('accounts.groups')}</legend>
                {groups.length ? <div className="pick">{groups.map((g) => <label key={g.id} className="check"><input type="checkbox" name="groups" value={g.id} />{g.name}</label>)}</div>
                  : <span className="faint" style={{ fontWeight: 400 }}>{t('accounts.noGroups')}</span>}
              </fieldset>
              <label className="check"><input type="checkbox" name="sendInvite" defaultChecked />{t('accounts.sendInvite')}</label>
              <label className="check"><input type="checkbox" name="require2fa" defaultChecked />{t('accounts.require2faNew')}</label>
              <button className="btn primary" style={{ height: 42 }}>{t('accounts.submit')}</button>
            </form>
          </section>
        )}
      </div>
      {process.env.PHONE_ENABLED === '1' && (
        <AutoForm action={savePhone}>
          <Group>
            <Row label={t('phone.workspace')} hint={t('phone.workspaceHint')} htmlFor="phone"><Switch id="phone" name="phone" defaultChecked={ws.phone} /></Row>
          </Group>
        </AutoForm>
      )}
    </main>
  );
}
