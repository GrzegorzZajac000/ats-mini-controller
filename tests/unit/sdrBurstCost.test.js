/* Budget: the burst detector costs at most 2 % of the display
 * analyser it rides on, per display frame, at 8192 points. The analyser is
 * timed as the service runs it for a frame (feed the latest window, then
 * analyze); the detector as the marks feed runs it (one push per display
 * frame, 30 a second, which it decimates to 10 itself). The two run
 * alternately, so a busy machine slows both alike instead of skewing the
 * ratio, and the median of the runs is compared. */
import { describe, expect, it } from 'vitest';
import { SpectrumAnalyzer } from '@/sdr/dsp/spectrum';
import { createBurstDetector } from '@/sdr/display/burstDetector';
import { iqSource } from './helpers/scanSignal';

const FFT = 8192;
const RATE = 2_400_000;
const FRAME_MS = 1000 / 30;
// One second of display frames per timed run.
const FRAMES = 30;

function interleaved(a, b, runs = 9) {
  a();
  b();
  const ta = [];
  const tb = [];
  for (let k = 0; k < runs; k++) {
    let t0 = performance.now();
    a();
    ta.push(performance.now() - t0);
    t0 = performance.now();
    b();
    tb.push(performance.now() - t0);
  }
  const median = xs => xs.sort((x, y) => x - y)[xs.length >> 1];
  return [median(ta), median(tb)];
}

describe('burst detector budget', () => {
  it('costs at most 2 % of the 8192-point display analyser per frame', () => {
    // Noise, a steady carrier and a channel keyed 2 s on / 4 s off on the
    // display's clock: the detector's open and close paths run during the
    // timed seconds too. 180 frames are one 6 s cycle, looped.
    const steady = { offsetHz: -700_000, dbfs: -30 };
    const keyed = { offsetHz: 125_000, dbfs: -35 };
    const on = iqSource({ rate: RATE, noiseDbfs: -45, tones: [steady, keyed], seed: 3 });
    const off = iqSource({ rate: RATE, noiseDbfs: -45, tones: [steady], seed: 5 });
    const blocks = [];
    for (let k = 0; k < 6 * FRAMES; k++) blocks.push(((k * FRAME_MS) % 6000 < 2000 ? on : off).next(FFT));
    // The frames the detector sees: the analyser's own, copied as the
    // service copies them onto 'sdrSpectrum'.
    const shaper = new SpectrumAnalyzer({ fftSize: FFT });
    const frames = blocks.map((block, k) => {
      shaper.feed(block.I, block.Q);
      return shaper.analyze(k * FRAME_MS).db.slice();
    });

    const analyser = new SpectrumAnalyzer({ fftSize: FFT });
    let analyserAt = 0;
    let fed = 0;
    const analyse = () => {
      for (let k = 0; k < FRAMES; k++) {
        const block = blocks[fed++ % blocks.length];
        analyser.feed(block.I, block.Q);
        analyser.analyze((analyserAt += FRAME_MS));
      }
    };

    const detector = createBurstDetector({ fftSize: FFT, sampleRate: RATE, centerHz: 100_000_000 });
    let detectorAt = 0;
    let pushed = 0;
    let events = 0;
    const detect = () => {
      for (let k = 0; k < FRAMES; k++) {
        const out = detector.push(frames[pushed++ % frames.length], (detectorAt += FRAME_MS));
        events += out.opened.length + out.closed.length;
      }
    };
    // Past the 5 s warm-up, so the timed seconds are the detector at work,
    // and both long enough to be compiled as they are in a session that
    // runs for minutes (a few hundred calls leave the detector in the
    // interpreter, the analyser's 8192-point loops are hot at once).
    for (let k = 0; k < 60; k++) detect();
    for (let k = 0; k < 3; k++) analyse();

    const [analyserMs, detectorMs] = interleaved(analyse, detect);
    const ratio = detectorMs / analyserMs;
    const said = `detector ${(detectorMs / FRAMES * 1000).toFixed(1)} µs vs analyser ${(analyserMs / FRAMES * 1000).toFixed(1)} µs a frame (${(ratio * 100).toFixed(2)} %)`;
    // CI (CPU_BUDGETS=skip) runs both but compares no times.
    if (process.env.CPU_BUDGETS !== 'skip') expect(ratio, said).toBeLessThanOrEqual(0.02);
    // The keyed channel really was reported (the paths above were exercised).
    expect(events).toBeGreaterThan(0);
  });
});
