// App code (not a port). The ADC overload verdict and its hook.
// On at 0.5 % of the last 2 s on a rail, off after three polls in a row
// below 0.1 %, never on without a count; the hook re-renders its readers
// on a change of verdict only.
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import { OVERLOAD_CLEAR_POLLS, OVERLOAD_OFF, OVERLOAD_ON, overloadVerdict } from '@/sdr/overload';
import { getOverload, getOverloadPoll, isOverloadNews, resetOverload, subscribeOverload, useOverload } from '@/features/sdr/useOverload';

const run = values => {
  let v = null;
  return values.map(clipped => {
    v = overloadVerdict(v, clipped);
    return v.on;
  });
};

describe('overloadVerdict', () => {
  it('has the ruled thresholds', () => {
    expect(OVERLOAD_ON).toBe(0.005);
    expect(OVERLOAD_OFF).toBe(0.001);
    expect(OVERLOAD_CLEAR_POLLS).toBe(3);
  });

  it.each([
    ['below the on threshold stays off', [0.0049, 0.004, 0.001], [false, false, false]],
    ['on at exactly 0.5 %', [0, 0.005], [false, true]],
    ['stays on through 0.4 % (between the thresholds)', [0.01, 0.004, 0.004, 0.004, 0.004], [true, true, true, true, true]],
    ['off on the third poll in a row below 0.1 %', [0.7, 0.0009, 0.0005, 0], [true, true, true, false]],
    ['a poll at 0.1 % restarts the count', [0.7, 0, 0, 0.001, 0, 0, 0], [true, true, true, true, true, true, false]],
    ['a poll back over 0.5 % restarts the count too', [0.7, 0, 0, 0.2, 0, 0, 0], [true, true, true, true, true, true, false]],
    ['turns on again after clearing', [0.7, 0, 0, 0, 0.006], [true, true, true, false, true]],
  ])('%s', (_, values, expected) => {
    expect(run(values)).toEqual(expected);
  });

  it('is never on without a count (a source that does not count, the idle health)', () => {
    expect(run([undefined, null, Number.NaN])).toEqual([false, false, false]);
    // And a count that goes away (the stream stopped) ends it at once.
    expect(run([0.7, undefined])).toEqual([true, false]);
  });

  it('keeps the poll count while on', () => {
    expect(overloadVerdict({ on: true, quiet: 1 }, 0)).toEqual({ on: true, quiet: 2 });
    expect(overloadVerdict({ on: true, quiet: 2 }, 0)).toEqual({ on: false, quiet: 0 });
    expect(overloadVerdict(null, 0.5)).toEqual({ on: true, quiet: 0 });
  });
});

const health = clipped => ({
  stats: null,
  streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 },
  ...(clipped === undefined ? {} : { clipped }),
});

describe('useOverload', () => {
  afterEach(() => {
    // Heard by the store (it only records health while someone listens).
    const release = subscribeOverload(() => {});
    eventBus.emit('sdrHealth', health());
    release();
    resetOverload();
  });

  function Probe({ counter }) {
    const on = useOverload();
    counter.renders += 1;
    counter.last = on;
    return null;
  }

  it('follows the verdict and renders only when it changes', () => {
    const counter = { renders: 0, last: null };
    render(<Probe counter={counter} />);
    act(() => eventBus.emit('sdrHealth', health(0)));
    expect(counter.last).toBe(false);
    const before = counter.renders;
    // Ten polls, no verdict change: no render (and the 10 Hz level ticks neither).
    for (let i = 0; i < 10; i += 1) {
      act(() => eventBus.emit('sdrHealth', health(i % 2 ? 0.0001 : 0.003)));
      act(() => eventBus.emit('sdrLevels', {}));
    }
    expect(counter.renders).toBe(before);
    // Positive control: crossing the threshold renders once.
    act(() => eventBus.emit('sdrHealth', health(0.02)));
    expect(counter.last).toBe(true);
    expect(counter.renders).toBe(before + 1);
    // Staying on: no render; three quiet polls: off, one render.
    act(() => eventBus.emit('sdrHealth', health(0.3)));
    act(() => eventBus.emit('sdrHealth', health(0)));
    act(() => eventBus.emit('sdrHealth', health(0)));
    expect(counter.renders).toBe(before + 1);
    act(() => eventBus.emit('sdrHealth', health(0)));
    expect(counter.last).toBe(false);
    expect(counter.renders).toBe(before + 2);
  });

  it('two readers share one verdict', () => {
    const a = { renders: 0, last: null };
    const b = { renders: 0, last: null };
    render(<Probe counter={a} />);
    act(() => eventBus.emit('sdrHealth', health(0.02)));
    render(<Probe counter={b} />);
    expect(a.last).toBe(true);
    expect(b.last).toBe(true);
  });

  it('a level tick is not a poll: it never advances the three-poll count', () => {
    const counter = { renders: 0, last: null };
    render(<Probe counter={counter} />);
    act(() => eventBus.emit('sdrHealth', health(0.02)));
    expect(counter.last).toBe(true);
    act(() => eventBus.emit('sdrHealth', health(0)));
    act(() => eventBus.emit('sdrHealth', health(0)));
    for (let i = 0; i < 5; i += 1) act(() => eventBus.emit('sdrLevels', {}));
    expect(counter.last).toBe(true);
    act(() => eventBus.emit('sdrHealth', health(0)));
    expect(counter.last).toBe(false);
  });

  it('a reader mounting right after the overload began (same poll) is not told it as news; a later start is', () => {
    const a = { renders: 0, last: null };
    render(<Probe counter={a} />);
    act(() => eventBus.emit('sdrHealth', health(0)));
    const before = getOverloadPoll();
    act(() => eventBus.emit('sdrHealth', health(0.02)));
    // The first reader was there before: news for it.
    expect(isOverloadNews(before)).toBe(true);
    // A second reader mounting now (its mount poll is this poll): not news.
    expect(isOverloadNews(getOverloadPoll())).toBe(false);
  });

  it('keeps the verdict across the last reader leaving (a remount between polls sees the same verdict)', () => {
    const release = subscribeOverload(() => {});
    act(() => eventBus.emit('sdrHealth', health(0.02)));
    expect(getOverload()).toBe(true);
    release();
    // Nobody listens: a render read now (before the next subscribe) still says on.
    expect(getOverload()).toBe(true);
    const again = subscribeOverload(() => {});
    expect(getOverload()).toBe(true);
    again();
  });
});
