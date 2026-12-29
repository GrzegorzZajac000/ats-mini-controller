// App code, written for ATS Mini Controller (2026).
//
// The IQ file's descriptor: valid,
// frozen, one object per input, the band of the capture as its only range,
// and the transport speeds a rate allows.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateCapabilities } from '@/sdr/sources/capabilities.js';
import {
  IQFILE_DRIVER_ID, IQFILE_MAX_RATE, IQFILE_MIN_RATE, IQFILE_STATIC_CAPABILITIES, iqFileCapabilities, playbackSpeedsFor,
} from '@/sdr/sources/file/iqFileCapabilities.js';

const info = (file, label = 'pass.sigmf-data') => ({ driverId: 'iqfile', label, file: { container: 'sigmf', sampleFormat: 'cs16', sampleRate: 1_024_000, centreHz: 145_000_000, ...file } });

describe('iqFileCapabilities', () => {
  it('the static descriptor: the file driver, nothing to tune, a 1× transport', () => {
    expect(validateCapabilities(IQFILE_STATIC_CAPABILITIES)).toBe(IQFILE_STATIC_CAPABILITIES);
    expect(Object.isFrozen(IQFILE_STATIC_CAPABILITIES)).toBe(true);
    expect(IQFILE_STATIC_CAPABILITIES).toMatchObject({ driverId: IQFILE_DRIVER_ID, transport: 'file', tunable: false, maxTuneHz: 0, playback: { seek: true, loop: true, speeds: [1] } });
    expect(iqFileCapabilities(null)).toBe(IQFILE_STATIC_CAPABILITIES);
    expect(iqFileCapabilities({ driverId: 'iqfile', label: 'x' })).toBe(IQFILE_STATIC_CAPABILITIES);
    expect(iqFileCapabilities(info({ sampleRate: null }))).toBe(IQFILE_STATIC_CAPABILITIES);
  });

  it('an opened file: its band, its rate, its format, no gain, no tools; valid and frozen', () => {
    const caps = iqFileCapabilities(info());
    expect(validateCapabilities(caps)).toBe(caps);
    expect(Object.isFrozen(caps) && Object.isFrozen(caps.ranges) && Object.isFrozen(caps.playback.speeds)).toBe(true);
    expect(caps).toEqual({
      driverId: 'iqfile', transport: 'file', label: 'pass.sigmf-data', chip: null, basicMode: false, tunable: false,
      ranges: [{ fromHz: 144_488_000, toHz: 145_512_000 }], maxTuneHz: 145_512_000,
      sampleRates: [1_024_000], defaultSampleRate: 1_024_000, unstableAboveHz: null,
      sampleFormat: 'cs16', retuneSettleMs: 0, dcSpike: false,
      gain: { auto: false, manual: null, stages: [] }, hf: null, biasT: null, ppm: false, digitalAgc: false,
      bandwidth: null, tcxo: false, tools: {}, playback: { seek: true, loop: true, speeds: [0.5, 1, 2] },
    });
    expect(iqFileCapabilities(info({ sampleFormat: 'cu8' })).dcSpike).toBe(true);
  });

  it('the same object for equal inputs, a new one when the centre moves', () => {
    const a = iqFileCapabilities(info());
    expect(iqFileCapabilities(info())).toBe(a);
    expect(iqFileCapabilities({ ...info(), extra: 1 })).toBe(a);
    const moved = iqFileCapabilities(info({ centreHz: 145_100_000 }));
    expect(moved).not.toBe(a);
    expect(moved.ranges[0]).toEqual({ fromHz: 144_588_000, toHz: 145_612_000 });
    expect(iqFileCapabilities(info({}, 'other.wav')).label).toBe('other.wav');
  });

  it('a centre below half the rate starts its band at 0 Hz; an odd rate rounds to whole Hz', () => {
    expect(iqFileCapabilities(info({ centreHz: 100_000 })).ranges).toEqual([{ fromHz: 0, toHz: 612_000 }]);
    const odd = iqFileCapabilities(info({ sampleRate: 1_000_001, centreHz: 1e8 }));
    expect(validateCapabilities(odd).ranges[0]).toEqual({ fromHz: 99_500_000, toHz: 100_500_001 });
  });

  it('playbackSpeedsFor: rate × speed ≤ 3.2 MS/s, 1× always', () => {
    expect(playbackSpeedsFor(1_024_000)).toEqual([0.5, 1, 2]);
    expect(playbackSpeedsFor(2_400_000)).toEqual([0.5, 1]);
    expect(playbackSpeedsFor(48_000)).toEqual([0.5, 1, 2, 4]);
    expect(playbackSpeedsFor(800_000)).toEqual([0.5, 1, 2, 4]);
    expect(playbackSpeedsFor(IQFILE_MAX_RATE)).toEqual([0.5, 1]);
    expect(Object.isFrozen(playbackSpeedsFor(1e6))).toBe(true);
    expect(IQFILE_MIN_RATE).toBe(48_000);
  });

  it('is light: it imports only ../capabilities.js', () => {
    const text = readFileSync('src/sdr/sources/file/iqFileCapabilities.js', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    expect([...text.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1])).toEqual(['../capabilities.js']);
    expect(text).not.toMatch(/\bimport\(/);
  });
});
