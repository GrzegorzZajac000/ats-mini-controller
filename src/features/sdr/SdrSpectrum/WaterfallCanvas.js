'use client';

import { useEffect, useRef } from 'react';
import eventBus from '@/class/EventBus';
import { lutFor } from '@/sdr/display/colourMaps';
import { vfoColourToken } from '@/sdr/tuning';
import { useSdr } from '../SdrProvider/SdrProvider';
import { getWaterfallMarks } from '../waterfallMarks';
import useDbRange from './useDbRange';

// The marks: a burst is a hollow ring, a scanner hit a diamond, a
// squelch opening a tick in its VFO's colour, each at its frequency on the
// row drawn when it started; and a tick in a 6 px gutter at the start edge
// at its time, whatever the view (a mark panned out of view still says
// "something happened then").
// Sizes as drawn: a 10 px ring, a 7 px diamond,
// a 14 px tick, 6 × 2 px gutter ticks.
const MARK_RADIUS_PX = 5;
const DIAMOND_HALF_PX = 3.5;
const TICK_HALF_PX = 7;
const MARK_GUTTER_PX = 6;
const SCREEN_BLACK = '#000000';
// On the always-black screen: fg/lcd (≥ 7:1 in both themes);
// the VFO colours are the fixed ones. jsdom (and a theme without the
// token) gets the dark theme's value.
const LCD_FALLBACK = '#b5ffb5';

/**
 * The waterfall canvas (aria-hidden with the spectrum): each display frame
 * appends one row at the configured rows/s rate (older rows scroll down),
 * coloured through the Display colour map. Frozen or hidden speed: intake
 * stops. One backing store, shifted with drawImage — no per-frame
 * reallocation.
 *
 * `rowMeta` (src/sdr/display/waterfallRows.js) gets one entry per drawn
 * row: its wall time and the view it was drawn in, so a click on an
 * old row tunes to the frequency that row shows, and the time ruler and
 * the hover readout name its UTC time. The ring is kept as tall as the
 * canvas.
 *
 * The marks pass runs on the visible canvas only, after each row is
 * copied in (and when the marks change, 'sdrMarks'): it reads the marks
 * newest first and stops at the first one whose row has left the canvas,
 * so it draws only marks in the visible rows. The scrollback store never
 * holds a mark: cleared marks leave nothing behind, and the marks scroll
 * with their rows because each frame places them again.
 */
export default function WaterfallCanvas({ canvasRef, frozen, rowMeta = null }) {
  const { settings } = useSdr();
  const range = useDbRange();
  const storeRef = useRef(null);

  useEffect(() => {
    storeRef.current = {
      view: settings.view,
      range,
      map: settings.colourMap,
      rowsPerSec: settings.waterfallRows,
      dbOffset: settings.dbmOffset,
      lowCpu: settings.lowCpu,
      frozen,
    };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d', { alpha: false });
    // The scrollback store (CSS pixels × visible rows, DPR 1: a waterfall
    // row is one device line anyway).
    const store = document.createElement('canvas');
    const sctx = store.getContext('2d', { alpha: false });
    // No 2d context (jsdom, or a browser that refused the canvas): rows
    // are skipped; the spectrum trace still shows the frames.
    if (!ctx || !sctx) return undefined;
    // A new backing store holds no row yet: neither does the ring.
    rowMeta?.clear();
    let lut = lutFor(storeRef.current.map);
    let lutMap = storeRef.current.map;
    let lastRowAt = 0;
    let skip = false;

    const ensure = () => {
      const w = Math.max(1, canvas.clientWidth);
      const h = Math.max(1, canvas.clientHeight);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      if (store.width !== w || store.height !== h) {
        // Keep the newest rows across a resize (the top ones). A new width
        // stretches them sideways: a row's frequencies are shares of its
        // width, so it still shows the frequencies its metadata says (going
        // full screen keeps the history instead of blanking it).
        const kept = document.createElement('canvas');
        kept.width = store.width;
        kept.height = store.height;
        if (store.width > 0) kept.getContext('2d')?.drawImage(store, 0, 0);
        store.width = w;
        store.height = h;
        sctx.fillStyle = '#000000';
        sctx.fillRect(0, 0, w, h);
        if (kept.width > 0 && kept.height > 0) sctx.drawImage(kept, 0, 0, kept.width, kept.height, 0, 0, w, kept.height);
        rowMeta?.resize(h);
      }
      return { w, h };
    };

    // One row of pixels, kept while the width stays (no allocation a row).
    let row = null;
    // The row the marks pass reads (rowAt fills it: no allocation a mark).
    const scratch = { atMs: 0, centreHz: 0, widthHz: 0, captureHz: 0, rateHz: 0, fileMs: null };
    const colours = { lcd: LCD_FALLBACK, vfo: new Map() };
    const readColours = () => {
      const style = getComputedStyle(canvas);
      colours.lcd = style.getPropertyValue('--color-fg-lcd').trim() || LCD_FALLBACK;
      colours.vfo.clear();
    };
    const vfoColour = id => {
      if (!colours.vfo.has(id)) {
        colours.vfo.set(id, getComputedStyle(canvas).getPropertyValue(vfoColourToken(id)).trim() || colours.lcd);
      }
      return colours.vfo.get(id);
    };

    // Two row periods (low CPU draws every other row), plus a little.
    const rowSlackMs = () => {
      const st = storeRef.current;
      return (2 * 1000 * (st.lowCpu ? 2 : 1)) / Math.max(1, st.rowsPerSec) + 50;
    };

    const drawMarks = (w, h) => {
      if (!rowMeta) return;
      const marks = getWaterfallMarks();
      if (marks.length === 0) return;
      ctx.lineWidth = 1.5;
      for (const mark of marks) {
        let y = rowMeta.yOf(mark.startMs);
        // Newest first: once one has left the canvas, so has every older one.
        if (y === null || y >= h) break;
        if (!rowMeta.rowAt(y, scratch) || !(scratch.widthHz > 0)) continue;
        // Later than its row by more than a row or two: it started while the
        // waterfall stood still (frozen, a hopping sweep). It goes on the
        // first row drawn after it, never the last one before the pause, and
        // waits while no row is newer.
        if (mark.startMs - scratch.atMs > rowSlackMs()) {
          if (y === 0) continue;
          y -= 1;
          if (!rowMeta.rowAt(y, scratch) || !(scratch.widthHz > 0)) continue;
        }
        const colour = mark.source === 'squelch' && mark.vfoId ? vfoColour(mark.vfoId) : colours.lcd;
        ctx.fillStyle = colour;
        ctx.strokeStyle = colour;
        ctx.fillRect(0, y, MARK_GUTTER_PX, 2);
        const x = ((mark.freqHz - (scratch.centreHz - scratch.widthHz / 2)) / scratch.widthHz) * w;
        if (x < -MARK_RADIUS_PX || x > w + MARK_RADIUS_PX) continue;
        ctx.beginPath();
        if (mark.source === 'burst') {
          ctx.arc(x, y, MARK_RADIUS_PX, 0, 2 * Math.PI);
        } else if (mark.source === 'hit') {
          // Filled, with a black edge so it stands off a bright row.
          ctx.moveTo(x, y - DIAMOND_HALF_PX);
          ctx.lineTo(x + DIAMOND_HALF_PX, y);
          ctx.lineTo(x, y + DIAMOND_HALF_PX);
          ctx.lineTo(x - DIAMOND_HALF_PX, y);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = SCREEN_BLACK;
        } else {
          ctx.moveTo(x, y - TICK_HALF_PX);
          ctx.lineTo(x, y + TICK_HALF_PX);
        }
        ctx.stroke();
      }
    };

    // The visible canvas: the scrollback, then the marks over it.
    const present = (w, h) => {
      ctx.drawImage(store, 0, 0);
      drawMarks(w, h);
    };

    const appendRow = frame => {
      const st = storeRef.current;
      if (lutMap !== st.map) {
        lut = lutFor(st.map);
        lutMap = st.map;
      }
      const { w, h } = ensure();
      const { db, fftSize, sampleRate, centerHz } = frame;
      const loHz = st.view.centerHz - st.view.widthHz / 2;
      const span = st.range.top - st.range.bottom;
      if (!row || row.width !== w) row = sctx.createImageData(w, 1);
      const data = row.data;
      for (let x = 0; x < w; x++) {
        const hz = loHz + ((x + 0.5) * st.view.widthHz) / w;
        const bin = Math.round(((hz - centerHz) * fftSize) / sampleRate + fftSize / 2);
        const v = db[Math.min(fftSize - 1, Math.max(0, bin))] + st.dbOffset;
        const t = Math.min(1, Math.max(0, (v - st.range.bottom) / span));
        const [r, g, b] = lut[Math.round(t * 255)];
        const o = x * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
      // One CSS row per tick (rowsPerSec rows advance one second).
      sctx.drawImage(store, 0, 0, w, h - 1, 0, 1, w, h - 1);
      sctx.putImageData(row, 0, 0);
      // A recording's frame says where in the file it is (`fileMs`,
      // null live): the ruler and the hover show that time.
      rowMeta?.push(Date.now(), st.view.centerHz, st.view.widthHz, centerHz, sampleRate, frame.fileMs ?? Number.NaN);
      present(w, h);
    };

    // The marks changed (one added, an end filled in, Clear): placed again
    // at once, also while the waterfall stands still (frozen).
    const onMarks = () => {
      // A theme switch may have changed nothing on the black screen, but a
      // marks change is rare enough to read the colours again.
      readColours();
      present(canvas.width, canvas.height);
    };

    const onFrame = frame => {
      const st = storeRef.current;
      if (st.frozen) return;
      // Low-CPU halves the waterfall rate (Display note).
      if (st.lowCpu) {
        skip = !skip;
        if (skip) return;
      }
      const now = performance.now();
      if (now - lastRowAt < 1000 / st.rowsPerSec) return;
      lastRowAt = now;
      appendRow(frame);
    };

    readColours();
    eventBus.on('sdrSpectrum', onFrame);
    eventBus.on('sdrMarks', onMarks);
    // A new size blanks the visible canvas, and while the waterfall stands
    // still (frozen, a hopping scan) no row comes to paint it again: paint
    // the kept rows at once.
    const resize = new ResizeObserver(() => {
      const { w, h } = ensure();
      present(w, h);
    });
    resize.observe(canvas);
    ensure();
    return () => {
      eventBus.off('sdrSpectrum', onFrame);
      eventBus.off('sdrMarks', onMarks);
      resize.disconnect();
    };
  }, [canvasRef, rowMeta]);

  return null;
}
