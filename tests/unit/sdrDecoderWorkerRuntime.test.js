// App code (not a port). The worker runtime: runDecoderWorker(self, createDecoder) answers each message type,
// hands every block's buffers back, posts a view only when its identity
// changed, and turns any decoder throw into ONE error. Also the probe
// worker module's shape (the createWorker rule).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDecoderWorker } from '@/sdr/decoders/worker/workerRuntime.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';
import { expectWorkerModule } from '../contract/decoder.contract.js';

let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function spyDecoder() {
  const calls = [];
  let view = Object.freeze({ list: { rows: [], dropped: 0 } });
  let messages = 0;
  const decoder = {
    calls,
    process: vi.fn((b, rate) => { calls.push(['process', b.I ? { I: b.I.slice(), Q: b.Q.slice() } : b.slice(), rate]); messages += 1; }),
    snapshot: vi.fn(() => view),
    stats: vi.fn(() => ({ messages })),
    setSettings: vi.fn(), reset: vi.fn(), dispose: vi.fn(),
    change() { view = Object.freeze({ list: { rows: [{ key: 'x', atMs: 0, freqHz: null, text: 'x' }], dropped: 0 } }); },
  };
  return decoder;
}

/** Sends from the main end and delivers both ways; returns what the worker posted. */
function setup(createDecoder) {
  const pair = createFakeWorkerPair();
  runDecoderWorker(pair.self, createDecoder);
  const received = [];
  pair.worker.addEventListener('message', ({ data }) => received.push(data));
  const send = (msg, transfer) => { pair.worker.postMessage(msg, transfer); pair.flush(); };
  return { pair, received, send };
}

describe('runDecoderWorker', () => {
  it('init builds the decoder with the rate and settings; its clock is the block\'s time', () => {
    const decoder = spyDecoder();
    let made;
    const create = vi.fn(options => { made = options; return decoder; });
    const { send } = setup(create);
    send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: { toneHz: 900 } });
    expect(create).toHaveBeenCalledTimes(1);
    expect(made).toMatchObject({ rateHz: 48_000, settings: { toneHz: 900 } });
    const I = new Float32Array(16);
    decoder.process.mockImplementation(() => { decoder.at = made.now(); });
    send({ type: 'block', I, length: 16, rateHz: 48_000, atMs: 1_700_000_000_123 }, [I.buffer]);
    expect(decoder.at).toBe(1_700_000_000_123);
  });

  it('process gets the block\'s stream time as its third argument', () => {
    const decoder = spyDecoder();
    const { send } = setup(() => decoder);
    send({ type: 'init', tap: 'audio', rateHz: 48_000 });
    const I = new Float32Array(16);
    send({ type: 'block', I, length: 16, rateHz: 48_000, atMs: 1_800_000_000_042 }, [I.buffer]);
    expect(decoder.process.mock.calls[0][1]).toBe(48_000);
    expect(decoder.process.mock.calls[0][2]).toBe(1_800_000_000_042);
  });

  it('a block: the decoder gets exactly `length` samples (I/Q pair for iq), then both buffers go back with transfer', () => {
    const decoder = spyDecoder();
    const { send, received } = setup(() => decoder);
    send({ type: 'init', tap: 'iq', rateHz: 48_000, settings: {} });
    const I = new Float32Array(64).fill(0.5);
    const Q = new Float32Array(64).fill(-0.5);
    send({ type: 'block', I, Q, length: 40, rateHz: 50_000, atMs: 0 }, [I.buffer, Q.buffer]);
    const [, b, rate] = decoder.calls[0];
    expect(b.I).toHaveLength(40);
    expect(b.Q).toHaveLength(40);
    expect(b.Q[0]).toBe(-0.5);
    expect(rate).toBe(50_000);
    const back = received.find(m => m.type === 'return');
    expect(back.I.byteLength).toBe(64 * 4);
    expect(back.Q.byteLength).toBe(64 * 4);
    // Audio: a Float32Array, no Q back.
    const audio = spyDecoder();
    const two = setup(() => audio);
    two.send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: {} });
    const A = new Float32Array(32);
    two.send({ type: 'block', I: A, length: 32, rateHz: 48_000, atMs: 0 }, [A.buffer]);
    expect(ArrayBuffer.isView(audio.calls[0][1])).toBe(true);
    expect(audio.calls[0][1]).toHaveLength(32);
    expect(two.received.find(m => m.type === 'return').Q).toBeUndefined();
  });

  it('settings, reset and dispose reach the decoder; dispose closes the worker', () => {
    const decoder = spyDecoder();
    const { send, pair } = setup(() => decoder);
    send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: {} });
    send({ type: 'settings', settings: { toneHz: 700 } });
    send({ type: 'reset' });
    expect(decoder.setSettings).toHaveBeenCalledWith({ toneHz: 700 });
    expect(decoder.reset).toHaveBeenCalledTimes(1);
    send({ type: 'dispose' });
    expect(decoder.dispose).toHaveBeenCalledTimes(1);
    expect(pair.self.closed).toBe(true);
  });

  it('a snapshot request posts the view only when its identity changed, always with the message count', () => {
    const decoder = spyDecoder();
    const { send, received } = setup(() => decoder);
    send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: {} });
    const I = new Float32Array(8);
    send({ type: 'block', I, length: 8, rateHz: 48_000, atMs: 0 }, [I.buffer]);
    send({ type: 'snapshot' });
    send({ type: 'snapshot' });
    decoder.change();
    send({ type: 'snapshot' });
    const snaps = received.filter(m => m.type === 'snapshot');
    expect(snaps.map(s => s.changed)).toEqual([true, false, true]);
    expect(snaps[0].view.list.rows).toEqual([]);
    expect('view' in snaps[1]).toBe(false);
    expect(snaps[2].view.list.rows).toHaveLength(1);
    expect(snaps.map(s => s.messages)).toEqual([1, 1, 1]);
  });

  it('a null snapshot (nothing yet) is a change from nothing only once', () => {
    const decoder = { ...spyDecoder(), snapshot: () => null };
    const { send, received } = setup(() => decoder);
    send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: {} });
    send({ type: 'snapshot' });
    expect(received.filter(m => m.type === 'snapshot').map(s => s.changed)).toEqual([false]);
  });

  const throwers = {
    'process': d => d.process.mockImplementation(() => { throw new Error('bad block'); }),
    'snapshot': d => d.snapshot.mockImplementation(() => { throw new Error('bad view'); }),
    'setSettings': d => d.setSettings.mockImplementation(() => { throw new Error('bad settings'); }),
  };
  for (const [method, arm] of Object.entries(throwers)) {
    it(`a throw in ${method} becomes ONE error; the runtime then ignores everything`, () => {
      const decoder = spyDecoder();
      arm(decoder);
      const { send, received } = setup(() => decoder);
      send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: {} });
      for (let i = 0; i < 3; i++) {
        const I = new Float32Array(8);
        send({ type: 'block', I, length: 8, rateHz: 48_000, atMs: 0 }, [I.buffer]);
        send({ type: 'snapshot' });
        send({ type: 'settings', settings: {} });
      }
      const errors = received.filter(m => m.type === 'error');
      expect(errors).toHaveLength(1);
      expect(typeof errors[0].message).toBe('string');
      const after = received.slice(received.indexOf(errors[0]) + 1);
      expect(after).toEqual([]);
    });
  }

  it('createDecoder throwing at init is that one error too; a block before init is an error', () => {
    const one = setup(() => { throw new Error('no decoder'); });
    one.send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: {} });
    expect(one.received.filter(m => m.type === 'error')).toHaveLength(1);
    const two = setup(() => spyDecoder());
    const I = new Float32Array(8);
    two.send({ type: 'block', I, length: 8, rateHz: 48_000, atMs: 0 }, [I.buffer]);
    expect(two.received.filter(m => m.type === 'error')).toHaveLength(1);
  });

  it('an unknown message type is ignored', () => {
    const decoder = spyDecoder();
    const { send, received } = setup(() => decoder);
    send({ type: 'init', tap: 'audio', rateHz: 48_000, settings: {} });
    send({ type: 'nonsense' });
    send(null);
    expect(received).toEqual([]);
  });
});

describe('the probe worker module', () => {
  it('loadWorker.js has createWorker and createDecoder; the contract rule passes it', async () => {
    vi.stubEnv('NEXT_PUBLIC_SDR_DECODER_PROBE', '1');
    vi.resetModules();
    const { decoderById } = await import('@/sdr/decoders/registry.js');
    const entry = decoderById('probeWorker');
    const mod = await entry.load();
    expect(typeof mod.createWorker).toBe('function');
    expect(typeof mod.createDecoder).toBe('function');
    expect(() => expectWorkerModule(entry, mod)).not.toThrow();
  });

  it('createWorker builds the module Worker from the literal URL of ./worker.js (Turbopack needs it in this file)', async () => {
    const made = [];
    vi.stubGlobal('Worker', function Worker(url, options) { made.push({ url: String(url), options }); });
    const { createWorker } = await import('@/sdr/decoders/probe/loadWorker.js');
    createWorker();
    expect(made).toHaveLength(1);
    expect(made[0].url).toMatch(/\/src\/sdr\/decoders\/probe\/worker\.js(\?|$)/);
    expect(made[0].options).toEqual({ type: 'module' });
    vi.unstubAllGlobals();
    const text = readFileSync('src/sdr/decoders/probe/loadWorker.js', 'utf8');
    expect(text).toContain("new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })");
  });

  it('worker.js runs the probe decoder through the runtime, nothing else', () => {
    const text = readFileSync('src/sdr/decoders/probe/worker.js', 'utf8').replace(/\/\/.*$/gm, '');
    const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map(m => m[1]).sort();
    expect(imports).toEqual(['../worker/workerRuntime.js', './decoder.js']);
    expect(text).toMatch(/runDecoderWorker\(self, createDecoder\)/);
  });
});

// Rows go over before the snapshot answer, transferred.
describe('runDecoderWorker: row deltas', () => {
  it('posts { type: rows } before the snapshot, every delta buffer transferred once (shared buffers deduped); nothing without rows or takeRows', () => {
    const decoder = spyDecoder();
    const shared = new Uint8Array(8);
    let pending = [];
    decoder.takeRows = vi.fn(() => { const out = pending; pending = []; return out; });
    const pair = createFakeWorkerPair();
    const transfers = [];
    const post = pair.self.postMessage.bind(pair.self);
    pair.self.postMessage = (data, transfer = []) => { transfers.push({ type: data.type, transfer }); post(data, transfer); };
    runDecoderWorker(pair.self, () => decoder);
    const received = [];
    pair.worker.addEventListener('message', ({ data }) => received.push(data));
    const send = msg => { pair.worker.postMessage(msg); pair.flush(); };
    send({ type: 'init', rateHz: 150_000, settings: {} });
    send({ type: 'snapshot' });
    expect(received.map(m => m.type)).toEqual(['snapshot']);
    const a = { plane: 'apid64', width: 4, from: 0, rows: 1, data: new Uint8Array([1, 2, 3, 4]) };
    const b = { plane: 'apid65', width: 4, from: 0, rows: 1, data: shared.subarray(0, 4) };
    const c = { plane: 'apid66', width: 4, from: 0, rows: 1, data: shared.subarray(4, 8) };
    pending = [a, b, c];
    send({ type: 'snapshot' });
    expect(received.map(m => m.type)).toEqual(['snapshot', 'rows', 'snapshot']);
    const rows = transfers.find(t => t.type === 'rows');
    expect(rows.transfer).toHaveLength(2);
    expect(rows.transfer).toContain(a.data.buffer);
    expect(rows.transfer).toContain(shared.buffer);
    expect(a.data.byteLength).toBe(0); // detached: moved, not copied
    expect([...received[1].deltas[0].data]).toEqual([1, 2, 3, 4]);
    expect(decoder.takeRows.mock.invocationCallOrder[1]).toBeLessThan(decoder.snapshot.mock.invocationCallOrder.at(-1));
    // A decoder without takeRows posts no rows message at all.
    const plain = setup(() => spyDecoder());
    plain.send({ type: 'init', rateHz: 48_000, settings: {} });
    plain.send({ type: 'snapshot' });
    expect(plain.received.map(m => m.type)).toEqual(['snapshot']);
  });
});
