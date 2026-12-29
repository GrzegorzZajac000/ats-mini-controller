import { describe, expect, it } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { cssGradientFor, lutFor } from '@/sdr/display/colourMaps';
import {
  COLOUR_MAPS,
  COLOUR_MAP_STOPS,
  DB_BOTTOM_DEFAULT,
  DB_RANGE_MIN_SPAN,
  DB_TOP_DEFAULT,
  FFT_SIZE_DEFAULT,
  FFT_SIZE_OPTIONS,
  FFT_WINDOW_DEFAULT,
  FFT_WINDOWS,
  FRAME_RATE_DEFAULT,
  FRAME_RATE_OPTIONS,
  IARU_REGIONS,
} from '@/sdr/tuning';

describe('sdr Display tuning tables', () => {
  it('pins FFT sizes, windows, rates and regions to the defaults', () => {
    expect(FFT_SIZE_OPTIONS).toEqual([1024, 2048, 4096, 8192, 16384, 32768]);
    for (const size of FFT_SIZE_OPTIONS) expect(size & (size - 1)).toBe(0);
    expect(FFT_SIZE_DEFAULT).toBe(8192);
    expect(FFT_WINDOWS).toContain(FFT_WINDOW_DEFAULT);
    expect(FFT_WINDOW_DEFAULT).toBe('blackman-harris');
    expect(FRAME_RATE_OPTIONS).toContain(FRAME_RATE_DEFAULT);
    expect(IARU_REGIONS).toEqual(['region1', 'region2', 'region3']);
  });

  it('pins the six original colour maps and their stops', () => {
    expect(COLOUR_MAPS).toEqual(['ionosphere', 'ember', 'sonar', 'contrast', 'ats', 'grey']);
    for (const map of COLOUR_MAPS) {
      const stops = COLOUR_MAP_STOPS[map];
      expect(stops.length).toBeGreaterThanOrEqual(2);
      expect(stops[0][0]).toBe(0);
      expect(stops[stops.length - 1][0]).toBe(1);
      for (const [, hex] of stops) expect(hex).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe('colour map LUTs', () => {
  it('hits every stop endpoint exactly', () => {
    for (const map of COLOUR_MAPS) {
      const lut = lutFor(map);
      expect(lut).toHaveLength(256);
      expect(lut[0]).toEqual(hexLut(COLOUR_MAP_STOPS[map][0][1]));
      expect(lut[255]).toEqual(hexLut(COLOUR_MAP_STOPS[map][COLOUR_MAP_STOPS[map].length - 1][1]));
    }
  });

  it('ramps grey linearly and falls back to Ionosphere', () => {
    const grey = lutFor('grey');
    expect(grey[128]).toEqual([128, 128, 128]);
    expect(lutFor('bogus')).toEqual(lutFor('ionosphere'));
    expect(cssGradientFor('bogus')).toBe(cssGradientFor('ionosphere'));
  });

  it('renders the swatch gradient from the same stops', () => {
    const css = cssGradientFor('sonar');
    expect(css.startsWith('linear-gradient(90deg,')).toBe(true);
    for (const [, hex] of COLOUR_MAP_STOPS.sonar) expect(css).toContain(hex);
  });
});

function hexLut(hex) {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

describe('sdrService display settings', () => {
  const savedSettings = { ...sdrService.settings };
  const savedProfiles = JSON.parse(JSON.stringify(sdrService.profiles));
  const savedProfileKey = sdrService.profileKey;
  const savedMeasured = sdrService.measuredDbRange;
  const restore = () => {
    sdrService.settings = { ...savedSettings };
    sdrService.profiles = JSON.parse(JSON.stringify(savedProfiles));
    sdrService.profileKey = savedProfileKey;
    sdrService.measuredDbRange = savedMeasured;
  };

  it('sanitizes stored display settings', () => {
    try {
      const fake = { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'DISPLAY' };
      sdrService.loadProfile(fake);
      sdrService.profiles.sticks[sdrService.profileKey] = {
        fftSize: 9999,
        fftWindow: 'bogus',
        averaging: Number.NaN,
        frameRate: 100,
        lowCpu: 'yes',
        peakHold: 0,
        minHold: 1,
        dbMode: 'bogus',
        dbTop: -200,
        dbBottom: 50,
        heldDbTop: 'x',
        dbmOffset: 999,
        colourMap: 'bogus',
        waterfallRows: 0,
        timestamps: 'no',
        spectrumHeightPct: 99,
        bandPlan: 0,
        region: 'mars',
        bookmarksOnSpectrum: 'y',
        grid: null,
      };
      sdrService.loadProfile(fake);
      const s = sdrService.settings;
      expect(s.fftSize).toBe(FFT_SIZE_DEFAULT);
      expect(s.fftWindow).toBe(FFT_WINDOW_DEFAULT);
      expect(s.averaging).toBe(0.3);
      expect(s.frameRate).toBe(FRAME_RATE_DEFAULT);
      expect(s.lowCpu).toBe(false);
      expect(s.peakHold).toBe(true);
      expect(s.minHold).toBe(false);
      expect(s.dbMode).toBe('auto');
      // Crossed pair: each side clamps against the other, span kept.
      expect(s.dbTop - s.dbBottom).toBeGreaterThanOrEqual(DB_RANGE_MIN_SPAN);
      expect(s.heldDbTop).toBe(DB_TOP_DEFAULT);
      expect(s.dbmOffset).toBe(60);
      expect(s.colourMap).toBe('ionosphere');
      expect(s.waterfallRows).toBe(1);
      expect(s.timestamps).toBe(true);
      // An option outside the list falls back to the default (40).
      expect(s.spectrumHeightPct).toBe(40);
      expect(s.bandPlan).toBe(true);
      expect(s.region).toBe('region1');
      expect(s.bookmarksOnSpectrum).toBe(true);
      expect(s.grid).toBe(true);
    } finally {
      restore();
    }
  });

  it('drives the display setters and rejects garbage', () => {
    try {
      sdrService.setFftSize(9999);
      expect(sdrService.settings.fftSize).toBe(savedSettings.fftSize);
      sdrService.setFftSize(4096);
      expect(sdrService.settings.fftSize).toBe(4096);
      sdrService.setFftWindow('bogus');
      expect(sdrService.settings.fftWindow).toBe(savedSettings.fftWindow);
      sdrService.setFftWindow('hann');
      expect(sdrService.settings.fftWindow).toBe('hann');
      sdrService.setAveraging(9);
      expect(sdrService.settings.averaging).toBe(1);
      sdrService.setFrameRate(60);
      expect(sdrService.settings.frameRate).toBe(60);
      sdrService.setColourMap('ember');
      expect(sdrService.settings.colourMap).toBe('ember');
      sdrService.setWaterfallRows(999);
      expect(sdrService.settings.waterfallRows).toBe(60);
      sdrService.setSpectrumHeightPct(50);
      expect(sdrService.settings.spectrumHeightPct).toBe(50);
      sdrService.setRegion('region2');
      expect(sdrService.settings.region).toBe('region2');
      sdrService.setLowCpu(true);
      sdrService.setPeakHold(false);
      sdrService.setMinHold(true);
      sdrService.setTimestamps(false);
      sdrService.setBandPlan(false);
      sdrService.setBookmarksOnSpectrum(false);
      sdrService.setGrid(false);
      const s = sdrService.settings;
      expect([s.lowCpu, s.peakHold, s.minHold, s.timestamps, s.bandPlan, s.bookmarksOnSpectrum, s.grid])
        .toEqual([true, false, true, false, false, false, false]);
    } finally {
      restore();
    }
  });

  it('resolves the dB range per mode and captures Once', () => {
    try {
      // Pre-measurement auto: the design's pair.
      expect(sdrService.effectiveDbRange()).toEqual({ top: DB_TOP_DEFAULT, bottom: DB_BOTTOM_DEFAULT });
      sdrService.setMeasuredDbRange(-30, -30);
      expect(sdrService.measuredDbRange).toBe(savedMeasured);
      sdrService.setMeasuredDbRange(Number.NaN, -100);
      expect(sdrService.measuredDbRange).toBe(savedMeasured);
      sdrService.setMeasuredDbRange(-35, -105);
      expect(sdrService.effectiveDbRange()).toEqual({ top: -35, bottom: -105 });
      // Once snapshots the measurement and holds it.
      sdrService.setDbMode('once');
      sdrService.setMeasuredDbRange(-20, -90);
      expect(sdrService.effectiveDbRange()).toEqual({ top: -35, bottom: -105 });
      // Manual obeys the fields; the pair refuses to cross.
      sdrService.setDbMode('manual');
      sdrService.setDbBottom(-30);
      expect(sdrService.settings.dbBottom).toBe(sdrService.settings.dbTop - DB_RANGE_MIN_SPAN);
      sdrService.setDbTop(-200);
      expect(sdrService.settings.dbTop).toBeGreaterThanOrEqual(sdrService.settings.dbBottom + DB_RANGE_MIN_SPAN);
      sdrService.setDbMode('bogus');
      expect(sdrService.settings.dbMode).toBe('manual');
    } finally {
      restore();
    }
  });
});
