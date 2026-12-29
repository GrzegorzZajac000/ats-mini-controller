// App code (not a port).
// Image rows travel as deltas. A decoder's takeRows() hands its new rows
// over; the worker runtime posts them (buffers transferred) before the
// snapshot; the transport assembles planes (256-row growth, gaps black, a
// width change refused, a 32 MiB cap with `truncated`); the host publishes
// them as output.planes; a seek clears them; nothing exportable carries them.
// Also: a Worker-only module on a page without Workers is `unsupported`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { exportOutput, exportableView } from '@/sdr/decoders/exports.js';
import { PLANE_CAP_BYTES, PLANE_GROW_ROWS, createMainTransport, createTransportFor, createWorkerTransport } from '@/sdr/decoders/transport.js';
import { runDecoderWorker } from '@/sdr/decoders/worker/workerRuntime.js';
import { describeDecoderContract } from '../contract/decoder.contract.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';
import { medianRatio, nfmBaseline } from './helpers/decoderBudget.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pix = (p, y, x) => (p * 31 + y * 7 + x * 3) & 255;

/**
 * A toy LRPT-like decoder: `schedule(i)` says how many rows each plane gets
 * on the i-th process call; each row is its own delta with its own buffer.
 */
function rowsDecoder({ planes = ['apid64', 'apid65', 'apid66'], width = 1568, schedule = () => 1, staticView = false } = {}) {
  let calls = 0;
  let pending = [];
  const lines = planes.map(() => 0);
  let messages = 0;
  let view = Object.freeze({ lrpt: Object.freeze({ status: 'searching', channels: [] }) });
  return {
    process() {
      const n = schedule(calls++);
      if (n <= 0) return;
      planes.forEach((plane, p) => {
        const data = new Uint8Array(width * n);
        for (let r = 0; r < n; r++) for (let x = 0; x < width; x++) data[r * width + x] = pix(p, lines[p] + r, x);
        pending.push({ plane, width, from: lines[p], rows: n, data });
        lines[p] += n;
      });
      messages += 1;
      if (!staticView) view = Object.freeze({ lrpt: Object.freeze({ status: 'decoding', channels: planes.map((plane, p) => ({ apid: 64 + p, plane, lines: lines[p] })) }) });
    },
    takeRows() {
      const out = pending;
      pending = [];
      return out;
    },
    snapshot: () => view,
    stats: () => ({ messages }),
    setSettings() {},
    reset() {
      pending = [];
      lines.fill(0);
      view = Object.freeze({ lrpt: Object.freeze({ status: 'searching', channels: [] }) });
    },
    dispose() {},
  };
}

/** Every typed array in a value whose bytes exceed `limit`. */
function bigBuffers(value, limit = 64 * 1024, path = 'msg', out = []) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    if (value.byteLength > limit) out.push(path);
    return out;
  }
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) bigBuffers(v, limit, `${path}.${k}`, out);
  return out;
}

const tinyBlock = () => ({ I: new Float32Array(16), Q: new Float32Array(16) });

describe('image rows through the worker runtime and transport', () => {
  it('a 15-minute pass (3 planes × 1568 px × 2 400 rows): every row arrives once, bytes exact; every delta buffer transferred; no snapshot carries pixels; 256-row growth', () => {
    const PUBLISHES = 3600; // 15 min at 4 a second
    const ROWS = 2400;
    const WIDTH = 1568;
    const schedule = i => Math.floor(((i + 1) * ROWS) / PUBLISHES) - Math.floor((i * ROWS) / PUBLISHES);
    const pair = createFakeWorkerPair();
    // Record each rows post's transfer list and its deltas as the worker held them.
    const posts = [];
    const post = pair.self.postMessage.bind(pair.self);
    pair.self.postMessage = (data, transfer = []) => {
      if (data?.type === 'rows') posts.push({ deltas: data.deltas.map(d => d), transfer });
      if (data?.type === 'snapshot') expect(bigBuffers(data)).toEqual([]);
      post(data, transfer);
    };
    runDecoderWorker(pair.self, () => rowsDecoder({ width: WIDTH, schedule }));
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'iq', rateHz: 150_000, intervalMs: 250 });
    let t = 0;
    let last = transport.planes();
    let identityChanges = 0;
    let publishesWithRows = 0;
    const capacities = new Set();
    for (let i = 0; i < PUBLISHES; i++) {
      transport.feed(tinyBlock(), 150_000, t);
      pair.flush();
      t += 250;
      const before = posts.length;
      transport.tick(t);
      pair.flush();
      pair.flush();
      if (posts.length > before) publishesWithRows += 1;
      const now = transport.planes();
      if (now !== last) identityChanges += 1;
      last = now;
      if (now) for (const p of Object.values(now)) capacities.add(p.data.buffer.byteLength / p.width);
    }
    // Identity changes exactly once per publish that brought rows.
    expect(publishesWithRows).toBe(ROWS);
    expect(identityChanges).toBe(publishesWithRows);
    // Transferred: every delta's buffer is in its post's transfer list and detached on the worker side.
    let deltas = 0;
    for (const { deltas: list, transfer } of posts) {
      for (const d of list) {
        expect(transfer).toContain(d.data.buffer);
        expect(d.data.byteLength).toBe(0);
        deltas += 1;
      }
    }
    expect(deltas).toBe(3 * ROWS);
    // Bytes equal, exactly once each.
    const planes = transport.planes();
    expect(Object.keys(planes).sort()).toEqual(['apid64', 'apid65', 'apid66']);
    expect(Object.isFrozen(planes)).toBe(true);
    ['apid64', 'apid65', 'apid66'].forEach((name, p) => {
      const plane = planes[name];
      expect(plane.width).toBe(WIDTH);
      expect(plane.lines).toBe(ROWS);
      expect(plane.data.length).toBe(WIDTH * ROWS);
      let bad = 0;
      for (let y = 0; y < ROWS; y++) for (let x = 0; x < WIDTH; x++) if (plane.data[y * WIDTH + x] !== pix(p, y, x)) bad += 1;
      expect(bad).toBe(0);
    });
    // Growth in 256-row steps, and few of them.
    for (const rows of capacities) expect(rows % PLANE_GROW_ROWS).toBe(0);
    expect(capacities.size).toBeLessThanOrEqual(6);
    // The view travels; the pixels do not.
    expect(transport.snapshot().lrpt.status).toBe('decoding');
    expect(bigBuffers(transport.snapshot())).toEqual([]);
    // Nothing refused: the stats keep their usual shape.
    expect(transport.stats()).toMatchObject({ messages: 2400, drops: 0 });
    transport.dispose();
  }, 60_000);

  it('reset (a seek) clears the planes; rows asked for before the reset are not merged after it', () => {
    const pair = createFakeWorkerPair();
    runDecoderWorker(pair.self, () => rowsDecoder({ width: 8, schedule: () => 2 }));
    const transport = createWorkerTransport({ worker: pair.worker, now: () => 0, tap: 'iq', rateHz: 150_000, intervalMs: 250 });
    transport.feed(tinyBlock(), 150_000, 0);
    pair.flush();
    transport.tick(0);
    pair.flush();
    pair.flush();
    expect(transport.planes().apid64.lines).toBe(2);
    // A request is out with rows in the decoder; the seek comes before its answer arrives.
    transport.feed(tinyBlock(), 150_000, 0);
    transport.tick(1000);
    // The worker takes the block and the request; its rows + answer wait on the way back.
    while (pair.toWorker.length) pair.self.dispatch('message', { data: pair.toWorker.shift() });
    expect(pair.toMain.some(m => m.type === 'rows')).toBe(true);
    transport.reset();
    expect(transport.planes()).toBeNull();
    pair.flush();
    pair.flush();
    expect(transport.planes()).toBeNull();
    // Afterwards, new rows come in again from line 0.
    transport.feed(tinyBlock(), 150_000, 0);
    pair.flush();
    transport.tick(5000);
    pair.flush();
    pair.flush();
    expect(transport.planes().apid64.lines).toBe(2);
    transport.dispose();
  });

  it('cost: the main-side merge of a pass is ≤ 0.01× main per second of pass', () => {
    const ROWS = 2400;
    const WIDTH = 1568;
    // The deltas as they arrive: one row per plane per publish with rows.
    const batches = Array.from({ length: ROWS }, (_, y) => ['apid64', 'apid65', 'apid66'].map((plane, p) => {
      const data = new Uint8Array(WIDTH);
      for (let x = 0; x < WIDTH; x++) data[x] = pix(p, y, x);
      return { plane, width: WIDTH, from: y, rows: 1, data };
    }));
    let i = 0;
    const decoder = {
      ...rowsDecoder({ schedule: () => 0 }),
      takeRows: () => (i < batches.length ? batches[i++] : []),
    };
    const pass = () => {
      i = 0;
      const t = createMainTransport({ decoder });
      for (let k = 0; k < ROWS; k++) t.snapshot();
      t.planes();
      t.dispose();
    };
    const whole = medianRatio(pass, nfmBaseline());
    const perSecond = whole / 900;
    if (process.env.DECODER_REPORT) console.log('merge: whole pass', whole, '× of 1 s NFM; per second', perSecond);
    expect(perSecond).toBeLessThanOrEqual(0.01);
  }, 60_000);
});

describe('the plane store (main transport, the same contract)', () => {
  const deltaOf = (plane, width, from, rows, fill) => ({ plane, width, from, rows, data: new Uint8Array(width * rows).fill(fill) });

  function mainWith(list) {
    let queue = [];
    const decoder = { ...rowsDecoder({ schedule: () => 0 }), takeRows: () => { const out = queue; queue = []; return out; } };
    const transport = createMainTransport({ decoder });
    return { transport, push: (...deltas) => { queue.push(...deltas, ...list.splice(0)); transport.snapshot(); } };
  }

  it('a gap is black; an overlap overwrites; a width change is refused and counted; identity holds without rows', () => {
    const { transport, push } = mainWith([]);
    expect(transport.planes()).toBeNull();
    push(deltaOf('a', 4, 3, 2, 9));
    const p1 = transport.planes();
    expect(p1.a.lines).toBe(5);
    expect([...p1.a.data.subarray(0, 12)].every(v => v === 0)).toBe(true);
    expect([...p1.a.data.subarray(12, 20)].every(v => v === 9)).toBe(true);
    transport.snapshot();
    expect(transport.planes()).toBe(p1);
    push(deltaOf('a', 4, 4, 1, 7));
    const p2 = transport.planes();
    expect(p2).not.toBe(p1);
    expect(p2.a.lines).toBe(5);
    expect([...p2.a.data.subarray(16, 20)]).toEqual([7, 7, 7, 7]);
    push(deltaOf('a', 5, 5, 1, 1));
    expect(transport.planes().a.lines).toBe(5);
    expect(transport.stats().rowsRefused).toBe(1);
    // Malformed deltas are refused too, never thrown.
    expect(() => push({ plane: 'b', width: 4, from: 0, rows: 2, data: new Uint8Array(3) }, { plane: '', width: 4, from: 0, rows: 1, data: new Uint8Array(4) }, null)).not.toThrow();
    expect(transport.stats().rowsRefused).toBeGreaterThanOrEqual(3);
    expect(transport.planes().b).toBeUndefined();
  });

  it('the 32 MiB cap gives truncated and drops further rows, counted; it never throws; reset clears', () => {
    expect(PLANE_CAP_BYTES).toBe(32 * 1024 * 1024);
    const { transport, push } = mainWith([]);
    const width = 8192;
    const rows = 512; // 4 MiB a delta
    for (let k = 0; k < 8; k++) push(deltaOf('big', width, k * rows, rows, k + 1));
    expect(transport.planes().big.lines).toBe(8 * rows);
    expect(transport.stats().truncated ?? false).toBe(false);
    expect(() => push(deltaOf('big', width, 8 * rows, rows, 99), deltaOf('other', 16, 0, 1, 1))).not.toThrow();
    expect(transport.planes().big.lines).toBe(8 * rows);
    expect(transport.planes().other).toBeUndefined();
    expect(transport.stats()).toMatchObject({ truncated: true, rowsRefused: rows + 1 });
    // No buffer beyond the cap was ever made.
    expect(transport.planes().big.data.buffer.byteLength).toBeLessThanOrEqual(PLANE_CAP_BYTES);
    transport.reset();
    expect(transport.planes()).toBeNull();
    expect(transport.stats().truncated ?? false).toBe(false);
    push(deltaOf('big', width, 0, 1, 5));
    expect(transport.planes().big.lines).toBe(1);
  });
});

describe('in the host: output.planes, published on growth, cleared by a seek, never exported', () => {
  const entry = Object.freeze({
    id: 'img', family: 'test', titleKey: 'img', legalClass: 'L0', needs: { tap: 'iq', rateHz: 48_000, bwHz: 12_500 },
    runsIn: 'main', views: ['image'], exports: ['png', 'json', 'csv'],
  });

  it('publishes a new output when the planes grow (same view), and none when nothing changed; resetAll clears', async () => {
    const emit = vi.fn();
    let clock = 0;
    const host = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit });
    let schedule = () => 1;
    // The view never changes: only the planes can make a new output.
    const mod = { createDecoder: () => rowsDecoder({ width: 4, schedule: i => schedule(i), staticView: true }) };
    await host.start({ ...entry, load: async () => mod }, { kind: 'freq', freqHz: 137.9e6 });
    const I = new Float32Array(64);
    const step = () => {
      host.feedIq(I, I, 48_000, 137.9e6);
      clock += 1000;
      host.endBlock(clock);
    };
    step();
    const out1 = host.output('img');
    expect(out1.planes.apid64).toMatchObject({ width: 4, lines: 1 });
    expect(out1.truncated).toBeUndefined();
    schedule = () => 0;
    step();
    step();
    expect(host.output('img')).toBe(out1);
    schedule = () => 2;
    step();
    const out2 = host.output('img');
    expect(out2).not.toBe(out1);
    expect(out2.planes.apid64.lines).toBe(3);
    // Nothing exportable carries a pixel.
    const exported = exportOutput(out2, 'json');
    expect(exported.ok).toBe(true);
    const text = await exported.blob.text();
    expect(text).not.toContain('planes');
    expect(text).not.toContain('lrpt');
    expect(exportableView({ lrpt: { status: 'x' }, planes: {}, list: { rows: [] } })).toEqual({ list: { rows: [] } });
    // A seek: the planes go.
    schedule = () => 0;
    host.resetAll();
    step();
    expect(host.output('img').planes).toBeUndefined();
    host.stopAll('test');
  });
});

describe('Worker-only modules on a page without Workers', () => {
  const entry = Object.freeze({
    id: 'wonly', family: 'test', titleKey: 'wonly', legalClass: 'L0', needs: { tap: 'iq', rateHz: 150_000, bwHz: 140_000 },
    runsIn: 'worker', views: ['image'], exports: [],
  });

  it('createTransportFor throws reason worker for a module with createWorker and neither createDecoder nor loadDecoder', async () => {
    vi.stubGlobal('Worker', undefined);
    const createWorker = vi.fn();
    await expect(createTransportFor({ entry, module: { createWorker }, settings: {}, now: () => 0, rateHz: 150_000 })).rejects.toMatchObject({ reason: 'worker' });
    expect(createWorker).not.toHaveBeenCalled();
    // A module with a main decoder still falls back.
    const made = await createTransportFor({ entry, module: { createWorker, createDecoder: () => rowsDecoder() }, settings: {}, now: () => 0, rateHz: 150_000 });
    expect(made.runsIn).toBe('main');
    made.transport.dispose();
  });

  it('the host lists such a run as unsupported, reason worker', async () => {
    vi.stubGlobal('Worker', undefined);
    const emit = vi.fn();
    const host = new DecoderHost({ now: () => 0, emit });
    const result = await host.start({ ...entry, load: async () => ({ createWorker: () => null, workerTransport: { ring: 4, minSamples: 16_384 } }) }, { kind: 'freq', freqHz: 137.9e6 });
    expect(result).toEqual({ ok: true });
    expect(host.runs()[0]).toMatchObject({ id: 'wonly', status: 'unsupported', reason: 'worker' });
    host.stopAll('test');
  });
});

// The decoder contract's image-row cases on the toy decoder (the meteor decoder
// runs the same).
describeDecoderContract('toy rows decoder', {
  entry: Object.freeze({ id: 'toyRows', family: 'test', titleKey: 'toyRows', legalClass: 'L0', needs: { tap: 'iq', rateHz: 150_000, bwHz: 140_000 }, runsIn: 'main', views: ['image'], exports: [], load: async () => ({ createDecoder: () => rowsDecoder({ width: 64, schedule: () => 3 }) }) }),
  blocks: () => Array.from({ length: 4 }, () => tinyBlock()),
  rateHz: 150_000,
  decodes: true,
});
