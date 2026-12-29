'use client';

import { useRef } from 'react';
import { GripHorizontal } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { SPECTRUM_HEIGHT_OPTIONS_PCT } from '@/sdr/tuning';
import { useSdr } from '../SdrProvider/SdrProvider';
import S from './SpectrumSplit.module.scss';

/**
 * The spectrum/waterfall split:
 * the same spectrumHeightPct the Display select offers (drag snaps to the
 * nearest option, arrows step through them). `ref` reaches the separator
 * (SpectrumScreen's wheel listener: over the split the wheel tunes).
 * `drawnPct`: the spectrum's measured share of the two rows. The value text
 * says that, not the option asked for, which a row held at its floor does
 * not draw (a short window, a phone); the value stays the option.
 */
export default function SpectrumSplit({ stackRef, ref, drawnPct = null }) {
  const t = useTranslations('SdrSpectrum');
  const { service, settings } = useSdr();
  const pct = settings.spectrumHeightPct;
  const index = Math.max(0, SPECTRUM_HEIGHT_OPTIONS_PCT.indexOf(pct));
  const dragging = useRef(false);

  const snap = clientY => {
    const rect = stackRef.current.getBoundingClientRect();
    const ratio = Math.min(0.9, Math.max(0.1, (clientY - rect.top) / rect.height));
    const nearest = SPECTRUM_HEIGHT_OPTIONS_PCT.reduce((best, option) =>
      Math.abs(option / 100 - ratio) < Math.abs(best / 100 - ratio) ? option : best);
    service.setSpectrumHeightPct(nearest);
  };

  return (
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-label={t('split.label')}
      aria-orientation="horizontal"
      aria-valuemin={SPECTRUM_HEIGHT_OPTIONS_PCT[0]}
      aria-valuemax={SPECTRUM_HEIGHT_OPTIONS_PCT[SPECTRUM_HEIGHT_OPTIONS_PCT.length - 1]}
      aria-valuenow={pct}
      aria-valuetext={t('split.splitValue', { pct: drawnPct ?? pct })}
      className={S.split}
      onPointerDown={event => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragging.current = true;
        const move = ev => {
          if (dragging.current) snap(ev.clientY);
        };
        const up = () => {
          dragging.current = false;
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
          event.preventDefault();
          service.setSpectrumHeightPct(SPECTRUM_HEIGHT_OPTIONS_PCT[Math.min(SPECTRUM_HEIGHT_OPTIONS_PCT.length - 1, index + 1)]);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
          event.preventDefault();
          service.setSpectrumHeightPct(SPECTRUM_HEIGHT_OPTIONS_PCT[Math.max(0, index - 1)]);
        }
      }}
    >
      <GripHorizontal className={S.grip} aria-hidden="true" />
    </div>
  );
}
