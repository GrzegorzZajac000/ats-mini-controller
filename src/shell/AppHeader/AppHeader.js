'use client';

import { Menu } from 'lucide-react';
import { useTranslations } from 'next-intl';
import ConsentSlot from '@/consent/ui/ConsentSlot';
import { SITE_NAME } from '@/const/site';
import SharingChip from '@/features/bridge/SharingChip/SharingChip';
import { Link, usePathname } from '@/i18n/navigation';
import IconButton from '@/ui/IconButton/IconButton';
import cx from '@/ui/cx';
import ConnectionChip from '../ConnectionChip/ConnectionChip';
import DeviceSwitcher from '../DeviceSwitcher/DeviceSwitcher';
import HelpMenu from '../HelpMenu/HelpMenu';
import LanguageMenu from '../LanguageMenu/LanguageMenu';
import Logo from '../Logo/Logo';
import { useDeviceFamily } from '../deviceFamilyStore';
import MegaMenu, { NavLink } from '../MegaMenu/MegaMenu';
import NavDrawer from '../NavDrawer/NavDrawer';
import { RADIO_DOCK_ID, useRadioDockPresent } from '../radioDockStore';
import SearchButton from '../SearchButton/SearchButton';
import SponsorCta from '../SponsorCta/SponsorCta';
import useOpenUntilNavigation from '../useOpenUntilNavigation';
import { forFamily, LEARN, PRIMARY, TOOLS } from '../navConfig';
import S from './AppHeader.module.scss';

/**
 * Site header of the redesign, one element for every width:
 * CSS decides
 * which controls show at which breakpoint; hidden ones are display:none, so
 * they are out of the accessibility tree as well.
 *
 *   desktop ≥1280  brand · device · nav (Tools ▾, Learn ▾, Gear) ·
 *                  search field · language · help · Sponsor (the theme
 *                  lives in the footer only)
 *   tablet         brand · device · search icon · Sponsor · menu → drawer
 *   mobile <640    logo · compact device · help (sections: BottomBar)
 */
export default function AppHeader() {
  const t = useTranslations('AppShell');
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useOpenUntilNavigation(pathname);
  const dockPresent = useRadioDockPresent();
  // No "Controller" item: the brand link is the way home.
  const [, tools, learn, gear] = PRIMARY;
  const family = useDeviceFamily();

  return (
    <header className={S.header}>
      {/* WCAG 2.4.1: the first stop on every page, shown when focused. */}
      <a href="#main-content" className={S.skip}>{t('skipToContent')}</a>
      {/* With a radio connected, content pages have the radio dock between
          the header and the page (RadioDock). */}
      {dockPresent && <a href={`#${RADIO_DOCK_ID}`} className={S.skip}>{t('skipToRadio')}</a>}
      {/* The cookie banner, right behind the skip links (ConsentSlot.js). */}
      <ConsentSlot />
      <div className={S.bar}>
        <Link href="/" className={S.brand} data-bridge-return="header" aria-label={t('homeLabel', { siteName: SITE_NAME })}>
          <Logo className={S.logo} />
          <span className={S.wordmark}>{SITE_NAME}</span>
        </Link>
        <span className={S.divider} aria-hidden="true" />
        <DeviceSwitcher />
        <nav aria-label={t('nav.label')} className={S.nav}>
          <ul className={S.navList}>
            <li><MegaMenu label={t('nav.tools')} items={forFamily(TOOLS, family)} current={tools.match(pathname)} withControllerHint /></li>
            <li><MegaMenu label={t('nav.learn')} items={LEARN} current={learn.match(pathname)} withSupport /></li>
            <li><NavLink href={gear.href} label={t('nav.gear')} current={gear.match(pathname)} /></li>
          </ul>
        </nav>
        <span className={S.spacer} />
        <ConnectionChip className={S.mobileOnly} />
        {/* A shared radio, on content pages (the controller has it in its status bar). */}
        {pathname !== '/' && <SharingChip className={S.notMobile} />}
        <SearchButton className={S.desktopOnly} />
        {/* Tablet and phone: an icon (phones have no ⌘K). */}
        <SearchButton compact className={S.notDesktop} />
        <LanguageMenu className={cx(S.desktopOnly, S.tight)} />
        {/* Desktop only: the tablet drawer and the phone More sheet carry the same items. */}
        <HelpMenu className={cx(S.desktopOnly, S.tight)} />
        <SponsorCta className={S.notMobile} />
        <IconButton
          icon={Menu}
          label={t('menu.open')}
          variant="secondary"
          className={S.tabletOnly}
          aria-haspopup="dialog"
          onClick={() => setDrawerOpen(true)}
        />
      </div>
      <NavDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </header>
  );
}
