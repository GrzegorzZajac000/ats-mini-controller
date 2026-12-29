'use client';

import { BookmarkPlus, ChevronDown, Heart, Play } from 'lucide-react';
import { useCallback, useId } from 'react';
import { useTranslations } from 'next-intl';
import useMediaQuery, { TABLET_QUERY } from '@/hooks/useMediaQuery';
import Badge from '@/ui/Badge/Badge';
import IconButton from '@/ui/IconButton/IconButton';
import cx from '@/ui/cx';
import S from './StationRow.module.scss';

// Row heights for VirtualList (deterministic: no DOM measuring). Tablet
// lists are wide enough for the design's one-line row; a phone and the 400 px
// desktop sidebar get a second line so the schedule is not cut to "E · Pa…".
// StationRow.module.scss switches at the same breakpoint.
const ROW_HEIGHT = { wide: 64, narrow: 80 };
/** One station inside an expanded frequency. */
export const STATION_SUBROW_HEIGHT = 44;
/** Expanded lists scroll past this many stations. */
export const STATION_SUBROWS_MAX = 5;

/** (expandedCount?) => px, for the current layout. */
export function useStationRowHeight() {
  const wide = useMediaQuery(TABLET_QUERY);
  const row = wide ? ROW_HEIGHT.wide : ROW_HEIGHT.narrow;
  return useCallback(
    (expandedCount = 0) => (expandedCount ? row + Math.min(expandedCount, STATION_SUBROWS_MAX) * STATION_SUBROW_HEIGHT + 8 : row),
    [row],
  );
}

/**
 * One station or spot (frequency, name over a meta line, an On air / "in 17 min" badge, Tune). The current lists' other actions
 * stay: Save to a memory slot (EiBi) and the favourite toggle, as icon
 * buttons before Tune. In a narrow list (the desktop sidebar, a phone) the
 * row takes two lines: name and actions, then the badge and a full-width
 * meta line.
 *
 * `group`: several EiBi stations on one frequency. "N stations" in the meta
 * line expands them below the row (`children`).
 */
export default function StationRow({
  freq, unit = 'kHz', name, meta, badge,
  tuneLabel, canTune, onTune,
  save, favorite, group,
  children,
}) {
  const t = useTranslations('Controller.stations');
  const tf = useTranslations('MemorySidebar.favorites');
  const listId = useId();
  return (
    <div className={cx(S.item, group?.expanded && S.open)}>
      <div className={S.row} data-track="station-row">
        <span className={S.freq}>
          <span className={S.freqValue}>{freq}</span>
          <span className={S.unit}>{unit}</span>
        </span>
        <span className={S.name} title={name}>{name}</span>
        <span className={S.meta}>
          {group && (
            <button
              type="button"
              className={S.expand}
              aria-expanded={group.expanded}
              aria-controls={group.expanded ? listId : undefined}
              onClick={group.onToggle}
            >
              {t('stationsCount', { count: group.count })}
              <ChevronDown className={S.chevron} aria-hidden="true" />
            </button>
          )}
          <span className={S.metaText} title={meta}>{meta}</span>
        </span>
        {badge && <Badge tone={badge.tone} className={S.badge}>{badge.label}</Badge>}
        <span className={S.actions}>
          {favorite && (
            <IconButton icon={Heart} label={tf('toggleAria', { name: favorite.name })} pressed={favorite.pressed} onClick={favorite.onToggle} className={S.fav} />
          )}
          {save && (
            <IconButton icon={BookmarkPlus} label={save.label} disabled={!save.enabled} title={save.enabled ? undefined : save.disabledReason} onClick={save.onSave} />
          )}
          <IconButton icon={Play} label={tuneLabel} disabled={!canTune} onClick={onTune} />
        </span>
      </div>
      {group?.expanded && (
        <ul id={listId} className={S.stations} aria-label={t('stationsOn', { freq })}>{children}</ul>
      )}
    </div>
  );
}

/** One station of an expanded frequency: name and its schedule, no actions. */
export function StationSubRow({ name, meta, onAir }) {
  const t = useTranslations('Controller.stations');
  return (
    <li className={S.sub}>
      <span className={S.subName} title={name}>
        {onAir ? <Badge tone="accent" className={S.subBadge}>{t('onAir')}</Badge> : null}
        {name}
      </span>
      <span className={S.subMeta} title={meta}>{meta}</span>
    </li>
  );
}
