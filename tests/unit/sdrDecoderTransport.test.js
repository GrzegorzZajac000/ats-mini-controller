// App code (not a port). The worker transport: a ring of WORKER_RING pooled buffers, drop-oldest
// with a count, buffers coming back and reused, I/Q pairs for an iq tap,
// snapshot requests at the publish cadence, one error that terminates the
// worker, an idempotent dispose and no leak on a stop in flight. The worker
// is tests/unit/helpers/fakeDecoderWorker.js (structuredClone with transfer).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { WORKER_IN_FLIGHT, WORKER_RING, createMainTransport, createTransportFor, createWorkerTransport } from '@/sdr/decoders/transport.js';
import { runDecoderWorker } from '@/sdr/decoders/worker/workerRuntime.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';
import { countAllocations } from './helpers/decoderBudget.js';
import { iqSource } from './helpers/scanSignal.js';

let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const block = (value, n = 320) => new Float32Array(n).fill(value);
const iqBlock = (value, n = 320) => ({ I: new Float32Array(n).fill(value), Q: new Float32Array(n).fill(-value), rate: 48_000 });
const blocksPosted = posted => posted.filter(m => m.type === 'block');

/** A worker side that records what it gets and returns every block's buffers. */
function echoWorker(self, seen = []) {
  self.addEventListener('message', ({ data }) => {
    // Read before the buffers go back (the transfer detaches them here).
    seen.push(data.type === 'block' ? { ...data, I: data.I.slice(), Q: data.Q?.slice() } : data);
    if (data.type === 'block') self.postMessage({ type: 'return', I: data.I, Q: data.Q }, data.Q ? [data.I.buffer, data.Q.buffer] : [data.I.buffer]);
    if (data.type === 'snapshot') self.postMessage({ type: 'snapshot', changed: false, messages: 0 });
  });
  return seen;
}

/** A decoder that keeps nothing: the worker runtime's minimal guest. */
function quietDecoder() {
  let messages = 0;
  const view = Object.freeze({ list: { rows: [], dropped: 0 } });
  return {
    process(b) { if ((b.I ?? b)[0] > 0.5) messages += 1; },
    snapshot: () => view,
    stats: () => ({ messages }),
    setSettings() {}, reset() {}, dispose() {},
  };
}

describe('the ring', () => {
  it('keeps at most WORKER_RING buffers: WORKER_IN_FLIGHT posted, the rest wait, the overflow is counted', () => {
    expect(WORKER_RING).toBe(4);
    expect(WORKER_IN_FLIGHT).toBe(2);
    const pair = createFakeWorkerPair();
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
    const inputs = Array.from({ length: 10 }, (_, i) => block(i));
    const made = countAllocations(() => { for (const input of inputs) transport.feed(input, 48_000); });
    expect(made).toBe(WORKER_RING);
    expect(blocksPosted(pair.posted)).toHaveLength(WORKER_IN_FLIGHT);
    expect(transport.stats()).toEqual({ messages: 0, drops: 10 - WORKER_RING });
  });

  it('a ring smaller than in-flight + 1 is raised to it, so a full ring never throws', () => {
    const pair = createFakeWorkerPair();
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio', ring: 2 });
    expect(() => { for (let i = 1; i <= 8; i++) transport.feed(block(i), 48_000); }).not.toThrow();
    expect(blocksPosted(pair.posted)).toHaveLength(WORKER_IN_FLIGHT);
    expect(transport.stats().drops).toBe(8 - (WORKER_IN_FLIGHT + 1));
  });

  it('drops the OLDEST waiting block, never one in flight', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
    for (let i = 1; i <= 6; i++) transport.feed(block(i), 48_000);
    pair.flush();
    expect(seen.filter(m => m.type === 'block').map(m => m.I[0])).toEqual([1, 2, 5, 6]);
    expect(transport.stats().drops).toBe(2);
  });

  it('buffers come back and are reused: no allocation after warm-up (a real runtime on the far side)', () => {
    const pair = createFakeWorkerPair();
    runDecoderWorker(pair.self, quietDecoder);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'iq' });
    const input = iqBlock(0.1, 1707);
    const round = () => { transport.feed(input, 250_000); pair.flush(); };
    for (let i = 0; i < 10; i++) round();
    expect(countAllocations(() => { for (let i = 0; i < 200; i++) round(); })).toBe(0);
    expect(transport.stats().drops).toBe(0);
    // Positive control: a longer block than the pool holds is a (counted) allocation.
    expect(countAllocations(() => { transport.feed(iqBlock(0.1, 4096), 250_000); pair.flush(); })).toBeGreaterThan(0);
  });

  it('copies: the caller\'s borrowed block is untouched and free for its next use', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
    const input = block(0.25);
    transport.feed(input, 48_000);
    input.fill(0.75);
    pair.flush();
    expect(input.byteLength).toBe(320 * 4);
    expect(seen.find(m => m.type === 'block').I[0]).toBe(0.25);
  });
});

describe('what goes over', () => {
  it('with minSamples the blocks are gathered into slots (the first block\'s time), a rate change or reset flushes or drops the open one', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio', rateHz: 48_000, ring: 3, minSamples: 1000 });
    for (let i = 0; i < 9; i++) transport.feed(block(i, 300), 48_000, 1_000 + i);
    pair.flush();
    let posted = blocksPosted(seen);
    expect(posted.map(m => [m.length, m.atMs])).toEqual([[1200, 1_000], [1200, 1_004]]);
    expect(Array.from(posted[0].I.subarray(0, 1200)).filter((v, i) => i % 300 === 0)).toEqual([0, 1, 2, 3]);
    // The open slot holds 8's block; a new rate posts it first.
    transport.feed(block(9, 300), 24_000, 2_000);
    pair.flush();
    posted = blocksPosted(seen);
    expect(posted.map(m => [m.length, m.rateHz])).toEqual([[1200, 48_000], [1200, 48_000], [300, 48_000]]);
    transport.reset();
    for (let i = 0; i < 4; i++) transport.feed(block(1, 300), 24_000, 3_000);
    pair.flush();
    expect(blocksPosted(seen).at(-1)).toMatchObject({ length: 1200, rateHz: 24_000, atMs: 3_000 });
    expect(transport.stats().drops).toBe(0);
  });

  it('a worker decoder\'s own skipped count joins the run\'s drops', () => {
    const pair = createFakeWorkerPair();
    pair.self.addEventListener('message', ({ data }) => {
      if (data.type === 'snapshot') pair.self.postMessage({ type: 'snapshot', changed: false, messages: 3, skipped: 2 });
    });
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
    transport.tick(1_000);
    pair.flush();
    expect(transport.stats()).toEqual({ messages: 3, drops: 2 });
  });

  it('createTransportFor reads a module\'s workerTransport options', async () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const prev = globalThis.Worker;
    globalThis.Worker = function Worker() {};
    try {
      const made = await createTransportFor({
        entry: { runsIn: 'worker', views: ['list'], needs: { tap: 'audio', rateHz: 48_000 } },
        module: { createWorker: () => pair.worker, workerTransport: { ring: 8, minSamples: 600 } },
        settings: {}, now: () => 0, rateHz: 48_000,
      });
      made.transport.feed(block(1, 300), 48_000, 5);
      pair.flush();
      expect(blocksPosted(seen)).toHaveLength(0);
      made.transport.feed(block(1, 300), 48_000, 6);
      pair.flush();
      expect(blocksPosted(seen).map(m => m.length)).toEqual([600]);
    } finally {
      globalThis.Worker = prev;
    }
  });

  it('a block given its stream time carries that time, not the transport clock; the main transport hands it to process', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 1, tap: 'audio', rateHz: 48_000 });
    transport.feed(block(0.5, 64), 48_000, 1_800_000_000_250);
    transport.feed(block(0.5, 64), 48_000);
    pair.flush();
    expect(seen.filter(m => m.type === 'block').map(m => m.atMs)).toEqual([1_800_000_000_250, 1]);
    const calls = [];
    const main = createMainTransport({ decoder: { process: (...a) => calls.push(a), snapshot: () => null, stats: () => ({ messages: 0 }), setSettings() {}, reset() {}, dispose() {} } });
    const b = block(0.1, 8);
    main.feed(b, 48_000, 1_800_000_000_500);
    expect(calls).toEqual([[b, 48_000, 1_800_000_000_500]]);
  });

  it('init first with the tap, the rate and the settings; an iq block carries an I/Q pair, its length, rate and clock', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    let t = 1_700_000_000_000;
    const transport = createWorkerTransport({ worker: pair.worker, now: () => t, tap: 'iq', rateHz: 48_000, settings: { a: 1 } });
    transport.feed(iqBlock(0.5, 300), 48_000);
    t += 7;
    transport.feed(iqBlock(0.25, 200), 50_000);
    pair.flush();
    expect(seen[0]).toEqual({ type: 'init', tap: 'iq', rateHz: 48_000, settings: { a: 1 } });
    const [b1, b2] = seen.filter(m => m.type === 'block');
    expect(b1).toMatchObject({ length: 300, rateHz: 48_000, atMs: 1_700_000_000_000 });
    expect(b1.I[0]).toBe(0.5);
    expect(b1.Q[0]).toBe(-0.5);
    expect(b2).toMatchObject({ length: 200, rateHz: 50_000, atMs: 1_700_000_000_007 });
    expect(b2.Q[199]).toBe(-0.25);
  });

  it('an audio block carries no Q', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
    transport.feed(block(0.5), 48_000);
    pair.flush();
    expect(seen.find(m => m.type === 'block').Q).toBeUndefined();
  });

  it('settings and reset go over; reset discards what waits (another station, not a drop)', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
    for (let i = 1; i <= 4; i++) transport.feed(block(i), 48_000);
    transport.setSettings({ toneHz: 800 });
    transport.reset();
    pair.flush();
    expect(seen.map(m => m.type)).toEqual(['init', 'block', 'block', 'settings', 'reset']);
    expect(seen.find(m => m.type === 'settings').settings).toEqual({ toneHz: 800 });
    expect(transport.stats().drops).toBe(0);
    transport.feed(block(9), 48_000);
    pair.flush();
    expect(seen.filter(m => m.type === 'block').map(m => m.I[0])).toEqual([1, 2, 9]);
  });

  it('tick asks for a snapshot at the publish cadence, one request outstanding at most', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio', intervalMs: 250 });
    for (let t = 0; t <= 1000; t += 50) { transport.tick(t); pair.flush(); }
    expect(seen.filter(m => m.type === 'snapshot')).toHaveLength(5);
    // A worker that has not answered yet: no pile-up.
    const quiet = createFakeWorkerPair();
    const transport2 = createWorkerTransport({ worker: quiet.worker, now: () => 0, tap: 'audio', intervalMs: 250 });
    for (let t = 0; t <= 2000; t += 50) transport2.tick(t);
    expect(quiet.posted.filter(m => m.type === 'snapshot')).toHaveLength(1);
  });

  it('snapshot() holds the last view the worker sent (identity kept until a new one), stats() its message count', () => {
    const pair = createFakeWorkerPair();
    runDecoderWorker(pair.self, quietDecoder);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio', intervalMs: 250 });
    expect(transport.snapshot()).toBeNull();
    transport.feed(block(0.9), 48_000);
    transport.tick(0);
    pair.flush();
    const first = transport.snapshot();
    expect(first.list.rows).toEqual([]);
    expect(transport.stats()).toMatchObject({ messages: 1, drops: 0 });
    transport.tick(250);
    pair.flush();
    expect(transport.snapshot()).toBe(first);
  });
});

describe('errors', () => {
  const cases = {
    'an error message from the runtime': pair => { pair.self.postMessage({ type: 'error', message: 'decoder threw' }); pair.flush(); },
    'the Worker\'s error event (the script failed)': pair => pair.worker.fireError('load failed'),
    'a messageerror': pair => pair.worker.fireMessageError(),
  };
  for (const [name, fire] of Object.entries(cases)) {
    it(`${name}: terminated once, every later call throws, nothing more is posted`, () => {
      const pair = createFakeWorkerPair();
      const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
      fire(pair);
      expect(pair.worker.terminateCalls).toBe(1);
      const posted = pair.posted.length;
      expect(() => transport.feed(block(1), 48_000)).toThrow();
      expect(() => transport.tick(1000)).toThrow();
      expect(() => transport.snapshot()).toThrow();
      expect(() => transport.stats()).toThrow();
      expect(pair.posted).toHaveLength(posted);
      transport.dispose();
      transport.dispose();
      expect(pair.worker.terminateCalls).toBe(1);
      expect(pair.worker.listenerCount()).toBe(0);
    });
  }

  it('through the host: one error status, said once, and the worker terminated once', async () => {
    const pair = createFakeWorkerPair();
    const events = [];
    const host = new DecoderHost({
      emit: (event, payload) => events.push([event, payload]),
      createTransport: async () => ({ transport: createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' }), runsIn: 'worker' }),
    });
    const entry = Object.freeze({ id: 'w', family: 'test', titleKey: 'w', legalClass: 'L0', needs: { tap: 'audio', rateHz: 48_000 }, runsIn: 'worker', views: ['list'], exports: [], load: async () => ({}) });
    expect((await host.start(entry, { kind: 'vfo', vfoId: 'A' })).ok).toBe(true);
    expect(host.runs()[0].runsIn).toBe('worker');
    pair.worker.fireError();
    for (let t = 0; t < 3000; t += 100) {
      host.feedAudio('A', block(0.1));
      host.endBlock(t);
    }
    const statuses = events.filter(([e]) => e === 'sdrDecoders').map(([, runs]) => runs[0]?.status);
    expect(statuses.filter(s => s === 'error')).toHaveLength(1);
    expect(host.runs()[0]).toMatchObject({ status: 'error', reason: 'failed' });
    expect(pair.worker.terminateCalls).toBe(1);
  });
});

describe('dispose and stop', () => {
  it('dispose posts dispose once, terminates once, removes its listeners; twice is safe; a later feed posts nothing', () => {
    const pair = createFakeWorkerPair();
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' });
    transport.dispose();
    transport.dispose();
    expect(pair.posted.filter(m => m.type === 'dispose')).toHaveLength(1);
    expect(pair.worker.terminateCalls).toBe(1);
    expect(pair.worker.listenerCount()).toBe(0);
    const posted = pair.posted.length;
    transport.feed(block(1), 48_000);
    transport.tick(10_000);
    transport.setSettings({});
    transport.reset();
    expect(pair.posted).toHaveLength(posted);
    expect(transport.snapshot()).toBeNull();
    expect(transport.stats()).toEqual({ messages: 0, drops: 0 });
  });

  it('a stop while blocks are in flight and a snapshot is unanswered leaves nothing behind', async () => {
    const pair = createFakeWorkerPair();
    const host = new DecoderHost({
      emit: () => {},
      createTransport: async () => ({ transport: createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio' }), runsIn: 'worker' }),
    });
    const entry = Object.freeze({ id: 'w', family: 'test', titleKey: 'w', legalClass: 'L0', needs: { tap: 'audio', rateHz: 48_000 }, runsIn: 'worker', views: ['list'], exports: [], load: async () => ({}) });
    await host.start(entry, { kind: 'vfo', vfoId: 'A' });
    for (let i = 0; i < 6; i++) host.feedAudio('A', block(i));
    host.endBlock(0);
    expect(host.stop('w', 'user')).toBe(true);
    expect(pair.worker.terminateCalls).toBe(1);
    expect(pair.worker.listenerCount()).toBe(0);
    // Whatever the worker would still have said never arrives.
    pair.self.addEventListener('message', ({ data }) => { if (data.type === 'block') pair.self.postMessage({ type: 'return', I: data.I }, [data.I.buffer]); });
    expect(pair.flush()).toBe(0);
    expect(host.active).toBe(false);
  });
});

describe('createTransportFor', () => {
  const worker = { id: 'w', runsIn: 'worker', views: ['list'], needs: { tap: 'iq', rateHz: 48_000 } };
  const main = { ...worker, runsIn: 'main' };
  const decoderModule = pair => ({ createDecoder: quietDecoder, createWorker: vi.fn(() => pair.worker) });

  it('a worker entry whose module has createWorker runs in a Worker', async () => {
    vi.stubGlobal('Worker', function Worker() {});
    const pair = createFakeWorkerPair();
    const mod = decoderModule(pair);
    const made = await createTransportFor({ entry: worker, module: mod, settings: { s: 1 }, now: () => 0, rateHz: 48_000 });
    expect(made.runsIn).toBe('worker');
    expect(made.transport.kind).toBe('worker');
    expect(mod.createWorker).toHaveBeenCalledTimes(1);
    expect(pair.posted[0]).toEqual({ type: 'init', tap: 'iq', rateHz: 48_000, settings: { s: 1 } });
    made.transport.dispose();
  });

  it('main entries, modules without createWorker, and a page with no Worker run on the main thread', async () => {
    vi.stubGlobal('Worker', function Worker() {});
    const pair = createFakeWorkerPair();
    expect((await createTransportFor({ entry: main, module: decoderModule(pair), settings: {}, now: () => 0, rateHz: 48_000 })).runsIn).toBe('main');
    expect((await createTransportFor({ entry: worker, module: { createDecoder: quietDecoder }, settings: {}, now: () => 0, rateHz: 48_000 })).runsIn).toBe('main');
    vi.stubGlobal('Worker', undefined);
    const mod = decoderModule(pair);
    const made = await createTransportFor({ entry: worker, module: mod, settings: {}, now: () => 0, rateHz: 48_000 });
    expect(made.runsIn).toBe('main');
    expect(made.transport.kind).toBe('main');
    expect(mod.createWorker).not.toHaveBeenCalled();
  });

  it('without a Worker, a module with only loadDecoder() runs the decoder it resolves to; with neither, unsupported (reason worker)', async () => {
    vi.stubGlobal('Worker', undefined);
    const pair = createFakeWorkerPair();
    const loadDecoder = vi.fn(async () => ({ createDecoder: quietDecoder }));
    const mod = { createWorker: vi.fn(() => pair.worker), loadDecoder };
    const made = await createTransportFor({ entry: worker, module: mod, settings: {}, now: () => 0, rateHz: 48_000 });
    expect(made.runsIn).toBe('main');
    expect(loadDecoder).toHaveBeenCalledTimes(1);
    expect(mod.createWorker).not.toHaveBeenCalled();
    made.transport.dispose();
    // With neither, the module is Worker only: `unsupported` (reason worker), not a failed start.
    await expect(createTransportFor({ entry: worker, module: { createWorker: () => pair.worker }, settings: {}, now: () => 0, rateHz: 48_000 })).rejects.toMatchObject({ reason: 'worker' });
    // A main entry's module without a decoder still fails the start.
    await expect(createTransportFor({ entry: main, module: { createWorker: () => pair.worker }, settings: {}, now: () => 0, rateHz: 48_000 })).rejects.toThrow('no createDecoder');
    // With a Worker, loadDecoder is never called.
    vi.stubGlobal('Worker', function Worker() {});
    const viaWorker = await createTransportFor({ entry: worker, module: mod, settings: {}, now: () => 0, rateHz: 48_000 });
    expect(viaWorker.runsIn).toBe('worker');
    expect(loadDecoder).toHaveBeenCalledTimes(1);
    viaWorker.transport.dispose();
  });

  it('a createWorker that throws fails the start (no silent main fallback)', async () => {
    vi.stubGlobal('Worker', function Worker() {});
    const mod = { createDecoder: quietDecoder, createWorker: () => { throw new Error('blocked'); } };
    await expect(createTransportFor({ entry: worker, module: mod, settings: {}, now: () => 0, rateHz: 48_000 })).rejects.toThrow('blocked');
  });

  it('the main transport keeps its interface', () => {
    expect(createMainTransport({ decoder: quietDecoder() }).kind).toBe('main');
  });
});

describe('end to end: the probe decoder behind the runtime', () => {
  it('a keyed carrier at DC through the worker transport gives rows and a message count', async () => {
    const { createDecoder } = await import('@/sdr/decoders/probe/decoder.js');
    const pair = createFakeWorkerPair();
    runDecoderWorker(pair.self, createDecoder);
    let t = 1_700_000_000_000;
    const transport = createWorkerTransport({ worker: pair.worker, now: () => t, tap: 'iq', rateHz: 48_000, settings: {}, intervalMs: 250 });
    const { I, Q } = iqSource({ rate: 48_000, noiseDbfs: -40, tones: [{ offsetHz: 0, dbfs: -10, keying: { onMs: 300, offMs: 300 } }] }).next(48_000 * 2);
    for (let at = 0; at < I.length; at += 1024) {
      transport.feed({ I: I.subarray(at, at + 1024), Q: Q.subarray(at, at + 1024) }, 48_000);
      t += 1024 / 48;
      transport.tick(t);
      pair.flush();
    }
    transport.tick(t + 1000);
    pair.flush();
    expect(transport.stats()).toMatchObject({ messages: 4, drops: 0 });
    const view = transport.snapshot();
    expect(view.list.rows).toHaveLength(4);
    expect(view.list.rows[0].atMs).toBeGreaterThan(1_700_000_000_000);
    transport.dispose();
  });
});

describe('captureIq slots, decoder audio in, settings republished at once', () => {
  const ciqEntry = { id: 'c', runsIn: 'worker', views: ['table', 'audio'], needs: { tap: 'captureIq', rateHz: 2_048_000, bwHz: 1_536_000 } };

  it('a captureIq block goes over as an I/Q pair, both buffers transferred', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'captureIq', rateHz: 2_048_000 });
    const b = iqBlock(0.5);
    transport.feed(b, 2_048_000, 7);
    pair.flush();
    const msg = seen.find(m => m.type === 'block');
    expect(msg.I[0]).toBe(0.5);
    expect(msg.Q[0]).toBe(-0.5);
    expect(msg.rateHz).toBe(2_048_000);
    expect(b.I[0]).toBe(0.5); // the caller's block is copied, never transferred
  });

  it('createTransportFor refuses a captureIq entry without Workers (reason worker), even with a createDecoder; with one it runs there', async () => {
    vi.stubGlobal('Worker', undefined);
    const pair = createFakeWorkerPair();
    const mod = { createDecoder: quietDecoder, createWorker: vi.fn(() => pair.worker) };
    await expect(createTransportFor({ entry: ciqEntry, module: mod, settings: {}, now: () => 0, rateHz: 2_048_000 })).rejects.toMatchObject({ reason: 'worker' });
    vi.stubGlobal('Worker', function Worker() {});
    await expect(createTransportFor({ entry: ciqEntry, module: { createDecoder: quietDecoder }, settings: {}, now: () => 0, rateHz: 2_048_000 })).rejects.toMatchObject({ reason: 'worker' });
    const made = await createTransportFor({ entry: ciqEntry, module: mod, settings: {}, now: () => 0, rateHz: 2_048_000 });
    expect(made.runsIn).toBe('worker');
    made.transport.dispose();
  });

  it('an audio message from the worker reaches audioSink as sent; without a sink it is ignored', () => {
    const pair = createFakeWorkerPair();
    const sink = vi.fn();
    createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'captureIq', rateHz: 2_048_000, audioSink: sink });
    const L = new Float32Array(960).fill(0.1);
    const R = new Float32Array(960).fill(0.2);
    pair.self.postMessage({ type: 'audio', L, R, rateHz: 48_000, atMs: 5 }, [L.buffer, R.buffer]);
    pair.flush();
    expect(sink).toHaveBeenCalledTimes(1);
    const msg = sink.mock.calls[0][0];
    expect(msg).toMatchObject({ type: 'audio', rateHz: 48_000, atMs: 5 });
    // structuredClone may hand back another realm's Float32Array (jsdom): compare by tag.
    expect(Object.prototype.toString.call(msg.L)).toBe('[object Float32Array]');
    expect(msg.R[0]).toBeCloseTo(0.2);
    const quiet = createFakeWorkerPair();
    createWorkerTransport({ worker: quiet.worker, now: () => 0, tap: 'captureIq', rateHz: 2_048_000 });
    quiet.self.postMessage({ type: 'audio', L: new Float32Array(4), rateHz: 48_000, atMs: 0 });
    expect(() => quiet.flush()).not.toThrow();
  });

  it('after setSettings the next tick asks for a snapshot at once (not at the cadence); one asked before the change is asked again', () => {
    const pair = createFakeWorkerPair();
    const seen = echoWorker(pair.self);
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'audio', intervalMs: 1000 });
    transport.tick(0);
    pair.flush();
    transport.tick(100);
    pair.flush();
    expect(seen.filter(m => m.type === 'snapshot')).toHaveLength(1);
    transport.setSettings({ service: 7 });
    transport.tick(200);
    pair.flush();
    const types = seen.map(m => m.type);
    expect(types.filter(t => t === 'snapshot')).toHaveLength(2);
    // settings went over before the request it answers.
    expect(types.lastIndexOf('settings')).toBeLessThan(types.lastIndexOf('snapshot'));
    // A request still in flight when the settings change is followed by one more.
    const quiet = createFakeWorkerPair();
    const seen2 = echoWorker(quiet.self);
    const t2 = createWorkerTransport({ worker: quiet.worker, now: () => 0, tap: 'audio', intervalMs: 1000 });
    t2.tick(0); // asked, not answered yet
    t2.setSettings({ service: 9 });
    t2.tick(10); // still asking: nothing new posted
    quiet.flush(); // the old answer comes back
    t2.tick(20);
    quiet.flush();
    const kinds = seen2.map(m => m.type);
    expect(kinds.filter(t => t === 'snapshot')).toHaveLength(2);
    expect(kinds.indexOf('settings')).toBeLessThan(kinds.lastIndexOf('snapshot'));
  });
});
