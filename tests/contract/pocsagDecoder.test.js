// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `pocsag` decoder through the decoder contract: the L0 production
// entry (CSV and JSON exports) and the module contract on traffic from the test-side builder.
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { loadProductRegistry } from '../unit/helpers/decoderRegistry.js';
import { pocsagTransmission } from '../unit/helpers/decoderFrames.js';
import { pocsagTap } from '../unit/helpers/pocsagSignal.js';
import { inBlocks } from '../unit/helpers/aprsTestSignal.js';

const RATE = 48_000;
const { decoderById } = await loadProductRegistry();
const entry = decoderById('pocsag');

const traffic = pocsagTransmission({ messages: [
  { ric: 123456, func: 3, text: 'TEST 1' },
  { ric: 1080, func: 0, digits: '123-45' },
] });
const signal = pocsagTap({ bits: traffic.bits, seconds: traffic.bits.length / 1200 + 0.8, cnDb: 20, seed: 3 });

describeDecoderContract('pocsag', {
  entry,
  rateHz: RATE,
  decodes: true,
  streamTime: true,
  settings: { freqHz: 439_987_500 },
  blocks: () => inBlocks(signal),
});

describe('pocsag entry', () => {
  it('is the L0 main-thread fm entry exporting CSV and JSON', () => {
    expect(entry).toMatchObject({ legalClass: 'L0', runsIn: 'main', exports: ['csv', 'json'], views: ['list'], needs: { tap: 'fm', rateHz: RATE } });
    expect(legalRules(entry)).toEqual({ persist: true, export: true, bridge: false, notice: true });
  });

  it('rows carry the frozen shape', async () => {
    const { createDecoder } = await entry.load();
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => 0 });
    let at = 1_800_000_000_000;
    for (const b of inBlocks(signal)) {
      d.process(b, RATE, at);
      at += (b.length * 1000) / RATE;
    }
    const [row] = d.snapshot().list.rows;
    for (const key of ['key', 'atMs', 'ric', 'func', 'kind', 'text', 'fixedBits', 'baud', 'truncated']) expect(row).toHaveProperty(key);
    // The decoded pages leave as CSV and JSON.
    const output = { id: 'pocsag', legalClass: entry.legalClass, status: 'decoding', view: d.snapshot(), atMs: 0 };
    for (const format of entry.exports) {
      const res = exportOutput(output, format);
      expect(res.ok, format).toBe(true);
      expect(await res.blob.text(), format).toContain('TEST 1');
    }
  });
});
