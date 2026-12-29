'use client';

// Scrolling mini-waterfall of the audio passband (0 – maxFreq Hz) with an
// optional draggable pitch marker. Clicking/dragging the strip calls
// onPickFreq; keyboard users adjust the same frequency through the labeled
// number input rendered next to the waterfall in DecoderPanel (the canvas
// itself is presentational, role="img"). The redesign passes `markerSpread`
// (RTTY: one marker per tone, the shift apart) and `showScale={false}` (it
// draws its own scale under the strip).

import { useEffect, useRef, useCallback } from 'react';
import S from './DecoderPanel.module.scss';

const WIDTH = 640;
const HEIGHT = 120;

export default function Waterfall({ analyserRef, sampleRate, maxFreq, markerFreq, onPickFreq, label, markerSpread = 0, showScale = true }) {
  const canvasRef = useRef(null);
  const draggingRef = useRef(false);

  // Render loop
  useEffect(() => {
    if (!sampleRate) return undefined;
    let raf = 0;
    let bins = null;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const analyser = analyserRef.current;
      const canvas = canvasRef.current;
      if (!analyser || !canvas) return;
      const c2d = canvas.getContext('2d');
      if (!bins || bins.length !== analyser.frequencyBinCount) {
        bins = new Float32Array(analyser.frequencyBinCount);
      }
      analyser.getFloatFrequencyData(bins);

      // Scroll up one row, draw the new row at the bottom
      c2d.drawImage(canvas, 0, -1);
      const row = c2d.createImageData(WIDTH, 1);
      const hzPerBin = sampleRate / 2 / bins.length;
      for (let x = 0; x < WIDTH; x++) {
        const freq = (x / WIDTH) * maxFreq;
        const bin = Math.min(bins.length - 1, Math.round(freq / hzPerBin));
        // Map [-100, -30] dBFS onto [0, 1]
        const v = Math.max(0, Math.min(1, (bins[bin] + 100) / 70));
        // Dark blue -> cyan -> yellow-ish colormap
        const r = Math.round(255 * Math.max(0, v * 2 - 1));
        const g = Math.round(255 * Math.min(1, v * 1.6));
        const b = Math.round(80 + 175 * Math.min(1, v * 2) - 80 * Math.max(0, v * 2 - 1));
        const i = x * 4;
        row.data[i] = r;
        row.data[i + 1] = g;
        row.data[i + 2] = b;
        row.data[i + 3] = 255;
      }
      c2d.putImageData(row, 0, HEIGHT - 1);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [analyserRef, sampleRate, maxFreq]);

  const pick = useCallback(event => {
    if (!onPickFreq) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    onPickFreq(Math.round(ratio * maxFreq));
  }, [onPickFreq, maxFreq]);

  const onPointerDown = useCallback(event => {
    if (!onPickFreq) return;
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    pick(event);
  }, [onPickFreq, pick]);

  const onPointerMove = useCallback(event => {
    if (draggingRef.current) pick(event);
  }, [pick]);

  const onPointerUp = useCallback(() => {
    draggingRef.current = false;
  }, []);

  const markerLefts = markerFreq == null ? []
    : (markerSpread ? [markerFreq - markerSpread / 2, markerFreq + markerSpread / 2] : [markerFreq])
      .map(freq => `${(Math.max(0, Math.min(maxFreq, freq)) / maxFreq) * 100}%`);

  return (
    <div
      className={[S.waterfallWrap, onPickFreq && S.waterfallPickable, !showScale && S.waterfallBare].filter(Boolean).join(' ')}
      onPointerDown={onPickFreq ? onPointerDown : undefined}
      onPointerMove={onPickFreq ? onPointerMove : undefined}
      onPointerUp={onPickFreq ? onPointerUp : undefined}
    >
      <canvas
        ref={canvasRef}
        width={WIDTH}
        height={HEIGHT}
        className={S.waterfall}
        role="img"
        aria-label={label}
      />
      {markerLefts.map(left => (
        <div key={left} className={S.waterfallMarker} style={{ left }} aria-hidden="true" />
      ))}
      {showScale && (
        <div className={S.waterfallScale} aria-hidden="true">
          <span>0</span>
          <span>{Math.round(maxFreq / 2)} Hz</span>
          <span>{maxFreq} Hz</span>
        </div>
      )}
    </div>
  );
}
