// App code (not a port).
import { describe, it, expect } from 'vitest';
import { formatRate, formatRateExact, sdrFormatter } from '@/functions/sdrFormat';

describe('formatRateExact', () => {
  it('keeps every significant digit where formatRate rounds', () => {
    expect(formatRate(2_048_000)).toBe('2.05 MS/s');
    expect(formatRateExact(2_048_000)).toBe('2.048 MS/s');
    expect(formatRateExact(2_048_000, 'pl')).toBe('2,048 MS/s');
    expect(formatRateExact(1_024_000)).toBe('1.024 MS/s');
    expect(formatRateExact(2_400_000)).toBe('2.4 MS/s');
    expect(formatRateExact(48_000)).toBe('48 kS/s');
  });
  it('is bound on the locale formatter', () => {
    expect(sdrFormatter('de').rateExact(2_048_000)).toBe('2,048 MS/s');
  });
});
