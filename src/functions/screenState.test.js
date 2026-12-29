import { describe, expect, it } from 'vitest';
import { INITIAL_SCREEN_STATE, nextScreenState, screenStateKey, showsScreenshot } from './screenState';

const FRAME = { frequencyHz: 9580000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 35, bandCal: 0, bfo: 0, rssi: 42, snr: 18, voltage: '4.02', tuningCapacitor: 3 };

// Feeds inputs in order; returns the verdict after each.
function run(steps) {
  let state = INITIAL_SCREEN_STATE;
  return steps.map(step => {
    const input = { auto: false, seq: 0, hasShot: false, key: screenStateKey(FRAME), ...step };
    state = nextScreenState(state, input);
    return showsScreenshot(state, input);
  });
}

describe('screenStateKey', () => {
  it('changes with the user-set fields', () => {
    for (const patch of [{ frequencyHz: 9590000 }, { mode: 'USB' }, { bandName: '25M' }, { stepIdx: '1k' }, { bandwidthIdx: '3.0k' }, { agcIdx: 5 }, { volume: 36 }]) {
      expect(screenStateKey({ ...FRAME, ...patch })).not.toBe(screenStateKey(FRAME));
    }
  });
  it('ignores meters', () => {
    expect(screenStateKey({ ...FRAME, rssi: 10, snr: 2, voltage: '3.50', tuningCapacitor: 9 })).toBe(screenStateKey(FRAME));
  });
  it('is empty without a frame', () => {
    expect(screenStateKey(null)).toBe('');
  });
});

describe('screen state', () => {
  it('auto on: the latest screenshot', () => {
    expect(run([{ auto: true, seq: 3, hasShot: true }, { auto: true, seq: 4, hasShot: true }])).toEqual([true, true]);
  });
  it('auto off: the imitation, even with an old image around', () => {
    expect(run([{ seq: 3, hasShot: true }, { seq: 3, hasShot: true }])).toEqual([false, false]);
  });
  it('a manual capture is shown until the state changes, then the imitation', () => {
    const changed = screenStateKey({ ...FRAME, frequencyHz: 9590000 });
    expect(run([
      { seq: 0 },
      { seq: 1, hasShot: true },
      { seq: 1, hasShot: true, key: screenStateKey({ ...FRAME, rssi: 5, snr: 1, voltage: '3.9' }) },
      { seq: 1, hasShot: true, key: changed },
      { seq: 1, hasShot: true },
    ])).toEqual([false, true, true, false, false]);
  });
  it('a change made on the radio itself (a frame) counts the same', () => {
    expect(run([{ seq: 0 }, { seq: 1, hasShot: true }, { seq: 1, hasShot: true, key: screenStateKey({ ...FRAME, volume: 20 }) }])).toEqual([false, true, false]);
  });
  it('auto off to on: the imitation until a newer capture lands', () => {
    expect(run([
      { seq: 2, hasShot: true },
      { auto: true, seq: 2, hasShot: true },
      { auto: true, seq: 2, hasShot: true },
      { auto: true, seq: 3, hasShot: true },
    ])).toEqual([false, false, false, true]);
  });
  it('auto on to off: the screenshot leaves the card at once', () => {
    expect(run([{ auto: true, seq: 2, hasShot: true }, { seq: 2, hasShot: true }])).toEqual([true, false]);
  });
  it('a manual capture, then auto on: imitation until the next capture', () => {
    expect(run([{ seq: 1 }, { seq: 1, hasShot: true }, { auto: true, seq: 1, hasShot: true }, { auto: true, seq: 2, hasShot: true }])).toEqual([false, false, false, true]);
  });
  it('no screenshot, nothing to show', () => {
    expect(run([{ auto: true }, { seq: 1 }])).toEqual([false, false]);
  });
  it('returns the same object while nothing changes', () => {
    const input = { auto: true, seq: 1, hasShot: true, key: 'k' };
    const a = nextScreenState(INITIAL_SCREEN_STATE, input);
    expect(nextScreenState(a, input)).toBe(a);
  });
});
