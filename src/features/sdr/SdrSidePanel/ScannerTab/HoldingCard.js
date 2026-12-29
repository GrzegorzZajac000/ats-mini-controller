'use client';

// App code (not a port).

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import Button from '@/ui/Button/Button';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { useScan } from '../../useScan';
import { useSdrFormat } from '../../useSdrFormat';
import S from './ScannerTab.module.scss';

/**
 * The scan as it runs (the design's holding card): where it holds and
 * at what level, when it resumes, or how it sweeps; the sweep progress;
 * Skip and Lock out. The only part of the tab that reads the ticking scan
 * snapshot (useScan, up to 4 times a second), so nothing else re-renders
 * on a tick. Nothing here is a live region: the level, the countdown and
 * the progress tick (the workspace announces the transitions once).
 *
 * Skip and Lock out stay rendered while a scan runs: a press that ends the
 * hold leaves focus on the button, now aria-disabled with its visible
 * reason (never removed under focus).
 *
 * Every line is there in every state ("resumes in 3 s"
 * coming and going made the tab's scrollbar come and go): the countdown
 * and the "only while holding" reason keep their boxes when they have
 * nothing to say (`data-reserved`: invisible, aria-hidden), so a hold
 * never changes the card's height.
 */
export default function HoldingCard() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const { service, vfos, activeVfoId } = useSdr();
  const scan = useScan();
  const ids = useId();
  if (scan.state === 'idle') return null;
  const holding = scan.state === 'holding' && scan.hold;
  const reasonId = `${ids}-hold-only`;

  // The holding and paused lines draw the channel in digit groups and say
  // it in MHz with every Hz (a 6.25 kHz channel must not sound like its
  // neighbour): `spoken` is the screen reader's twin.
  let line;
  let spoken = null;
  if (holding) {
    line = t('status.holding', { freq: formatFreqGrouped(scan.hold.freqHz), db: fmt.signed(scan.hold.dbfs) });
    spoken = t('status.holding', { freq: `${fmt.freqMhzExact(scan.hold.freqHz)} MHz`, db: fmt.signed(scan.hold.dbfs) });
  } else if (scan.state === 'paused') {
    // A paused hold names the held channel; a paused sweep, where the scan
    // VFO stands (it never moves while sweeping).
    const vfo = vfos.find(v => v.id === (scan.vfoId ?? activeVfoId));
    const pausedHz = scan.hold?.freqHz ?? vfo?.freqHz ?? 0;
    line = t('status.paused', { freq: formatFreqGrouped(pausedHz) });
    spoken = t('status.paused', { freq: `${fmt.freqMhzExact(pausedHz)} MHz` });
  } else if (scan.windows > 1 && scan.sweepMs) {
    // A number for ICU: the locale's decimal sign ("4,2 s" in pl, de, it).
    line = t('status.sweep', { sweep: scan.sweep, channels: scan.channels, secs: Math.round(scan.sweepMs / 100) / 10 });
  } else {
    line = t('status.watching', { channels: scan.channels });
  }
  const resumesIn = holding && Number.isFinite(scan.hold.resumeInMs)
    ? t('status.resumesIn', { s: Math.max(0, Math.ceil(scan.hold.resumeInMs / 1000)) })
    : null;
  // The box a line keeps while it has nothing to say: its own longest text
  // (the countdown at its widest, two digits), unseen and unread.
  const reserved = { 'aria-hidden': 'true', 'data-reserved': '' };
  const percent = Math.round(Math.min(1, Math.max(0, scan.progress ?? 0)) * 100);

  const act = work => () => {
    if (!holding) return;
    work();
  };

  return (
    <div className={S.card} data-testid="sdr-scan-card" data-state={scan.state}>
      <p className={S.cardLine}>
        {spoken ? <><span aria-hidden="true">{line}</span><VisuallyHidden>{spoken}</VisuallyHidden></> : line}
      </p>
      {resumesIn
        ? <p className={S.cardSub}>{resumesIn}</p>
        : <p className={S.cardSub} {...reserved}>{t('status.resumesIn', { s: 88 })}</p>}
      <div
        role="progressbar"
        aria-label={t('progress')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className={S.progress}
      >
        <span className={S.progressFill} style={{ width: `${percent}%` }} />
      </div>
      <div className={S.cardActions}>
        <Button
          size="sm"
          variant="secondary"
          onClick={act(() => service?.skipScan())}
          aria-disabled={holding ? undefined : 'true'}
          aria-describedby={holding ? undefined : reasonId}
          className={holding ? undefined : S.blocked}
        >
          {t('skip')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={act(() => service?.lockOutScan())}
          aria-disabled={holding ? undefined : 'true'}
          aria-describedby={holding ? undefined : reasonId}
          className={holding ? undefined : S.blocked}
        >
          {t('lockOut')}
        </Button>
      </div>
      {holding
        ? <p className={S.hint} {...reserved}>{t('status.holdOnly')}</p>
        : <p id={reasonId} className={S.hint}>{t('status.holdOnly')}</p>}
    </div>
  );
}
