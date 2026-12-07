import { and, asc, eq, ne } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { Avatar } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import type { Key } from '@/lib/i18n';
import { getT } from '@/lib/i18n-server';
import { user } from '@/lib/schema';
import { createConversation } from '../actions';

export default async function NewConversation({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { user: me, workspace: ws } = await requireUser();
  if (me.role === 'guest') notFound();
  const { error } = await searchParams;
  const t = await getT();
  const people = await withTenant(ws.id, (tx) => tx.select({ id: user.id, name: user.name, email: user.email }).from(user)
    .where(and(eq(user.status, 'active'), ne(user.id, me.id), ne(user.role, 'guest'))).orderBy(asc(user.name)));
  return (
    <main className="main">
      <div className="page" style={{ maxWidth: 640 }}>
        <h1>{t('new.title')}</h1>
        {error && <div className="notice error" role="alert">{t(`new.error.${error}` as Key)}</div>}
        <form className="stack" action={createConversation}>
          <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ marginBottom: 6 }}>{t('new.people')}</legend>
            {people.length ? (
              <div className="pick">
                {people.map((p) => (
                  <label key={p.id} className="check"><input type="checkbox" name="members" value={p.id} /><Avatar id={p.id} name={p.name} />{p.name} <span className="faint">{p.email}</span></label>
                ))}
              </div>
            ) : <p className="faint">{t('new.noPeople')}</p>}
          </fieldset>
          <label className="field">{t('new.name')}<input name="name" maxLength={80} /></label>
          <label className="field">{t('new.description')}<input name="description" maxLength={200} /></label>
          <p className="faint" style={{ margin: 0, fontSize: 13 }}>{t('new.hint')}</p>
          <button className="btn primary" style={{ alignSelf: 'flex-start' }}>{t('new.submit')}</button>
        </form>
      </div>
    </main>
  );
}
