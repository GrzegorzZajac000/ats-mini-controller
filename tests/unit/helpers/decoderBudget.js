// App code (not a port). The decoder CPU-budget harness.
// The denominator is one NFM VfoChannel.process at 2.4 MS/s, 12.5 kHz, in
// 16 384-sample blocks over 1 s of scanSignal.js signal; a ratio is the
// median of 5 interleaved runs of each side after a warm-up.
//
// These are timing tests. They hold on a quiet machine and on the CPU family
// the budgets were measured on; a shared CI runner is neither, so CI sets
// CPU_BUDGETS=skip and every test that measures a ratio reports as skipped.
import { TestRunner } from 'vitest';
import { VfoChannel } from '@/sdr/vfo/vfo-channel.js';
import { iqSource } from './scanSignal.js';

export const BLOCK = 16_384;

/**
 * The budgets are shares of one NFM VfoChannel as Node 24 (V8 13.6) ran it:
 * 112 ms per second of stream. Node 26 (V8 14.6) runs that same code in 66 ms,
 * while the decoders measured beside it (DAB, DMR, WEFAX) kept their times and
 * only the Meteor demodulator slowed (~20 %), so the raw ratio grew by about
 * 1.7×. Dividing by this keeps every budget at the CPU time it was set for.
 * Measured 2026-12-21 on an Apple M1 Max, both Nodes in turn; measure again at
 * the next Node major.
 */
export const NFM_UNIT = 112 / 66;

/** One second of capture IQ at `rate` (noise plus the given tones). */
export function captureSecond({ rate = 2_400_000, seconds = 1, tones = [{ offsetHz: 100_000, dbfs: -30 }] } = {}) {
  return iqSource({ rate, tones }).next(Math.round(rate * seconds));
}

/** Calls fn(I, Q) over the signal in BLOCK-sample blocks. */
export function blocks(signal, fn) {
  const { I, Q } = signal;
  for (let at = 0; at < I.length; at += BLOCK) fn(I.subarray(at, at + BLOCK), Q.subarray(at, at + BLOCK));
}

/** A function running one NFM VfoChannel over 1 s of signal (the budget's denominator). */
export function nfmBaseline({ rate = 2_400_000, seconds = 1, signal = captureSecond({ rate, seconds }) } = {}) {
  const channel = new VfoChannel({ sampleRate: rate, offsetHz: 100_000, mode: 'nfm', bandwidth: 12_500 });
  return Object.assign(() => blocks(signal, (I, Q) => channel.process(I, Q)), { unit: NFM_UNIT });
}

/** Median time of fn over its runs, A/B interleaved with the baseline; returns tFn / tBaseline (over NFM_UNIT for nfmBaseline). */
export function medianRatio(fn, baseline, { runs = 5, warmup = 2 } = {}) {
  if (process.env.CPU_BUDGETS === 'skip') TestRunner.getCurrentTest()?.context.skip('CPU budgets are skipped (CPU_BUDGETS=skip)');
  for (let i = 0; i < warmup; i++) {
    baseline();
    fn();
  }
  const a = [];
  const b = [];
  for (let i = 0; i < runs; i++) {
    let t0 = performance.now();
    baseline();
    b.push(performance.now() - t0);
    t0 = performance.now();
    fn();
    a.push(performance.now() - t0);
  }
  const median = xs => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
  return median(a) / (median(b) * (baseline.unit ?? 1));
}

/**
 * The lower of `tries` medianRatio passes: a load spike on a shared machine
 * (other suites, a build) lands on one side of one pass; a real regression
 * shows in every pass.
 */
export function bestRatio(fn, baseline, { tries = 2, ...options } = {}) {
  let best = Infinity;
  for (let i = 0; i < tries; i++) best = Math.min(best, medianRatio(fn, baseline, options));
  return best;
}

/** How many Float32Array (and Float64Array) the call constructs (a spy on the global constructors). */
export function countAllocations(fn) {
  const counts = { count: 0 };
  const originals = { Float32Array: globalThis.Float32Array, Float64Array: globalThis.Float64Array };
  for (const [name, Original] of Object.entries(originals)) {
    globalThis[name] = new Proxy(Original, {
      construct(target, args, newTarget) {
        counts.count += 1;
        return Reflect.construct(target, args, newTarget === globalThis[name] ? target : newTarget);
      },
    });
  }
  try {
    fn();
  } finally {
    Object.assign(globalThis, originals);
  }
  return counts.count;
}
