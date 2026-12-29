'use client';

import { useEffect, useRef } from 'react';
import eventBus from '@/class/EventBus';
import { dbToY, dbTicks, freqTicks } from '@/sdr/spectrumView';
import { useSdr } from '../SdrProvider/SdrProvider';
import useDbRange from './useDbRange';

/**
 * Paint one spectrum frame: grid, the averaged trace (per-pixel maxima, so
 * narrow signals survive a zoomed-out view) and the peak/min traces. The
 * passbands, flags, markers and tooltip are HTML overlays (see
 * SpectrumView); this canvas only paints lines.
 */
export function paintSpectrum(ctx, {
  frame, view, range, grid, peakOn, minOn, dbOffset, css, width, height,
}) {
  const { db, peak, min, fftSize, sampleRate, centerHz } = frame;
  const loHz = view.centerHz - view.widthHz / 2;
  const pxPerHz = width / view.widthHz;
  ctx.fillStyle = css.bg;
  ctx.fillRect(0, 0, width, height);

  if (grid) {
    ctx.globalAlpha = 0.4;
    ctx.strokeStyle = css.grid;
    ctx.lineWidth = 1;
    const { ticks: fticks } = freqTicks(loHz, loHz + view.widthHz, width);
    ctx.beginPath();
    for (const f of fticks) {
      const x = Math.round((f - loHz) * pxPerHz) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    const { ticks: dticks } = dbTicks(range.top, range.bottom, height);
    for (const v of dticks) {
      const y = Math.round(dbToY(v, range.top, range.bottom, height)) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Bin span covered by the view (clamped into the frame).
  const binHz = sampleRate / fftSize;
  const fromBin = Math.max(0, Math.floor((loHz - (centerHz - sampleRate / 2)) / binHz));
  const toBin = Math.min(fftSize - 1, Math.ceil((loHz + view.widthHz - (centerHz - sampleRate / 2)) / binHz));

  const trace = (get, style, aggregate) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let started = false;
    for (let x = 0; x < width; x++) {
      const b0 = fromBin + ((toBin - fromBin) * x) / width;
      const b1 = fromBin + ((toBin - fromBin) * (x + 1)) / width;
      let v = aggregate === 'min' ? Infinity : -Infinity;
      for (let b = Math.floor(b0); b <= Math.ceil(b1) && b <= toBin; b++) {
        if (b < fromBin) continue;
        const dbv = get(Math.min(fftSize - 1, Math.max(0, b))) + dbOffset;
        v = aggregate === 'min' ? Math.min(v, dbv) : Math.max(v, dbv);
      }
      if (!Number.isFinite(v)) continue;
      const y = dbToY(v, range.top, range.bottom, height);
      if (!started) {
        ctx.moveTo(x + 0.5, y);
        started = true;
      } else ctx.lineTo(x + 0.5, y);
    }
    ctx.stroke();
  };

  if (minOn && min) {
    ctx.globalAlpha = 0.5;
    trace(b => min[b], css.trace, 'min');
    ctx.globalAlpha = 1;
  }
  if (peakOn && peak) trace(b => peak[b], css.peak, 'max');
  trace(b => db[b], css.trace, 'max');
}

/**
 * The spectrum trace canvas (aria-hidden; the VFO field and the Signals
 * list are its alternatives). Subscribes to sdrSpectrum directly — React
 * state never sees the frame rate; a settings render repaints the held
 * frame. Frozen: intake stops (the last frame stays), settings still
 * repaint it.
 */
export default function SpectrumCanvas({ canvasRef, frozen }) {
  const { settings } = useSdr();
  // Re-renders on each auto-range tick, so the held frame repaints with it.
  const range = useDbRange();
  const frameRef = useRef(null);
  const stateRef = useRef(null);
  const scheduleRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    // No 2d context (jsdom, or a browser that refused the canvas): the
    // overlays and the Output signals list still carry the frame content.
    if (!ctx) return undefined;
    let raf = 0;
    const paint = () => {
      raf = 0;
      const frame = frameRef.current;
      if (!frame) return;
      const st = stateRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cssW = Math.max(1, canvas.clientWidth);
      const cssH = Math.max(1, canvas.clientHeight);
      const w = Math.round(cssW * dpr);
      const h = Math.round(cssH * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const cs = getComputedStyle(canvas);
      const css = {
        bg: cs.getPropertyValue('--sdr-screen-bg').trim() || '#000000',
        grid: cs.getPropertyValue('--sdr-screen-grid').trim() || '#888888',
        trace: cs.getPropertyValue('--sdr-trace').trim() || '#b5ffb5',
        peak: cs.getPropertyValue('--sdr-trace-peak').trim() || '#ffffff',
      };
      ctx.save();
      ctx.scale(dpr, dpr);
      paintSpectrum(ctx, { frame, ...st, css, width: cssW, height: cssH });
      ctx.restore();
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    scheduleRef.current = schedule;
    const onFrame = frame => {
      if (stateRef.current.frozen) return;
      frameRef.current = frame;
      schedule();
    };
    eventBus.on('sdrSpectrum', onFrame);
    const resize = new ResizeObserver(schedule);
    resize.observe(canvas);
    return () => {
      eventBus.off('sdrSpectrum', onFrame);
      resize.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [canvasRef]);

  // A settings render refreshes the paint state and repaints the held
  // frame (range, view, toggles) — outside render (react-hooks/purity).
  useEffect(() => {
    stateRef.current = {
      view: settings.view,
      range,
      grid: settings.grid,
      peakOn: settings.peakHold,
      minOn: settings.minHold,
      dbOffset: settings.dbmOffset,
      frozen,
    };
    scheduleRef.current?.();
  });

  return null;
}
