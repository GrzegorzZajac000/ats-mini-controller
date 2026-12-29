// App code (not a port).
// Follows: ITU-R M.1371-5 (Annex 2, Annex 8), IEC 61162-1 (!AIVDM).
// The `ais` decoder through the decoder contract: its registry entry, the
// worker module, the views, the exports.
import { describe, expect, it } from 'vitest';
import { decoderById } from '@/sdr/decoders/registry.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { describeDecoderContract, expectWorkerModule } from './decoder.contract.js';
import { aisPayload } from '../unit/helpers/decoderFrames.js';
import { aisIq, iqBlocks, AIS_RATE } from '../unit/helpers/aisTestSignal.js';

const entry = decoderById('ais');
const FRAMES = [
  aisPayload(5, { mmsi: 261_123_456, callsign: 'SPAB', name: 'DAR MLODZIEZY', shipType: 36 }),
  aisPayload(1, { mmsi: 261_123_456, sog: 12.3, lat: 54.5, lon: 18.6, cog: 90, heading: 92 }),
  aisPayload(14, { mmsi: 970_123_456, text: 'SART TEST' }),
  aisPayload(1, { mmsi: 261_123_456, sog: 12.3, lat: 54.51, lon: 18.62, cog: 90, heading: 92 }),
];
const blocks = () => iqBlocks(aisIq({ channels: { A: { frames: FRAMES }, B: { frames: FRAMES.slice(1, 2), offsetMs: 50 } }, seconds: 0.42, cnDb: 20, seed: 3 }));

describeDecoderContract('ais', {
  entry,
  rateHz: AIS_RATE,
  decodes: true,
  streamTime: true,
  settings: { freqHz: 162_000_000, receiverGrid: 'JO94' },
  blocks,
});

describe('the ais entry and module', () => {
  it('is its registry row', () => {
    expect(entry).toMatchObject({ id: 'ais', family: 'maritime', legalClass: 'L0', runsIn: 'worker' });
    expect(entry.needs).toMatchObject({ tap: 'iq', rateHz: 96_000, bwHz: 80_000, fixedHz: 162_000_000 });
    expect([...entry.views]).toEqual(['table', 'map', 'list']);
    expect([...entry.exports]).toEqual(['csv', 'kml', 'gpx', 'json']);
  });

  it('exports createWorker and its transport options', async () => {
    const mod = await entry.load();
    expect(() => expectWorkerModule(entry, mod)).not.toThrow();
    expect(mod.workerTransport).toEqual({ ring: 8, minSamples: 4800 });
  });

  it('exports csv, kml, gpx and json from its views', async () => {
    const { createDecoder } = await entry.load();
    const d = createDecoder({ rateHz: AIS_RATE, settings: { receiverGrid: 'JO94' }, now: () => 0 });
    let at = 1_800_000_000_000;
    for (const b of blocks()) {
      d.process(b, AIS_RATE, at);
      at += (b.I.length / AIS_RATE) * 1000;
    }
    const view = d.snapshot();
    expect(view.table.rows.length).toBe(2);
    const output = { id: 'ais', legalClass: 'L0', view };
    for (const format of ['csv', 'kml', 'gpx', 'json']) {
      const file = exportOutput(output, format, { nowMs: 0 });
      expect(file.ok, format).toBe(true);
    }
    const csv = await exportOutput(output, 'csv', { nowMs: 0 }).blob.text();
    expect(csv.split('\r\n')[0]).toBe('mmsi,name,call,type,country,sog,cog,heading,km,last,channel');
    expect(csv).toContain('261123456,DAR MLODZIEZY,SPAB,sailing,PL,12.3,90,92,');
    const json = await exportOutput(output, 'json', { nowMs: 0 }).blob.text();
    expect(json).toMatch(/!AIVDM,1,1,,A,/);
  });
});
