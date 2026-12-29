// App code (not a port).
import { describe, expect, it } from 'vitest';
import { channelToHz, normaliseChannel } from '@/sdr/aviation/channels.js';

// ICAO Annex 10 Vol V channel naming: within each 25 kHz block the published
// names map to carriers as below (facts only; the table is written out here).
describe('ICAO VHF channel names → carrier', () => {
  it('maps every name of the 132.000 block', () => {
    expect(channelToHz('132.000')).toEqual({ hz: 132_000_000, spacing: 25 });
    expect(channelToHz('132.005')).toEqual({ hz: 132_000_000, spacing: 8.33 });
    expect(channelToHz('132.010')).toEqual({ hz: 132_008_333, spacing: 8.33 });
    expect(channelToHz('132.015')).toEqual({ hz: 132_016_667, spacing: 8.33 });
    expect(channelToHz('132.020')).toEqual({ hz: 132_020_000, spacing: null });
    expect(channelToHz('132.025')).toEqual({ hz: 132_025_000, spacing: 25 });
    expect(channelToHz('132.030')).toEqual({ hz: 132_025_000, spacing: 8.33 });
    expect(channelToHz('132.035')).toEqual({ hz: 132_033_333, spacing: 8.33 });
    expect(channelToHz('132.040')).toEqual({ hz: 132_041_667, spacing: 8.33 });
  });

  it('reads short and whole-number forms as three decimals', () => {
    expect(channelToHz('118.100')).toEqual({ hz: 118_100_000, spacing: 25 });
    expect(channelToHz('118.1')).toEqual({ hz: 118_100_000, spacing: 25 });
    expect(channelToHz('121.5')).toEqual({ hz: 121_500_000, spacing: 25 });
    expect(channelToHz('123')).toEqual({ hz: 123_000_000, spacing: 25 });
    expect(channelToHz(132.01)).toEqual({ hz: 132_008_333, spacing: 8.33 });
  });

  it('keeps names that are not channel names, and more than three decimals, literal', () => {
    expect(channelToHz('132.045')).toEqual({ hz: 132_045_000, spacing: null });
    expect(channelToHz('132.0083')).toEqual({ hz: 132_008_300, spacing: null });
    expect(channelToHz('122.170')).toEqual({ hz: 122_170_000, spacing: null });
  });

  it('keeps military UHF literal at 25 kHz', () => {
    expect(channelToHz('257.8')).toEqual({ hz: 257_800_000, spacing: 25 });
    expect(channelToHz('243.005')).toEqual({ hz: 243_005_000, spacing: 25 });
  });

  it('refuses text that is not a frequency', () => {
    for (const bad of ['', 'abc', '12a.5', '-118.1', '118.', null, undefined, NaN]) expect(channelToHz(bad), String(bad)).toBeNull();
  });

  // Published European channel names (OurAirports, which copies the AIPs,
  // 2026-10-24) with the carrier worked out by hand from the table above.
  it.each([
    ['EBBR TWR', '118.605', 118_600_000, 8.33],
    ['EBBR GND', '121.88', 121_875_000, 8.33],
    ['EBBL APP', '134.48', 134_475_000, 8.33],
    ['EBBR DEP', '126.63', 126_625_000, 8.33],
    ['EBLG A/D', '119.28', 119_275_000, 8.33],
    ['EBDT INFO', '118.93', 118_925_000, 8.33],
    ['EBNM INFO', '118.515', 118_516_667, 8.33],
    ['EBBZ FIS', '118.765', 118_766_667, 8.33],
    ['EBZR INFO', '123.805', 123_800_000, 8.33],
    ['EDAB INFORMATION', '120.605', 120_600_000, 8.33],
    ['EDAE INFO', '134.535', 134_533_333, 8.33],
    ['EBSP RDO', '124.64', 124_641_667, 8.33],
    ['EPWA TWR', '118.305', 118_300_000, 8.33],
    ['EPWA ATIS', '120.455', 120_450_000, 8.33],
    ['EPWA VOLMET', '127.6', 127_600_000, 25],
  ])('%s %s → %d Hz', (_name, text, hz, spacing) => {
    expect(channelToHz(text)).toEqual({ hz, spacing });
  });

  it('writes a published value as the channel name with three decimals', () => {
    expect(normaliseChannel('121.88')).toBe('121.880');
    expect(normaliseChannel('118.1')).toBe('118.100');
    expect(normaliseChannel('123')).toBe('123.000');
    expect(normaliseChannel('132.0083')).toBe('132.0083');
    expect(normaliseChannel('x')).toBeNull();
  });
});
