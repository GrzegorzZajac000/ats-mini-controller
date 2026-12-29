// App code (not a port). The capture tap: DecoderHost#wantsCapture / feedCapture. Magnitude of the
// corrected capture block into one buffer per run; `rate` below the
// entry's minCaptureRateHz, `outside` past fixedHz ± bwHz/2; zero work and
// zero allocations without a capture run (positive control with one); the
// active tap's cost, magnitude plus the worker transport, against one NFM
// VfoChannel.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { createWorkerTransport } from '@/sdr/decoders/transport.js';
import { BLOCK, bestRatio, blocks, captureSecond, countAllocations, nfmBaseline } from './helpers/decoderBudget.js';

let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const RATE = 2_400_000;
const FIXED = 1_090_000_000;

function recorder() {
  const seen = [];
  return {
    seen,
    module: {
      createDecoder: () => ({
        process(block, rateHz, atMs) { seen.push({ block, copy: Float32Array.from(block), rateHz, atMs }); },
        snapshot: () => null,
        stats: () => ({ messages: 0 }),
        setSettings() {},
        reset() {},
        dispose() {},
      }),
    },
  };
}

const capture = (module, extra = {}) => Object.freeze({
  id: 'cap', family: 'test', titleKey: 'cap', legalClass: 'L0', runsIn: 'main', views: ['list'], exports: [],
  needs: { tap: 'capture', rateHz: RATE, minCaptureRateHz: 2_000_000, fixedHz: FIXED, bwHz: 1_600_000 },
  load: async () => module, ...extra,
});
const audio = module => Object.freeze({
  id: 'aud', family: 'test', titleKey: 'aud', legalClass: 'L0', runsIn: 'main', views: ['list'], exports: [],
  needs: { tap: 'audio', rateHz: 48_000 }, load: async () => module,
});

function host() {
  const emit = vi.fn();
  const h = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit });
  return { h, emit, runs: () => h.runs() };
}

describe('wantsCapture and feedCapture', () => {
  it('wantsCapture only with a capture run; stop and stopAll take it back', async () => {
    const { h } = host();
    const rec = recorder();
    expect(h.wantsCapture()).toBe(false);
    await h.start(audio(rec.module), { kind: 'vfo', vfoId: 'A' });
    expect(h.wantsCapture()).toBe(false);
    await h.start(capture(rec.module), { kind: 'freq', freqHz: FIXED });
    expect(h.wantsCapture()).toBe(true);
    h.stop('cap');
    expect(h.wantsCapture()).toBe(false);
    await h.start(capture(rec.module), { kind: 'freq', freqHz: FIXED });
    h.stopAll('lost');
    expect(h.wantsCapture()).toBe(false);
  });

  it('feeds sqrt(I² + Q²) at the capture rate, in one buffer reused block after block, freed on stop', async () => {
    const { h } = host();
    const rec = recorder();
    await h.start(capture(rec.module), { kind: 'freq', freqHz: 999 });
    const run = h.runMap.get('cap');
    expect(run.freqHz).toBe(FIXED);
    const I = Float32Array.from([0.6, -0.3, 0, 1, -1, 0.25]);
    const Q = Float32Array.from([0.8, 0.4, 0, 0, 0, -0.25]);
    h.feedCapture(I, Q, RATE, FIXED);
    h.feedCapture(I, Q, RATE, FIXED + 300_000);
    expect(rec.seen).toHaveLength(2);
    const want = [1, 0.5, 0, 1, 1, Math.hypot(0.25, 0.25)];
    for (let i = 0; i < want.length; i++) expect(rec.seen[0].copy[i]).toBeCloseTo(want[i], 6);
    expect(rec.seen[0].rateHz).toBe(RATE);
    expect(rec.seen[0].atMs).toBe(1_700_000_000_000);
    expect(rec.seen[1].block).toBe(rec.seen[0].block);
    // The inputs are read, never written.
    expect(Array.from(I)).toEqual(Array.from(Float32Array.from([0.6, -0.3, 0, 1, -1, 0.25])));
    // A shorter block: a view of the same buffer; a longer one grows it once.
    h.feedCapture(I.subarray(0, 4), Q.subarray(0, 4), RATE, FIXED);
    expect(rec.seen[2].block.length).toBe(4);
    expect(rec.seen[2].block.buffer).toBe(rec.seen[0].block.buffer);
    h.stop('cap');
    expect(run.mag).toBeNull();
    expect(run.magView).toBeNull();
  });

  it("below minCaptureRateHz: unsupported with reason 'rate', not fed; back at a good rate it is fed again", async () => {
    const { h, runs } = host();
    const rec = recorder();
    await h.start(capture(rec.module), { kind: 'freq', freqHz: FIXED });
    const I = new Float32Array(64);
    h.feedCapture(I, I, 1_920_000, FIXED);
    expect(rec.seen).toHaveLength(0);
    expect(runs()[0]).toMatchObject({ status: 'unsupported', reason: 'rate' });
    h.feedCapture(I, I, 2_048_000, FIXED);
    expect(rec.seen).toHaveLength(1);
    expect(runs()[0].status).toBe('listening');
    expect(runs()[0].reason).toBeUndefined();
  });

  it('outside past fixedHz ± bwHz/2 (±400 kHz holds at 2.4 MS/s, ±200 kHz at 2.0 MS/s); back inside it is fed', async () => {
    const { h, runs } = host();
    const rec = recorder();
    await h.start(capture(rec.module), { kind: 'freq', freqHz: FIXED });
    const I = new Float32Array(64);
    h.feedCapture(I, I, RATE, FIXED - 400_000);
    h.feedCapture(I, I, RATE, FIXED + 400_000);
    h.feedCapture(I, I, 2_000_000, FIXED + 200_000);
    expect(rec.seen).toHaveLength(3);
    h.feedCapture(I, I, RATE, FIXED + 400_001);
    expect(rec.seen).toHaveLength(3);
    expect(runs()[0].status).toBe('outside');
    h.feedCapture(I, I, 2_000_000, FIXED - 200_001);
    expect(rec.seen).toHaveLength(3);
    h.feedCapture(I, I, RATE, FIXED);
    expect(rec.seen).toHaveLength(4);
    expect(runs()[0].status).toBe('listening');
  });

  it('a decoder that throws fails the run once; it is not fed again', async () => {
    const { h, runs } = host();
    let calls = 0;
    const throwing = { createDecoder: () => ({ process() { calls += 1; throw new Error('boom'); }, snapshot: () => null, stats: () => ({ messages: 0 }), setSettings() {}, reset() {}, dispose() {} }) };
    await h.start(capture(throwing), { kind: 'freq', freqHz: FIXED });
    const I = new Float32Array(16);
    h.feedCapture(I, I, RATE, FIXED);
    h.feedCapture(I, I, RATE, FIXED);
    expect(calls).toBe(1);
    expect(runs()[0]).toMatchObject({ status: 'error', reason: 'failed' });
  });
});

/** A Worker double that hands every block straight back (as the runtime does after process). */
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
      for (const fn of listeners) fn({ data: { type: 'return', I: msg.I } });
    },
  };
  return worker;
}

describe('no capture run is zero work and zero allocations', () => {
  it('idle (an audio run only): feedCapture is never reached by the service gate and allocates nothing; one capture run (positive control) is fed', async () => {
    const { h } = host();
    const rec = recorder();
    await h.start(audio(rec.module), { kind: 'vfo', vfoId: 'A' });
    const signal = captureSecond({ rate: RATE, seconds: (BLOCK * 20) / RATE });
    // The service's gate (SdrService#handleSamples): feedCapture only while wantsCapture().
    const gate = (I, Q) => { if (h.wantsCapture()) h.feedCapture(I, Q, RATE, FIXED); };
    const spy = vi.spyOn(h, 'feedCapture');
    expect(countAllocations(() => blocks(signal, gate))).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    await h.start(capture(rec.module), { kind: 'freq', freqHz: FIXED });
    blocks(signal, gate);
    expect(spy).toHaveBeenCalledTimes(20);
    expect(rec.seen).toHaveLength(20);
  });

  it('active and warm: the magnitude buffer and the worker ring allocate nothing per block', async () => {
    const worker = echoWorker();
    const entry = capture({}, { runsIn: 'worker' });
    const createTransport = async () => ({ transport: createWorkerTransport({ worker, tap: 'capture', rateHz: RATE, ring: 4, minSamples: 65_536 }), runsIn: 'worker' });
    const h2 = new DecoderHost({ now: () => 0, wallNow: () => 0, emit: () => {}, createTransport });
    await h2.start(entry, { kind: 'freq', freqHz: FIXED });
    const signal = captureSecond({ rate: RATE, seconds: (BLOCK * 40) / RATE });
    blocks(signal, (I, Q) => h2.feedCapture(I, Q, RATE, FIXED));
    const before = worker.posted;
    expect(countAllocations(() => blocks(signal, (I, Q) => h2.feedCapture(I, Q, RATE, FIXED)))).toBe(0);
    expect(worker.posted).toBeGreaterThan(before);
  });
});

describe('the active capture tap, magnitude plus the worker transport', () => {
  it('costs at most 0.15× of one NFM VfoChannel at 2.4 MS/s', async () => {
    const signal = captureSecond({ rate: RATE });
    const worker = echoWorker();
    const createTransport = async () => ({ transport: createWorkerTransport({ worker, tap: 'capture', rateHz: RATE, ring: 4, minSamples: 65_536 }), runsIn: 'worker' });
    const h = new DecoderHost({ now: () => 0, wallNow: () => 0, emit: () => {}, createTransport });
    await h.start(capture({}, { runsIn: 'worker' }), { kind: 'freq', freqHz: FIXED });
    const tap = () => blocks(signal, (I, Q) => h.feedCapture(I, Q, RATE, FIXED));
    const ratio = bestRatio(tap, nfmBaseline({ rate: RATE, signal }));
    process.stdout.write(`capture tap: ${ratio.toFixed(4)}×\n`);
    expect(ratio).toBeLessThanOrEqual(0.15);
  });
});
