'use client';
import { createContext, useContext } from 'react';
import { translate, type Key, type Locale, type T } from '@/lib/i18n';

const Ctx = createContext<Locale>('de');
export const I18nProvider = ({ locale, children }: { locale: Locale; children: React.ReactNode }) => <Ctx.Provider value={locale}>{children}</Ctx.Provider>;
export function useT(): T {
  const locale = useContext(Ctx);
  return (key: Key, vars?: Record<string, string | number>) => translate(locale, key, vars);
}
export const useLocale = () => useContext(Ctx);
