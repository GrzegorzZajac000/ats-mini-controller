// App code (not a port). The measured IF-filter table's rules reach
// SdrService through the RTL driver's light settings file, not straight
// from the clean-room tuner/r8xx-filter.js: rtlsdrSettings.js hands on exactly
// the five the service reads, the same bindings (no wrapper that could
// drift from the rules it wraps).
import { describe, expect, it } from 'vitest';
import * as filter from '@/sdr/tuner/r8xx-filter.js';
import * as settings from '@/sdr/sources/rtlsdr/rtlsdrSettings.js';

const RULES = ['FILTER_ALGO_VERSION', 'FILTER_TABLE_VERSION', 'describeBandwidthOptions', 'sanitizeFilterTable', 'widthOf'];

describe('rtlsdrSettings.js hands on the filter-table rules', () => {
  it.each(RULES)('should re-export %s as the same binding', name => {
    expect(filter[name]).toBeDefined();
    expect(settings[name]).toBe(filter[name]);
  });
});
