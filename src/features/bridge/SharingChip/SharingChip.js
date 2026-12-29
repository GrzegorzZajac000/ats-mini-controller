'use client';

import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { BRIDGE_PANEL_ID, useBridgeState } from '@/shell/bridgeStore';
import cx from '@/ui/cx';
import S from './SharingChip.module.scss';

/**
 * "Sharing · N guests": in the controller's status bar
 * and, on content pages, in the site header, while the radio is shared. A
 * button that opens and closes the sharing panel (aria-expanded +
 * aria-controls). Part of the initial bundle: it reads only the bridge store.
 *
 * Where room is short the host bar swaps the words for the guest count
 * (compact form: dot + number). The label stays in the DOM, only visually
 * hidden, so the accessible name is always the full "Sharing · N guests".
 * The bars decide when (CSS in StatusBar and AppHeader, through the
 * data-sharing-chip / data-chip-label / data-chip-count hooks).
 */
export default function SharingChip({ className }) {
  const t = useTranslations('Bridge.chip');
  const { active, guests, panelOpen } = useBridgeState();
  if (!active) return null;
  return (
    <button
      type="button"
      className={cx(S.chip, className)}
      data-sharing-chip=""
      aria-expanded={panelOpen}
      aria-controls={BRIDGE_PANEL_ID}
      onClick={() => eventBus.emit('bridge:togglePanel')}
    >
      <span className={S.dot} aria-hidden="true" />
      <span className={S.label} data-chip-label="">{t('label', { count: guests })}</span>
      <span className={S.count} data-chip-count="" aria-hidden="true">{guests}</span>
    </button>
  );
}
