import { cookies, headers } from 'next/headers';
import { translate, type Key, type Locale, type T } from './i18n';

// Cookie "lang" (Settings › Appearance) wins, else the browser language, else German.
export async function getLocale(): Promise<Locale> {
  const c = (await cookies()).get('lang')?.value;
  if (c === 'de' || c === 'en') return c;
  return /^en/i.test((await headers()).get('accept-language') ?? '') ? 'en' : 'de';
}

export async function getT(): Promise<T> {
  const locale = await getLocale();
  return (key: Key, vars?: Record<string, string | number>) => translate(locale, key, vars);
}
