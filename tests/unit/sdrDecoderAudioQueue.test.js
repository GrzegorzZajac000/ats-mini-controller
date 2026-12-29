// App code (not a port). The audio queue (the queue cases): decoder PCM pushed in bursts is taken per stream
// block on the stream's own clock (frames = n × 48 000 / effective rate,
// the fraction carried), so a decoder clock ±100 ppm off the stream's
// keeps a bounded latency; every pad and drop is counted, and between
// counted events the output is the input, sample for sample.
import { describe, expect, it } from 'vitest';
import { DecoderAudioQueue } from '@/sdr/decoders/audioQueue.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const RATE = 48_000;
const CAPTURE = 2_048_000;
const BLOCK = 16_384;

/**
 * `seconds` of stream: the producer (a decoder whose clock runs `ppm` off
 * the stream's) pushes `burstMs` of samples numbered 1, 2, 3 … (R = −L)
 * whenever it has that much; the consumer takes each block's share.
 */
function simulate({ seconds = 60, ppm = 0, burstMs = 120, queue = new DecoderAudioQueue(), stall = null, flood = null } = {}) {
  const burst = Math.round((burstMs * RATE) / 1000);
  const blocks = Math.round((seconds * CAPTURE) / BLOCK);
  let produced = 0; // fractional frames the producer has made
  let pushed = 0;
  let carry = 0;
  let index = 1;
  const latency = [];
  const out = { last: 0, jumps: 0, pads: 0, rightBad: 0, frames: 0 };
  let primedOnce = false;
  for (let b = 0; b < blocks; b++) {
    const tMs = (b * BLOCK * 1000) / CAPTURE;
    produced += (BLOCK * RATE * (1 + ppm * 1e-6)) / CAPTURE;
    const stalled = stall && tMs >= stall.atMs && tMs < stall.atMs + stall.ms;
    if (stalled) pushed = Math.floor(produced / burst) * burst; // what it would have made is lost
    while (!stalled && produced - pushed >= burst) {
      const L = new Float32Array(burst);
      const R = new Float32Array(burst);
      for (let i = 0; i < burst; i++) { L[i] = index; R[i] = -index; index += 1; }
      queue.push(L, R);
      pushed += burst;
    }
    if (flood && b === flood.atBlock) {
      const n = Math.round((flood.ms * RATE) / 1000);
      const L = new Float32Array(n);
      for (let i = 0; i < n; i++) L[i] = index++;
      queue.push(L, Float32Array.from(L, v => -v));
    }
    carry += (BLOCK * RATE) / CAPTURE;
    const frames = Math.floor(carry);
    carry -= frames;
    const { left, right } = queue.take(frames);
    expect(left.length).toBe(frames);
    for (let i = 0; i < frames; i++) {
      const v = left[i];
      out.frames += 1;
      if (right[i] !== -v && !(v === 0 && right[i] === 0)) out.rightBad += 1;
      if (v === 0) { out.pads += 1; continue; }
      if (out.last !== 0 && v !== out.last + 1) out.jumps += 1;
      out.last = v;
    }
    const s = queue.stats();
    if (s.primed) primedOnce = true;
    if (primedOnce && s.primed) latency.push(s.bufferedMs);
  }
  return { latency, out, stats: queue.stats() };
}

describe('DecoderAudioQueue', () => {
  it.each([[-100], [0], [100]])('60 s of 120 ms bursts against a %s ppm stream clock: latency 150–400 ms, nothing padded, dropped or out of order', ppm => {
    const { latency, out, stats } = simulate({ ppm });
    expect(latency.length).toBeGreaterThan(5000);
    expect(Math.min(...latency)).toBeGreaterThanOrEqual(150);
    expect(Math.max(...latency)).toBeLessThanOrEqual(400);
    expect(stats.underruns).toBe(0);
    expect(stats.overruns).toBe(0);
    expect(out.jumps).toBe(0);
    expect(out.rightBad).toBe(0);
    // Only the priming silence at the start (under 400 ms of it).
    expect(out.pads).toBeLessThan(0.4 * RATE);
  });

  it('bursts whose sum lands exactly on the target (125 ms): priming waits half a burst more, so a burst never takes the fill under 150 ms', () => {
    const { latency, stats } = simulate({ seconds: 20, burstMs: 125 });
    expect(Math.min(...latency)).toBeGreaterThanOrEqual(150);
    expect(Math.max(...latency)).toBeLessThanOrEqual(400);
    expect(stats.underruns + stats.overruns).toBe(0);
  });

  it('a stalled decoder: the gap is padded and counted once, then it primes again and plays on in order', () => {
    const { out, stats, latency } = simulate({ seconds: 10, stall: { atMs: 4000, ms: 600 } });
    expect(stats.underruns).toBe(1);
    expect(stats.padded).toBeGreaterThan(0);
    expect(stats.overruns).toBe(0);
    // The stall loses the samples it never made: one jump in the numbers, at the counted underrun.
    expect(out.jumps).toBeLessThanOrEqual(stats.underruns);
    expect(Math.max(...latency)).toBeLessThanOrEqual(400);
  });

  it('a flood (2 s at once): the oldest is dropped and counted; latency comes back under 400 ms', () => {
    const { out, stats, latency } = simulate({ seconds: 10, flood: { atBlock: 600, ms: 2000 } });
    expect(stats.overruns).toBeGreaterThanOrEqual(1);
    expect(stats.dropped).toBeGreaterThan(0);
    expect(out.jumps).toBeLessThanOrEqual(stats.overruns);
    expect(Math.max(...latency.slice(-200))).toBeLessThanOrEqual(400);
    expect(stats.underruns).toBe(0);
  });

  it('mono pushes play dual-mono; take() before priming is silence (not an underrun); reset empties it', () => {
    const q = new DecoderAudioQueue({ targetMs: 10 });
    const silent = q.take(100);
    expect(silent.left.every(v => v === 0) && silent.right.every(v => v === 0)).toBe(true);
    expect(q.stats().underruns).toBe(0);
    q.push(Float32Array.from({ length: 960 }, (_, i) => i + 1));
    const { left, right } = q.take(48);
    expect([...left.subarray(0, 3)]).toEqual([1, 2, 3]);
    expect([...right]).toEqual([...left]);
    q.reset();
    expect(q.stats()).toMatchObject({ bufferedMs: 0, primed: false });
    expect(q.take(10).left.every(v => v === 0)).toBe(true);
  });

  it('refuses mismatched channels and non-Float32 input without changing state', () => {
    const q = new DecoderAudioQueue();
    expect(() => q.push(new Float32Array(10), new Float32Array(9))).toThrow();
    expect(() => q.push([1, 2, 3])).toThrow();
    expect(q.stats().bufferedMs).toBe(0);
  });

  it('main-thread cost of the queue and the stereo mix of its output: ≤ 0.02× one NFM VfoChannel', () => {
    const q = new DecoderAudioQueue();
    const burst = new Float32Array(5760).fill(0.1);
    const mixL = new Float32Array(1024);
    const mixR = new Float32Array(1024);
    // One second at 2.4 MS/s in 16 384-sample blocks (the denominator's blocks).
    const blocks = Math.round(2_400_000 / BLOCK);
    let carry = 0;
    const fn = () => {
      for (let b = 0; b < blocks; b++) {
        if (b % 17 === 0) q.push(burst, burst);
        carry += (BLOCK * RATE) / 2_400_000;
        const frames = Math.floor(carry);
        carry -= frames;
        const { left, right } = q.take(frames);
        for (let i = 0; i < frames; i++) { mixL[i] += left[i]; mixR[i] += right[i]; }
      }
    };
    const ratio = bestRatio(fn, nfmBaseline());
    expect(ratio).toBeLessThanOrEqual(0.02);
  });
});
