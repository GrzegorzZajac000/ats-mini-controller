'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { DB_BOTTOM_MIN, DB_TOP_MAX } from '@/sdr/tuning';
import { useSdr } from '../SdrProvider/SdrProvider';
import useDbRange from './useDbRange';
import S from './DbRange.module.scss';

// Half the drawn 12 px circle: where a handle's value sits inside its box.
const CIRCLE_RADIUS_PX = 6;

/**
 * The dB range control: two handles on one
 * vertical track over the full −160..+20 rails. Dragging or stepping either
 * handle switches the range to Manual (Auto/Once show measured values and
 * refuse edits in the Display fields; the canvas handles always grab).
 */
export default function DbRange() {
  const t = useTranslations('SdrSpectrum');
  const { service, settings } = useSdr();
  const range = useDbRange();
  const trackRef = useRef(null);
  const span = DB_TOP_MAX - DB_BOTTOM_MIN;

  const toValue = clientY => {
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = 1 - Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return Math.round(DB_BOTTOM_MIN + ratio * span);
  };

  const grab = (which, event) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // The hit area is twice the drawn handle: a press off its circle's
    // centre keeps that offset (the value starts at the circle), so the
    // handle does not jump to the pointer (up to 12 px, about 12 dB on a
    // short track). The circle sits at the
    // end of the box next to the other handle: on a coarse pointer the box
    // is 24 px tall and grows away from it (DbRange.module.scss).
    const handle = event.currentTarget.getBoundingClientRect();
    const centre = which === 'top' ? handle.bottom - CIRCLE_RADIUS_PX : handle.top + CIRCLE_RADIUS_PX;
    // The value at the circle, then the finger's TRAVEL since the press in
    // the track's dB per pixel. Never the finger's place on the track: on a
    // phone the sheet holding it slides when a touch shows or hides the
    // browser's bars, and the handle jumped ~20 dB the wrong way.
    const track = trackRef.current.getBoundingClientRect();
    const startY = event.clientY;
    const from = handle.height > 0 ? toValue(centre) : toValue(startY);
    const dbPerPx = track.height > 0 ? span / track.height : 0;
    const move = ev => {
      if (settings.dbMode !== 'manual') service.setDbMode('manual');
      const value = Math.round(Math.min(DB_TOP_MAX, Math.max(DB_BOTTOM_MIN, from + (startY - ev.clientY) * dbPerPx)));
      if (which === 'top') service.setDbTop(value);
      else service.setDbBottom(value);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const step = (which, delta) => {
    if (settings.dbMode !== 'manual') service.setDbMode('manual');
    if (which === 'top') service.setDbTop(range.top + delta);
    else service.setDbBottom(range.bottom + delta);
  };

  const onKeyDown = which => event => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
      event.preventDefault();
      step(which, event.shiftKey ? 10 : 1);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
      event.preventDefault();
      step(which, -(event.shiftKey ? 10 : 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      if (which === 'top') service.setDbTop(DB_TOP_MAX);
      else service.setDbBottom(DB_BOTTOM_MIN);
    } else if (event.key === 'End') {
      event.preventDefault();
      if (which === 'top') service.setDbTop(range.bottom + 6);
      else service.setDbBottom(range.top - 6);
    } else if (event.key === 'PageUp') {
      event.preventDefault();
      step(which, 10);
    } else if (event.key === 'PageDown') {
      event.preventDefault();
      step(which, -10);
    }
  };

  const topPct = ((range.top - DB_BOTTOM_MIN) / span) * 100;
  const bottomPct = ((range.bottom - DB_BOTTOM_MIN) / span) * 100;

  return (
    <div ref={trackRef} className={S.track}>
      <span
        className={S.filled}
        style={{ bottom: `${bottomPct}%`, top: `${100 - topPct}%` }}
        aria-hidden="true"
      />
      <span
        role="slider"
        tabIndex={0}
        aria-label={t('dbRange.top')}
        aria-valuemin={DB_BOTTOM_MIN}
        aria-valuemax={DB_TOP_MAX}
        aria-valuenow={Math.round(range.top)}
        aria-valuetext={t('dbRange.topValue', { db: Math.round(range.top) })}
        className={`${S.handle} ${S.handleTop}`}
        style={{ '--at': `${topPct}%` }}
        onPointerDown={event => grab('top', event)}
        onKeyDown={onKeyDown('top')}
      />
      <span
        role="slider"
        tabIndex={0}
        aria-label={t('dbRange.bottom')}
        aria-valuemin={DB_BOTTOM_MIN}
        aria-valuemax={DB_TOP_MAX}
        aria-valuenow={Math.round(range.bottom)}
        aria-valuetext={t('dbRange.bottomValue', { db: Math.round(range.bottom) })}
        className={`${S.handle} ${S.handleBottom}`}
        style={{ '--at': `${bottomPct}%` }}
        onPointerDown={event => grab('bottom', event)}
        onKeyDown={onKeyDown('bottom')}
      />
    </div>
  );
}
