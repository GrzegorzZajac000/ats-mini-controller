'use client';

// App code (not a port). The 56 px strips (the collapsed
// rails, the tablet's settings strip): a toggle and one shortcut
// per section or tab, an icon over a short label. The label IS the button's
// name (WCAG 2.5.3: what a voice user reads is what they say); on short
// screens (≤ 480 px tall) the label is visually hidden and the button is
// 44 px, never less (2.5.8). Shortcuts are plain buttons, not toggles:
// they open the surface at their section or tab and focus goes there.

import { Bookmark, ListMusic, PanelLeft, PanelRight, Radar } from 'lucide-react';
import { useTranslations } from 'next-intl';
import IconButton from '@/ui/IconButton/IconButton';
import { SETTINGS_RAIL_ID, SETTINGS_SECTIONS } from '../SdrSettingsRail/SdrSettingsRail';
import { SIDE_PANEL_ID } from '../sidePanelStore';
import S from './RailStrips.module.scss';

const SIDE_SHORTCUTS = [
  { id: 'bookmarks', icon: Bookmark },
  { id: 'stations', icon: ListMusic },
  { id: 'scanner', icon: Radar },
];

function Shortcut({ icon: Icon, label, onPress, ...rest }) {
  return (
    <button type="button" className={S.shortcut} onClick={event => onPress(event.currentTarget)} {...rest}>
      <Icon className={S.icon} aria-hidden="true" />
      <span className={S.label}>{label}</span>
    </button>
  );
}

/**
 * The receiver settings strip: the desktop's collapsed rail and the tablet's
 * strip beside its overlay. `expanded`: the rail (overlay) is open, the
 * toggle's state. `onToggle(button)`, `onSection(id, button)`: the pressed
 * button comes along (the overlay's opener).
 */
export function SettingsStrip({ expanded, onToggle, onSection }) {
  const t = useTranslations('SdrWorkspace');
  return (
    <div
      role="group"
      aria-label={t('rail.title')}
      className={S.strip}
      data-testid="sdr-settings-strip"
    >
      <IconButton
        icon={PanelLeft}
        label={t('rail.toggle')}
        aria-expanded={expanded}
        aria-controls={SETTINGS_RAIL_ID}
        className={S.toggle}
        onClick={event => onToggle(event.currentTarget)}
        data-sdr-rail-expand="left"
      />
      <span className={S.rule} aria-hidden="true" />
      {SETTINGS_SECTIONS.map(section => (
        <Shortcut
          key={section.id}
          icon={section.icon}
          label={t(`rail.short.${section.id}`)}
          onPress={button => onSection(section.id, button)}
          data-sdr-rail-section={section.id}
        />
      ))}
    </div>
  );
}

/**
 * The desktop's collapsed side panel: its toggle and Marks / Stations / Scan,
 * each opening the panel on that tab.
 */
export function SideStrip({ expanded, onToggle, onTab }) {
  const t = useTranslations('SdrWorkspace');
  return (
    <div
      role="group"
      aria-label={t('panel.label')}
      className={S.strip}
      data-testid="sdr-side-strip"
    >
      <IconButton
        icon={PanelRight}
        label={t('panel.toggle')}
        aria-expanded={expanded}
        aria-controls={SIDE_PANEL_ID}
        className={S.toggle}
        onClick={event => onToggle(event.currentTarget)}
        data-sdr-rail-expand="right"
      />
      <span className={S.rule} aria-hidden="true" />
      {SIDE_SHORTCUTS.map(tab => (
        <Shortcut
          key={tab.id}
          icon={tab.icon}
          label={t(`panel.short.${tab.id}`)}
          onPress={button => onTab(tab.id, button)}
          data-sdr-side-tab={tab.id}
        />
      ))}
    </div>
  );
}
