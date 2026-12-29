// App code (not a port).
// Follows: ITU-R M.1371-5 Annex 2 (two channels, 9600 bit/s).
// The `ais` CPU budgets: the decoder (both sub-mixes, discriminators, timing
// recovery, HDLC, parse; 2 channels, 5 messages a second), and the
// main side (a DecoderChannel 2.4 MS/s → 96 kS/s at 80 kHz plus the worker
// transport with the module's options). Ratios against one NFM VfoChannel
// at 2.4 MS/s over 1 s (helpers/decoderBudget.js), the median of 5
// interleaved runs; console.* is watched.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync } from 'node:fs';
import { DecoderChannel } from '@/sdr/decoders/DecoderChannel.js';
import { createWorkerTransport } from '@/sdr/decoders/transport.js';
import { createDecoder } from '@/sdr/decoders/ais/decoder.js';
import { workerTransport } from '@/sdr/decoders/ais/load.js';
import { bestRatio, blocks, captureSecond, nfmBaseline } from './helpers/decoderBudget.js';
import { aisPayload } from './helpers/decoderFrames.js';
import { aisIq, iqBlocks, AIS_RATE } from './helpers/aisTestSignal.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';

const RATE = 2_400_000;
let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe('ais budgets', () => {
  it('the decoder on 1 s of both channels at 5 messages a second ≤ 0.15×', () => {
    const baseline = nfmBaseline();
    const frames = n => Array.from({ length: 3 }, (_, i) => aisPayload(1, { mmsi: n + i, lat: 54, lon: 18 }));
    const sig = aisIq({
      channels: { A: { frames: frames(261_000_000), periodMs: 400 }, B: { frames: frames(244_000_000), periodMs: 400, offsetMs: 200 } },
      seconds: 1, cnDb: 20, seed: 2,
    });
    const iq = iqBlocks(sig, [655]);
    let d = null;
    const run = () => {
      d = createDecoder({ rateHz: AIS_RATE, now: () => 0 });
      for (const b of iq) d.process(b, AIS_RATE, 0);
    };
    const ratio = bestRatio(run, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B19: ratio };
    expect(d.stats().messages).toBeGreaterThanOrEqual(5);
    expect(ratio).toBeLessThanOrEqual(0.15);
  }, 60_000);

  it('DecoderChannel 2.4 MS/s → 96 kS/s plus the worker transport ≤ 0.6×, nothing dropped', () => {
    const signal = captureSecond({ rate: RATE });
    const baseline = nfmBaseline({ signal });
    const pair = createFakeWorkerPair({ auto: true });
    pair.self.addEventListener('message', ({ data }) => {
      if (data.type === 'block') pair.self.postMessage({ type: 'return', I: data.I, Q: data.Q }, [data.I.buffer, data.Q.buffer]);
      if (data.type === 'snapshot') pair.self.postMessage({ type: 'snapshot', changed: false, messages: 0 });
    });
    const channel = new DecoderChannel({ sampleRate: RATE, offsetHz: 300_000, outRateHz: 96_000, bwHz: 80_000 });
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'iq', ...workerTransport });
    let t = 0;
    const ratio = bestRatio(() => blocks(signal, (I, Q) => {
      const out = channel.process(I, Q);
      transport.feed({ I: out.I, Q: out.Q }, out.rate, (t += 6.8));
      transport.tick(t);
    }), baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B20: ratio };
    expect(channel.process(signal.I.subarray(0, 16_384), signal.Q.subarray(0, 16_384)).rate).toBe(96_000);
    expect(ratio).toBeLessThanOrEqual(0.6);
    expect(transport.stats().drops).toBe(0);
  }, 60_000);
});

// SDR_BUDGET_OUT=<file> records the measured ratios.
afterAll(() => {
  if (process.env.SDR_BUDGET_OUT && globalThis.__budgets) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify(globalThis.__budgets)}\n`);
});
