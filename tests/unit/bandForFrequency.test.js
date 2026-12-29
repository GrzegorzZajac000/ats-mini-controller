import { describe, expect, it } from 'vitest';
import { findBandForFrequency } from '@/const/bands';

// Bands overlap (40M ham 7.0–7.3 MHz inside 41M broadcast 7.0–9.0 MHz), so the
// tie-break decides what mode a typed frequency lands in. On a real radio
// (firmware 2.48, 2026-11-30) typing 7300 kHz while on FM landed in 40M LSB,
// typing it from 25 m in 41M AM.
describe('findBandForFrequency', () => {
  it('from FM, a shortwave frequency inside a broadcast band lands in that band (AM), not a ham band', () => {
    expect(findBandForFrequency(7_300_000, 'VHF', 'FM').name).toBe('41M');
    expect(findBandForFrequency(7_150_000, 'VHF', 'FM').name).toBe('41M');
    expect(findBandForFrequency(3_700_000, 'VHF', 'FM').name).toBe('75M');
  });

  it('the answer does not depend on which AM band the radio was in', () => {
    expect(findBandForFrequency(7_300_000, '25M', 'AM').name).toBe('41M');
    expect(findBandForFrequency(7_300_000, 'VHF', 'FM').name).toBe(findBandForFrequency(7_300_000, '25M', 'AM').name);
  });

  it('an SSB listener still lands in the ham band', () => {
    expect(findBandForFrequency(7_150_000, '20M', 'USB').name).toBe('40M');
    expect(findBandForFrequency(7_074_000, '80M', 'LSB').name).toBe('40M');
  });

  it('a frequency only one band holds goes there whatever the mode', () => {
    expect(findBandForFrequency(14_074_000, 'VHF', 'FM').name).toBe('20M');
    expect(findBandForFrequency(98_000_000, '41M', 'AM').name).toBe('VHF');
  });

  it('the current band still wins when it holds the frequency', () => {
    expect(findBandForFrequency(7_250_000, '40M', 'LSB').name).toBe('40M');
    expect(findBandForFrequency(7_250_000, '41M', 'LSB').name).toBe('41M');
  });
});
