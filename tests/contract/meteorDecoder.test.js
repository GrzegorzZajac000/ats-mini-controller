// App code (not a port).
// The `meteor` decoder through the decoder contract: a Worker-only entry (its
// load.js carries no decoder), so the suite runs the worker's decoder module
// (meteor/decoder.js), on the generator (helpers/lrptGen.js).
import { describe, expect, it } from 'vitest';
import { describeDecoderContract } from './decoder.contract.js';
import { decoderById } from '@/sdr/decoders/registry.js';
import { lrptPass } from '../unit/helpers/lrptGen.js';

const RATE = 150_000;
const entry = decoderById('meteor');
const pass = lrptPass({ mcuRows: 2, snrDb: 14, seed: 5, rateHz: RATE });
const tail = 0.5 * RATE;
const I = new Float32Array(pass.i.length + tail);
const Q = new Float32Array(pass.q.length + tail);
I.set(pass.i);
Q.set(pass.q);
for (let k = pass.i.length; k < I.length; k++) { I[k] = 0.01 * Math.sin(k * 0.37); Q[k] = 0.01 * Math.cos(k * 0.53); }
const blocks = () => {
  const out = [];
  for (let at = 0; at < I.length; at += 16_384) out.push({ I: I.slice(at, at + 16_384), Q: Q.slice(at, at + 16_384) });
  return out;
};

describeDecoderContract('meteor', {
  entry,
  rateHz: RATE,
  decodes: true,
  settings: { mode: 'qpsk72', receiverGrid: null, tle: null, freqHz: 137_900_000 },
  load: () => import('@/sdr/decoders/meteor/decoder.js'),
  blocks,
});

describe('meteor module (Worker only)', () => {
  it('exports workerTransport and createWorker, and no createDecoder or loadDecoder', async () => {
    const mod = await entry.load();
    expect(mod.workerTransport).toEqual({ ring: 4, minSamples: 16_384 });
    expect(mod.createWorker.length).toBe(0);
    expect(mod.createDecoder).toBeUndefined();
    expect(mod.loadDecoder).toBeUndefined();
  });

  it('is in production (no longer PENDING) without the 80k mode, which is cut', () => {
    expect(entry).toBeTruthy();
    expect(entry.settings[0].values).toEqual(['auto', 'qpsk72', 'oqpsk72']);
  });
});
