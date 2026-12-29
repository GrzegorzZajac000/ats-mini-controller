'use client';

import { useEffect, useState } from 'react';
import { createLevelWatch, peakDb } from '@/bridge/host/audioInput';

const IDLE = Object.freeze({ db: null, silent: false, clipping: false, measuring: false });

/**
 * Peak level of the capture stream in dBFS, about ten times a second, for
 * the Share dialog's meter: { db, silent, clipping, measuring }. Silent means
 * nothing above −60 dBFS for 3 s; clipping a peak at −1 dBFS or more. Inert
 * (IDLE) without Web Audio, a stream, or while `enabled` is false.
 * `inputId` is the selected input: the stream in `streamRef` is replaced when
 * it changes, so it is a dependency, and the meter follows the new stream
 * (a stale one would report a false "silence").
 */
export default function useInputLevel(streamRef, active, enabled, inputId) {
  const [level, setLevel] = useState(IDLE);
  useEffect(() => {
    const stream = streamRef?.current;
    const AudioContextImpl = typeof window !== 'undefined' ? window.AudioContext : undefined;
    if (!enabled || !active || !stream || !AudioContextImpl) return undefined;
    const ctx = new AudioContextImpl();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    // The context is created after an async permission prompt, so outside the
    // click's activation: a suspended one reads as silence.
    try { Promise.resolve(ctx.resume?.()).catch(() => {}); } catch { /* reads as silence at worst */ }
    const buffer = new Float32Array(analyser.fftSize);
    const watch = createLevelWatch();
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buffer);
      const result = watch.push(peakDb(buffer), performance.now());
      setLevel({ ...result, measuring: true });
    }, 100);
    return () => {
      clearInterval(timer);
      source.disconnect();
      ctx.close().catch(() => {});
      setLevel(IDLE);
    };
  }, [streamRef, active, enabled, inputId]);
  return level;
}
