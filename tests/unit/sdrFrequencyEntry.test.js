import { describe, expect, it } from 'vitest';
import { parseFrequencyEntry } from '@/functions/sdrFormat';

describe('parseFrequencyEntry', () => {
  it.each([
    ['145.5M', 145_500_000, null],
    ['145.5', 145_500_000, null],
    ['100m', 100_000_000, null],
    ['7074k', 7_074_000, null],
    [' 7074 k ', 7_074_000, null],
    ['1.09G', 1_090_000_000, null],
    ['162.4/12.5k', 162_400_000, 12_500],
    ['162,4/12,5k', 162_400_000, 12_500],
    ['145.5M/25', 145_500_000, 25_000],
    ['98.8/200k', 98_800_000, 200_000],
    ['7074k/2700Hz', 7_074_000, 2_700],
  ])('%s', (text, freqHz, bandwidthHz) => {
    expect(parseFrequencyEntry(text)).toEqual({ freqHz, bandwidthHz });
  });

  it.each(['', 'abc', '145.5X', '1.2.3', '145.5/', '/12.5k', '3G', '145.5/0', '145.5/900k', '145.5//12k'])('refuses %j', text => {
    expect(parseFrequencyEntry(text)).toBeNull();
  });
});
