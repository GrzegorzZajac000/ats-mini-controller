// App code (not a port).
// Written from ITU-R M.493-15.
// The `dsc` and `dscHf` decoders through the decoder contract: the L0 entries and the module contract
// on test-side DSC emissions (the builders).
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { decoderById } from '@/sdr/decoders/registry.js';
import { dscCall } from '../unit/helpers/decoderFrames.js';
import { afsk, fsk100 } from '../unit/helpers/decoderSignals.js';

const distress = band => dscCall({ format: 112, selfMmsi: '211234560', nature: 105, lat: 54.35, lon: 10.2, utc: '1234', band });
const safety = band => dscCall({ format: 116, category: 108, selfMmsi: '002111240', tc1: band === 'hf' ? 109 : 100, band });

function audioBlocks() {
  const pcm = afsk([...distress('vhf').bits, ...safety('vhf').bits, 0, 1, 0, 1], 1300, 2100, { leadS: 0.05, tailS: 0.1 }).pcm;
  const out = [];
  for (let i = 0; i < pcm.length; i += 2048) out.push(pcm.slice(i, i + 2048));
  return out;
}
function iqBlocks() {
  const s = fsk100([...distress('hf').bits, ...safety('hf').bits, 0, 1, 0, 1, 0, 1], { leadS: 0.2, tailS: 0.5 });
  const out = [];
  for (let i = 0; i < s.I.length; i += 256) out.push({ I: s.I.slice(i, i + 256), Q: s.Q.slice(i, i + 256) });
  return out;
}

describeDecoderContract('dsc', {
  entry: decoderById('dsc'), rateHz: 48_000, decodes: true, streamTime: true, settings: { freqHz: 156_525_000 }, blocks: audioBlocks,
});
describeDecoderContract('dscHf', {
  entry: decoderById('dscHf'), rateHz: 2_000, decodes: true, streamTime: true, settings: { freqHz: 2_187_500 }, blocks: iqBlocks,
});

describe('dsc and dscHf entries', () => {
  it('are the main-thread maritime entries with csv and json', () => {
    expect(decoderById('dsc')).toMatchObject({
      family: 'maritime', legalClass: 'L0', runsIn: 'main', views: ['list', 'table', 'map'], exports: ['csv', 'json'],
      needs: { tap: 'fm', rateHz: 48_000 }, hintHz: [156_525_000],
    });
    expect(decoderById('dscHf')).toMatchObject({
      family: 'maritime', legalClass: 'L0', runsIn: 'main', needs: { tap: 'iq', rateHz: 2_000, bwHz: 400 },
      hintHz: [2_187_500, 4_207_500, 6_312_000, 8_414_500, 12_577_000, 16_804_500],
    });
    expect(decoderById('dscHf').needs.channels).toBeUndefined();
    for (const id of ['dsc', 'dscHf']) expect(legalRules(decoderById(id))).toMatchObject({ export: true, bridge: false, notice: true }); // the one notice is for every decoder
  });

  it('rows carry the frozen shape', async () => {
    const { createDecoder } = await decoderById('dsc').load();
    const d = createDecoder({ rateHz: 48_000, settings: { freqHz: 156_525_000 }, now: () => 0 });
    let at = 1_800_000_000_000;
    for (const b of audioBlocks()) {
      d.process(b, 48_000, at);
      at += (b.length * 1000) / 48_000;
    }
    const rows = d.snapshot().list.rows;
    expect(rows.map(r => r.kind)).toEqual(['distressAlert', 'safety']);
    for (const key of ['atMs', 'freqHz', 'format', 'category', 'selfMmsi', 'nature', 'lat', 'lon', 'utc', 'eos', 'eccOk']) expect(rows[0]).toHaveProperty(key);
    for (const key of ['tc1', 'tc2']) expect(rows[1]).toHaveProperty(key);
    expect(rows[0].eccOk).toBe(true);
    expect(d.stats()).toMatchObject({ calls: 2, eccFail: 0, dxRxFail: 0, badCall: 0 });
    expect(d.stats()).not.toHaveProperty('notShown');
  });
});
