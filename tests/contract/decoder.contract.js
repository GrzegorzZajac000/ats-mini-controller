// App code (not a port). The decoder module contract ("Decoder module"): every decoder's
// lazy module runs this suite (one call per decoder). It checks the
// shape, that the borrowed input is never written (a checksum before and
// after process), that snapshot() hands the same object while nothing
// changed and a new one when something did, that reset clears, dispose is
// idempotent, stats().messages never goes down, and that nothing is logged.
// Every block goes in with its stream time (process(block, rate,
// atMs)); a decoder set up with `streamTime` must stamp its rows with that
// time, never with its own clock (`now`, set far away on purpose).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function checksum(block) {
  const arrays = block instanceof Float32Array ? [block] : [block.I, block.Q];
  let sum = 0;
  for (const a of arrays) for (let i = 0; i < a.length; i++) sum = (sum * 31 + Math.fround(a[i]) * 1e6) % 1e15;
  return sum;
}

// Beyond the views: `tone` (the tones decoder's badge value), `pulses` (the
// ISM analyser's last train), `nowPlaying` (what the `audio` view reads; null
// while nothing plays), `ensemble` (DAB's ensemble facts), `lrpt` (the LRPT
// status; its image is planes), `receiver` and `tle` (what the pass table
// was computed from).
const VIEW_KEYS = ['list', 'table', 'image', 'map', 'spots', 'tone', 'pulses', 'nowPlaying', 'ensemble', 'lrpt', 'receiver', 'tle'];
/**
 * The snapshot key a view reads (the `audio` view reads nowPlaying;
 * `passes` reads the table; an `image` view of a decoder with
 * takeRows reads `lrpt`, its pixels travel as planes).
 */
const viewKey = (view, rows = false) => (view === 'audio' ? 'nowPlaying' : view === 'passes' ? 'table' : view === 'image' && rows ? 'lrpt' : view);
/** The most bytes any typed array in a takeRows decoder's snapshot may hold. */
const ROWS_SNAPSHOT_LIMIT = 64 * 1024;

function buffersOver(value, limit, path = 'snapshot', out = []) {
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    if (value.byteLength > limit) out.push(path);
    return out;
  }
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) buffersOver(v, limit, `${path}.${k}`, out);
  return out;
}
const NOW_PLAYING_KEYS = ['serviceId', 'label', 'dls', 'codec', 'sampleRateHz', 'sbr', 'ps', 'status'];

/** Any float sample array in a snapshot (no PCM in a view; image pixels are bytes). */
function typedArraysIn(value, path = 'snapshot', out = []) {
  if (ArrayBuffer.isView(value)) {
    if (/Float(32|64)Array/.test(Object.prototype.toString.call(value))) out.push(path);
    return out;
  }
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) typedArraysIn(v, `${path}.${k}`, out);
  return out;
}

/**
 * @param {string} name
 * @param {{ entry: object, blocks: () => Array<Float32Array | { I: Float32Array, Q: Float32Array }>,
 *   rateHz: number, settings?: object, decodes?: boolean, load?: () => Promise<object>, centreHz?: number }} setup
 * `blocks()` is a fresh signal each call that, when `decodes`, makes the
 * decoder report at least one message. `load` replaces
 * `entry.load` for an entry whose load.js carries no decoder (a
 * Worker-only captureIq entry: its worker's decoder module is tested).
 * A captureIq decoder is told `{ type: 'capture', rateHz, centreHz }`
 * through its `control(msg)` before its first block (`centreHz`, default 0).
 */
export function describeDecoderContract(name, setup) {
  describe(`decoder contract: ${name}`, () => {
    let mod;
    let spies;
    beforeEach(async () => {
      spies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k));
      mod = await (setup.load ?? setup.entry.load)();
      // A worker module may hand its decoder over lazily.
      if (typeof mod.createDecoder !== 'function' && typeof mod.loadDecoder === 'function') mod = { ...mod, ...(await mod.loadDecoder()) };
    });
    afterEach(() => {
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });

    const NOW = 1_700_000_000_000;
    const STREAM_START = 1_800_000_000_000;
    const captureIq = setup.entry.needs.tap === 'captureIq';
    const control = d => { if (captureIq) d.control({ type: 'capture', rateHz: setup.rateHz, centreHz: setup.centreHz ?? 0 }); };
    const make = () => {
      const d = mod.createDecoder({ rateHz: setup.rateHz, settings: setup.settings ?? {}, now: () => NOW });
      control(d);
      return d;
    };
    /** Feeds every block with its stream time; returns the time after the last. */
    const feedAll = (d, list = setup.blocks()) => {
      let at = setup.startAtMs ?? STREAM_START;
      for (const block of list) {
        d.process(block, setup.rateHz, at);
        at += ((block instanceof Float32Array ? block.length : block.I.length) * 1000) / setup.rateHz;
      }
      return at;
    };

    it('has the module shape', () => {
      expect(typeof mod.createDecoder).toBe('function');
      const d = make();
      for (const k of ['process', 'snapshot', 'stats', 'setSettings', 'reset', 'dispose']) expect(typeof d[k]).toBe('function');
      if (captureIq) expect(typeof d.control).toBe('function');
      if (setup.entry.runsIn === 'worker' && typeof mod.createWorker === 'function') {
        expect(mod.createWorker.length).toBe(0);
      }
    });

    it('never writes its borrowed input; stats().messages is monotonic', () => {
      const d = make();
      let last = d.stats().messages;
      expect(last).toBe(0);
      let at = setup.startAtMs ?? STREAM_START;
      for (const block of setup.blocks()) {
        const before = checksum(block);
        d.process(block, setup.rateHz, at);
        at += ((block instanceof Float32Array ? block.length : block.I.length) * 1000) / setup.rateHz;
        expect(checksum(block)).toBe(before);
        const m = d.stats().messages;
        expect(m).toBeGreaterThanOrEqual(last);
        last = m;
      }
      if (setup.decodes) expect(last).toBeGreaterThan(0);
      d.reset();
      expect(d.stats().messages).toBeGreaterThanOrEqual(last);
    });

    it('keeps its snapshot identity while unchanged and only declared views', () => {
      const d = make();
      feedAll(d);
      const a = d.snapshot();
      expect(d.snapshot()).toBe(a);
      if (a) {
        for (const key of Object.keys(a)) expect(VIEW_KEYS).toContain(key);
        // The audio view's nowPlaying may be null (nothing listened to yet); the key is there.
        for (const view of setup.entry.views) {
          if (view === 'audio') expect(Object.hasOwn(a, 'nowPlaying')).toBe(true);
          else expect(a[viewKey(view, typeof d.takeRows === 'function')]).toBeTruthy();
        }
        // PCM never reaches a view (rows, exports, storage and the bridge read views).
        expect(typedArraysIn(a)).toEqual([]);
        if (a.nowPlaying) for (const key of NOW_PLAYING_KEYS) expect(Object.hasOwn(a.nowPlaying, key)).toBe(true);
      }
      if (setup.decodes) {
        d.reset();
        expect(d.snapshot()).not.toBe(a);
      }
    });

    it('reset clears what it decoded', () => {
      const d = make();
      feedAll(d);
      d.reset();
      const s = d.snapshot();
      if (s?.list) expect(s.list.rows).toEqual([]);
      if (s?.table) expect(s.table.rows).toEqual([]);
      if (s?.image) expect(s.image.lines).toBe(0);
    });

    if (setup.streamTime) {
      it('stamps what it decodes with the blocks\' stream time, not its own clock', () => {
        const d = make();
        const start = setup.startAtMs ?? STREAM_START;
        const end = feedAll(d);
        const view = d.snapshot();
        const times = [
          ...(view?.list?.rows ?? []).map(r => r.atMs),
          ...(view?.image?.meta ? [view.image.meta.startedAt] : []),
        ];
        expect(times.length).toBeGreaterThan(0);
        for (const t of times) {
          expect(t).toBeGreaterThanOrEqual(start - 15_000);
          expect(t).toBeLessThanOrEqual(end);
        }
      });
    }

    if (setup.entry.needs.tap === 'capture') {
      // A capture decoder gets magnitude (≥ 0, ±1 scale) at the
      // capture rate in blocks of any length; the frame that spans two
      // blocks is its own job (a tail), so a stream cut anywhere decodes
      // what the whole one does.
      it('capture tap: any block length, zeros and full scale, never throws; a cut stream decodes as the whole', () => {
        for (const block of setup.blocks()) {
          expect(block).toBeInstanceOf(Float32Array);
          for (let i = 0; i < block.length; i++) expect(block[i] >= 0).toBe(true);
        }
        const whole = make();
        feedAll(whole);
        const cut = make();
        const joined = setup.blocks();
        const total = joined.reduce((n, b) => n + b.length, 0);
        const all = new Float32Array(total);
        let k = 0;
        for (const b of joined) { all.set(b, k); k += b.length; }
        const sizes = [1, 7, 4096, 65_537];
        let at = 0;
        let i = 0;
        while (at < total) {
          const n = Math.min(sizes[i++ % sizes.length], total - at);
          cut.process(all.subarray(at, at + n), setup.rateHz, (setup.startAtMs ?? STREAM_START) + (at * 1000) / setup.rateHz);
          at += n;
        }
        expect(cut.stats().messages).toBe(whole.stats().messages);
        const odd = make();
        expect(() => {
          odd.process(new Float32Array(0), setup.rateHz, STREAM_START);
          odd.process(new Float32Array(5000), setup.rateHz, STREAM_START);
          odd.process(new Float32Array(5000).fill(1), setup.rateHz, STREAM_START);
        }).not.toThrow();
      });
    }

    if (captureIq) {
      // The complex capture at exactly the entry's rate, in
      // blocks of any length (the host gathers to minSamples, a file may
      // end anywhere): a stream cut anywhere decodes what the whole one
      // does; zeros, full scale and empty blocks never throw; a capture
      // control mid-stream is taken.
      it('captureIq tap: { I, Q } of any length, a cut stream decodes as the whole, odd input never throws', () => {
        for (const block of setup.blocks()) {
          expect(block.I).toBeInstanceOf(Float32Array);
          expect(block.Q.length).toBe(block.I.length);
        }
        const whole = make();
        feedAll(whole);
        const joined = setup.blocks();
        const total = joined.reduce((n, b) => n + b.I.length, 0);
        const I = new Float32Array(total);
        const Q = new Float32Array(total);
        let k = 0;
        for (const b of joined) { I.set(b.I, k); Q.set(b.Q, k); k += b.I.length; }
        const cut = make();
        const sizes = [1, 7, 4096, 131_072, 65_537];
        let at = 0;
        let i = 0;
        while (at < total) {
          const n = Math.min(sizes[i++ % sizes.length], total - at);
          cut.process({ I: I.subarray(at, at + n), Q: Q.subarray(at, at + n) }, setup.rateHz, (setup.startAtMs ?? STREAM_START) + (at * 1000) / setup.rateHz);
          at += n;
        }
        expect(cut.stats().messages).toBe(whole.stats().messages);
        const odd = make();
        expect(() => {
          odd.process({ I: new Float32Array(0), Q: new Float32Array(0) }, setup.rateHz, STREAM_START);
          odd.process({ I: new Float32Array(5000), Q: new Float32Array(5000) }, setup.rateHz, STREAM_START);
          odd.process({ I: new Float32Array(5000).fill(1), Q: new Float32Array(5000).fill(-1) }, setup.rateHz, STREAM_START);
          odd.control({ type: 'capture', rateHz: setup.rateHz, centreHz: (setup.centreHz ?? 0) + 100_000 });
          odd.process({ I: new Float32Array(5000), Q: new Float32Array(5000) }, setup.rateHz, STREAM_START);
        }).not.toThrow();
      });
    }

    // A multi-channel entry's host makes one decoder per
    // channel from the same module, each told its own freqHz. Instances
    // must share no state: feeding one leaves the other as it was made.
    if (setup.entry.needs?.channels) {
      it('multi-channel: two instances with their own freqHz share no state', () => {
        const a = mod.createDecoder({ rateHz: setup.rateHz, settings: { ...(setup.settings ?? {}), freqHz: 100_000_000 }, now: () => NOW });
        const b = mod.createDecoder({ rateHz: setup.rateHz, settings: { ...(setup.settings ?? {}), freqHz: 100_050_000 }, now: () => NOW });
        const before = { view: b.snapshot(), stats: JSON.stringify(b.stats()) };
        feedAll(a);
        expect(b.snapshot()).toBe(before.view);
        expect(JSON.stringify(b.stats())).toBe(before.stats);
        if (setup.decodes) {
          expect(a.stats().messages).toBeGreaterThan(0);
          for (const row of a.snapshot()?.list?.rows ?? []) if (row.freqHz !== undefined && row.freqHz !== null) expect(row.freqHz).toBe(100_000_000);
        }
        a.dispose();
        b.dispose();
      });
    }

    // A decoder with takeRows hands its rows over once each, in
    // well-formed deltas whose buffers are its own to give (never one
    // buffer twice), keeps pixels out of its snapshot, and a reset drops
    // what it had not handed over yet.
    it('takeRows deltas are well formed, taken once, own buffers; no pixels in the snapshot; reset drops pending rows', () => {
      const d = make();
      if (typeof d.takeRows !== 'function') return;
      const seen = new Set();
      const lines = new Map();
      let total = 0;
      let at = setup.startAtMs ?? STREAM_START;
      for (const block of setup.blocks()) {
        d.process(block, setup.rateHz, at);
        at += ((block instanceof Float32Array ? block.length : block.I.length) * 1000) / setup.rateHz;
        const deltas = d.takeRows();
        expect(Array.isArray(deltas)).toBe(true);
        for (const delta of deltas) {
          expect(typeof delta.plane === 'string' && delta.plane !== '').toBe(true);
          expect(Number.isInteger(delta.width) && delta.width > 0).toBe(true);
          expect(Number.isInteger(delta.from) && delta.from >= 0).toBe(true);
          expect(Number.isInteger(delta.rows) && delta.rows > 0).toBe(true);
          expect(delta.data).toBeInstanceOf(Uint8Array);
          expect(delta.data.length).toBe(delta.width * delta.rows);
          expect(seen.has(delta.data.buffer)).toBe(false);
          seen.add(delta.data.buffer);
          const w = lines.get(delta.plane);
          if (w !== undefined) expect(delta.width).toBe(w);
          lines.set(delta.plane, delta.width);
          total += delta.rows;
        }
        expect(d.takeRows()).toEqual([]);
        expect(buffersOver(d.snapshot(), ROWS_SNAPSHOT_LIMIT)).toEqual([]);
      }
      if (setup.decodes) expect(total).toBeGreaterThan(0);
      feedAll(d);
      d.reset();
      expect(d.takeRows()).toEqual([]);
    });

    it('dispose is idempotent', () => {
      const d = make();
      d.dispose();
      expect(() => d.dispose()).not.toThrow();
    });
  });
}

/** The mod-time check, run here: a worker entry's mod exports createWorker. */
export function expectWorkerModule(entry, mod) {
  if (entry.runsIn !== 'worker') return;
  if (typeof mod.createWorker !== 'function') throw new Error(`decoder ${entry.id}: createWorker`);
}
