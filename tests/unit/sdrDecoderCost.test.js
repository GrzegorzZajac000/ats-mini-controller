// App code (not a port). The decoder CPU budgets (the worker transport's client side). Ratios against one NFM
// VfoChannel at 2.4 MS/s over 1 s (helpers/decoderBudget.js), the median of
// 5 interleaved runs; every case also watches console.*.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync } from 'node:fs';
import { DecoderChannel } from '@/sdr/decoders/DecoderChannel.js';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { createMainTransport, createWorkerTransport } from '@/sdr/decoders/transport.js';
import { createDecoder } from '@/sdr/decoders/probe/decoder.js';
import { BLOCK, bestRatio, blocks, captureSecond, countAllocations, nfmBaseline } from './helpers/decoderBudget.js';
import { iqSource } from './helpers/scanSignal.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';

const RATE = 2_400_000;
const AUDIO_PER_BLOCK = Math.round((BLOCK * 48_000) / RATE);

let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const signal = captureSecond({ rate: RATE });
const baseline = nfmBaseline({ signal });
// One second of 48 kHz audio: a keyed 1 kHz tone, cut the way the VFO loop hands it over.
const audio = (() => {
  const { I } = iqSource({ rate: 48_000, noiseDbfs: -40, tones: [{ offsetHz: 1000, dbfs: -10, keying: { onMs: 100, offMs: 100 } }] }).next(48_000);
  const out = [];
  for (let at = 0; at < I.length; at += AUDIO_PER_BLOCK) out.push(I.slice(at, at + AUDIO_PER_BLOCK));
  return out;
})();

const probeEntry = (id, tap = 'audio') => Object.freeze({
  id, family: 'test', titleKey: id, legalClass: 'L0',
  needs: Object.freeze(tap === 'iq' ? { tap, rateHz: 48_000, bwHz: 12_500 } : { tap, rateHz: 48_000 }),
  runsIn: 'main', views: Object.freeze(['list']), exports: Object.freeze([]),
  load: async () => ({ createDecoder }),
});

describe('an idle host costs the service nothing', () => {
  it('no method is called and nothing is allocated while no run exists; one run allocates (positive control)', async () => {
    const host = new DecoderHost({ emit: () => {} });
    const spies = ['wantsVfo', 'feedAudio', 'feedComposite', 'feedIq', 'endBlock'].map(m => vi.spyOn(host, m));
    // What handleSamples does with the host per block.
    const perBlock = (I, Q) => {
      const decoders = host.active ? host : null;
      if (decoders?.wantsVfo('A')) decoders.feedAudio('A', audio[0]);
      if (decoders) {
        decoders.feedIq(I, Q, RATE, 145e6);
        decoders.endBlock(0);
      }
    };
    expect(countAllocations(() => blocks(signal, perBlock))).toBe(0);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    await host.start(probeEntry('chan', 'iq'), { kind: 'freq', freqHz: 145.1e6 });
    expect(countAllocations(() => blocks(signal, perBlock))).toBeGreaterThan(0);
    expect(spies[3]).toHaveBeenCalled();
  });
});

describe('budgets', () => {
  it('DecoderChannel 2.4 MS/s → 48 kS/s ≤ 0.6×', () => {
    const channel = new DecoderChannel({ sampleRate: RATE, offsetHz: 300_000, outRateHz: 48_000 });
    const ratio = bestRatio(() => blocks(signal, (I, Q) => channel.process(I, Q)), baseline);
    expect(ratio).toBeLessThanOrEqual(0.6);
  });

  it('the main transport hands one audio run through ≤ 0.02×', () => {
    const decoder = { process() {}, snapshot: () => null, stats: () => ({ messages: 0 }), setSettings() {}, reset() {}, dispose() {} };
    const transport = createMainTransport({ decoder });
    const ratio = bestRatio(() => { for (const block of audio) transport.feed(block, 48_000); }, baseline);
    expect(ratio).toBeLessThanOrEqual(0.02);
  });

  it('the probe decoder ≤ 0.05×', () => {
    const decoder = createDecoder({ rateHz: 48_000, settings: { freqHz: 145e6 } });
    const ratio = bestRatio(() => { for (const block of audio) decoder.process(block, 48_000); }, baseline);
    expect(ratio).toBeLessThanOrEqual(0.05);
    expect(decoder.stats().messages).toBeGreaterThan(0);
  });

  it('four runs, three on one VFO\'s audio and one through a DecoderChannel, ≤ 0.8× in all', async () => {
    const host = new DecoderHost({ emit: () => {} });
    for (const id of ['a1', 'a2', 'a3']) expect((await host.start(probeEntry(id), { kind: 'vfo', vfoId: 'A' })).ok).toBe(true);
    expect((await host.start(probeEntry('iq1', 'iq'), { kind: 'freq', freqHz: 145.1e6 })).ok).toBe(true);
    let t = 0;
    const run = () => {
      let i = 0;
      blocks(signal, (I, Q) => {
        host.feedAudio('A', audio[i++ % audio.length]);
        host.feedIq(I, Q, RATE, 145e6);
        host.endBlock((t += 6.8));
      });
    };
    const ratio = bestRatio(run, baseline);
    expect(ratio).toBeLessThanOrEqual(0.8);
    expect(host.runs().every(r => r.status !== 'error')).toBe(true);
  });
});

// The client half of a worker run — the copy into a pooled buffer
// and postMessage with transfer — on a fake port that answers at once
// (structuredClone with transfer, the buffers handed straight back), so no
// block is dropped and only the client's own work is timed.
describe('the worker transport client', () => {
  function instantWorker() {
    const pair = createFakeWorkerPair({ auto: true });
    pair.self.addEventListener('message', ({ data }) => {
      if (data.type === 'block') pair.self.postMessage({ type: 'return', I: data.I, Q: data.Q }, data.Q ? [data.I.buffer, data.Q.buffer] : [data.I.buffer]);
      if (data.type === 'snapshot') pair.self.postMessage({ type: 'snapshot', changed: false, messages: 0 });
    });
    return pair;
  }

  it('48 kS/s audio ≤ 0.05×, nothing dropped', () => {
    const transport = createWorkerTransport({ worker: instantWorker().worker, now: () => 0, tap: 'audio' });
    let t = 0;
    const ratio = bestRatio(() => { for (const block of audio) { transport.feed(block, 48_000); transport.tick((t += 6.8)); } }, baseline);
    expect(ratio).toBeLessThanOrEqual(0.05);
    expect(transport.stats().drops).toBe(0);
  });

  it('250 kS/s IQ (an I/Q pair per block) ≤ 0.05×, nothing dropped', () => {
    const per = Math.round((BLOCK * 250_000) / RATE);
    const { I, Q } = iqSource({ rate: 250_000, tones: [{ offsetHz: 1000, dbfs: -20 }] }).next(250_000);
    const iq = [];
    for (let at = 0; at + per <= I.length; at += per) iq.push({ I: I.slice(at, at + per), Q: Q.slice(at, at + per) });
    const transport = createWorkerTransport({ worker: instantWorker().worker, now: () => 0, tap: 'iq' });
    let t = 0;
    const ratio = bestRatio(() => { for (const block of iq) { transport.feed(block, 250_000); transport.tick((t += 6.8)); } }, baseline);
    expect(ratio).toBeLessThanOrEqual(0.05);
    expect(transport.stats().drops).toBe(0);
  });
});

// The audio decoders on one VFO's 48 kHz audio, per second of
// stream, against the same NFM baseline. FT8's slot decode (wall time)
// is in sdrDecoderFt8.test.js.
describe('audio decoders', () => {
  const second = pcm => {
    const out = [];
    for (let at = 0; at + AUDIO_PER_BLOCK <= pcm.length; at += AUDIO_PER_BLOCK) out.push(pcm.subarray(at, at + AUDIO_PER_BLOCK));
    return out;
  };

  it('cw on a keyed 700 Hz tone ≤ 0.03×', async () => {
    const { createDecoder: cw } = await import('@/sdr/decoders/cw/decoder.js');
    const { cwAudio } = await import('./helpers/decoderAudio.js');
    const blocks = second(cwAudio('CQ CQ DE SP5XYZ SP5XYZ K TEST', { before: 0, after: 0 }).subarray(0, 48_000));
    const d = cw({ rateHz: 48_000, settings: {} });
    let at = 0;
    const ratio = bestRatio(() => { for (const b of blocks) d.process(b, 48_000, (at += 6.8)); }, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B12: ratio };
    expect(ratio).toBeLessThanOrEqual(0.03);
  }, 60_000);

  it('rtty 45.45 Bd / 170 Hz ≤ 0.05×', async () => {
    const { createDecoder: rtty } = await import('@/sdr/decoders/rtty/decoder.js');
    const { rttyAudio } = await import('./helpers/decoderAudio.js');
    const blocks = second(rttyAudio('RYRYRY CQ CQ DE SP5XYZ PSE K', { before: 0, after: 0 }).subarray(0, 48_000));
    const d = rtty({ rateHz: 48_000, settings: {} });
    let at = 0;
    const ratio = bestRatio(() => { for (const b of blocks) d.process(b, 48_000, (at += 6.8)); }, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B13: ratio };
    expect(ratio).toBeLessThanOrEqual(0.05);
  }, 60_000);

  it('sstv inside a picture (Martin M2; the ATS modes have no Robot 36) ≤ 0.08×, one second per run', async () => {
    const { createDecoder: sstv } = await import('@/sdr/decoders/sstv/decoder.js');
    const { sstvAudio } = await import('./helpers/decoderAudio.js');
    const { pcm } = sstvAudio('MARTIN_M2');
    const d = sstv({ rateHz: 48_000, settings: {} });
    // Past the VIS header into the picture first.
    let pos = 0;
    const step = () => {
      const end = pos + 48_000;
      for (; pos + AUDIO_PER_BLOCK <= end; pos += AUDIO_PER_BLOCK) d.process(pcm.subarray(pos, pos + AUDIO_PER_BLOCK), 48_000, pos / 48);
    };
    step();
    step();
    expect(d.snapshot()?.image?.lines ?? 0).toBeGreaterThan(0);
    const ratio = bestRatio(step, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B14: ratio };
    expect(ratio).toBeLessThanOrEqual(0.08);
  }, 60_000);

  it('ft8 main side, 48 kS/s through the gathered worker transport (ring 16, 24 000-sample slots) ≤ 0.01×, nothing dropped', async () => {
    const { workerTransport } = await import('@/sdr/decoders/ft8/load.js');
    const pair = createFakeWorkerPair({ auto: true });
    pair.self.addEventListener('message', ({ data }) => {
      if (data.type === 'block') pair.self.postMessage({ type: 'return', I: data.I }, [data.I.buffer]);
      if (data.type === 'snapshot') pair.self.postMessage({ type: 'snapshot', changed: false, messages: 0 });
    });
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio', ...workerTransport });
    let t = 0;
    const ratio = bestRatio(() => { for (const block of audio) { transport.feed(block, 48_000, (t += 6.8)); transport.tick(t); } }, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B15: ratio };
    expect(ratio).toBeLessThanOrEqual(0.01);
    expect(transport.stats().drops).toBe(0);
  }, 60_000);
});

// SDR_BUDGET_OUT=<file> records the measured ratios.
afterAll(() => {
  if (process.env.SDR_BUDGET_OUT && globalThis.__budgets) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify(globalThis.__budgets)}\n`);
});
