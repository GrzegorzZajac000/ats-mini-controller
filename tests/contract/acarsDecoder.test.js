// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `acars` decoder through the decoder contract: the L0 production
// entry (CSV and JSON exports) and the module contract on blocks from the test-side builder.
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { loadProductRegistry } from '../unit/helpers/decoderRegistry.js';
import { acarsBlock } from '../unit/helpers/decoderFrames.js';
import { acarsIq, iqBlocks } from '../unit/helpers/acarsSignal.js';

const RATE = 24_000;
const { decoderById } = await loadProductRegistry();
const entry = decoderById('acars');

const hex = [
  acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '2', msn: 'M01A', flight: 'LO0123', text: 'POS N52 E021' }).hex,
  acarsBlock({ reg: 'SP-LAB', label: 'SQ', blockId: 'B', text: 'UPLINK' }).hex,
];
const signal = acarsIq({ hex, seconds: 2.2, cnDb: 25, seed: 4 });

describeDecoderContract('acars', {
  entry,
  rateHz: RATE,
  decodes: true,
  streamTime: true,
  settings: { freqHz: 131_725_000 },
  blocks: () => iqBlocks(signal, RATE, 2400),
});

describe('acars entry', () => {
  it('is the L0 main-thread iq entry exporting CSV and JSON', () => {
    expect(entry).toMatchObject({ legalClass: 'L0', runsIn: 'main', exports: ['csv', 'json'], views: ['list'], needs: { tap: 'iq', rateHz: RATE, bwHz: 20_000 } });
    expect(legalRules(entry)).toEqual({ persist: true, export: true, bridge: false, notice: true });
  });

  it('rows carry the frozen shape', async () => {
    const { createDecoder } = await entry.load();
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => 0 });
    let at = 1_800_000_000_000;
    for (const b of iqBlocks(signal, RATE, 2400)) {
      d.process(b, RATE, at);
      at += 100;
    }
    const rows = d.snapshot().list.rows;
    expect(rows.length).toBe(2);
    for (const key of ['key', 'atMs', 'freqHz', 'mode', 'reg', 'flight', 'label', 'blockId', 'text', 'bcsOk', 'blocks', 'direction', 'incomplete']) expect(rows[0]).toHaveProperty(key);
    // The decoded messages leave as CSV and JSON.
    const output = { id: 'acars', legalClass: entry.legalClass, status: 'decoding', view: d.snapshot(), atMs: 0 };
    for (const format of entry.exports) {
      const res = exportOutput(output, format);
      expect(res.ok, format).toBe(true);
      const text = await res.blob.text();
      for (const row of rows) expect(text, format).toContain(row.text);
      if (format === 'json') expect(text).toContain('SP-LAB');
    }
  });
});
