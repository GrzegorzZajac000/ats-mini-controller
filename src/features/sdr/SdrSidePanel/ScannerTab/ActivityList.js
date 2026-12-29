'use client';

// App code (not a port).

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatDuration, formatFreqGrouped } from '@/functions/sdrFormat';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { useActivity } from '../../useScan';
import S from './ScannerTab.module.scss';

// A row watched for less than this share of the elapsed time (a hopping
// scan watches each window part of the time) says how long it was watched.
const WATCHED_SHARE = 0.95;

/**
 * The scanner's statistics: the busiest frequencies by
 * time above the scanner's threshold, ranked, each with its bookmark name,
 * "Live" in words while it is open, a decorative bar, its open time and
 * transmissions, and "of N watched" when a hopping scan watched it only part
 * of the time; Reset statistics.
 *
 * The list re-ranks at most once a second of stream. Re-ordering under a
 * keyboard user moves what they are reading (WCAG 2.2.2), so the rows hold
 * still while focus is inside the list (it is one tab stop), and catch up
 * when focus leaves.
 */
export default function ActivityList() {
  const t = useTranslations('SdrScanner');
  const { service } = useSdr();
  const activity = useActivity();
  const [frozen, setFrozen] = useState(null);
  const [resetNote, setResetNote] = useState('');
  const rows = frozen ?? activity.rows;
  const maxOpen = Math.max(1, ...rows.map(row => row.openMs));
  const since = activity.since ? String(activity.since).slice(11, 16) : null;

  return (
    <div className={S.activity}>
      {since && <p className={S.hint}>{t('activity.intro', { time: since })}</p>}
      {rows.length === 0 ? (
        <p className={S.hint}>{t('activity.empty')}</p>
      ) : (
        <ol
          className={S.activityList}
          aria-label={t('activity.label')}
          tabIndex={0}
          onFocus={() => setFrozen(current => current ?? activity.rows)}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFrozen(null);
          }}
        >
          {rows.map((row, i) => {
            const watched = row.watchedMs < WATCHED_SHARE * activity.elapsedMs;
            return (
              <li key={row.key} className={S.activityRow}>
                <span className={S.rank}>{i + 1}</span>
                <span className={S.activityMain}>
                  <span className={S.activityHead}>
                    <span className={S.mono}>{formatFreqGrouped(row.freqHz)}</span>
                    {row.label && <span className={S.hitLabel}>{row.label}</span>}
                    {row.live && <Badge tone="accent">{t('activity.live')}</Badge>}
                  </span>
                  <span className={S.bar} aria-hidden="true">
                    <span className={S.barFill} style={{ width: `${Math.round((row.openMs / maxOpen) * 100)}%` }} />
                  </span>
                  <span className={S.cardSub}>
                    {t('activity.row', { open: formatDuration(row.openMs / 1000), count: row.transmissions })}
                    {watched && <> {t('activity.watched', { watched: formatDuration(row.watchedMs / 1000) })}</>}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <div className={S.activityActions}>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            service?.resetActivity();
            setResetNote(before => (before === t('activity.resetDone') ? `${t('activity.resetDone')}\u200b` : t('activity.resetDone')));
          }}
        >
          {t('activity.reset')}
        </Button>
        <p role="status" className={S.hint}>{resetNote}</p>
      </div>
    </div>
  );
}
