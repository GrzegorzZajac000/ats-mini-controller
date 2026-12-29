// App code (not a port). The typed-entry parsers keep their
// 2 GHz default for callers that pass nothing, take the source's top
// (`capabilities.maxTuneHz`) when given one, and the service's scan-window
// recentre check judges with the source's own top, not the RTL clamp.
import { afterEach, describe, expect, it } from 'vitest';
import { parseFrequencyEntry, parseSdrQuery } from '@/functions/sdrFormat';
import sdrService from '@/sdr/SdrService';
import { freezeCapabilities } from '@/sdr/sources/capabilities.js';
import { FAKE_CAPABILITIES } from './helpers/fakeIqSource.js';

const SIX_GHZ = freezeCapabilities({
  ...FAKE_CAPABILITIES,
  ranges: [{ fromHz: 1_000_000, toHz: 6_000_000_000 }],
  maxTuneHz: 6_000_000_000,
});

describe('parseFrequencyEntry with a source top', () => {
  it('should take 3 GHz from a 6 GHz source and keep refusing it by default', () => {
    expect(parseFrequencyEntry('3G', { maxHz: 6e9 })).toEqual({ freqHz: 3_000_000_000, bandwidthHz: null });
    expect(parseFrequencyEntry('3000', { maxHz: 6e9 })).toEqual({ freqHz: 3_000_000_000, bandwidthHz: null });
    expect(parseFrequencyEntry('3G')).toBeNull();
    expect(parseFrequencyEntry('2G')).toEqual({ freqHz: 2_000_000_000, bandwidthHz: null });
  });

  it('should refuse what lies above the given top', () => {
    expect(parseFrequencyEntry('1800', { maxHz: 1_766_000_000 })).toBeNull();
    expect(parseFrequencyEntry('1766', { maxHz: 1_766_000_000 })).toEqual({ freqHz: 1_766_000_000, bandwidthHz: null });
    expect(parseFrequencyEntry('6.1G', { maxHz: 6e9 })).toBeNull();
  });
});

describe('parseSdrQuery with a source top', () => {
  it('should tune 2400 MHz on a 6 GHz source; a bare 2400 stays kHz', () => {
    expect(parseSdrQuery('2400 MHz', { maxHz: 6e9 })).toEqual({ freqHz: 2_400_000_000, bandwidthHz: null, mode: null });
    expect(parseSdrQuery('2.4 GHz nfm', { maxHz: 6e9 })).toEqual({ freqHz: 2_400_000_000, bandwidthHz: null, mode: 'nfm' });
    expect(parseSdrQuery('2400', { maxHz: 6e9 })).toEqual({ freqHz: 2_400_000, bandwidthHz: null, mode: null });
  });

  it('should keep the 2 GHz default without a top', () => {
    expect(parseSdrQuery('2400 MHz')).toBeNull();
  });
});

describe('the service\'s scan-window recentre check', () => {
  const saved = { driver: sdrService.driver, deviceInfo: sdrService.deviceInfo };
  afterEach(() => Object.assign(sdrService, saved));

  it('should recentre at 3 GHz on a 6 GHz source and refuse it on the RTL stick', () => {
    sdrService.deviceInfo = { label: 'Fake receiver', tuner: null, serialNumber: 'F1', vendorId: 1, productId: 1 };
    sdrService.driver = Object.freeze({ ...saved.driver, capabilitiesFor: () => SIX_GHZ });
    expect(sdrService.capabilities.maxTuneHz).toBe(6_000_000_000);
    expect(sdrService.canScanCentreOn(3_000_000_000)).toBe(true);
    expect(sdrService.canScanCentreOn(6_500_000_000)).toBe(false);

    sdrService.driver = saved.driver;
    sdrService.deviceInfo = null;
    expect(sdrService.canScanCentreOn(3_000_000_000)).toBe(false);
    expect(sdrService.canScanCentreOn(145_000_000)).toBe(true);
  });
});

// A recent tune is judged against the source's top, not 2 GHz.
describe('recent tunes and the source top', () => {
  const saved = { driver: sdrService.driver, deviceInfo: sdrService.deviceInfo, recent: sdrService.recentTunes, profile: sdrService.profiles.recentTunes };
  afterEach(() => {
    Object.assign(sdrService, { driver: saved.driver, deviceInfo: saved.deviceInfo, recentTunes: saved.recent });
    sdrService.profiles.recentTunes = saved.profile;
  });

  it('should remember 3 GHz from a 6 GHz source and refuse 1.8 GHz on the RTL stick', () => {
    sdrService.recentTunes = [];
    sdrService.deviceInfo = { label: 'Fake receiver', tuner: null, serialNumber: 'F1', vendorId: 1, productId: 1 };
    sdrService.driver = Object.freeze({ ...saved.driver, capabilitiesFor: () => SIX_GHZ });
    expect(sdrService.rememberRecentTune(3_000_000_000, 'nfm')).toEqual({ freqHz: 3_000_000_000, mode: 'nfm' });
    sdrService.driver = saved.driver;
    sdrService.deviceInfo = null;
    expect(sdrService.rememberRecentTune(1_800_000_000, 'nfm')).toBeNull();
    expect(sdrService.rememberRecentTune(1_766_000_000, 'nfm')).toEqual({ freqHz: 1_766_000_000, mode: 'nfm' });
  });
});
