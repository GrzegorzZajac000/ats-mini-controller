// App code (not a port). The FT8 decoder through the decoder contract,
// on one UTC slot of five generated signals at 48 kHz from a
// slot boundary; the worker module rule (createWorker, workerTransport) too.
import { describe, expect, it } from 'vitest';
import { decoderById } from '@/sdr/decoders/registry.js';
import { describeDecoderContract, expectWorkerModule } from './decoder.contract.js';
import { FT8_FIVE, STREAM_START, cut, ft8Audio } from '../unit/helpers/decoderAudio.js';

const audio = ft8Audio(FT8_FIVE, { seconds: 15.6 });
describeDecoderContract('ft8', { entry: decoderById('ft8'), blocks: () => cut(audio, 2048), rateHz: 48_000, decodes: true, streamTime: true, startAtMs: STREAM_START, settings: { freqHz: 14_074_000 } });

describe('the ft8 worker module', () => {
  it('exports createWorker and the gathered transport options', async () => {
    const entry = decoderById('ft8');
    const mod = await entry.load();
    expect(() => expectWorkerModule(entry, mod)).not.toThrow();
    expect(mod.workerTransport).toEqual({ ring: 16, minSamples: 24_000 });
    expect(Object.isFrozen(mod.workerTransport)).toBe(true);
  });
});
