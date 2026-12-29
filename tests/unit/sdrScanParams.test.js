// App code (not a port). The scanner's two device facts as parameters: the stream
// to drop after a hop (capabilities.retuneSettleMs) and the range a channel
// may sit in (the source's tunable range). Both default to the RTL stick's
// values, so every caller today (and sdrScanEngine / sdrScanCost) is
// unchanged; another source passes its own.
import { describe, expect, it } from 'vitest';
import { buildChannels, planWindows } from '@/sdr/scan/scanPlan.js';
import { SCAN_SETTLE_MS, ScanEngine } from '@/sdr/scan/scanEngine.js';
import { RTLSDR_STATIC_CAPABILITIES } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import { MAX_TUNE_HZ, MIN_TUNE_HZ } from '@/sdr/tuning.js';
import { iqSource } from './helpers/scanSignal.js';

const RATE = 240_000;
const CENTRE = 100_012_500;
const OPTIONS = { dwellMs: 100, resumeMs: 1000, onSignal: 'log', threshold: { auto: true }, lockouts: [] };

// Three windows at 240 kS/s (sdrScanEngine's hopping plan).
function hoppingPlan() {
  const { channels } = buildChannels({ source: 'range', fromHz: 99_900_000, toHz: 100_300_000, stepHz: 25_000, group: null, list: [] }, []);
  return { channels, ...planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE }) };
}

/**
 * Hops seen after feeding `ms` of noise once the first hop has settled:
 * the second hop comes a settle plus a 100 ms dwell (four 25 ms frames)
 * after the first.
 */
async function hopsAfter(engine, log, ms) {
  await Promise.resolve();
  await Promise.resolve();
  const noise = iqSource({ rate: RATE, noiseDbfs: -50, seed: 4 });
  const { I, Q } = noise.next(Math.round((RATE * ms) / 1000));
  engine.feed(I, Q, RATE);
  return log.length;
}

function engineWith(options) {
  const log = [];
  const engine = new ScanEngine({ hop: async centreHz => { log.push(centreHz); }, ...options });
  return { engine, log };
}

describe('ScanEngine: the retune settle is a parameter', () => {
  it('defaults to the RTL stick\'s 20 ms (its capabilities say the same)', async () => {
    expect(SCAN_SETTLE_MS).toBe(20);
    expect(RTLSDR_STATIC_CAPABILITIES.retuneSettleMs).toBe(SCAN_SETTLE_MS);
    const a = engineWith();
    a.engine.start(hoppingPlan(), OPTIONS);
    expect(await hopsAfter(a.engine, a.log, 110)).toBe(1);
    const b = engineWith();
    b.engine.start(hoppingPlan(), OPTIONS);
    expect(await hopsAfter(b.engine, b.log, 120)).toBe(2);
  });

  it('a source\'s own settle from the constructor: 50 ms dropped before the 100 ms dwell', async () => {
    const a = engineWith({ retuneSettleMs: 50 });
    a.engine.start(hoppingPlan(), OPTIONS);
    expect(await hopsAfter(a.engine, a.log, 140)).toBe(1);
    const b = engineWith({ retuneSettleMs: 50 });
    b.engine.start(hoppingPlan(), OPTIONS);
    expect(await hopsAfter(b.engine, b.log, 150)).toBe(2);
  });

  it('a start may name the settle of the source it scans with; a later start without one is back on the constructor\'s', async () => {
    const { engine, log } = engineWith({ retuneSettleMs: 50 });
    engine.start(hoppingPlan(), { ...OPTIONS, retuneSettleMs: 0 });
    expect(await hopsAfter(engine, log, 100)).toBe(2);
    engine.stop();
    log.length = 0;
    engine.start(hoppingPlan(), OPTIONS);
    expect(await hopsAfter(engine, log, 140)).toBe(1);
    engine.stop();
    log.length = 0;
    engine.start(hoppingPlan(), OPTIONS);
    expect(await hopsAfter(engine, log, 150)).toBe(2);
  });

  it('ignores a settle that is not a duration (negative, NaN, a string)', async () => {
    for (const retuneSettleMs of [-5, Number.NaN, '50']) {
      const { engine, log } = engineWith({ retuneSettleMs });
      engine.start(hoppingPlan(), { ...OPTIONS, retuneSettleMs });
      expect(await hopsAfter(engine, log, 110), String(retuneSettleMs)).toBe(1);
    }
  });
});

describe('buildChannels: the tunable range is a parameter', () => {
  const range = (fromHz, toHz, stepHz = 25_000) => ({ source: 'range', fromHz, toHz, stepHz, group: null, list: [] });

  it('defaults to the RTL range the app tunes (MIN_TUNE_HZ … MAX_TUNE_HZ)', () => {
    expect(buildChannels(range(MAX_TUNE_HZ - 25_000, MAX_TUNE_HZ), []).count).toBe(2);
    expect(buildChannels(range(MAX_TUNE_HZ - 25_000, MAX_TUNE_HZ + 25_000), []).error).toBe('invalid');
    expect(MIN_TUNE_HZ).toBe(0);
  });

  it('a source\'s own range refuses a span outside it and drops bookmarks and list entries outside it', () => {
    const limits = { minHz: 24_000_000, maxHz: 1_700_000_000 };
    expect(buildChannels(range(144_000_000, 146_000_000), [], limits).count).toBe(81);
    expect(buildChannels(range(7_000_000, 7_100_000), [], limits).error).toBe('invalid');
    expect(buildChannels(range(1_699_975_000, 1_700_025_000), [], limits).error).toBe('invalid');
    const bookmarks = [
      { id: 'a', name: 'HF', freqHz: 7_074_000 },
      { id: 'b', name: '2 m', freqHz: 145_500_000 },
      { id: 'c', name: 'L band', freqHz: 1_750_000_000 },
    ];
    const marks = buildChannels({ source: 'bookmarks', stepHz: 12_500, group: null, list: [] }, bookmarks, limits);
    expect(marks.channels.map(c => c.bookmarkId)).toEqual(['b']);
    // The defaults keep all three (each is inside 0 … 1766 MHz).
    expect(buildChannels({ source: 'bookmarks', stepHz: 12_500, group: null, list: [] }, bookmarks).count).toBe(3);
    const list = buildChannels({ source: 'list', stepHz: 12_500, group: null, list: [{ freqHz: 23_999_999 }, { freqHz: 24_000_000 }, { freqHz: 1_700_000_001 }] }, [], limits);
    expect(list.channels.map(c => c.freqHz)).toEqual([24_000_000]);
  });

  it('a null range is the default range (no throw)', () => {
    const r = { source: 'range', fromHz: 144_000_000, toHz: 146_000_000, stepHz: 25_000, group: null, list: [] };
    expect(buildChannels(r, [], null)).toEqual(buildChannels(r, []));
  });

  it('0 Hz is never a channel, whatever the range says', () => {
    expect(buildChannels(range(0, 50_000), [], { minHz: 0, maxHz: 1e9 }).error).toBe('invalid');
  });
});
