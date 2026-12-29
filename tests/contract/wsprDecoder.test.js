// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// The wspr decoder through the decoder contract: one even-minute
// slot of two generated signals at 48 kHz; the worker module rule too.
import { describe, expect, it } from 'vitest';
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract, expectWorkerModule } from './decoder.contract.js';
import { STREAM_START, cut, wsprSlot } from '../unit/helpers/wsprSignal.js';

const audio = wsprSlot([
  { call: 'SQ5ABC', grid: 'KO02', dBm: 37, audioHz: 1_450, snrDb: -10 },
  { call: 'G4JNT', grid: 'IO90', dBm: 30, audioHz: 1_550, snrDb: -15 },
], { seed: 5 });
describeDecoderContract('wspr', { entry: decoderById('wspr'), blocks: () => cut(audio, 8_192), rateHz: 48_000, decodes: true, streamTime: true, startAtMs: STREAM_START, settings: { freqHz: 14_095_600 } });

describe('the wspr worker module', () => {
  it('exports createWorker and the gathered transport options', async () => {
    const entry = decoderById('wspr');
    const mod = await entry.load();
    expect(() => expectWorkerModule(entry, mod)).not.toThrow();
    expect(mod.workerTransport).toEqual({ ring: 8, minSamples: 90_000 });
    expect(Object.isFrozen(mod.workerTransport)).toBe(true);
  });
});
