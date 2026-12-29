'use client';

// App code (not a port).

import { Layers, Play } from 'lucide-react';
import { memo } from 'react';
import { useTranslations } from 'next-intl';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import Badge from '@/ui/Badge/Badge';
import Disclosure from '@/ui/Disclosure/Disclosure';
import IconButton from '@/ui/IconButton/IconButton';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdrFormat } from '../useSdrFormat';
import { bookmarkColourCss } from './bookmarkColours';
import S from './BookmarksList.module.scss';

// 12500 -> "12.5k" (compact, no space; de "12,5k").
export function formatBwShort(hz, fmt) {
  return `${fmt.number(hz / 1000, 0, 2)}k`;
}

// snapshotSettings() clones every bookmark on each sdrSettings (a pan, a
// zoom, a recentre, any setter), so a memo on the object's identity never
// holds. The rows compare what they draw instead, plus their other props.
const sameProps = (a, b, skip) => Object.keys(a).every(key => key === skip || Object.is(a[key], b[key]));
const sameBookmark = (a, b) => a === b || (
  a.id === b.id && a.name === b.name && a.freqHz === b.freqHz && a.mode === b.mode
  && a.bandwidthHz === b.bandwidthHz && a.colour === b.colour
);
const sameBookmarkRow = (a, b) => sameBookmark(a.bookmark, b.bookmark) && sameProps(a, b, 'bookmark');
const sameSceneRow = (a, b) => (
  a.scene === b.scene || (
    a.scene.id === b.scene.id && a.scene.name === b.scene.name
    && (a.scene.scene?.vfos?.length ?? 0) === (b.scene.scene?.vfos?.length ?? 0)
  )) && sameProps(a, b, 'scene');

/**
 * One bookmark row: the colour
 * dot, name + "freq · MODE · bw" subline, the Tuned badge on the match
 * and the Tune icon button. The text itself opens the editor ("Edit …").
 *
 * Memoised, with handlers that take the id: a tune moves the Tuned badge
 * from one row to another and must not render the other few hundred.
 */
export const BookmarkRow = memo(function BookmarkRow({ bookmark, tuned, onTune, onEdit }) {
  const t = useTranslations('SdrBookmarks');
  const fmt = useSdrFormat();
  const sub = [formatFreqGrouped(bookmark.freqHz)];
  // The same line in words: locale MHz and kHz, never the ten digits.
  const said = [`${fmt.freqMhz(bookmark.freqHz)} MHz`];
  if (bookmark.mode) {
    sub.push(VFO_MODE_LABELS[bookmark.mode]);
    said.push(VFO_MODE_LABELS[bookmark.mode]);
  }
  if (bookmark.bandwidthHz) {
    sub.push(formatBwShort(bookmark.bandwidthHz, fmt));
    said.push(fmt.compactHz(bookmark.bandwidthHz));
  }
  return (
    <li className={S.row} data-bookmark-id={bookmark.id}>
      <span
        className={S.dot}
        style={{ backgroundColor: bookmarkColourCss(bookmark.colour) }}
        aria-hidden="true"
      />
      {/* Named by a read twin of the shown name and line: an aria-label
          left the line out (label in name, SC 2.5.3). */}
      <button type="button" className={S.text} onClick={() => onEdit(bookmark.id)}>
        <VisuallyHidden>{t('row.editFull', { name: bookmark.name, sub: said.join(', ') })}</VisuallyHidden>
        <span className={S.name} aria-hidden="true">{bookmark.name}</span>
        <span className={S.sub} aria-hidden="true">{sub.join(' · ')}</span>
      </button>
      {tuned && <Badge tone="accent">{t('row.tuned')}</Badge>}
      <IconButton
        icon={Play}
        label={t('row.tune', { name: bookmark.name })}
        onClick={() => onTune(bookmark.id)}
      />
    </li>
  );
}, sameBookmarkRow);

/**
 * One scene row: the layers icon instead of the colour dot (a scene
 * is the whole receiver, not a frequency), the name over "Scene · N VFOs",
 * and Apply. Without a streaming receiver Apply stays focusable,
 * aria-disabled and described by the group's visible reason; a press says
 * the reason (`onApply` decides).
 */
export const SceneRow = memo(function SceneRow({ scene, unavailable, busy = false, reasonId, onApply, onEdit }) {
  const t = useTranslations('SdrBookmarks');
  const count = scene.scene?.vfos?.length ?? 0;
  return (
    <li className={S.row} data-bookmark-id={scene.id}>
      <Layers className={S.sceneIcon} aria-hidden="true" />
      <button type="button" className={S.text} onClick={() => onEdit(scene.id)}>
        <VisuallyHidden>{t('row.editFull', { name: scene.name, sub: t('scene.subline', { count }) })}</VisuallyHidden>
        <span className={S.name} aria-hidden="true">{scene.name}</span>
        <span className={S.sub} aria-hidden="true">{t('scene.subline', { count })}</span>
      </button>
      <IconButton
        icon={Play}
        label={t('scene.apply', { name: scene.name })}
        aria-disabled={unavailable || undefined}
        aria-busy={busy || undefined}
        aria-describedby={unavailable ? reasonId : undefined}
        className={unavailable ? S.unavailable : undefined}
        onClick={() => onApply(scene)}
      />
    </li>
  );
}, sameSceneRow);

/**
 * The bookmarks tab: group
 * disclosures (UPPERCASE name + count) with their rows, then the SCENES
 * group (every scene, whatever its group field; the Scenes filter
 * shows it alone). Empty groups never render; the empty list gets one
 * honest line. `scenes.reason` is the visible line that says why Apply is
 * unavailable (no streaming receiver), shown at the top of the group.
 */
export default function BookmarksList({ grouped, scenes = null, tunedId, emptyKey, onTune, onEdit }) {
  const t = useTranslations('SdrBookmarks');
  const names = Object.keys(grouped);
  const sceneList = scenes?.list ?? [];
  if (names.length === 0 && sceneList.length === 0) {
    const key = emptyKey === 'scenes' ? 'list.emptyScenes' : emptyKey === 'filter' ? 'list.emptyFilter' : 'list.empty';
    return <p className={S.empty}>{t(key)}</p>;
  }
  return (
    <div className={S.groups}>
      {names.map(name => (
        <Disclosure
          key={name}
          defaultOpen
          label={(
            <span className={S.groupLabel}>
              <span>{name.toUpperCase()}</span>
              {' '}<span className={S.count}>{grouped[name].length}</span>
            </span>
          )}
        >
          <ul className={S.rows}>
            {grouped[name].map(bm => (
              <BookmarkRow
                key={bm.id}
                bookmark={bm}
                tuned={bm.id === tunedId}
                onTune={onTune}
                onEdit={onEdit}
              />
            ))}
          </ul>
        </Disclosure>
      ))}
      {sceneList.length > 0 && (
        <Disclosure
          defaultOpen
          label={(
            <span className={S.groupLabel}>
              <span>{t('list.scenes').toUpperCase()}</span>
              {' '}<span className={S.count}>{sceneList.length}</span>
            </span>
          )}
        >
          {scenes.reason && <p id={scenes.reasonId} className={S.reason}>{scenes.reason}</p>}
          <ul className={S.rows}>
            {sceneList.map(scene => (
              <SceneRow
                key={scene.id}
                scene={scene}
                unavailable={Boolean(scenes.reason)}
                busy={scenes.applying?.has(scene.id) ?? false}
                reasonId={scenes.reasonId}
                onApply={scenes.onApply}
                onEdit={onEdit}
              />
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}
