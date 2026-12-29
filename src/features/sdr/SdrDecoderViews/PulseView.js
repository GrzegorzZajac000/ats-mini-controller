'use client';

// App code (not a port).
// The pulses view. A strip of the last
// pulse train (marks and spaces to scale in µs) and, as its text twin, the
// analyser's widths and coding guess. The strip is aria-hidden; nothing here
// is a live region; bits are never shown (they are live-only data).

import { useTranslations } from 'next-intl';
import { memo } from 'react';
import { useSdrFormat } from '../useSdrFormat';
import { utcClock } from './viewFormat';
import S from './PulseView.module.scss';

/** At most this many marks are drawn (a train is cut there; the summary still counts them all). */
const MAX_DRAWN = 400;

function PulseView({ pulses, labelledBy }) {
  const t = useTranslations('SdrDecoderViews');
  const fmt = useSdrFormat();
  if (!pulses) return <p className={S.summary}>{t('pulses.empty')}</p>;
  const marks = pulses.marks ?? [];
  const spaces = pulses.spaces ?? [];
  const rects = [];
  let x = 0;
  for (let i = 0; i < Math.min(marks.length, MAX_DRAWN); i++) {
    rects.push({ x, w: marks[i] });
    x += marks[i] + (spaces[i] ?? 0);
  }
  const total = Math.max(x, 1);
  const us = v => (Number.isFinite(v) ? t('pulses.us', { value: fmt.number(v, 0, 0) }) : t('none'));
  const word = (group, v) => (t.has(`pulses.${group}.${v}`) ? t(`pulses.${group}.${v}`) : String(v ?? t('none')));
  const coding = word('coding', pulses.coding);
  const summary = pulses.coding === 'unknown'
    ? `${word('modulation', pulses.modulation)} · ${coding}`
    : t('pulses.summary', {
      modulation: word('modulation', pulses.modulation),
      coding,
      short: us(pulses.shortUs),
      long: us(pulses.longUs),
      gap: us(pulses.gapUs),
      count: marks.length,
    });
  return (
    <figure className={S.root} aria-labelledby={labelledBy}>
      <svg className={S.strip} viewBox={`0 0 ${total} 1`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {rects.map((r, i) => <rect key={i} data-mark="" className={S.mark} x={r.x} y={0.15} width={r.w} height={0.7} />)}
      </svg>
      <figcaption>
        <p className={S.summary} data-testid="sdr-pulse-summary">
          {t('pulses.caption')}: {summary}
          {Number.isFinite(pulses.atMs) && <span className={S.time}> · {t('pulses.at', { time: utcClock(pulses.atMs) })}</span>}
        </p>
      </figcaption>
    </figure>
  );
}

export default memo(PulseView);
