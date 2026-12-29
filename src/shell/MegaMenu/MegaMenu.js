'use client';

import { ArrowRight, ChevronDown, Heart } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { BUY_ME_A_COFFEE_URL } from '@/const/site';
import useSponsorsAccess from '@/hooks/useSponsorsAccess';
import { Link, usePathname } from '@/i18n/navigation';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import cx from '@/ui/cx';
import { DEVICE_FAMILY_RTL_SDR, useDeviceFamily } from '../deviceFamilyStore';
import { isCurrent } from '../navConfig';
import S from './MegaMenu.module.scss';

/**
 * A header section with a panel of pages:
 * the WAI disclosure-navigation pattern. The trigger is a
 * button with aria-expanded; the panel is a list of ordinary links (title +
 * description), no role="menu". Escape and a click or focus outside close it.
 * `current` marks the section containing the page you are on.
 */
export default function MegaMenu({ label, items, current = false, withSupport = false, withControllerHint = false }) {
  const t = useTranslations('AppShell.nav');
  const pathname = usePathname();
  const sponsorsAllowed = useSponsorsAccess();
  // RTL-SDR has no seek: its own list of the controller's tools.
  const sdr = useDeviceFamily() === DEVICE_FAMILY_RTL_SDR;
  const { open, close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });

  return (
    <div ref={rootRef} className={S.root}>
      <button type="button" className={cx(S.navItem, current && S.current, open && S.open)} {...triggerProps}>
        {label}
        <ChevronDown className={cx(S.chevron, open && S.flipped)} aria-hidden="true" />
      </button>
      <div {...panelProps} className={S.panel} data-motion="">
        {items.length > 0 && <ul className={cx(S.grid, items.length > 2 && S.twoColumns)}>
          {items.map(item => {
            const Icon = item.icon;
            const here = isCurrent(pathname, item.href);
            return (
              <li key={item.key}>
                <Link
                  href={item.href}
                  className={cx(S.item, here && S.here)}
                  aria-current={here ? 'page' : undefined}
                  onClick={() => close()}
                >
                  <span className={S.iconTile} aria-hidden="true"><Icon className={S.icon} /></span>
                  <span className={S.text}>
                    <span className={S.title}>{t(item.key)}</span>
                    <span className={S.description}>{t(`${item.key}Description`)}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>}
        {/* MegaMenu/Tools: the tools that live inside the controller
            (scanner, seek, decoder, logbook) are not pages of their own;
            say where they are. */}
        {withControllerHint && (
          <p className={S.hint}>
            <span className={S.hintText}>{t(sdr ? 'toolsHintSdr' : 'toolsHint')}</span>
            <Link href="/" className={S.hintLink} onClick={() => close()}>
              {t('toolsHintLink')}
              <ArrowRight className={S.hintArrow} aria-hidden="true" />
            </Link>
          </p>
        )}
        {withSupport && sponsorsAllowed && (
          <p className={S.support}>
            <Heart className={S.supportIcon} aria-hidden="true" />
            <span className={S.supportText}>{t('supportStrip')}</span>
            <ExternalLink href={BUY_ME_A_COFFEE_URL} bare className={S.supportLink}>{t('buyCoffee')}</ExternalLink>
          </p>
        )}
      </div>
    </div>
  );
}

/** A plain header link styled as a NavItem (Controller, Gear). */
export function NavLink({ href, label, current }) {
  return (
    <Link href={href} className={cx(S.navItem, current && S.current)} aria-current={current ? 'page' : undefined}>
      {label}
    </Link>
  );
}
