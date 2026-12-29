// App code (not a port).
// How a run reaches its decoder. The
// main transport hands the borrowed block straight through (no copy); the
// worker transport copies into a ring of WORKER_RING pooled buffers (an
// I/Q pair each for an iq tap) and posts them with transfer; the worker
// hands each back after process. Both answer the same interface:
//   { kind, feed(block, rateHz, atMs), tick(nowMs), snapshot(), stats() → { messages, drops },
//     setSettings(s), reset(), dispose() }
// No SharedArrayBuffer (no COOP/COEP). The framework never builds a Worker
// URL: a worker decoder's own load.js does (`createWorker()`).
import { PUBLISH_MS, publishIntervalFor } from './publisher.js';

/** Pooled buffers (slots) per worker run. */
export const WORKER_RING = 4;
/**
 * Slots posted to the worker at once; the rest wait here, so with every
 * slot taken the oldest WAITING block can still be dropped (a posted one
 * cannot be called back).
 */
export const WORKER_IN_FLIGHT = 2;

/** A plane grows in steps of this many rows (at least doubling). */
export const PLANE_GROW_ROWS = 256;
/** The most plane bytes (Σ width × lines) one run keeps; past it rows are refused and `truncated` is set. */
export const PLANE_CAP_BYTES = 32 * 1024 * 1024;

const EMPTY_PLANES_STATS = Object.freeze({ rowsRefused: 0, truncated: false });
/** A Uint8Array from any realm (a structured clone's arrays are the receiver's). */
const isBytes = v => ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === '[object Uint8Array]';

/**
 * The image planes of one run (stats() adds `{ rowsRefused, truncated }`
 * to a transport's only once a row was refused), assembled from a decoder's row deltas
 * (`{ plane, width, from, rows, data: Uint8Array }`, grey, one byte a
 * pixel). Each delta's bytes are copied once into its plane; a plane
 * grows by at least doubling, in PLANE_GROW_ROWS steps. The cap counts the
 * image bytes received; allocated buffers can run a little past it (peak
 * ~36.75 MiB with 3–6 channels, plus one copy while a plane grows). A delta past the plane's end leaves the gap black (0); one
 * over existing lines overwrites them; a width other than the plane's, a
 * malformed delta, or one that would pass the cap is refused and counted
 * (the cap also sets `truncated`). Never throws on a delta.
 */
export function createPlaneStore({ capBytes = PLANE_CAP_BYTES } = {}) {
  /** @type {Map<string, { width: number, lines: number, capRows: number, buf: Uint8Array }>} */
  const planes = new Map();
  let bytes = 0;
  let rowsRefused = 0;
  let truncated = false;
  let view = null;
  let dirty = false;

  function mergeOne(d) {
    const ok = d && typeof d.plane === 'string' && d.plane !== '' && Number.isInteger(d.width) && d.width > 0
      && Number.isInteger(d.from) && d.from >= 0 && Number.isInteger(d.rows) && d.rows > 0
      && isBytes(d.data) && d.data.length === d.width * d.rows;
    if (!ok) {
      rowsRefused += Number.isInteger(d?.rows) && d.rows > 0 ? d.rows : 1;
      return;
    }
    let p = planes.get(d.plane);
    if (p && p.width !== d.width) {
      rowsRefused += d.rows;
      return;
    }
    const lines = p ? p.lines : 0;
    const end = d.from + d.rows;
    const grow = Math.max(0, end - lines) * d.width;
    if (bytes + grow > capBytes) {
      truncated = true;
      rowsRefused += d.rows;
      return;
    }
    if (!p || end > p.capRows) {
      // At least double, rounded up to PLANE_GROW_ROWS, but never past what the cap leaves.
      const most = lines + Math.floor((capBytes - bytes) / d.width);
      const want = Math.ceil(Math.max(end, 2 * (p?.capRows ?? 0)) / PLANE_GROW_ROWS) * PLANE_GROW_ROWS;
      const capRows = Math.max(end, Math.min(want, most));
      const buf = new Uint8Array(capRows * d.width);
      if (p) buf.set(p.buf.subarray(0, p.lines * p.width));
      p = { width: d.width, lines, capRows, buf };
      planes.set(d.plane, p);
    } else if (d.from > lines) {
      p.buf.fill(0, lines * d.width, d.from * d.width);
    }
    p.buf.set(d.data, d.from * d.width);
    if (end > lines) {
      p.lines = end;
      bytes += grow;
    }
    dirty = true;
  }

  return {
    /** Merge a list of deltas (anything not a list is ignored). */
    merge(deltas) {
      if (!Array.isArray(deltas)) return;
      for (const d of deltas) mergeOne(d);
    },
    /** null without planes, else a frozen `{ [plane]: { width, lines, data } }`; a new object only after rows came in or a clear. */
    planes() {
      if (dirty) {
        dirty = false;
        const out = {};
        for (const [name, p] of planes) out[name] = Object.freeze({ width: p.width, lines: p.lines, data: p.buf.subarray(0, p.lines * p.width) });
        view = Object.freeze(out);
      }
      return view;
    },
    stats() {
      return rowsRefused === 0 && !truncated ? EMPTY_PLANES_STATS : { rowsRefused, truncated };
    },
    /** A seek or a new pass: everything goes, the cap and its counters too. */
    clear() {
      planes.clear();
      bytes = 0;
      rowsRefused = 0;
      truncated = false;
      view = null;
      dirty = false;
    },
  };
}

/** The decoder runs here, on the main thread: the block is borrowed, read only, valid for this call. */
export function createMainTransport({ decoder }) {
  let disposed = false;
  // The same row deltas as a Worker's, taken before each snapshot.
  const store = typeof decoder.takeRows === 'function' ? createPlaneStore() : null;
  return {
    kind: 'main',
    feed(block, rateHz, atMs) {
      if (!disposed) decoder.process(block, rateHz, atMs);
    },
    tick() {},
    snapshot() {
      if (disposed) return null;
      store?.merge(decoder.takeRows());
      return decoder.snapshot();
    },
    planes() {
      return disposed ? null : store?.planes() ?? null;
    },
    stats() {
      if (disposed) return { messages: 0, drops: 0 };
      const stats = decoder.stats();
      // A decoder's own skips (FT8's late slots) are the run's drops.
      const out = { messages: stats?.messages ?? 0, drops: stats?.skipped ?? 0 };
      const planeStats = store?.stats() ?? EMPTY_PLANES_STATS;
      return planeStats === EMPTY_PLANES_STATS ? out : { ...out, ...planeStats };
    },
    setSettings(settings) {
      if (!disposed) decoder.setSettings(settings);
    },
    reset() {
      if (disposed) return;
      store?.clear();
      decoder.reset();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      decoder.dispose();
    },
  };
}

/**
 * The decoder runs in `worker` (a decoder's own `createWorker()`).
 * `ring` and `minSamples` (a decoder module opts in by
 * exporting `workerTransport = { ring, minSamples }`): blocks are gathered
 * into a slot until it holds at least `minSamples`, so a decoder whose
 * worker is busy for seconds at a time (FT8's slot decode) loses no stream
 * while the ring holds. The defaults: four slots, one block
 * each.
 * A worker error, its `error` event or a `messageerror` terminates it at
 * once; every later call then throws, so the host fails the run once
 * (status `error`) and never restarts it.
 * A `captureIq` tap goes over as I/Q slots, like `iq`. Listen:
 * `{ type: 'audio', L, R?, rateHz, atMs }` from the worker goes to
 * `audioSink(msg)` (the host's; ignored without one). setSettings
 * makes the next tick ask for a snapshot at once, and once more when a
 * request was already out (its answer predates the change). Planes:
 * `{ type: 'rows', deltas }` (posted before its snapshot answer) is merged
 * into planes(); a reset clears them, and the rows of a request that was
 * out at the reset are not merged.
 * @param {{ worker: Worker, now: () => number, tap: 'audio'|'composite'|'iq'|'fm'|'capture'|'captureIq',
 *   rateHz?: number, settings?: object, intervalMs?: number, audioSink?: (msg: object) => void }} options
 */
export function createWorkerTransport({ worker, now = () => Date.now(), tap, rateHz = 0, settings = {}, intervalMs = PUBLISH_MS, ring = WORKER_RING, minSamples = 0, init = null, audioSink = null }) {
  const iq = tap === 'iq' || tap === 'captureIq';
  /** @type {{ I: Float32Array|null, Q: Float32Array|null, length: number, rateHz: number, atMs: number }[]} */
  const free = [];
  const waiting = [];
  const inFlight = [];
  // At least one slot more than may be in flight, else a full ring has no
  // waiting block to drop and take() fails.
  const slots = Math.max(ring, WORKER_IN_FLIGHT + 1);
  for (let i = 0; i < slots; i++) free.push({ I: null, Q: null, length: 0, rateHz: 0, atMs: 0, ctl: null });
  /** Control messages waiting for the next block (they ride in order with it). */
  let pendingCtl = [];
  /** The slot being gathered into (minSamples > 0), or null. */
  let filling = null;
  let messages = 0;
  let drops = 0;
  let skipped = 0;
  let cpuMs = 0;
  let view = null;
  let asking = false;
  let reask = false;
  let nextAskAt = -Infinity;
  let disposed = false;
  let failure = null;
  const store = createPlaneStore();
  /** A snapshot request was out at reset(): its rows (and view) predate it. */
  let staleRows = false;

  const live = () => {
    if (failure) throw failure;
    return !disposed;
  };

  function post(slot) {
    const msg = { type: 'block', I: slot.I, length: slot.length, rateHz: slot.rateHz, atMs: slot.atMs };
    if (iq) msg.Q = slot.Q;
    if (slot.ctl) {
      msg.ctl = slot.ctl;
      slot.ctl = null;
    }
    const transfer = iq ? [slot.I.buffer, slot.Q.buffer] : [slot.I.buffer];
    slot.I = null;
    slot.Q = null;
    inFlight.push(slot);
    worker.postMessage(msg, transfer);
  }

  function pump() {
    while (inFlight.length < WORKER_IN_FLIGHT && waiting.length > 0) post(waiting.shift());
  }

  /** A free slot, else the oldest waiting one (a drop). */
  function take() {
    const slot = free.pop();
    if (slot) return slot;
    drops += 1;
    const dropped = waiting.shift();
    // A dropped block's control messages still apply, before the next block's.
    if (dropped.ctl) {
      const next = waiting[0];
      if (next) next.ctl = dropped.ctl.concat(next.ctl ?? []);
      else pendingCtl = dropped.ctl.concat(pendingCtl);
      dropped.ctl = null;
    }
    return dropped;
  }

  function flushFilling() {
    waiting.push(filling);
    filling = null;
    pump();
  }

  /** Room for `need` samples in the slot, keeping its first `keep`. */
  function room(slot, need, keep) {
    if (slot.I && slot.I.length >= need) return;
    const size = minSamples > 0 ? Math.max(need, minSamples * 2) : need;
    const I = new Float32Array(size);
    if (keep > 0) I.set(slot.I.subarray(0, keep));
    slot.I = I;
    if (iq) {
      const Q = new Float32Array(size);
      if (keep > 0) Q.set(slot.Q.subarray(0, keep));
      slot.Q = Q;
    }
  }

  function onMessage(event) {
    if (disposed || failure) return;
    const msg = event?.data;
    if (!msg) return;
    if (msg.type === 'return') {
      const slot = inFlight.shift();
      if (!slot) return;
      slot.I = msg.I ?? null;
      slot.Q = msg.Q ?? null;
      free.push(slot);
      pump();
    } else if (msg.type === 'rows') {
      if (!staleRows) store.merge(msg.deltas);
    } else if (msg.type === 'snapshot') {
      asking = false;
      staleRows = false;
      if (reask) {
        reask = false;
        nextAskAt = -Infinity;
      }
      if (typeof msg.messages === 'number') messages = msg.messages;
      if (typeof msg.skipped === 'number') skipped = msg.skipped;
      if (typeof msg.cpuMs === 'number') cpuMs = msg.cpuMs;
      if (msg.changed) view = msg.view ?? null;
    } else if (msg.type === 'audio') {
      audioSink?.(msg);
    } else if (msg.type === 'error') {
      fail(new Error(`decoder worker: ${msg.message ?? 'error'}`));
    }
  }

  const onError = () => fail(new Error('decoder worker: error event'));
  const onMessageError = () => fail(new Error('decoder worker: messageerror'));

  function detach() {
    worker.removeEventListener('message', onMessage);
    worker.removeEventListener('error', onError);
    worker.removeEventListener('messageerror', onMessageError);
    free.length = 0;
    waiting.length = 0;
    inFlight.length = 0;
    filling = null;
    view = null;
    store.clear();
  }

  function fail(error) {
    if (failure || disposed) return;
    failure = error;
    detach();
    worker.terminate();
  }

  worker.addEventListener('message', onMessage);
  worker.addEventListener('error', onError);
  worker.addEventListener('messageerror', onMessageError);
  worker.postMessage({ type: 'init', tap, rateHz, settings, ...init });

  return {
    kind: 'worker',
    feed(block, blockRateHz, atMs) {
      if (!live()) return;
      const I = iq ? block.I : block;
      const n = I.length;
      // The host's block time; `now()` only for a caller that gave none.
      const t = Number.isFinite(atMs) ? atMs : now();
      if (filling && filling.rateHz !== blockRateHz) flushFilling();
      if (!filling) {
        // With every slot taken, the oldest waiting block makes room.
        filling = take();
        filling.length = 0;
        filling.rateHz = blockRateHz;
        filling.atMs = t;
        if (pendingCtl.length > 0) {
          filling.ctl = pendingCtl;
          pendingCtl = [];
        }
      }
      const at = filling.length;
      room(filling, at + n, at);
      filling.I.set(I, at);
      if (iq) filling.Q.set(block.Q, at);
      filling.length = at + n;
      if (filling.length >= minSamples) flushFilling();
    },
    tick(nowMs) {
      if (!live() || asking || nowMs < nextAskAt) return;
      asking = true;
      nextAskAt = nowMs + intervalMs;
      worker.postMessage({ type: 'snapshot' });
    },
    snapshot() {
      return live() ? view : null;
    },
    planes() {
      return live() ? store.planes() : null;
    },
    stats() {
      if (!live()) return { messages: 0, drops: 0 };
      const planeStats = store.stats();
      const out = cpuMs > 0 ? { messages, drops: drops + skipped, cpuMs } : { messages, drops: drops + skipped };
      return planeStats === EMPTY_PLANES_STATS ? out : { ...out, ...planeStats };
    },
    setSettings(next) {
      if (!live()) return;
      worker.postMessage({ type: 'settings', settings: next });
      // The view the new settings make is asked for at once.
      nextAskAt = -Infinity;
      if (asking) reask = true;
    },
    reset() {
      if (!live()) return;
      // What waits belongs to the station before: gone, and not a drop
      // (its control messages are kept, in order, for the next block).
      const kept = [];
      for (const slot of [...waiting, filling]) {
        if (slot?.ctl) kept.push(...slot.ctl);
        if (slot) slot.ctl = null;
      }
      pendingCtl = kept.concat(pendingCtl);
      while (waiting.length > 0) free.push(waiting.pop());
      if (filling) {
        free.push(filling);
        filling = null;
      }
      store.clear();
      staleRows = asking;
      worker.postMessage({ type: 'reset' });
    },
    /**
     * A control message for the worker (`capture`, `channels`),
     * delivered with the next block so it applies exactly from there on.
     */
    control(msg) {
      if (!live()) return;
      if (filling && filling.length > 0) flushFilling();
      pendingCtl.push(msg);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pendingCtl = [];
      if (failure) return;
      detach();
      try { worker.postMessage({ type: 'dispose' }); } finally { worker.terminate(); }
    },
  };
}

/**
 * The host's transport for a run whose module just loaded. A worker entry
 * whose module has `createWorker`, on a page that has Workers, runs in
 * one; everything else on the main thread (the fallback), through the
 * module's `createDecoder`, or the one its `loadDecoder()` resolves to.
 * A `createWorker()` that throws fails the start. A `captureIq`
 * entry without a Worker throws an error whose `reason` is 'worker' (no
 * main fallback; the host lists the run as unsupported), and so does,
 * any worker entry whose module has `createWorker` and
 * neither `createDecoder` nor `loadDecoder` (a Worker-only decoder).
 * @returns {Promise<{ transport: object, runsIn: 'main'|'worker' }>}
 */
export async function createTransportFor({ entry, module, settings, now, rateHz, audioSink = null }) {
  const captureIq = entry?.needs?.tap === 'captureIq';
  // A main entry's module is never asked for createWorker (a module mock may not have one).
  const hasWorker = (entry?.runsIn === 'worker' || captureIq) && typeof module.createWorker === 'function' && typeof globalThis.Worker === 'function';
  // The complex capture is decoded in a Worker or not at all;
  // So is a module that brings no main-thread decoder.
  // Read only without a Worker: a module (or a test's module mock) need not have the main exports.
  const workerOnly = () => entry?.runsIn === 'worker' && typeof module.createWorker === 'function'
    && typeof module.createDecoder !== 'function' && typeof module.loadDecoder !== 'function';
  if (!hasWorker && (captureIq || workerOnly())) {
    throw Object.assign(new Error(`decoder ${entry.id}: needs a Worker`), { reason: 'worker' });
  }
  if (hasWorker) {
    const worker = module.createWorker();
    const options = module.workerTransport ?? {};
    return {
      transport: createWorkerTransport({
        worker, now, tap: entry.needs.tap, rateHz, settings, intervalMs: publishIntervalFor(entry),
        ring: Number.isInteger(options.ring) && options.ring > WORKER_IN_FLIGHT ? options.ring : WORKER_RING,
        minSamples: Number.isInteger(options.minSamples) && options.minSamples > 0 ? options.minSamples : 0,
        audioSink,
      }),
      runsIn: 'worker',
    };
  }
  const make = await resolveDecoderFactory(entry, module);
  const decoder = make({ rateHz, settings, now });
  return { transport: createMainTransport({ decoder }), runsIn: 'main' };
}


/**
 * The module's createDecoder, or the one its loadDecoder() resolves to
 * (a worker entry's module may keep its decoder out of its own
 * chunk). Throws when there is none. Multi-channel runs build
 * one decoder per channel with it.
 */
export async function resolveDecoderFactory(entry, module) {
  const make = typeof module.createDecoder === 'function' ? module.createDecoder : (await module.loadDecoder?.())?.createDecoder;
  if (typeof make !== 'function') throw new Error(`decoder ${entry?.id}: no createDecoder`);
  return make;
}
