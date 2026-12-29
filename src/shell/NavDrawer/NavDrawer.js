'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from '@/i18n/navigation';
import { Drawer } from '@/ui/Dialog/Dialog';
import Disclosure from '@/ui/Disclosure/Disclosure';
import ListRow from '@/ui/ListRow/ListRow';
import AppearanceSegmented from '../AppearanceSegmented/AppearanceSegmented';
import LanguageMenu from '../LanguageMenu/LanguageMenu';
import SponsorCard from '../SponsorCard/SponsorCard';
import { useDeviceFamily } from '../deviceFamilyStore';
import { forFamily, isCurrent, LEARN, PRIMARY, TOOLS } from '../navConfig';
import S from './NavDrawer.module.scss';

/**
 * Tablet navigation: a modal drawer
 * from the end edge, the side of the menu button (the start edge is the
 * radio dock's), with the same pages as the desktop header, sections as
 * accordions, and the appearance and language settings at the bottom.
 * Following a link closes it.
 */
export default function NavDrawer({ open, onClose }) {
  const t = useTranslations('AppShell');
  const pathname = usePathname();
  const [controller, , , gear] = PRIMARY;
  const family = useDeviceFamily();
  // RTL-SDR mode may have no tool page of its own: no empty section then.
  const tools = forFamily(TOOLS, family);
  const row = (item, icon = item.icon) => (
    <ListRow
      key={item.key}
      href={item.href}
      icon={icon}
      label={t(`nav.${item.key}`)}
      current={isCurrent(pathname, item.href)}
      onClick={onClose}
    />
  );
  return (
    <Drawer open={open} onClose={onClose} title={t('menu.title')} bodyClassName={S.body}>
      <nav aria-label={t('nav.label')} className={S.nav}>
        {row(controller)}
        {tools.length > 0 && <Disclosure label={t('nav.tools')} headingLevel={3} defaultOpen panelClassName={S.group}>
          {tools.map(item => row(item))}
        </Disclosure>}
        <Disclosure label={t('nav.learn')} headingLevel={3} defaultOpen panelClassName={S.group}>
          {LEARN.map(item => row(item, item.compactIcon ?? item.icon))}
        </Disclosure>
        {row(gear)}
      </nav>
      <SponsorCard titleAs="h3" />
      <div className={S.settings}>
        <AppearanceSegmented />
        <LanguageMenu variant="name" align="end" placement="above" />
      </div>
    </Drawer>
  );
}
