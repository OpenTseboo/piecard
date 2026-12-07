import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { getLocale, getT } from '@/lib/i18n-server';

async function save(form: FormData) {
  'use server';
  const c = await cookies();
  const year = { path: '/', maxAge: 365 * 86_400, sameSite: 'lax' as const };
  const theme = String(form.get('theme'));
  if (theme === 'light' || theme === 'dark') c.set('theme', theme, year); else c.delete('theme');
  const lang = String(form.get('lang'));
  if (lang === 'de' || lang === 'en') c.set('lang', lang, year);
  redirect('/settings/appearance?saved=1');
}

export default async function Appearance({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  await requireUser();
  const [t, locale, theme, { saved }] = [await getT(), await getLocale(), (await cookies()).get('theme')?.value ?? 'system', await searchParams];
  const radio = (name: string, value: string, label: string, current: string) => (
    <label className="check"><input type="radio" name={name} value={value} defaultChecked={current === value} />{label}</label>
  );
  return (
    <main className="page" style={{ maxWidth: 560 }}>
      <h1>{t('settings.appearance')}</h1>
      {saved && <div className="notice" role="status">{t('appearance.saved')}</div>}
      <form className="stack" action={save}>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 10 }}>
          <legend className="field" style={{ marginBottom: 10 }}>{t('appearance.theme')}</legend>
          {radio('theme', 'system', t('appearance.system'), theme)}
          {radio('theme', 'light', t('appearance.light'), theme)}
          {radio('theme', 'dark', t('appearance.dark'), theme)}
        </fieldset>
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 10 }}>
          <legend className="field" style={{ marginBottom: 10 }}>{t('appearance.language')}</legend>
          {radio('lang', 'de', 'Deutsch', locale)}
          {radio('lang', 'en', 'English', locale)}
        </fieldset>
        <button className="btn primary" style={{ alignSelf: 'flex-start' }}>{t('common.save')}</button>
      </form>
    </main>
  );
}
