import { Group, Row, SetPage } from '@/components/SettingsUi';
import { requireUser } from '@/lib/auth';
import { getT } from '@/lib/i18n-server';
import pkg from '../../../package.json';
import { DesktopVersion } from './DesktopVersion';

const REPO = 'https://github.com/OpenTseboo/piecard';

export default async function About() {
  await requireUser();
  const t = await getT();
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer">{text}</a>;
  return (
    <SetPage title={t('settings.about')}>
      <Group>
        <Row label="PieCard" hint={t('about.tagline')} />
        <Row label={t('about.web')}>{pkg.version}</Row>
        <DesktopVersion label={t('about.desktop')} />
        <Row label={t('about.source')}>{link(REPO, 'github.com/OpenTseboo/piecard')}</Row>
        <Row label={t('about.license')}>{link(`${REPO}/blob/master/LICENSE`, 'MIT')}</Row>
        <Row label={t('about.downloads')}>{link(`${REPO}/releases/latest`, t('about.releases'))}</Row>
      </Group>
    </SetPage>
  );
}
