// App code (not a port). The aviation labels store:
// the airport frequencies the Aviation body lists, for the spectrum and the
// band-plan list.
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import eventBus from '@/class/EventBus';
import {
  setAviationLabels,
  useAviationLabels,
  clearAviationLabels,
  getAviationLabels,
  setAviationLabelsShown,
  getAviationLabelsShown,
  resetAviationLabels,
  AVIATION_LABELS_EVENT,
} from '@/features/sdr/stations/aviationLabels';

describe('aviationLabels', () => {
  beforeEach(() => resetAviationLabels());

  it('starts empty, frozen, and the event is sdrAviationLabels', () => {
    expect(AVIATION_LABELS_EVENT).toBe('sdrAviationLabels');
    expect(getAviationLabels()).toEqual([]);
    expect(Object.isFrozen(getAviationLabels())).toBe(true);
  });

  it('publishes a new frozen array, emits once, and the hook re-renders', () => {
    let emitted = 0;
    const onEvent = () => { emitted += 1; };
    eventBus.on('sdrAviationLabels', onEvent);
    const { result } = renderHook(() => useAviationLabels());
    expect(result.current).toEqual([]);
    act(() => setAviationLabels([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 }]));
    expect(emitted).toBe(1);
    expect(result.current).toEqual([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 }]);
    expect(Object.isFrozen(result.current)).toBe(true);
    expect(Object.isFrozen(result.current[0])).toBe(true);
    eventBus.off('sdrAviationLabels', onEvent);
  });

  it('drops invalid entries and sorts by frequency', () => {
    setAviationLabels([
      { freqHz: 132_008_333, text: 'EPKK APP', spacing: 8.33 },
      { freqHz: NaN, text: 'bad' },
      { freqHz: 118_100_000, text: '' },
      null,
      { freqHz: 121_500_000, text: 'EPWA GND', spacing: null },
    ]);
    expect(getAviationLabels().map(l => l.freqHz)).toEqual([121_500_000, 132_008_333]);
    expect(getAviationLabels()[0].spacing).toBeNull();
  });

  it('an equal list publishes nothing (no new reference, no event)', () => {
    setAviationLabels([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 }]);
    const before = getAviationLabels();
    let emitted = 0;
    const onEvent = () => { emitted += 1; };
    eventBus.on('sdrAviationLabels', onEvent);
    setAviationLabels([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 }]);
    expect(emitted).toBe(0);
    expect(getAviationLabels()).toBe(before);
    eventBus.off('sdrAviationLabels', onEvent);
  });

  it('clear empties and emits only when something was there', () => {
    let emitted = 0;
    const onEvent = () => { emitted += 1; };
    eventBus.on('sdrAviationLabels', onEvent);
    clearAviationLabels();
    expect(emitted).toBe(0);
    setAviationLabels([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 }]);
    clearAviationLabels();
    expect(emitted).toBe(2);
    expect(getAviationLabels()).toEqual([]);
    eventBus.off('sdrAviationLabels', onEvent);
  });

  it('the switch hides and restores the last result without forgetting it', () => {
    expect(getAviationLabelsShown()).toBe(true);
    setAviationLabels([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 }]);
    const shown = getAviationLabels();
    let emitted = 0;
    const onEvent = () => { emitted += 1; };
    eventBus.on(AVIATION_LABELS_EVENT, onEvent);
    setAviationLabelsShown(false);
    expect(getAviationLabelsShown()).toBe(false);
    expect(getAviationLabels()).toEqual([]);
    // A result arriving while off is kept, not shown.
    setAviationLabels([{ freqHz: 127_600_000, text: 'EPWA VOLMET', spacing: 25 }]);
    expect(getAviationLabels()).toEqual([]);
    setAviationLabelsShown(true);
    expect(getAviationLabels()).toEqual([{ freqHz: 127_600_000, text: 'EPWA VOLMET', spacing: 25 }]);
    expect(emitted).toBe(2);
    setAviationLabelsShown(true);
    expect(emitted).toBe(2);
    eventBus.off(AVIATION_LABELS_EVENT, onEvent);
    expect(shown).not.toBe(getAviationLabels());
  });

  it('resetAviationLabels forgets the result and turns the switch back on (the family left RTL-SDR)', () => {
    setAviationLabelsShown(false);
    setAviationLabels([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 25 }]);
    resetAviationLabels();
    expect(getAviationLabelsShown()).toBe(true);
    expect(getAviationLabels()).toEqual([]);
  });
});
