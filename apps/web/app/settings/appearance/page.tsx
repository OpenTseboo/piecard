import { cookies } from 'next/headers';
import { AutoForm } from '@/components/AutoForm';
import { Group, Row, SetPage } from '@/components/SettingsUi';
import { requireUser } from '@/lib/auth';
import { getLocale, getT } from '@/lib/i18n-server';

async function save(form: FormData) {
  'use server';
  await requireUser();
  const c = await cookies();
  const year = { path: '/', maxAge: 365 * 86_400, sameSite: 'lax' as const };
  const theme = String(form.get('theme'));
  if (theme === 'light' || theme === 'dark') c.set('theme', theme, year); else c.delete('theme');
  const lang = String(form.get('lang'));
  if (lang === 'de' || lang === 'en') c.set('lang', lang, year);
}

// Mini window per theme: sidebar and content with a few lines; "system" shows both halves.
const Preview = ({ mode }: { mode: 'system' | 'light' | 'dark' }) => {
  const half = (m: 'light' | 'dark') => <><i className={`${m} side`}><b className="acc" /><b /><b /></i><i className={m}><b /><b /><b /></i></>;
  return <span className={`theme-prev${mode === 'system' ? ' split' : ''}`} aria-hidden>{mode === 'system' ? <>{half('light')}{half('dark')}</> : half(mode)}</span>;
};

export default async function Appearance() {
  await requireUser();
  const [t, locale, theme] = [await getT(), await getLocale(), (await cookies()).get('theme')?.value ?? 'system'];
  return (
    <SetPage title={t('settings.appearance')} intro={t('appearance.intro')}>
      <AutoForm action={save}>
        <Group title={t('appearance.theme')} hint={t('appearance.themeHint')}>
          <div className="theme-pick" role="radiogroup" aria-label={t('appearance.theme')}>
            {(['system', 'light', 'dark'] as const).map((m) => (
              <label key={m} className="theme-opt">
                <input type="radio" name="theme" value={m} defaultChecked={theme === m} />
                <Preview mode={m} />{t(`appearance.${m}`)}
              </label>
            ))}
          </div>
        </Group>
        <Group>
          <Row label={t('appearance.language')} hint={t('appearance.languageHint')} htmlFor="lang">
            <select id="lang" name="lang" defaultValue={locale}><option value="de">Deutsch</option><option value="en">English</option></select>
          </Row>
        </Group>
      </AutoForm>
    </SetPage>
  );
}
