// App code (not a port).
import { describe, expect, it } from 'vitest';
import {
  IF_AGC_DOWN_HOLD_WINDOWS,
  IF_AGC_FAST_WINDOWS,
  IF_AGC_MAX_CODE,
  IF_AGC_UP_WINDOWS,
  IF_AGC_WINDOW_MS,
  createIfAgc,
} from './ifAgc.js';

const CALM = { clippedFraction: 0, peak: 0.2 };
const MID = { clippedFraction: 0, peak: 0.6 };
const SPIKE = { clippedFraction: 0, peak: 0.995 };
const CLIP_LIGHT = { clippedFraction: 0.002, peak: 1 };
const CLIP_HEAVY = { clippedFraction: 0.3, peak: 1 };

const run = (agc, stats, n) => {
  const writes = [];
  for (let i = 0; i < n; i++) {
    const next = agc.update(stats);
    if (next !== null) writes.push(next);
  }
  return writes;
};

describe('IF VGA loop', () => {
  it('starts at code 11 with 100 ms windows', () => {
    const agc = createIfAgc();
    expect(IF_AGC_MAX_CODE).toBe(11);
    expect(IF_AGC_WINDOW_MS).toBe(100);
    expect(agc.code).toBe(11);
  });

  it('steps down 1 on light clipping or a rail peak, 2 on heavy clipping, and stops at 0', () => {
    const agc = createIfAgc();
    expect(agc.update(CLIP_LIGHT)).toBe(10);
    expect(agc.update(SPIKE)).toBe(9);
    expect(agc.update(CLIP_HEAVY)).toBe(7);
    expect(run(agc, CLIP_HEAVY, 10)).toEqual([5, 3, 1, 0]);
    expect(agc.code).toBe(0);
    expect(agc.update(CLIP_HEAVY)).toBeNull();
  });

  it('just under the thresholds is not a down step', () => {
    const agc = createIfAgc();
    expect(agc.update({ clippedFraction: 0.001, peak: 0.98 })).toBeNull();
    expect(agc.code).toBe(11);
  });

  it('steps up 1 after 10 calm windows, never past 11', () => {
    const agc = createIfAgc({ startCode: 5 });
    expect(run(agc, CALM, IF_AGC_UP_WINDOWS - 1)).toEqual([]);
    expect(agc.update(CALM)).toBe(6);
    expect(run(agc, CALM, IF_AGC_UP_WINDOWS * 10)).toEqual([7, 8, 9, 10, 11]);
  });

  it('a window that is neither calm nor clipping restarts the calm count', () => {
    const agc = createIfAgc({ startCode: 5 });
    run(agc, CALM, IF_AGC_UP_WINDOWS - 1);
    expect(agc.update(MID)).toBeNull();
    expect(run(agc, CALM, IF_AGC_UP_WINDOWS - 1)).toEqual([]);
    expect(agc.update(CALM)).toBe(6);
  });

  it('after a down step no up step for 10 s: steady noise with rare spikes toggles at most once per 10 s', () => {
    const agc = createIfAgc();
    // At 11 a noise spike every 3 s; at 10 the noise is calm (the
    // prototype's 145 MHz case, which toggled 10/11 every second).
    let writes = 0;
    const total = 300; // 30 s
    for (let i = 0; i < total; i++) {
      const stats = agc.code === 11 && i % 30 === 0 ? SPIKE : CALM;
      if (agc.update(stats) !== null) writes++;
    }
    // One write each way per 10 s at most.
    expect(writes).toBeLessThanOrEqual(2 * Math.ceil(total / IF_AGC_DOWN_HOLD_WINDOWS));
    expect(IF_AGC_DOWN_HOLD_WINDOWS).toBe(100);
  });

  it('hold() freezes the code and release() resumes with a fresh calm count', () => {
    const agc = createIfAgc({ startCode: 5 });
    run(agc, CALM, IF_AGC_UP_WINDOWS - 1);
    agc.hold('scan');
    agc.hold('measure');
    expect(agc.held).toBe(true);
    expect(run(agc, CLIP_HEAVY, 20)).toEqual([]);
    agc.release('scan');
    expect(agc.held).toBe(true);
    expect(run(agc, CLIP_HEAVY, 3)).toEqual([]);
    agc.release('measure');
    agc.release('unknown');
    expect(agc.held).toBe(false);
    expect(agc.code).toBe(5);
    expect(agc.update(CALM)).toBeNull();
    expect(run(agc, CALM, IF_AGC_UP_WINDOWS - 1)).toEqual([6]);
  });

  it('after a retune the climb is fast for a while, and a down step ends that', () => {
    const agc = createIfAgc({ startCode: 0 });
    agc.retuned();
    const writes = run(agc, CALM, IF_AGC_FAST_WINDOWS);
    expect(writes.at(-1)).toBe(11);
    // From strong FM to strong FM: the fast phase ends at the first down step.
    agc.retuned();
    expect(agc.update(CLIP_LIGHT)).toBe(10);
    expect(run(agc, CALM, IF_AGC_DOWN_HOLD_WINDOWS - 1)).toEqual([]);
  });

  it('a retune clears the hold-off of an older down step', () => {
    const agc = createIfAgc();
    expect(agc.update(SPIKE)).toBe(10);
    agc.retuned();
    expect(run(agc, CALM, IF_AGC_FAST_WINDOWS).at(-1)).toBe(11);
  });

  it('reset(code) sets the code and clears every count', () => {
    const agc = createIfAgc();
    agc.update(CLIP_HEAVY);
    agc.reset();
    expect(agc.code).toBe(11);
    agc.reset(4);
    expect(agc.code).toBe(4);
    expect(run(agc, CALM, IF_AGC_UP_WINDOWS)).toEqual([5]);
  });

  it('ignores a malformed window', () => {
    const agc = createIfAgc();
    expect(agc.update(null)).toBeNull();
    expect(agc.update({ clippedFraction: NaN, peak: NaN })).toBeNull();
    expect(agc.code).toBe(11);
  });
});
