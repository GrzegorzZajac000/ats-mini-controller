import { describe, expect, it } from 'vitest';
import { isBroadcastFm, nextGate, recentlyShared, REPEAT_MS, SIGNAL_HOLD_MS } from './heardShare';

const strong = { frequencyHz: 9420000, mode: 'AM', rssi: 38, snr: 15 };
const weak = { ...strong, rssi: 4, snr: 0 };
const run = (frames, options) => frames.reduce((gate, [status, at]) => nextGate(gate, status, at, options), null);

describe('the FM broadcast band', () => {
  it('is left out, borders included, and nothing else is', () => {
    expect([64e6, 87.5e6, 108e6].map(isBroadcastFm)).toEqual([true, true, true]);
    expect([150e3, 999e3, 27.185e6, 30e6, 64e6 - 1, 108e6 + 1].map(isBroadcastFm)).toEqual(Array(6).fill(false));
  });
});

describe('the signal gate', () => {
  it('opens only once the signal has held', () => {
    expect(run([[strong, 0], [strong, SIGNAL_HOLD_MS - 1]]).on).toBe(false);
    expect(run([[strong, 0], [strong, SIGNAL_HOLD_MS]]).on).toBe(true);
    expect(run([[strong, 0], [weak, 1000], [strong, 2000], [strong, SIGNAL_HOLD_MS + 500]]).on).toBe(false);
  });

  it('survives a short fade, keeping the last good reading, and closes after a long one', () => {
    const open = run([[strong, 0], [strong, 3000]]);
    const faded = nextGate(open, weak, 3500);
    expect(faded.on).toBe(true);
    expect(faded.sample).toEqual({ status: strong, utc: 3000 });
    expect(nextGate(faded, weak, 3500 + SIGNAL_HOLD_MS).on).toBe(false);
    expect(nextGate(nextGate(faded, strong, 5000), weak, 3500 + SIGNAL_HOLD_MS).on).toBe(true);
  });

  it('starts again after a retune or a mode change', () => {
    const open = run([[strong, 0], [strong, 3000]]);
    for (const change of [{ frequencyHz: 9430000 }, { mode: 'USB' }]) {
      const moved = nextGate(open, { ...weak, ...change }, 3500);
      expect(moved.on).toBe(false);
      expect(moved.sample).toBeNull();
    }
  });

  it('opens at once for a radio without a steady stream', () => {
    expect(run([[strong, 0]], { immediate: true }).on).toBe(true);
    expect(run([[weak, 0]], { immediate: true }).on).toBe(false);
  });
});

it('a repeat is the same tuning, published, within the hour', () => {
  const entry = { freqHz: 9420000, mode: 'AM', utc: 0, shared: true };
  const at = { freqHz: 9420000, mode: 'AM', utc: REPEAT_MS - 1 };
  expect(recentlyShared([entry], at)).toBe(true);
  expect(recentlyShared([entry], { ...at, utc: REPEAT_MS })).toBe(false);
  expect(recentlyShared([{ ...entry, shared: false }], at)).toBe(false);
  expect(recentlyShared([entry], { ...at, mode: 'USB' })).toBe(false);
});
