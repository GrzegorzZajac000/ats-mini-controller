import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatCompactHz,
  formatCount,
  formatDbfs,
  formatDuration,
  formatFreqGrouped,
  formatFreqMhz,
  formatFreqMhzExact,
  formatNumber,
  formatPct,
  formatPlus,
  formatRate,
  formatSigned,
  parseFrequencyEntry,
  parseSdrQuery,
  sdrFormatter,
} from '@/functions/sdrFormat';

// Every number the SDR UI shows with a fractional part
// uses the active locale's decimal separator: a point in English, a comma
// in Polish, German and Italian. No thousands grouping ("1766,000 MHz"), the
// same digits as before, and English stays exactly as it was.
const COMMA_LOCALES = ['pl', 'de', 'it'];
const each = (en, comma) => [['en', en], ...COMMA_LOCALES.map(l => [l, comma])];

describe('SDR number formatters per locale', () => {
  it.each(each('12.5 kHz', '12,5 kHz'))('should write a 12.5 kHz width in %s as %j', (locale, text) => {
    expect(formatCompactHz(12_500, locale)).toBe(text);
  });

  it.each(each('2.4 MHz', '2,4 MHz'))('should write 2.4 MHz in %s as %j', (locale, text) => {
    expect(formatCompactHz(2_400_000, locale)).toBe(text);
  });

  it.each(each('1.09 GHz', '1,09 GHz'))('should write 1.09 GHz in %s as %j', (locale, text) => {
    expect(formatCompactHz(1_090_000_000, locale)).toBe(text);
  });

  it.each(['en', ...COMMA_LOCALES])('should write whole values without a separator in %s', locale => {
    expect(formatCompactHz(600_000, locale)).toBe('600 kHz');
    expect(formatCompactHz(293, locale)).toBe('293 Hz');
    expect(formatRate(300_000, locale)).toBe('300 kS/s');
    expect(formatBytes(288_000_000, locale)).toBe('288 MB');
  });

  it.each(each('2.4 MS/s', '2,4 MS/s'))('should write a 2.4 MS/s rate in %s as %j', (locale, text) => {
    expect(formatRate(2_400_000, locale)).toBe(text);
  });

  it.each(each('145.500', '145,500'))('should write 145.5 MHz in %s as %j', (locale, text) => {
    expect(formatFreqMhz(145_500_000, 3, locale)).toBe(text);
  });

  it.each(each('1766.000', '1766,000'))('should not group thousands of MHz in %s (%j)', (locale, text) => {
    expect(formatFreqMhz(1_766_000_000, 3, locale)).toBe(text);
  });

  it.each(each('446.006250', '446,006250'))('should honour the decimals asked for in %s (%j)', (locale, text) => {
    expect(formatFreqMhz(446_006_250, 6, locale)).toBe(text);
  });

  it.each(each('446.00625', '446,00625'))('should write an off-raster frequency exactly in %s (%j)', (locale, text) => {
    expect(formatFreqMhzExact(446_006_250, locale)).toBe(text);
  });

  it.each(each('145.500', '145,500'))('should keep three decimals for an on-raster frequency in %s (%j)', (locale, text) => {
    expect(formatFreqMhzExact(145_500_000, locale)).toBe(text);
  });

  it.each(each('−0.5', '−0,5'))('should write a signed fraction with U+2212 in %s (%j)', (locale, text) => {
    expect(formatSigned(-0.5, 1, locale)).toBe(text);
  });

  it.each(['en', ...COMMA_LOCALES])('should write a whole negative level with U+2212 in %s', locale => {
    expect(formatSigned(-63, 0, locale)).toBe('−63');
    expect(formatDbfs(-63, 0, locale)).toBe('−63 dBFS');
  });

  it.each(each('−63.4 dBFS', '−63,4 dBFS'))('should write a fractional dBFS in %s as %j', (locale, text) => {
    expect(formatDbfs(-63.4, 1, locale)).toBe(text);
  });

  it.each(each('+0.5', '+0,5'))('should write a positive offset with its plus in %s (%j)', (locale, text) => {
    expect(formatPlus(0.5, 1, locale)).toBe(text);
  });

  it.each(each('−1.2', '−1,2'))('should write a negative offset with U+2212 in %s (%j)', (locale, text) => {
    expect(formatPlus(-1.2, 1, locale)).toBe(text);
  });

  it.each(each('1.2 %', '1,2 %'))('should write a percentage in %s as %j', (locale, text) => {
    expect(formatPct(1.2, 1, locale)).toBe(text);
  });

  it.each(each('6.6 MB', '6,6 MB'))('should write a file size in %s as %j', (locale, text) => {
    expect(formatBytes(6_600_000, locale)).toBe(text);
  });

  it.each(each('0.25', '0,25'))('should write a plain number with the digits asked for in %s (%j)', (locale, text) => {
    expect(formatNumber(0.25, 2, 2, locale)).toBe(text);
    expect(formatNumber(0.25, 0, 4, locale)).toBe(text);
  });

  it('should keep the digits toFixed gave (rounding the binary value)', () => {
    expect(formatNumber(12.25, 1, 1, 'de')).toBe('12,3');
    expect(formatNumber(-12.25, 1, 1, 'de')).toBe('-12,3');
    expect(formatNumber(1.005, 2, 2, 'en')).toBe((1.005).toFixed(2));
  });

  it('should default to English when no locale is given', () => {
    expect(formatCompactHz(12_500)).toBe('12.5 kHz');
    expect(formatRate(2_400_000)).toBe('2.4 MS/s');
    expect(formatFreqMhz(145_500_000)).toBe('145.500');
    expect(formatPlus(0.5)).toBe('+0.5');
    expect(formatPct(1.2)).toBe('1.2 %');
    expect(formatBytes(6_600_000)).toBe('6.6 MB');
    expect(formatSigned(-0.5, 1)).toBe('−0.5');
  });
});

describe('machine and radio formats stay the same in every locale', () => {
  it('should keep the grouped readout digits with dots (the radio convention)', () => {
    expect(formatFreqGrouped(145_500_000)).toBe('145.500.000');
  });

  it('should group from the Hz end, the MHz part whole, as the ten-digit readout does', () => {
    expect(formatFreqGrouped(90_000_000)).toBe('090.000.000');
    expect(formatFreqGrouped(7_074_000)).toBe('007.074.000');
    expect(formatFreqGrouped(999_999_999)).toBe('999.999.999');
    expect(formatFreqGrouped(1_000_000_000)).toBe('1000.000.000');
    expect(formatFreqGrouped(1_090_600_000)).toBe('1090.600.000');
    expect(formatFreqGrouped(1_766_000_000)).toBe('1766.000.000');
  });

  it('should keep counts and durations as drawn', () => {
    expect(formatCount(38_400)).toBe('38 400');
    expect(formatDuration(133)).toBe('02:13');
  });
});

describe('sdrFormatter(locale)', () => {
  it('should bind every formatter to the locale', () => {
    const f = sdrFormatter('de');
    expect(f.locale).toBe('de');
    expect(f.compactHz(12_500)).toBe('12,5 kHz');
    expect(f.rate(2_400_000)).toBe('2,4 MS/s');
    expect(f.freqMhz(145_500_000)).toBe('145,500');
    expect(f.freqMhz(145_500_000, 1)).toBe('145,5');
    expect(f.freqMhzExact(446_006_250)).toBe('446,00625');
    expect(f.signed(-0.5, 1)).toBe('−0,5');
    expect(f.dbfs(-63)).toBe('−63 dBFS');
    expect(f.plus(0.5)).toBe('+0,5');
    expect(f.pct(1.2)).toBe('1,2 %');
    expect(f.bytes(6_600_000)).toBe('6,6 MB');
    expect(f.number(0.25, 2)).toBe('0,25');
    expect(f.grouped(145_500_000)).toBe('145.500.000');
  });

  it('should hand back the same object for the same locale (stable for memo comparators)', () => {
    expect(sdrFormatter('pl')).toBe(sdrFormatter('pl'));
    expect(sdrFormatter('pl')).not.toBe(sdrFormatter('it'));
  });
});

describe('typed entry accepts a comma and a point in every locale', () => {
  it.each([
    ['145,5', 145_500_000, null],
    ['145.5', 145_500_000, null],
    ['144,0125', 144_012_500, null],
    ['1,09G', 1_090_000_000, null],
    ['162,4/12,5k', 162_400_000, 12_500],
  ])('should read %j', (text, freqHz, bandwidthHz) => {
    expect(parseFrequencyEntry(text)).toEqual({ freqHz, bandwidthHz });
  });

  it.each(['en', ...COMMA_LOCALES])('should read back what %s shows in a frequency field', locale => {
    for (const hz of [145_500_000, 1_766_000_000, 7_074_000, 446_006_250]) {
      expect(parseFrequencyEntry(formatFreqMhz(hz, 3, locale))?.freqHz).toBe(Math.round(hz / 1000) * 1000);
      expect(parseFrequencyEntry(formatFreqMhzExact(hz, locale))?.freqHz).toBe(hz);
    }
  });

  it('should read a ⌘K query with a decimal comma', () => {
    expect(parseSdrQuery('145,5 MHz nfm')).toEqual({ freqHz: 145_500_000, bandwidthHz: null, mode: 'nfm' });
    expect(parseSdrQuery('162,4/12,5 kHz')).toEqual({ freqHz: 162_400_000, bandwidthHz: 12_500, mode: null });
  });
});
