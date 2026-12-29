'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import config from '@/const/config';
import { drawSpectrum, markerAt, xToIndex } from './drawSpectrum';
import S from './SpectrumTab.module.scss';

const PLOT_HEIGHT = 200;
const TOKENS = {
  strong: '--color-bg-accent',
  medium: '--color-bg-support',
  weak: '--color-bg-subtle-hover',
  current: '--color-fg-default',
  grid: '--color-border-default',
  baseline: '--color-border-strong',
  chip: '--color-bg-raised',
  chipBorder: '--color-border-default',
  text: '--color-fg-default',
};
const MARKER_TOKENS = { eibi: '--color-fg-info', pota: '--color-fg-warning', dxc: '--color-fg-danger', psk: '--color-fg-accent' };

function readColors(el) {
  const style = getComputedStyle(el);
  const read = name => style.getPropertyValue(name).trim() || '#888';
  const colors = Object.fromEntries(Object.entries(TOKENS).map(([key, name]) => [key, read(name)]));
  colors.markers = Object.fromEntries(Object.entries(MARKER_TOKENS).map(([key, name]) => [key, read(name)]));
  colors.background = read('--color-bg-sunken');
  return { colors, font: `500 12px ${style.fontFamily}` };
}

// Redraw when the theme flips: <html data-theme> or the system scheme.
function useThemeTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick(n => n + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', bump);
    return () => {
      observer.disconnect();
      media?.removeEventListener?.('change', bump);
    };
  }, []);
  return tick;
}

/**
 * The spectrum as bars on a canvas (decorative for assistive technology: the
 * canvas is role="img" with a summary label, and every station on it is also
 * a button in "Stations in range"). A click tunes to the station under the
 * pointer, or to the nearest measured point; hovering a station shows its
 * schedule lines. `exportRef` receives { canvas, background } for "PNG".
 */
export default function SpectrumPlot({ data, current, markers, clickable, onTuneIndex, onTuneMarker, label, overlay, exportRef }) {
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  const hitsRef = useRef({ boxes: [], lines: [] });
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState(null);
  const themeTick = useThemeTick();

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d');
    if (!ctx || !width) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(PLOT_HEIGHT * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { colors, font } = readColors(canvas);
    hitsRef.current = drawSpectrum(ctx, { width, height: PLOT_HEIGHT, data, current, markers, colors, rssiMax: config.signal.rssiMax, font });
    if (exportRef) exportRef.current = { canvas, background: colors.background };
  }, [data, current, markers, width, themeTick, exportRef]);

  const pointAt = event => {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onClick = event => {
    if (!clickable || !data.length) return;
    const { x, y } = pointAt(event);
    const marker = markerAt(hitsRef.current, x, y);
    if (marker) onTuneMarker(marker);
    else onTuneIndex(xToIndex(x, data.length, width));
  };

  const onMove = event => {
    const { x, y } = pointAt(event);
    const marker = markerAt(hitsRef.current, x, y);
    setHover(prev => {
      if (!marker) return null;
      if (prev?.marker === marker) return prev;
      return { marker, x: Math.min(x + 12, Math.max(0, width - 260)) };
    });
  };

  return (
    <div ref={wrapRef} className={S.plot}>
      <canvas
        ref={canvasRef}
        className={S.canvas}
        style={{ height: PLOT_HEIGHT, cursor: clickable ? 'pointer' : undefined }}
        role="img"
        aria-label={label}
        // Clicking tunes, so quick repeated clicks are use while it does
        // (rage_click); while it cannot, they count as clicks it ignored.
        data-track="scanner-spectrum"
        data-repeatable={clickable && data.length > 0 ? '' : undefined}
        onClick={onClick}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      />
      {overlay && <div className={S.overlay}>{overlay}</div>}
      {hover && hover.marker.tipLines?.length > 0 && (
        <div className={S.tip} style={{ left: hover.x }} aria-hidden="true">
          {hover.marker.tipLines.map((line, i) => <span key={i} className={i === 0 ? S.tipTitle : undefined}>{line}</span>)}
        </div>
      )}
    </div>
  );
}
