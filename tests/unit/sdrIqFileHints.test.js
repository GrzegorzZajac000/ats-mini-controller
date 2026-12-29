// App code, written for ATS Mini Controller (2026).
//
// What a file name tells: our
// own capture names (the ACTIVE VFO's frequency, so only an approximate
// centre, plus the VFO and its mode and the start time), Hz / kHz / MHz
// tokens, and gqrx's raw names. Naming facts, from file names as they
// appear, never from another program's parser.
import { describe, expect, it } from 'vitest';
import { hintsFromName } from '@/sdr/sources/file/iqFileHints.js';

describe('hintsFromName', () => {
  it('our names: the VFO frequency as an approximate centre, the VFO and mode hints, the start', () => {
    expect(hintsFromName('145500000_NFM_20260928T124307Z.wav')).toEqual({
      centreHz: 145_500_000, centreFrom: 'name', centreApprox: true,
      startedAt: '2026-09-28T12:43:07.000Z', hint: { vfoHz: 145_500_000, mode: 'nfm' },
    });
    expect(hintsFromName('7074000_USB_20261024T080000Z (2).sigmf-data')).toMatchObject({ centreHz: 7_074_000, hint: { vfoHz: 7_074_000, mode: 'usb' } });
    // An unknown mode word keeps the frequency, drops the mode.
    expect(hintsFromName('100000000_XYZ_20261024T080000Z.wav')).toMatchObject({ centreHz: 100_000_000, hint: { vfoHz: 100_000_000 } });
    expect(hintsFromName('100000000_XYZ_20261024T080000Z.wav').hint.mode).toBeUndefined();
  });

  it('Hz, kHz and MHz tokens name the centre (not approximate)', () => {
    expect(hintsFromName('SDRSharp_20161220_202430Z_7050000Hz_IQ.wav')).toMatchObject({ centreHz: 7_050_000, centreFrom: 'name', centreApprox: false });
    expect(hintsFromName('HDSDR_20120101_123456Z_7050kHz_RF.wav')).toMatchObject({ centreHz: 7_050_000 });
    expect(hintsFromName('noaa_137.1MHz_pass.cu8')).toMatchObject({ centreHz: 137_100_000 });
    expect(hintsFromName('band_433.92MHz.cs16')).toMatchObject({ centreHz: 433_920_000 });
    expect(hintsFromName('x_96.5kHz_y.raw')).toMatchObject({ centreHz: 96_500 });
  });

  it('a date with a Z next to it is the start time (UTC)', () => {
    expect(hintsFromName('SDRSharp_20161220_202430Z_7050000Hz_IQ.wav').startedAt).toBe('2016-12-20T20:24:30.000Z');
  });

  it('gqrx: centre and rate, no time zone, so no start', () => {
    expect(hintsFromName('gqrx_20261024_080000_144800000_1800000_fc.raw')).toEqual({
      centreHz: 144_800_000, centreFrom: 'gqrx', centreApprox: false, sampleRate: 1_800_000, rateFrom: 'gqrx', hint: {},
    });
  });

  // 20 names that must not yield a frequency (dates, ids, versions, counters).
  const NOTHING = [
    'capture.wav', 'IMG_20261024_080000.wav', '20261024_080000.wav', 'recording-2026-10-24.wav', 'track01.wav',
    'session_12345.cu8', 'v1.2.0_capture.cf32', 'out.bin', '1234.raw', 'a_123_b.iq',
    'noise_floor_test.cs16', 'mono.wav', '2026-10-24T08:00:00Z.wav', 'file (2).wav', 'id_0x1F4.wav',
    'MHz_only.wav', 'kHz.wav', '_Hz_.wav', '12Hzx_.wav', 'gqrx_notes.raw',
  ];
  it.each(NOTHING)('no false positive: %s', name => {
    const h = hintsFromName(name);
    expect(h.centreHz, name).toBeUndefined();
    expect(h.sampleRate, name).toBeUndefined();
    expect(h.hint).toEqual({});
  });
});
