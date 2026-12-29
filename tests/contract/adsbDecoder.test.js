// App code (not a port).
// Follows: the clean-room specification (worked frames).
// The `adsb` decoder through the decoder contract: its registry entry, the
// worker module and transport options, the capture tap's case, the views.
import { describe, expect, it } from 'vitest';
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract, expectWorkerModule } from './decoder.contract.js';
import { adsbMagnitude } from '../unit/helpers/adsbTestSignal.js';

const entry = decoderById('adsb');
const FS = 2_400_000;
// The clean-room specification's worked frames: DF 11, identification, velocity, squawk 7700, 38 000 ft.
const HEX = ['5D489A3CF46B5E', '8D489A3C230420F1CB3820FD8D7D', '8D489A3C99047939B8440076F4E7', '28000AAA023EF5', '20001838591967'];
const mag = adsbMagnitude({ fs: FS, seconds: 0.004, frames: HEX.map((hex, i) => ({ hex, atUs: 150 + i * 700 + 0.3 * i })), snrDb: 25, seed: 4 });
const blocks = () => [mag.subarray(0, 3000), mag.subarray(3000, 3001), mag.subarray(3001, 7000), mag.subarray(7000)];

describeDecoderContract('adsb', {
  entry,
  rateHz: FS,
  decodes: true,
  settings: { fixOneBit: true, freqHz: 1_090_000_000 },
  blocks,
});

describe('the adsb entry and module', () => {
  it('is its registry row', () => {
    expect(entry).toMatchObject({ id: 'adsb', family: 'aviation', titleKey: 'adsb', legalClass: 'L0', runsIn: 'worker' });
    expect(entry.needs).toEqual({ tap: 'capture', rateHz: 2_400_000, minCaptureRateHz: 2_000_000, fixedHz: 1_090_000_000, bwHz: 1_600_000 });
    expect([...entry.views]).toEqual(['table', 'map', 'list']);
    expect([...entry.exports]).toEqual(['csv', 'kml', 'gpx', 'json']);
  });

  it('exports createWorker and its transport options', async () => {
    const mod = await entry.load();
    expect(() => expectWorkerModule(entry, mod)).not.toThrow();
    expect(mod.workerTransport).toEqual({ ring: 4, minSamples: 65_536 });
  });

  it('the table carries the frozen row shape, the stats the frozen counters', async () => {
    // The module hands its decoder over through loadDecoder().
    const mod = await entry.load();
    expect(mod.createDecoder).toBeUndefined();
    const { createDecoder } = await mod.loadDecoder();
    const d = createDecoder({ rateHz: FS, settings: { fixOneBit: true }, now: () => 0 });
    let at = 1_800_000_000_000;
    for (const b of blocks()) {
      d.process(b, FS, at);
      at += (b.length / FS) * 1000;
    }
    const view = d.snapshot();
    expect(view.table.columns.map(c => c.key)).toEqual(['icao', 'call', 'country', 'squawk', 'altFt', 'gsKn', 'trackDeg', 'vrFpm', 'selAltFt', 'ias', 'mach', 'km', 'airport', 'msgs', 'lastMs']);
    expect(view.table.columns.every(c => c.labelKey === `SdrDecoderAdsb.columns.${c.key}`)).toBe(true);
    expect(Object.keys(view.table.rows[0].cells)).toEqual(view.table.columns.map(c => c.key));
    expect(view.table.rows[0].cells).toMatchObject({ icao: '489A3C', call: 'ABC123', squawk: '7700', altFt: 38_000 });
    expect(view.table.rows[0].cells.lastMs).toBeGreaterThan(1_800_000_000_000);
    expect(Object.keys(d.stats()).sort()).toEqual(['apUnknown', 'commbAmbiguous', 'corrected', 'crcOk', 'dropped', 'frames', 'messages']);
  });
});
