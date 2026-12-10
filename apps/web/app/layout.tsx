import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { cookies } from 'next/headers';
import { AvatarStyles } from '@/components/AvatarStyles';
import { I18nProvider } from '@/components/I18n';
import { Lightbox } from '@/components/Lightbox';
import { MenuCloser } from '@/components/MenuCloser';
import { PersonPopover } from '@/components/Person';
import { Toaster } from '@/components/Toast';
import { getLocale } from '@/lib/i18n-server';
import './globals.css';

// next/font self-hosts Inter at build time: no requests to Google at runtime.
const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-inter' });

export const metadata: Metadata = { title: 'PieCard' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = (await cookies()).get('theme')?.value;
  const locale = await getLocale();
  return (
    <html lang={locale} data-theme={theme === 'light' || theme === 'dark' ? theme : undefined} className={inter.variable}>
      <body><AvatarStyles /><I18nProvider locale={locale}>{children}<Toaster /><PersonPopover /><Lightbox /><MenuCloser /></I18nProvider></body>
    </html>
  );
}
