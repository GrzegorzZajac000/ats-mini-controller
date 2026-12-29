// App code (not a port). Multi-channel runs in a Worker. The same 3-channel ACARS-shaped
// synthetic run through the multi-channel path on the main thread and through the multi-channel worker
// runtime (Node-hosted, behind the real worker transport) gives identical
// decoder input blocks; the main side's cost is the hand-off only; a failed
// run frees its scratch buffers on both sides.
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync } from 'node:fs';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { createWorkerTransport } from '@/sdr/decoders/transport.js';
import { createMultiRuntime, runMultiWorker } from '@/sdr/decoders/worker/multiRuntime.js';
import { BLOCK, blocks, captureSecond, medianRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => {
  if (process.env.SDR_BUDGET_OUT && globalThis.__budgets) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify(globalThis.__budgets)}\n`);
});

const RATE = 2_400_000;
const CENTRE = 131_675_000;
const FREQS = Object.freeze([131_525_000, 131_725_000, 131_825_000]);
const NEEDS = Object.freeze({ tap: 'iq', rateHz: 24_000, bwHz: 20_000, channels: Object.freeze({ max: 4, spanHz: 400_000 }) });

/** A decoder factory that records a copy of every block it is given, per frequency. */
function recorder({ throwAt = Infinity } = {}) {
  const fed = new Map();
  let calls = 0;
  const createDecoder = ({ settings }) => {
    const list = [];
    fed.set(settings.freqHz, list);
    return {
      process(block, rate) {
        calls += 1;
        if (calls >= throwAt) throw new Error('decoder broke');
        list.push({ I: Float32Array.from(block.I), Q: Float32Array.from(block.Q), rate });
      },
      snapshot: () => (list.length ? { list: { rows: [{ atMs: list.length, text: `${settings.freqHz}` }] } } : null),
      stats: () => ({ messages: list.length }),
      setSettings() {},
      reset() {},
      dispose() {},
    };
  };
  return { fed, createDecoder };
}

const entry = (runsIn, load) => Object.freeze({ id: 'mw', family: 'test', titleKey: 'mw', legalClass: 'L0', needs: NEEDS, runsIn, views: ['list'], exports: [], load });
const signal = () => captureSecond({ rate: RATE, seconds: 0.2, tones: FREQS.map(hz => ({ offsetHz: hz - CENTRE, dbfs: -30 })) });

async function mainRun(sig) {
  const rec = recorder();
  const host = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit() {} });
  expect(await host.start(entry('main', async () => ({ createDecoder: rec.createDecoder })), { kind: 'freqs', freqsHz: FREQS })).toEqual({ ok: true });
  blocks(sig, (I, Q) => host.feedIq(I, Q, RATE, CENTRE));
  return rec.fed;
}

async function workerRun(sig, { minSamples = 0, ring = 4 } = {}) {
  vi.stubGlobal('Worker', function Worker() {});
  const rec = recorder();
  const pair = createFakeWorkerPair({ auto: true });
  runMultiWorker(pair.self, rec.createDecoder);
  const mod = { workerTransport: { ring, minSamples }, createWorker: () => pair.worker };
  const host = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit() {} });
  expect(await host.start(entry('worker', async () => mod), { kind: 'freqs', freqsHz: FREQS })).toEqual({ ok: true });
  expect(host.runs()[0].runsIn).toBe('worker');
  blocks(sig, (I, Q) => host.feedIq(I, Q, RATE, CENTRE));
  return { fed: rec.fed, host, pair };
}

const concat = list => {
  const n = list.reduce((a, b) => a + b.I.length, 0);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  let at = 0;
  for (const b of list) {
    I.set(b.I, at);
    Q.set(b.Q, at);
    at += b.I.length;
  }
  return { I, Q };
};

describe('multi-channel worker runs equal main-thread runs', () => {
  it('the same 3-channel run yields identical decoder input blocks (block-set equality)', async () => {
    const sig = signal();
    const main = await mainRun(sig);
    const { fed } = await workerRun(sig);
    expect([...fed.keys()]).toEqual([...FREQS]);
    for (const hz of FREQS) {
      const a = main.get(hz);
      const b = fed.get(hz);
      expect(a.length).toBeGreaterThan(0);
      expect(b.length).toBe(a.length);
      a.forEach((blk, i) => {
        expect(b[i].rate).toBe(blk.rate);
        expect(b[i].I).toEqual(blk.I);
        expect(b[i].Q).toEqual(blk.Q);
      });
    }
  });

  it('with gathered slots (minSamples) the decoders read the same samples in larger blocks', async () => {
    const sig = signal();
    const main = await mainRun(sig);
    const { fed } = await workerRun(sig, { minSamples: 65_536 });
    for (const hz of FREQS) {
      const a = concat(main.get(hz));
      const b = concat(fed.get(hz));
      // The last partial slot may still be gathering.
      expect(b.I.length).toBeGreaterThan(0);
      expect(b.I).toEqual(a.I.subarray(0, b.I.length));
      expect(b.Q).toEqual(a.Q.subarray(0, b.Q.length));
    }
  });

  it('the merged view comes back from the worker (rows newest LAST, per-channel stats)', async () => {
    const { host } = await workerRun(signal());
    host.endBlock(10_000);
    host.endBlock(20_000);
    const out = host.output('mw');
    expect(out.view.list.rows.length).toBe(3);
    expect(out.view.stats.perChannel.map(c => c.freqHz)).toEqual([...FREQS]);
  });

  it('a channel leaving the capture is sent in order with the blocks and is not fed in the worker', async () => {
    vi.stubGlobal('Worker', function Worker() {});
    const rec = recorder();
    const pair = createFakeWorkerPair({ auto: true });
    runMultiWorker(pair.self, rec.createDecoder);
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit() {} });
    await host.start(entry('worker', async () => ({ workerTransport: { ring: 4 }, createWorker: () => pair.worker })), { kind: 'freqs', freqsHz: FREQS });
    const z = new Float32Array(BLOCK);
    host.feedIq(z, z, RATE, CENTRE);
    // A centre that puts 131.525 MHz (± 10 kHz) outside a 2.4 MS/s capture.
    host.feedIq(z, z, RATE, CENTRE + 1_100_000);
    const ctl = pair.posted.filter(m => m.type === 'block').map(m => m.ctl ?? null);
    expect(ctl[0].map(c => c.type)).toEqual(['capture', 'channels']);
    expect(ctl[1].find(c => c.type === 'channels').outside).toEqual([true, false, false]);
    expect(rec.fed.get(FREQS[0]).length).toBe(1);
    expect(rec.fed.get(FREQS[1]).length).toBe(2);
    expect(host.runs()[0].reason).toBe('partlyOutside');
  });

  it('a worker channels entry without workerTransport fails to start', async () => {
    vi.stubGlobal('Worker', function Worker() {});
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit() {} });
    const r = await host.start(entry('worker', async () => ({ createDecoder: recorder().createDecoder })), { kind: 'freqs', freqsHz: FREQS });
    expect(r).toEqual({ ok: false, reason: 'failed' });
  });

  it('without Worker support a worker channels entry runs multi-channel on the main thread', async () => {
    vi.stubGlobal('Worker', undefined);
    const rec = recorder();
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit() {} });
    await host.start(entry('worker', async () => ({ workerTransport: { ring: 4 }, createDecoder: rec.createDecoder })), { kind: 'freqs', freqsHz: FREQS });
    expect(host.runs()[0].runsIn).toBe('main');
    blocks(signal(), (I, Q) => host.feedIq(I, Q, RATE, CENTRE));
    expect(rec.fed.get(FREQS[2]).length).toBeGreaterThan(0);
  });
});

describe('scratch buffers after a failed run', () => {
  it('main: a decoder that throws fails the run and frees the stage and every sub-channel', async () => {
    const rec = recorder({ throwAt: 7 });
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit() {} });
    await host.start(entry('main', async () => ({ createDecoder: rec.createDecoder })), { kind: 'freqs', freqsHz: FREQS });
    const run = host.runMap.get('mw');
    blocks(signal(), (I, Q) => host.feedIq(I, Q, RATE, CENTRE));
    expect(host.runs()[0].status).toBe('error');
    expect(run.stage).toBe(null);
    expect(run.subs.every(s => s.pre === null && s.channel === null)).toBe(true);
  });

  it('main: a stopped run frees them too', async () => {
    const rec = recorder();
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit() {} });
    await host.start(entry('main', async () => ({ createDecoder: rec.createDecoder })), { kind: 'freqs', freqsHz: FREQS });
    const run = host.runMap.get('mw');
    const z = new Float32Array(BLOCK);
    host.feedIq(z, z, RATE, CENTRE);
    expect(run.subs.some(s => s.channel)).toBe(true);
    host.stop('mw');
    expect(run.subs.every(s => s.pre === null && s.channel === null)).toBe(true);
  });

  it('worker: a decoder that throws posts one error, the runtime frees everything, the page fails the run', async () => {
    vi.stubGlobal('Worker', function Worker() {});
    const rec = recorder({ throwAt: 7 });
    const pair = createFakeWorkerPair({ auto: true });
    runMultiWorker(pair.self, rec.createDecoder);
    const host = new DecoderHost({ now: () => 0, wallNow: () => 0, emit() {} });
    await host.start(entry('worker', async () => ({ workerTransport: { ring: 4 }, createWorker: () => pair.worker })), { kind: 'freqs', freqsHz: FREQS });
    const errors = [];
    pair.worker.addEventListener('message', e => { if (e.data?.type === 'error') errors.push(e.data); });
    blocks(signal(), (I, Q) => host.feedIq(I, Q, RATE, CENTRE));
    host.endBlock(1_000);
    expect(errors).toHaveLength(1);
    expect(host.runs()[0].status).toBe('error');
    expect(pair.worker.terminated()).toBe(true);
  });

  it('the runtime itself: after an error or dispose the stage and sub-channels are gone', () => {
    const rec = recorder();
    const rt = createMultiRuntime({ entryNeeds: { rateHz: 24_000, bwHz: 20_000 }, createDecoder: rec.createDecoder });
    rt.setCapture(RATE, CENTRE);
    rt.setChannels([...FREQS], [false, false, false]);
    const sig = signal();
    rt.process(sig.I.subarray(0, BLOCK), sig.Q.subarray(0, BLOCK), RATE, 0);
    expect(rt.scratchFree()).toBe(false);
    rt.dispose();
    expect(rt.scratchFree()).toBe(true);
  });
});

describe('main-thread cost of a worker run is the hand-off only', () => {
  it('≤ 0.08× of one NFM VfoChannel at 2.4 MS/s', () => {
    vi.stubGlobal('Worker', function Worker() {});
    const sig = captureSecond({ rate: RATE });
    // An instant worker that hands every block straight back (no decoding).
    const worker = {
      listeners: new Set(),
      addEventListener(type, fn) { if (type === 'message') this.listeners.add(fn); },
      removeEventListener(type, fn) { this.listeners.delete(fn); },
      postMessage(msg) {
        if (msg.type !== 'block') return;
        for (const fn of this.listeners) fn({ data: { type: 'return', I: msg.I, Q: msg.Q } });
      },
      terminate() {},
    };
    const transport = createWorkerTransport({ worker, tap: 'iq', rateHz: 24_000, ring: 4, minSamples: 65_536 });
    let t = 0;
    const handOff = () => blocks(sig, (I, Q) => {
      if ((t++ & 31) === 0) transport.control({ type: 'capture', rateHz: RATE, centreHz: CENTRE });
      transport.feed({ I, Q }, RATE, t);
    });
    const ratio = medianRatio(handOff, nfmBaseline({ rate: RATE }));
    (globalThis.__budgets ??= {}).B44 = ratio;
    console.log(`multi-channel worker, main-side hand-off: ${ratio.toFixed(4)}×`);
    expect(ratio).toBeLessThanOrEqual(0.08);
  });
});

describe('control messages ride with the blocks (transport.js)', () => {
  const z = () => ({ I: new Float32Array(8), Q: new Float32Array(8) });
  const ctlOf = pair => pair.posted.filter(m => m.type === 'block').flatMap(m => (m.ctl ?? []).map(c => c.n));

  it('a control is delivered once, on the block after it, and survives a dropped block and a reset', () => {
    const pair = createFakeWorkerPair();
    pair.self.addEventListener('message', e => { if (e.data.type === 'block') pair.self.postMessage({ type: 'return', I: e.data.I, Q: e.data.Q }, [e.data.I.buffer, e.data.Q.buffer]); });
    const t = createWorkerTransport({ worker: pair.worker, tap: 'iq', ring: 3 });
    t.control({ type: 'capture', n: 1 });
    t.feed(z(), 1, 0); // posted (in flight 1) with n 1
    t.feed(z(), 1, 0); // posted (in flight 2)
    t.control({ type: 'channels', n: 2 });
    t.feed(z(), 1, 0); // the third slot waits, carrying n 2
    t.control({ type: 'channels', n: 3 });
    t.feed(z(), 1, 0); // no free slot: the waiting one is dropped, its n 2 moves on with n 3
    expect(t.stats().drops).toBe(1);
    t.reset(); // the waiting block goes; its controls stay
    t.control({ type: 'capture', n: 4 });
    pair.flush();
    t.feed(z(), 1, 0);
    pair.flush();
    expect(ctlOf(pair)).toEqual([1, 2, 3, 4]);
  });
});
