import Link from 'next/link';
import { Icon } from '@/components/ui';
import { phoneAvailable } from '@/app/(app)/phone';
import { requireUser } from '@/lib/auth';
import { getT } from '@/lib/i18n-server';
import { SettingsLink } from './SettingsLink';

// ponytail: only sections that exist are listed; Audio & Video, retention etc. join with their milestones.
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { user: me } = await requireUser();
  const t = await getT();
  const phone = await phoneAvailable();
  return (
    <div className="app">
      <nav className="settings-nav" aria-label={t('settings.title')}>
        <Link href="/" className="row muted" style={{ gap: 8, marginBottom: 16, textDecoration: 'none', fontSize: 13 }}><Icon name="back" />{t('settings.back')}</Link>
        <div style={{ padding: '4px 10px 8px', fontSize: 18, fontWeight: 700 }}>{t('settings.title')}</div>
        <SettingsLink href="/settings/profile">{t('settings.profile')}</SettingsLink>
        <SettingsLink href="/settings/appearance">{t('settings.appearance')}</SettingsLink>
        <SettingsLink href="/settings/messages">{t('settings.messages')}</SettingsLink>
        {me.role !== 'guest' && <SettingsLink href="/settings/sounds">{t('settings.sounds')}</SettingsLink>}
        {phone && <SettingsLink href="/settings/phone">{t('settings.phone')}</SettingsLink>}
        <SettingsLink href="/settings/devices">{t('settings.devices')}</SettingsLink>
        {me.role === 'admin' && <>
          <div className="section-label" style={{ margin: '16px 0 4px' }}>{t('settings.workspaceAdmin')}</div>
          <SettingsLink href="/settings/accounts">{t('settings.accounts')}</SettingsLink>
          <SettingsLink href="/settings/guests">{t('settings.guests')}</SettingsLink>
        </>}
        <div style={{ marginTop: 16 }}><SettingsLink href="/settings/about">{t('settings.about')}</SettingsLink></div>
      </nav>
      {children}
    </div>
  );
}
