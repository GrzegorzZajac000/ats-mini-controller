'use client';

import { CircleQuestionMark, Keyboard, Share2 } from 'lucide-react';
import { useId, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { usePathname } from '@/i18n/navigation';
import { Sheet } from '@/ui/Dialog/Dialog';
import ListRow from '@/ui/ListRow/ListRow';
import Tile from '@/ui/Tile/Tile';
import AppearanceSegmented from '../AppearanceSegmented/AppearanceSegmented';
import DeviceOptions from '../DeviceSwitcher/DeviceOptions';
import LanguageMenu from '../LanguageMenu/LanguageMenu';
import SponsorCard from '../SponsorCard/SponsorCard';
import { useBridgeState } from '../bridgeStore';
import { useDeviceFamily } from '../deviceFamilyStore';
import { forFamily, isCurrent, LEARN, PRIMARY, TOOLS } from '../navConfig';
import { useMorePanels, useMorePanelsHeading } from '../morePanelsStore';
import { SHORTCUTS_EVENT, useShortcutsEntry } from '../sdrChrome';
import useDeviceSummary from '../useDeviceSummary';
import S from './MoreSheet.module.scss';

// More sheet (full content): Device, Panels (the controller's, and a
// running share's on every page; "Radio tools" when the RTL-SDR workspace
// registers its tiles under that heading), Explore, Settings. Explore lists
// every page except the controller, which the BottomBar already covers.
// Picked by key, never by position: a page added to LEARN once shifted the
// indexes and pushed "About & FAQ" out of the sheet.
const NAV_ITEMS = [...LEARN, ...TOOLS, ...PRIMARY];
const EXPLORE = ['onAir', 'guides', 'rtlSdr', 'resources', 'gear', 'firmware', 'about']
  .map(key => NAV_ITEMS.find(item => item.key === key));

const openSharingPanel = () => eventBus.emit('bridge:togglePanel', true);

// The controller registers its own share tile. On a content page a running
// share still needs a way to its panel below 640 px, where the header's
// sharing chip is hidden (WCAG 1.4.10): the chip's state, as a tile.
function useTiles(panels) {
  const t = useTranslations('Bridge.chip');
  const { active, guests } = useBridgeState();
  return useMemo(() => {
    if (!active || panels.some(item => item.id === 'share')) return panels;
    return [{ id: 'share', label: t('label', { count: guests }), icon: Share2, onSelect: openSharingPanel }, ...panels];
  }, [active, guests, panels, t]);
}

/**
 * The mobile "More" sheet: a modal bottom sheet (Dialog variant 'sheet').
 * A tile that opens something else closes the sheet first, then acts on the
 * next frame, so focus returns to the More button before the new surface
 * records where to send it back.
 */
export default function MoreSheet({ open, onClose }) {
  const t = useTranslations('AppShell');
  const pathname = usePathname();
  const panels = useTiles(useMorePanels());
  const panelsHeading = useMorePanelsHeading();
  const { subtitle, sdrSubtitle } = useDeviceSummary();
  // RTL-SDR: the workspace's list on the controller page, none elsewhere.
  const shortcuts = useShortcutsEntry();
  const ids = useId();
  // The firmware installer is an ATS Mini page: not offered with RTL-SDR.
  const explore = forFamily(EXPLORE, useDeviceFamily());

  const then = action => () => {
    onClose();
    requestAnimationFrame(action);
  };

  return (
    <Sheet open={open} onClose={onClose} title={t('more.title')} bodyClassName={S.body}>
      <SponsorCard titleAs="h3" />
      <section className={S.section} aria-labelledby={`${ids}-device`}>
        <h3 id={`${ids}-device`} className={S.heading}>{t('more.device')}</h3>
        <DeviceOptions labelledBy={`${ids}-device`} idBase={`${ids}-dev`} subtitle={subtitle} sdrSubtitle={sdrSubtitle} onChoose={onClose} />
      </section>

      {panels.length > 0 && (
        <section className={S.section} aria-labelledby={`${ids}-panels`}>
          <h3 id={`${ids}-panels`} className={S.heading}>{panelsHeading ?? t('more.panels')}</h3>
          <div className={S.tiles}>
            {panels.map(item => (
              <Tile key={item.id} icon={item.icon} label={item.label} pressed={item.pressed} disabled={item.disabled} disabledReason={item.disabledReason} onClick={then(item.onSelect)} />
            ))}
          </div>
        </section>
      )}

      <section className={S.section} aria-labelledby={`${ids}-explore`}>
        <h3 id={`${ids}-explore`} className={S.heading}>{t('more.explore')}</h3>
        <nav aria-labelledby={`${ids}-explore`} className={S.group}>
          {explore.map(item => (
            <ListRow
              key={item.key}
              href={item.href}
              icon={item.compactIcon ?? item.icon}
              label={t(`nav.${item.key}`)}
              current={isCurrent(pathname, item.href)}
              onClick={onClose}
            />
          ))}
        </nav>
      </section>

      <section className={S.section} aria-labelledby={`${ids}-settings`}>
        <h3 id={`${ids}-settings`} className={S.heading}>{t('more.settings')}</h3>
        <div className={S.group}>
          <div className={S.settingRow}>
            <span className={S.settingLabel} id={`${ids}-theme`}>{t('theme.label')}</span>
            <AppearanceSegmented />
          </div>
          <div className={S.settingRow}>
            <span className={S.settingLabel}>{t('language.label')}</span>
            <LanguageMenu variant="name" placement="above" />
          </div>
          {shortcuts && <ListRow icon={Keyboard} label={t('help.shortcuts')} onClick={then(() => eventBus.emit(SHORTCUTS_EVENT[shortcuts]))} />}
          <ListRow icon={CircleQuestionMark} label={t('help.gettingStarted')} onClick={then(() => eventBus.emit('welcome:open'))} />
        </div>
      </section>
    </Sheet>
  );
}
