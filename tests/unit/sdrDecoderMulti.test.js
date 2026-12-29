// App code (not a port). Multi-channel runs in DecoderHost (one shared stage, one
// sub-channel and one decoder per frequency, set changes keep surviving
// decoders, per-channel feedability, the merged output), the pure rules in
// multiChannel.js, and the budgets: an entry without channels builds
// nothing new, one channel ≤ 1.1× the single path, and acars on three
// channels in one run ≤ 0.6× of one NFM VFO, the same blocks as three
// single runs.
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync } from 'node:fs';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { DecoderChannel } from '@/sdr/decoders/DecoderChannel.js';
import {
  STAGE_MARGIN, WideStage, checkChannels, groupCentreHz, mergeChannelOutputs, spanOf, stageRateFor,
} from '@/sdr/decoders/multiChannel.js';
import { createDecoder as createAcars } from '@/sdr/decoders/acars/decoder.js';
import { BLOCK, bestRatio, blocks, nfmBaseline } from './helpers/decoderBudget.js';
import { acarsIq } from './helpers/acarsSignal.js';
import { acarsBlock } from './helpers/decoderFrames.js';

afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  if (process.env.SDR_BUDGET_OUT && globalThis.__budgets) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify(globalThis.__budgets)}\n`);
});

const RATE = 2_400_000;
const ACARS = Object.freeze({ tap: 'iq', rateHz: 24_000, bwHz: 20_000, channels: Object.freeze({ max: 4, spanHz: 400_000 }) });

function fakeModule() {
  const made = [];
  return {
    made,
    createDecoder: vi.fn(({ rateHz, settings }) => {
      const d = {
        rateHz, settings, fed: 0, rates: [], messages: 0, view: null, disposed: false,
        process: vi.fn((block, rate) => { d.fed += 1; d.rates.push(rate); }),
        snapshot: () => d.view,
        stats: () => ({ messages: d.messages, blocks: d.fed }),
        setSettings: vi.fn(s => { d.settings = s; }),
        reset: vi.fn(),
        dispose: vi.fn(() => { d.disposed = true; }),
      };
      made.push(d);
      return d;
    }),
  };
}

const entry = (id, needs, load) => Object.freeze({ id, family: 'test', titleKey: id, legalClass: 'L1', needs, runsIn: 'main', views: ['list'], exports: [], load });

function setup() {
  const mod = fakeModule();
  const emit = vi.fn();
  const host = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit });
  const multi = entry('multi', ACARS, async () => mod);
  const runsOf = () => emit.mock.calls.filter(([e]) => e === 'sdrDecoders').map(([, p]) => p).at(-1);
  return { mod, emit, host, multi, runsOf };
}

const block = (n = BLOCK) => ({ I: new Float32Array(n), Q: new Float32Array(n) });

describe('multiChannel.js rules', () => {
  it('groupCentreHz is the midpoint of min and max; spanOf the distance', () => {
    expect(groupCentreHz([131_525_000, 131_825_000, 131_725_000])).toBe(131_675_000);
    expect(groupCentreHz([518_000])).toBe(518_000);
    expect(spanOf([490_000, 518_000])).toBe(28_000);
    expect(spanOf([518_000])).toBe(0);
  });

  it('stageRateFor: capture / the largest k whose output still covers STAGE_MARGIN (1.6) × (span + bw)', () => {
    expect(STAGE_MARGIN).toBe(1.6);
    // 1.6 × 320 kHz = 512 kHz: 2.4 MS/s / 4.
    expect(stageRateFor(2_400_000, 300_000, 20_000)).toBe(600_000);
    expect(stageRateFor(2_048_000, 300_000, 20_000)).toBe(512_000);
    // NAVTEX 490 + 518 kHz at 2.4 MS/s: 1.6 × 28.4 kHz = 45.44 kHz → k = 52.
    expect(stageRateFor(2_400_000, 28_000, 400)).toBeCloseTo(2_400_000 / 52, 6);
    // Never below the decoder's own rate.
    expect(stageRateFor(2_400_000, 0, 400, 2_000)).toBe(2_400_000 / 1200);
    // A capture narrower than the target is not decimated.
    expect(stageRateFor(300_000, 300_000, 20_000)).toBe(300_000);
  });

  it('checkChannels: max, duplicate and span refusals; a good set passes', () => {
    const e = { needs: ACARS };
    expect(checkChannels(e, [131_525_000, 131_725_000, 131_825_000])).toEqual({ ok: true });
    expect(checkChannels(e, [131_525_000])).toEqual({ ok: true });
    expect(checkChannels(e, [])).toEqual({ ok: false, reason: 'max' });
    expect(checkChannels(e, [1e8, 1.001e8, 1.002e8, 1.003e8, 1.0001e8])).toEqual({ ok: false, reason: 'max' });
    expect(checkChannels(e, [131_525_000, 131_525_000])).toEqual({ ok: false, reason: 'duplicate' });
    // 380 kHz apart + 20 kHz = 400 kHz fits; 381 does not.
    expect(checkChannels(e, [131_000_000, 131_380_000])).toEqual({ ok: true });
    expect(checkChannels(e, [131_000_000, 131_381_000])).toEqual({ ok: false, reason: 'span' });
    expect(checkChannels(e, [131_000_000, Number.NaN])).toEqual({ ok: false, reason: 'span' });
  });

  it('mergeChannelOutputs: rows of every channel in time order, newest last, keyed by channel, with freqHz; capped; stats summed + perChannel', () => {
    const r = (key, atMs, extra = {}) => Object.freeze({ key, atMs, text: key, ...extra });
    const a = { list: { rows: [r('a1', 10), r('a2', 30)], dropped: 1 } };
    const b = { list: { rows: [r('a1', 20, { freqHz: 131_825_000 })], dropped: 2 } };
    const parts = [
      { freqHz: 131_525_000, outside: false, output: a, stats: { messages: 2, blocks: 5 } },
      { freqHz: 131_825_000, outside: true, output: b, stats: { messages: 1, blocks: 1 } },
      { freqHz: 131_725_000, outside: false, output: null, stats: { messages: 0 } },
    ];
    const m = mergeChannelOutputs(parts, { maxRows: 10 });
    expect(m.list.rows.map(x => [x.key, x.atMs, x.freqHz])).toEqual([
      ['c0:a1', 10, 131_525_000], ['c1:a1', 20, 131_825_000], ['c0:a2', 30, 131_525_000],
    ]);
    expect(m.list.dropped).toBe(3);
    expect(m.stats.messages).toBe(3);
    expect(m.stats.blocks).toBe(6);
    expect(m.stats.perChannel.map(p => [p.freqHz, p.outside])).toEqual([[131_525_000, false], [131_825_000, true], [131_725_000, false]]);
    expect(Object.isFrozen(m) && Object.isFrozen(m.list.rows)).toBe(true);
    // The same row object for the same row (identity kept across merges).
    expect(mergeChannelOutputs(parts).list.rows[0]).toBe(m.list.rows[0]);
    const capped = mergeChannelOutputs(parts, { maxRows: 2 });
    expect(capped.list.rows.map(x => x.key)).toEqual(['c1:a1', 'c0:a2']);
    expect(capped.list.dropped).toBe(4);
  });
});

describe('WideStage is block-split invariant', () => {
  it('one long block and the same samples in uneven blocks give the same output (cadence and history across blocks)', () => {
    const n = 30_000;
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32) - 0.5;
    for (let i = 0; i < n; i++) { I[i] = rnd(); Q[i] = rnd(); }
    const opts = { sampleRate: 2_400_000, offsetHz: 37_000, targetHz: 150_000 };
    const one = new WideStage(opts);
    const a = one.process(I, Q);
    const whole = { I: Float32Array.from(a.I), Q: Float32Array.from(a.Q) };
    const split = new WideStage(opts);
    const gotI = [];
    const gotQ = [];
    for (let at = 0, k = 0; at < n; k++) {
      const len = Math.min(n - at, [1_000, 37, 4_096, 5, 9_999][k % 5]);
      const out = split.process(I.subarray(at, at + len), Q.subarray(at, at + len));
      gotI.push(...out.I);
      gotQ.push(...out.Q);
      at += len;
    }
    expect(gotI.length).toBe(whole.I.length);
    for (let i = 0; i < gotI.length; i++) {
      expect(Math.abs(gotI[i] - whole.I[i])).toBeLessThan(1e-4);
      expect(Math.abs(gotQ[i] - whole.Q[i])).toBeLessThan(1e-4);
    }
  });
});

describe('DecoderHost multi-channel runs', () => {
  it('one run, one stage, one sub-channel and one decoder per frequency, each told its own freqHz', async () => {
    const { host, multi, mod, runsOf } = setup();
    const freqs = [131_525_000, 131_725_000, 131_825_000];
    expect(await host.start(multi, { kind: 'freqs', freqsHz: freqs }, { x: 1 })).toEqual({ ok: true });
    expect(mod.made.map(d => d.settings.freqHz)).toEqual(freqs);
    expect(mod.made.every(d => d.settings.x === 1)).toBe(true);
    host.feedIq(block().I, block().Q, RATE, 131_675_000);
    const run = host.runMap.get('multi');
    expect(run.stage).toBeInstanceOf(WideStage);
    expect(run.stage.rate).toBe(600_000);
    expect(run.subs.map(s => s.freqHz)).toEqual(freqs);
    expect(run.subs.every(s => s.channel instanceof DecoderChannel)).toBe(true);
    expect(mod.made.map(d => d.fed)).toEqual([1, 1, 1]);
    // 600 kS/s → a CIC3 by 7 (≥ 4 × 20 kHz) → the DecoderChannel by 3.
    expect(mod.made[0].rates[0]).toBeCloseTo(600_000 / 21, 6);
    expect(runsOf()[0].target).toEqual({ kind: 'freqs', freqsHz: freqs });
    expect(runsOf()[0].channels).toEqual([
      { freqHz: 131_525_000, outside: false }, { freqHz: 131_725_000, outside: false }, { freqHz: 131_825_000, outside: false },
    ]);
  });

  it('the old { freqHz } target becomes one channel; a bad set is refused', async () => {
    const { host, multi, mod } = setup();
    expect(await host.start(multi, { kind: 'freq', freqHz: 131_550_000 })).toEqual({ ok: true });
    expect(host.runMap.get('multi').target).toEqual({ kind: 'freqs', freqsHz: [131_550_000] });
    expect(mod.made).toHaveLength(1);
    host.stop('multi');
    expect(await host.start(multi, { kind: 'freqs', freqsHz: [131e6, 132e6] })).toEqual({ ok: false, reason: 'span' });
    expect(host.active).toBe(false);
  });

  it('setRunChannels: add and remove keep the surviving decoders, rebuild the stage, refuse bad sets', async () => {
    const { host, multi, mod, runsOf } = setup();
    expect(host.setRunChannels('multi', [131_525_000])).toEqual({ ok: false, reason: 'notRunning' });
    await host.start(multi, { kind: 'freqs', freqsHz: [131_525_000, 131_725_000] });
    host.feedIq(block().I, block().Q, RATE, 131_675_000);
    const stage = host.runMap.get('multi').stage;
    const [first, second] = mod.made;
    expect(host.setRunChannels('multi', [131_725_000, 131_825_000])).toEqual({ ok: true });
    expect(first.disposed).toBe(true);
    expect(second.disposed).toBe(false);
    expect(mod.made).toHaveLength(3);
    expect(mod.made[2].settings.freqHz).toBe(131_825_000);
    host.feedIq(block().I, block().Q, RATE, 131_675_000);
    const run = host.runMap.get('multi');
    expect(run.stage).not.toBe(stage);
    expect(run.subs.map(s => s.decoder)).toEqual([second, mod.made[2]]);
    expect(second.fed).toBe(2);
    expect(runsOf()[0].target.freqsHz).toEqual([131_725_000, 131_825_000]);
    expect(host.setRunChannels('multi', [131_725_000, 131_725_000])).toEqual({ ok: false, reason: 'duplicate' });
    expect(host.setRunChannels('multi', [1, 2, 3, 4, 5].map(k => 131e6 + k * 1e4))).toEqual({ ok: false, reason: 'max' });
    expect(host.setRunChannels('multi', [131e6, 131.5e6])).toEqual({ ok: false, reason: 'span' });
    expect(run.subs).toHaveLength(2);
    host.stop('multi');
    expect(mod.made.every(d => d.disposed)).toBe(true);
  });

  it('setRunChannels while the run is still loading moves the group centre too (the stage is built round it)', async () => {
    const { host, multi } = setup();
    const started = host.start(multi, { kind: 'freqs', freqsHz: [131_525_000] });
    expect(host.multi).toBe(null);
    expect(host.setRunChannels('multi', [131_525_000, 131_825_000])).toEqual({ ok: true });
    await started;
    const run = host.runMap.get('multi');
    expect(run.subs.map(s => s.freqHz)).toEqual([131_525_000, 131_825_000]);
    expect(run.freqHz).toBe(131_675_000);
    host.stop('multi');
  });

  it('a run still loading already lists the channels it will have, so a channel added then joins the first one', async () => {
    const { host, multi, runsOf } = setup();
    const started = host.start(multi, { kind: 'freqs', freqsHz: [131_525_000] });
    expect(host.multi).toBe(null);
    expect(runsOf()[0].status).toBe('starting');
    expect(runsOf()[0].channels).toEqual([{ freqHz: 131_525_000, outside: false }]);
    // What the page does on "Adds a channel": the listed channels plus the new one.
    const listed = runsOf()[0].channels.map(c => c.freqHz);
    expect(host.setRunChannels('multi', [...listed, 131_825_000])).toEqual({ ok: true });
    expect(runsOf()[0].channels.map(c => c.freqHz)).toEqual([131_525_000, 131_825_000]);
    await started;
    expect(host.runMap.get('multi').subs.map(s => s.freqHz)).toEqual([131_525_000, 131_825_000]);
    expect(runsOf()[0].channels.map(c => c.freqHz)).toEqual([131_525_000, 131_825_000]);
    host.stop('multi');
  });

  it('per-channel feedability: a channel outside is not fed and marked; the run is outside only when all are, else partlyOutside', async () => {
    const { host, multi, mod, runsOf } = setup();
    await host.start(multi, { kind: 'freqs', freqsHz: [131_525_000, 131_825_000] });
    // A 480 kS/s capture centred on 131.575: 131.825 ± 10 kHz is outside.
    host.feedIq(block(3_200).I, block(3_200).Q, 480_000, 131_575_000);
    expect(mod.made.map(d => d.fed)).toEqual([1, 0]);
    let run = runsOf()[0];
    expect(run.status).toBe('listening');
    expect(run.reason).toBe('partlyOutside');
    expect(run.channels).toEqual([{ freqHz: 131_525_000, outside: false }, { freqHz: 131_825_000, outside: true }]);
    host.feedIq(block(3_200).I, block(3_200).Q, 480_000, 140e6);
    run = runsOf()[0];
    expect(run.status).toBe('outside');
    expect(mod.made.map(d => d.fed)).toEqual([1, 0]);
    host.feedIq(block().I, block().Q, RATE, 131_675_000);
    run = runsOf()[0];
    expect(run.status).toBe('listening');
    expect(run.reason).toBeUndefined();
    expect(mod.made.map(d => d.fed)).toEqual([2, 1]);
  });

  it('a capture rate change rebuilds the stage rate; settings go to every decoder with its own freqHz; the merged view publishes', async () => {
    const { host, multi, mod, emit } = setup();
    await host.start(multi, { kind: 'freqs', freqsHz: [131_525_000, 131_825_000] });
    host.feedIq(block().I, block().Q, RATE, 131_675_000);
    expect(host.runMap.get('multi').stage.rate).toBe(600_000);
    host.feedIq(block().I, block().Q, 2_048_000, 131_675_000);
    expect(host.runMap.get('multi').stage.rate).toBe(512_000);
    host.setSettings('multi', { y: 2, freqHz: 1 });
    expect(mod.made.map(d => d.settings)).toEqual([{ y: 2, freqHz: 131_525_000 }, { y: 2, freqHz: 131_825_000 }]);
    mod.made[1].view = Object.freeze({ list: Object.freeze({ rows: Object.freeze([Object.freeze({ key: 'a1', atMs: 5, text: 'hi' })]), dropped: 0 }) });
    mod.made[1].messages = 1;
    host.endBlock(1_000);
    const out = emit.mock.calls.filter(([e]) => e === 'sdrDecoder:multi').at(-1)[1];
    expect(out.legalClass).toBe('L1');
    expect(out.view.list.rows.map(r => [r.key, r.freqHz])).toEqual([['c1:a1', 131_825_000]]);
    expect(out.view.stats.perChannel).toHaveLength(2);
    expect(host.runs()[0].status).toBe('decoding');
  });
});

describe('the shared stage holds what folds onto a channel down', () => {
  it('a tone where the stage folds it onto the outermost channel reads ≥ 25 dB below the same tone on the channel (measured 27.3 dB)', async () => {
    const power = async toneHz => {
      let acc = 0;
      let count = 0;
      const mod = { createDecoder: () => ({
        process: b => { if (count++ > 20) for (let i = 0; i < b.I.length; i++) acc += b.I[i] * b.I[i] + b.Q[i] * b.Q[i]; },
        snapshot: () => null, stats: () => ({ messages: 0 }), setSettings() {}, reset() {}, dispose() {},
      }) };
      const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit: () => {} });
      await host.start(entry('m', ACARS, async () => mod), { kind: 'freqs', freqsHz: [131_525_000, 131_825_000] });
      const centre = 131_675_000;
      const n = BLOCK;
      const I = new Float32Array(n);
      const Q = new Float32Array(n);
      for (let b = 0; b < 60; b++) {
        for (let t = 0; t < n; t++) {
          const ph = (2 * Math.PI * (toneHz - centre) * (b * n + t)) / RATE;
          I[t] = Math.cos(ph);
          Q[t] = Math.sin(ph);
        }
        host.feedIq(I, Q, RATE, centre);
      }
      return acc;
    };
    // Stage 600 kS/s round 131.675 MHz: 131.225 MHz (−450 kHz) folds onto 131.825 (+150 kHz).
    const wanted = await power(131_825_000);
    const image = await power(131_225_000);
    expect(10 * Math.log10(wanted / image)).toBeGreaterThanOrEqual(25);
  }, 60_000);
});

describe('multi-channel: idle and single-channel', () => {
  it('an entry without needs.channels builds exactly its one DecoderChannel and no stage (positive control: a 2-channel run builds a stage and 2)', async () => {
    const count = () => {
      const original = DecoderChannel.prototype.buildDecimation;
      const spy = vi.spyOn(DecoderChannel.prototype, 'buildDecimation').mockImplementation(function build() { return original.call(this); });
      return spy;
    };
    const { host, mod } = setup();
    const single = entry('single', { tap: 'iq', rateHz: 24_000, bwHz: 20_000 }, async () => mod);
    await host.start(single, { kind: 'freq', freqHz: 131_525_000 });
    const spy = count();
    for (let i = 0; i < 4; i++) host.feedIq(block().I, block().Q, RATE, 131_675_000);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(host.runMap.get('single').stage ?? null).toBeNull();
    expect(host.runMap.get('single').subs ?? null).toBeNull();
    spy.mockClear();
    const other = setup();
    await other.host.start(other.multi, { kind: 'freqs', freqsHz: [131_525_000, 131_825_000] });
    for (let i = 0; i < 4; i++) other.host.feedIq(block().I, block().Q, RATE, 131_675_000);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(other.host.runMap.get('multi').stage).toBeInstanceOf(WideStage);
    // One channel needs no stage: its sub-channel reads the capture.
    await other.host.setRunChannels('multi', [131_525_000]);
    other.host.feedIq(block().I, block().Q, RATE, 131_675_000);
    expect(other.host.runMap.get('multi').stage).toBeNull();
  });

  it('a multi entry on one channel costs ≤ 1.1× the single-channel path on the same capture', async () => {
    const signal = acarsIq({ hex: [acarsBlock({ reg: 'SP-LAA', label: 'H1', blockId: '0', text: 'B34 ' }).hex], periodMs: 450, offsetMs: 30, seconds: 1, rate: RATE, cnDb: 30, seed: 3, offsetHz: -150_000 });
    const decoders = { createDecoder: opts => createAcars(opts) };
    const run = async (needs, target) => {
      const host = new DecoderHost({ now: () => 0, wallNow: () => 1_800_000_000_000, emit: () => {} });
      await host.start(entry('acars', needs, async () => decoders), target);
      return () => blocks(signal, (I, Q) => host.feedIq(I, Q, RATE, 131_675_000));
    };
    const single = await run({ tap: 'iq', rateHz: 24_000, bwHz: 20_000 }, { kind: 'freq', freqHz: 131_525_000 });
    const multi = await run(ACARS, { kind: 'freqs', freqsHz: [131_525_000] });
    const ratio = bestRatio(multi, single);
    globalThis.__budgets = { ...globalThis.__budgets, B34: ratio };
    expect(ratio).toBeLessThanOrEqual(1.1);
  }, 120_000);
});

describe('acars on three channels in one run', () => {
  const centre = 131_675_000;
  const freqs = [131_525_000, 131_725_000, 131_825_000];
  const signal = { I: new Float32Array(RATE), Q: new Float32Array(RATE) };
  freqs.forEach((hz, k) => {
    const list = [0, 1].map(b => acarsBlock({ reg: `SP-LB${k}`, label: 'H1', blockId: String(b), text: `B35 CHANNEL ${k} `.repeat(3) }).hex);
    const one = acarsIq({ hex: list, periodMs: 450, offsetMs: 30 + 90 * k, seconds: 1, rate: RATE, cnDb: k === 0 ? 15 : Infinity, seed: 21 + k, offsetHz: hz - centre });
    for (let i = 0; i < RATE; i++) {
      signal.I[i] += one.I[i];
      signal.Q[i] += one.Q[i];
    }
  });
  const blockKeys = d => d.snapshot()?.list.rows.map(r => `${r.reg}|${r.blockId}|${r.text}|${r.bcsOk}`).sort() ?? [];

  it('the multi run decodes the same blocks as three single runs (15 dB), each row carrying its channel', async () => {
    const singles = freqs.map(hz => ({ channel: new DecoderChannel({ sampleRate: RATE, offsetHz: hz - centre, outRateHz: 24_000, bwHz: 20_000 }), decoder: createAcars({ rateHz: 24_000, settings: { freqHz: hz }, now: () => 0 }) }));
    let at = 1_800_000_000_000;
    blocks(signal, (I, Q) => {
      for (const s of singles) {
        const out = s.channel.process(I, Q);
        s.decoder.process({ I: out.I, Q: out.Q, rate: out.rate }, out.rate, at);
      }
      at += BLOCK / (RATE / 1000);
    });
    const made = [];
    const mod = { createDecoder: opts => { const d = createAcars(opts); made.push(d); return d; } };
    let clock = 1_800_000_000_000;
    const host = new DecoderHost({ now: () => 0, wallNow: () => clock, emit: () => {} });
    await host.start(entry('acars', ACARS, async () => mod), { kind: 'freqs', freqsHz: freqs });
    blocks(signal, (I, Q) => {
      host.feedIq(I, Q, RATE, centre);
      clock += BLOCK / (RATE / 1000);
    });
    expect(singles.map(s => s.decoder.stats().blocks)).toEqual([2, 2, 2]);
    expect(made.map(blockKeys)).toEqual(singles.map(s => blockKeys(s.decoder)));
    host.endBlock(10_000);
    const view = host.output('acars').view;
    expect(view.list.rows).toHaveLength(6);
    expect(new Set(view.list.rows.map(r => r.freqHz))).toEqual(new Set(freqs));
  }, 60_000);

  it('≤ 0.6× of one NFM VfoChannel on the main thread (stage + 3 sub-channels + 3 decoders)', async () => {
    const baseline = nfmBaseline({ signal });
    let host;
    let made;
    const mix = () => {
      made = [];
      const mod = { createDecoder: opts => { const d = createAcars(opts); made.push(d); return d; } };
      host = new DecoderHost({ now: () => 0, wallNow: () => 1_800_000_000_000, emit: () => {} });
      // load() resolves synchronously enough for a timing pass: started before.
      return mod;
    };
    const runs = [];
    for (let i = 0; i < 9; i++) {
      const mod = mix();
      await host.start(entry('acars', ACARS, async () => mod), { kind: 'freqs', freqsHz: freqs });
      runs.push({ host, made });
    }
    let k = 0;
    const ratio = bestRatio(() => {
      const r = runs[Math.min(k++, runs.length - 1)];
      blocks(signal, (I, Q) => r.host.feedIq(I, Q, RATE, centre));
    }, baseline, { tries: 1, runs: 5, warmup: 2 });
    globalThis.__budgets = { ...globalThis.__budgets, B35: ratio };
    // Positive control: the timed passes decoded on every channel.
    expect(runs[0].made.map(d => d.stats().blocks)).toEqual([2, 2, 2]);
    expect(ratio).toBeLessThanOrEqual(0.6);
  }, 180_000);
});
