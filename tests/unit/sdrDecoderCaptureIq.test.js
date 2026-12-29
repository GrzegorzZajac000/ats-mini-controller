// App code (not a port). The captureIq tap: DecoderHost#wantsCaptureIq / feedCaptureIq. The corrected
// complex capture block goes to the run's (Worker) transport as it is,
// only at exactly the entry's rate and with its target inside the capture;
// `{ type: 'capture', rateHz, centreHz }` rides transport.control() with
// the first block and whenever either changes; without Workers the run is
// listed `unsupported` (reason `worker`) and nothing decodes on main. The
// main-thread cost (the copy into the transport's slots) against one NFM
// VfoChannel.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { createWorkerTransport } from '@/sdr/decoders/transport.js';
import { BLOCK, bestRatio, blocks, captureSecond, countAllocations, nfmBaseline } from './helpers/decoderBudget.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';
import { describeDecoderContract } from '../contract/decoder.contract.js';

let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const RATE = 2_048_000;
const CENTRE = 200_000_000;
const TARGET = 200_100_000;

const ciq = (module = {}, extra = {}) => Object.freeze({
  id: 'ciq', family: 'test', titleKey: 'ciq', legalClass: 'L0', runsIn: 'worker', views: ['table'], exports: [],
  needs: { tap: 'captureIq', rateHz: RATE, bwHz: 1_536_000 }, load: async () => module, ...extra,
});

/** A transport double: every feed and control in order. */
function fakeTransport() {
  const calls = [];
  return {
    calls,
    transport: {
      kind: 'worker',
      feed: (block, rateHz, atMs) => calls.push({ type: 'feed', block, I: block.I, Q: block.Q, rateHz, atMs }),
      control: msg => calls.push({ type: 'control', msg }),
      tick() {}, snapshot: () => null, stats: () => ({ messages: 0, drops: 0 }), setSettings() {}, reset() {}, dispose() {},
    },
  };
}

function host(createTransport) {
  const emit = vi.fn();
  const h = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit, ...(createTransport ? { createTransport } : {}) });
  return { h, emit, runs: () => h.runs() };
}

describe('wantsCaptureIq and feedCaptureIq', () => {
  it('wantsCaptureIq only with a captureIq run; stop and stopAll take it back', async () => {
    const fake = fakeTransport();
    const { h } = host(async () => ({ transport: fake.transport, runsIn: 'worker' }));
    expect(h.wantsCaptureIq()).toBe(false);
    await h.start(ciq(), { kind: 'freq', freqHz: TARGET });
    expect(h.wantsCaptureIq()).toBe(true);
    // The magnitude tap is another thing.
    expect(h.wantsCapture()).toBe(false);
    h.stop('ciq');
    expect(h.wantsCaptureIq()).toBe(false);
    await h.start(ciq(), { kind: 'freq', freqHz: TARGET });
    h.stopAll('teardown');
    expect(h.wantsCaptureIq()).toBe(false);
  });

  it('hands the borrowed block on as { I, Q } at its rate, with the capture control first and again only on a change', async () => {
    const fake = fakeTransport();
    const { h, runs } = host(async () => ({ transport: fake.transport, runsIn: 'worker' }));
    await h.start(ciq(), { kind: 'freq', freqHz: TARGET });
    const I = new Float32Array(BLOCK).fill(0.25);
    const Q = new Float32Array(BLOCK).fill(-0.5);
    h.feedCaptureIq(I, Q, RATE, CENTRE);
    h.feedCaptureIq(I, Q, RATE, CENTRE);
    h.feedCaptureIq(I, Q, RATE, CENTRE + 50_000);
    expect(fake.calls.map(c => c.type)).toEqual(['control', 'feed', 'feed', 'control', 'feed']);
    expect(fake.calls[0].msg).toEqual({ type: 'capture', rateHz: RATE, centreHz: CENTRE });
    expect(fake.calls[3].msg).toEqual({ type: 'capture', rateHz: RATE, centreHz: CENTRE + 50_000 });
    const feed = fake.calls[1];
    expect(feed.I).toBe(I);
    expect(feed.Q).toBe(Q);
    expect(feed.rateHz).toBe(RATE);
    expect(feed.atMs).toBe(1_700_000_000_000);
    expect(I[0]).toBe(0.25);
    expect(runs()[0]).toMatchObject({ status: 'listening', tap: 'captureIq', rateHz: RATE, target: { kind: 'freq', freqHz: TARGET } });
  });

  it('only at the exact rate (< 1 Hz off): another rate is `unsupported` (reason rate) and not fed, until the rate is back', async () => {
    const fake = fakeTransport();
    const { h, runs } = host(async () => ({ transport: fake.transport, runsIn: 'worker' }));
    await h.start(ciq(), { kind: 'freq', freqHz: TARGET });
    const I = new Float32Array(64);
    h.feedCaptureIq(I, I, 2_400_000, CENTRE);
    h.feedCaptureIq(I, I, RATE + 1, CENTRE);
    expect(fake.calls).toEqual([]);
    expect(runs()[0]).toMatchObject({ status: 'unsupported', reason: 'rate' });
    h.feedCaptureIq(I, I, RATE + 0.5, CENTRE);
    expect(fake.calls.map(c => c.type)).toEqual(['control', 'feed']);
    expect(runs()[0].status).toBe('listening');
  });

  it('outside when |target − centre| + bw/2 passes rate/2 (not fed), back when the capture holds it again', async () => {
    const fake = fakeTransport();
    const { h, runs } = host(async () => ({ transport: fake.transport, runsIn: 'worker' }));
    await h.start(ciq(), { kind: 'freq', freqHz: TARGET });
    const I = new Float32Array(64);
    // 256 kHz is the most the target may sit off at 2.048 MS/s with 1.536 MHz.
    h.feedCaptureIq(I, I, RATE, TARGET - 256_001);
    expect(fake.calls).toEqual([]);
    expect(runs()[0].status).toBe('outside');
    h.feedCaptureIq(I, I, RATE, TARGET - 256_000);
    expect(fake.calls.map(c => c.type)).toEqual(['control', 'feed']);
    expect(runs()[0].status).toBe('listening');
  });

  it('without Workers the run is listed `unsupported` (reason worker), resolves ok and is never fed; nothing runs on main', async () => {
    vi.stubGlobal('Worker', undefined);
    const createWorker = vi.fn();
    const createDecoder = vi.fn();
    const { h, runs } = host();
    const result = await h.start(ciq({ createWorker, createDecoder, workerTransport: { ring: 4, minSamples: 131_072 } }), { kind: 'freq', freqHz: TARGET });
    expect(result).toEqual({ ok: true });
    expect(runs()[0]).toMatchObject({ status: 'unsupported', reason: 'worker', runsIn: 'worker' });
    expect(createWorker).not.toHaveBeenCalled();
    expect(createDecoder).not.toHaveBeenCalled();
    h.feedCaptureIq(new Float32Array(8), new Float32Array(8), RATE, CENTRE);
    h.endBlock(1000);
    expect(runs()[0].status).toBe('unsupported');
    expect(h.stop('ciq')).toBe(true);
    // Positive control: with Workers, the module's createWorker is used.
    const pair = createFakeWorkerPair();
    vi.stubGlobal('Worker', function Worker() {});
    const createWorker2 = vi.fn(() => pair.worker);
    await h.start(ciq({ createWorker: createWorker2, workerTransport: { ring: 4, minSamples: 131_072 } }), { kind: 'freq', freqHz: TARGET });
    expect(createWorker2).toHaveBeenCalledTimes(1);
    expect(runs()[0]).toMatchObject({ status: 'listening', runsIn: 'worker' });
    expect(pair.posted[0]).toMatchObject({ type: 'init', tap: 'captureIq', rateHz: RATE });
  });
});

describe('captureIq through the real worker transport (equivalence)', () => {
  it('the worker gets the capture blocks bit for bit as I/Q slots, and each capture control rides the block it applies to', async () => {
    const pair = createFakeWorkerPair();
    const seen = [];
    pair.self.addEventListener('message', ({ data }) => {
      if (data.type !== 'block') return;
      seen.push({ I: Float32Array.from(data.I.subarray(0, data.length)), Q: Float32Array.from(data.Q.subarray(0, data.length)), ctl: data.ctl ?? null });
      pair.self.postMessage({ type: 'return', I: data.I, Q: data.Q }, [data.I.buffer, data.Q.buffer]);
    });
    const createTransport = async () => ({ transport: createWorkerTransport({ worker: pair.worker, tap: 'captureIq', rateHz: RATE, ring: 4, minSamples: 131_072 }), runsIn: 'worker' });
    const { h } = host(createTransport);
    await h.start(ciq(), { kind: 'freq', freqHz: TARGET });
    const signal = captureSecond({ rate: RATE, seconds: (BLOCK * 28) / RATE, tones: [{ offsetHz: 100_000, dbfs: -20 }] });
    let b = 0;
    blocks(signal, (I, Q) => {
      // The capture moves before block 12.
      h.feedCaptureIq(I, Q, RATE, b < 12 ? CENTRE : CENTRE + 25_000);
      b += 1;
      pair.flush();
    });
    pair.flush();
    const I = new Float32Array(seen.reduce((n, s) => n + s.I.length, 0));
    const Q = new Float32Array(I.length);
    let at = 0;
    for (const s of seen) { I.set(s.I, at); Q.set(s.Q, at); at += s.I.length; }
    // 28 blocks gathered to ≥ 131 072 samples (8 blocks) a slot: blocks
    // 0–7, then 8–11 (the change at block 12 flushes the open slot:
    // control() does), 12–19 and 20–27.
    expect(seen.map(s => s.I.length / BLOCK)).toEqual([8, 4, 8, 8]);
    expect(I).toEqual(signal.I);
    expect(Q).toEqual(signal.Q);
    const withCtl = seen.map((s, i) => [i, s.ctl]).filter(([, c]) => c);
    expect(withCtl[0]).toEqual([0, [{ type: 'capture', rateHz: RATE, centreHz: CENTRE }]]);
    expect(withCtl).toHaveLength(2);
    // The second control is on the slot that starts with block 12's first sample.
    const [slot, ctl] = withCtl[1];
    const startOf = seen.slice(0, slot).reduce((n, s) => n + s.I.length, 0);
    expect(startOf).toBe(BLOCK * 12);
    expect(ctl).toEqual([{ type: 'capture', rateHz: RATE, centreHz: CENTRE + 25_000 }]);
  });
});

/** A Worker double that hands every block straight back (I and Q). */
function echoWorker() {
  const listeners = new Set();
  const worker = {
    posted: 0,
    addEventListener: (type, fn) => { if (type === 'message') listeners.add(fn); },
    removeEventListener: (type, fn) => listeners.delete(fn),
    terminate() {},
    postMessage(msg) {
      if (msg?.type !== 'block') return;
      worker.posted += 1;
      for (const fn of listeners) fn({ data: { type: 'return', I: msg.I, Q: msg.Q } });
    },
  };
  return worker;
}

describe('the captureIq tap on the main thread', () => {
  const start = async () => {
    const worker = echoWorker();
    const createTransport = async () => ({ transport: createWorkerTransport({ worker, tap: 'captureIq', rateHz: RATE, ring: 4, minSamples: 131_072 }), runsIn: 'worker' });
    const h = new DecoderHost({ now: () => 0, wallNow: () => 0, emit: () => {}, createTransport });
    await h.start(ciq(), { kind: 'freq', freqHz: TARGET });
    return { h, worker };
  };

  it('no captureIq run: the service gate never calls it (zero work); warm, the slots allocate nothing per block', async () => {
    const { h, worker } = await start();
    const idle = new DecoderHost({ now: () => 0, wallNow: () => 0, emit: () => {} });
    const spy = vi.spyOn(idle, 'feedCaptureIq');
    const signal = captureSecond({ rate: RATE, seconds: (BLOCK * 40) / RATE });
    const gate = target => (I, Q) => { if (target.wantsCaptureIq()) target.feedCaptureIq(I, Q, RATE, CENTRE); };
    expect(countAllocations(() => blocks(signal, gate(idle)))).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    blocks(signal, gate(h));
    const before = worker.posted;
    expect(countAllocations(() => blocks(signal, gate(h)))).toBe(0);
    expect(worker.posted).toBeGreaterThan(before);
  });

  it('costs at most 0.08× of one NFM VfoChannel (2.4 MS/s), at 2.048 MS/s with 131 072-sample slots', async () => {
    const { h } = await start();
    const signal = captureSecond({ rate: RATE });
    const tap = () => blocks(signal, (I, Q) => h.feedCaptureIq(I, Q, RATE, CENTRE));
    const ratio = bestRatio(tap, nfmBaseline());
    process.stdout.write(`captureIq tap: ${ratio.toFixed(4)}×\n`);
    expect(ratio).toBeLessThanOrEqual(0.08);
  });
});

// The contract's captureIq case on a toy captureIq decoder (it counts 1000-sample
// stretches whose I is mostly above 0.5, across block borders, and keeps
// the capture it was told), so the case itself is exercised before DAB.
function toyCaptureIqModule() {
  return {
    createDecoder: () => {
      let messages = 0;
      let run = 0;
      let centre = null;
      let rows = [];
      let view = null;
      const make = () => { view = Object.freeze({ table: { rows: Object.freeze([...rows]) }, nowPlaying: Object.freeze({ serviceId: 0, label: '', dls: '', codec: 'aac', sampleRateHz: 48_000, sbr: false, ps: false, status: 'buffering' }) }); };
      make();
      return {
        control(msg) { if (msg?.type === 'capture') centre = msg.centreHz; },
        process(block, rateHz, atMs) {
          if (centre === null) throw new Error('no capture control');
          for (let i = 0; i < block.I.length; i++) {
            run = block.I[i] > 0.5 ? run + 1 : 0;
            if (run === 1000) { messages += 1; rows.push({ atMs, n: messages }); make(); }
          }
        },
        snapshot: () => view,
        stats: () => ({ messages }),
        setSettings() {},
        reset() { run = 0; rows = []; make(); },
        dispose() {},
      };
    },
  };
}

describeDecoderContract('toy captureIq', {
  entry: ciq({}, { views: ['table', 'audio'] }),
  load: async () => toyCaptureIqModule(),
  rateHz: RATE,
  centreHz: CENTRE,
  decodes: true,
  blocks: () => Array.from({ length: 6 }, (_, b) => {
    const I = new Float32Array(BLOCK).fill(b % 2 ? 0.9 : 0.1);
    return { I, Q: new Float32Array(BLOCK) };
  }),
});
