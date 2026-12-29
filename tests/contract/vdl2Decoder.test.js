// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `vdl2` decoder through the decoder contract: the L0 production entry
// (no flag), a Worker module whose decoder comes through loadDecoder(), on the
// test-side builder (helpers/vdl2Signal.js).
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { loadProductRegistry } from '../unit/helpers/decoderRegistry.js';
import { avlcFrame, iqBlocks, vdl2BurstSymbols, vdl2Iq } from '../unit/helpers/vdl2Signal.js';

const RATE = 105_000;
const { decoderById } = await loadProductRegistry();
const entry = decoderById('vdl2');

const frames = [
  avlcFrame({ dst: { type: 1, addr: 0x48ae21 }, src: { type: 4, addr: 0x10a5c3 }, info: [0x54, 0x45, 0x53, 0x54] }),
  avlcFrame({ dst: { type: 4, addr: 0x10a5c3 }, src: { type: 1, addr: 0x48ae21 }, ag: 0, control: 0x01 }),
];
const signal = vdl2Iq({ bursts: [{ symbols: vdl2BurstSymbols(frames), atSec: 0.05 }], seconds: 0.25, snrDb: 25, seed: 4 });

describeDecoderContract('vdl2', {
  entry,
  rateHz: RATE,
  decodes: true,
  streamTime: true,
  settings: { freqHz: 136_975_000 },
  blocks: () => iqBlocks(signal, 4096),
});

describe('vdl2 module (worker form)', () => {
  it('exports workerTransport (ring above the in-flight floor), loadDecoder and createWorker', async () => {
    const mod = await entry.load();
    expect(mod.workerTransport.ring).toBeGreaterThan(2);
    expect(mod.workerTransport.minSamples).toBeGreaterThan(0);
    expect(typeof mod.loadDecoder).toBe('function');
    expect(mod.createWorker.length).toBe(0);
    expect(mod.createDecoder).toBeUndefined();
  });
});
