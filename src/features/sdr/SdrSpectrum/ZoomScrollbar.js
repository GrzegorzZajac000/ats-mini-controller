'use client';

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useSdr } from '../SdrProvider/SdrProvider';
import S from './ZoomScrollbar.module.scss';

/**
 * The capture overview:
 * the full capture as the track, the view as the thumb. Drag,
 * click-to-jump and arrows pan; the thumb shrinks as you zoom in.
 */
export default function ZoomScrollbar({ viewInfo }) {
  const t = useTranslations('SdrSpectrum');
  const { service, settings } = useSdr();
  const trackRef = useRef(null);
  const capture = service.captureWidthHz();
  const capLo = settings.captureCenterHz - capture / 2;
  const viewLo = settings.view.centerHz - settings.view.widthHz / 2;
  const leftPct = ((viewLo - capLo) / capture) * 100;
  const widthPct = (settings.view.widthHz / capture) * 100;

  const centerAt = clientX => {
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    service.setViewCenter(capLo + ratio * capture);
  };

  const onKeyDown = event => {
    const step = settings.view.widthHz / 10;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      service.setViewCenter(settings.view.centerHz - (event.shiftKey ? step * 5 : step));
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      service.setViewCenter(settings.view.centerHz + (event.shiftKey ? step * 5 : step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      service.setViewCenter(capLo + settings.view.widthHz / 2);
    } else if (event.key === 'End') {
      event.preventDefault();
      service.setViewCenter(capLo + capture - settings.view.widthHz / 2);
    }
  };

  return (
    <div
      ref={trackRef}
      role="scrollbar"
      tabIndex={0}
      aria-label={t('zoomWindow.label')}
      aria-controls="sdr-spectrum-canvas"
      aria-orientation="horizontal"
      aria-valuemin={Math.round(capLo)}
      aria-valuemax={Math.round(capLo + capture)}
      aria-valuenow={Math.round(settings.view.centerHz)}
      aria-valuetext={viewInfo}
      className={S.track}
      onPointerDown={event => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        centerAt(event.clientX);
        const move = ev => centerAt(ev.clientX);
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
      onKeyDown={onKeyDown}
    >
      <span
        className={S.thumb}
        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
        aria-hidden="true"
      />
    </div>
  );
}
