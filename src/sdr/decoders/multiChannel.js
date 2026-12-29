// App code (not a port).
// Multi-channel runs:
// one `iq` run decodes up to MAX_RUN_CHANNELS frequencies through ONE
// shared wide DecoderChannel stage (centred between the outermost
// frequencies, at the capture rate over the largest integer that still
// covers 1.25 × (span + bwHz)), then one cheap narrow sub-channel and one
// single-channel decoder per frequency. This file holds the pure rules
// and the run's code: the shared stage, the sub-channels, the merged
// transport. DecoderHost loads this module with the first multi-channel
// run (the engine chunk carries none of it until then).
import { FrequencyShifter } from '../dsp/filters.js';
import { DecoderChannel } from './DecoderChannel.js';
import { checkChannels, groupCentreHz, spanOf } from './channelSet.js';
import { publishIntervalFor } from './publisher.js';
import { createMainTransport, createWorkerTransport, resolveDecoderFactory, WORKER_RING } from './transport.js';

// The pure set rules live in registry.js (the engine needs them before any
// multi-channel run starts); re-exported here under the same names.
export { checkChannels, groupCentreHz, spanOf };

/**
 * How far beyond the channels the stage's output reaches. The first design said 1.25;
 * the stage is a shift plus a CIC3 (a DecoderChannel stage,
 * whose long FIR runs at the stage's output rate, cost 1.04× of an NFM
 * VFO on its own), and a CIC3 holds what folds onto the outermost
 * channels ~27 dB down (measured; < 1 dB droop) at a margin of 1.6; 2 would give
 * ~36 dB but its sub-channels run at a higher rate (0.61× in the cost test).
 */
export const STAGE_MARGIN = 1.6;
/** A sub-channel's own first CIC3 stops at SUB_MARGIN × bwHz (≥ 2 × the decoder's rate), then a DecoderChannel. */
export const SUB_MARGIN = 4;

/** The rate a sub-channel's first stage asks for. */
export function subTargetHz(bwHz, rateHz) {
  return Math.max(SUB_MARGIN * bwHz, 2 * rateHz);
}
/** Rows a merged view keeps (newest kept). */
export const MERGED_MAX_ROWS = 500;



/**
 * The rate the stage asks DecoderChannel for: 1.25 × (span + bwHz), never
 * below the decoder's own rate. DecoderChannel then decimates by the
 * largest integer that keeps its output at or above it.
 */
export function stageTargetHz(spanHz, bwHz, rateHz = 0) {
  return Math.max(STAGE_MARGIN * (spanHz + bwHz), rateHz);
}

/** The stage's output rate: captureRate / k, k the largest integer with an output ≥ 1.25 · (span + bw). */
export function stageRateFor(captureRateHz, spanHz, bwHz, rateHz = 0) {
  const k = Math.max(1, Math.floor(captureRateHz / stageTargetHz(spanHz, bwHz, rateHz)));
  return captureRateHz / k;
}


const rowTime = row => (Number.isFinite(row?.atMs) ? row.atMs : (Number.isFinite(row?.cells?.time) ? row.cells.time : 0));

/** Sum of the numeric fields of several stats objects. */
function sumStats(list) {
  const out = {};
  for (const s of list) {
    if (!s) continue;
    for (const [k, v] of Object.entries(s)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = (out[k] ?? 0) + v;
  }
  return out;
}

// A part's row, keyed by channel and carrying its frequency; the same
// object for the same row and channel (MessageList keeps its identities).
const wrapped = new WeakMap();
function wrapRow(row, index, freqHz) {
  let byIndex = wrapped.get(row);
  if (!byIndex) {
    byIndex = new Map();
    wrapped.set(row, byIndex);
  }
  let out = byIndex.get(index);
  if (!out) {
    out = Object.freeze({ ...row, key: `c${index}:${row.key}`, freqHz: row.freqHz ?? freqHz });
    byIndex.set(index, out);
  }
  return out;
}

function mergeRows(lists, maxRows) {
  const all = [];
  for (const { rows, index, freqHz } of lists) for (const row of rows) all.push(wrapRow(row, index, freqHz));
  // Stable by time: rows of one channel keep their order.
  all.sort((a, b) => rowTime(a) - rowTime(b));
  const cut = Math.max(0, all.length - maxRows);
  return { rows: Object.freeze(cut > 0 ? all.slice(cut) : all), cut };
}

/**
 * One view out of each channel's. `parts` are `[{ freqHz, outside,
 * output, stats }]` in channel order (`output` the decoder's snapshot or
 * null, `stats` its stats()). The list (and table) rows of every channel,
 * each keyed by channel and carrying its `freqHz`, in time order with the
 * NEWEST LAST, as the decoders append them and MessageList reads them
 * (not newest first), capped at
 * `maxRows` (the newest kept; what is cut counts as dropped); spots
 * concatenated; any other view key is the first channel's that has one.
 * `stats` sums the numeric stats and lists `perChannel: [{ freqHz,
 * outside, stats }]`. The entry's legal class is the run's.
 */
export function mergeChannelOutputs(parts, { maxRows = MERGED_MAX_ROWS } = {}) {
  const views = parts.map(p => p.output ?? null);
  const merged = {};
  const listParts = [];
  const tableParts = [];
  let dropped = 0;
  let columns = null;
  const spots = [];
  let anySpots = false;
  views.forEach((view, index) => {
    if (!view) return;
    const freqHz = parts[index].freqHz;
    if (view.list) {
      listParts.push({ rows: view.list.rows ?? [], index, freqHz });
      dropped += view.list.dropped ?? 0;
    }
    if (view.table) {
      columns ??= view.table.columns;
      tableParts.push({ rows: view.table.rows ?? [], index, freqHz });
    }
    if (view.spots) {
      anySpots = true;
      spots.push(...view.spots);
    }
    for (const key of Object.keys(view)) {
      if (key === 'list' || key === 'table' || key === 'spots' || key in merged) continue;
      merged[key] = view[key];
    }
  });
  if (listParts.length > 0) {
    const { rows, cut } = mergeRows(listParts, maxRows);
    merged.list = Object.freeze({ rows, dropped: dropped + cut });
  }
  if (tableParts.length > 0) merged.table = Object.freeze({ columns, rows: mergeRows(tableParts, maxRows).rows });
  if (anySpots) merged.spots = Object.freeze(spots);
  merged.stats = Object.freeze({
    ...sumStats(parts.map(p => p.stats)),
    perChannel: Object.freeze(parts.map(p => Object.freeze({ freqHz: p.freqHz, outside: Boolean(p.outside), stats: p.stats ?? null }))),
  });
  return Object.freeze(merged);
}

/**
 * The run loop's transport for a multi-channel run (the host's interface:
 * tick, snapshot, stats, setSettings, reset, dispose). `subs()` gives the
 * run's sub-channels `[{ freqHz, outside, decoder, transport }]` now (the
 * set changes under it). The snapshot is
 * the merged view, the same object while no channel's view and no
 * channel's `outside` changed.
 */
export function createMergedTransport({ subs, maxRows = MERGED_MAX_ROWS }) {
  let lastViews = [];
  let lastOutside = [];
  let lastFreqs = [];
  let view = null;
  let disposed = false;
  return {
    kind: 'main',
    feed() {},
    tick(nowMs) {
      for (const s of subs()) s.transport.tick(nowMs);
    },
    snapshot() {
      if (disposed) return null;
      const list = subs();
      const views = list.map(s => s.transport.snapshot());
      const same = view && views.length === lastViews.length
        && views.every((v, i) => v === lastViews[i] && list[i].outside === lastOutside[i] && list[i].freqHz === lastFreqs[i]);
      if (same) return view;
      lastViews = views;
      lastOutside = list.map(s => s.outside);
      lastFreqs = list.map(s => s.freqHz);
      if (views.every(v => !v)) {
        view = null;
        return null;
      }
      view = mergeChannelOutputs(list.map((s, i) => ({
        freqHz: s.freqHz, outside: s.outside, output: views[i], stats: s.decoder?.stats?.() ?? null,
      })), { maxRows });
      return view;
    },
    stats() {
      let messages = 0;
      let drops = 0;
      let cpuMs = 0;
      for (const s of subs()) {
        const st = s.transport.stats();
        messages += st.messages ?? 0;
        drops += st.drops ?? 0;
        cpuMs += st.cpuMs ?? 0;
      }
      return cpuMs > 0 ? { messages, drops, cpuMs } : { messages, drops };
    },
    setSettings(next) {
      for (const s of subs()) s.transport.setSettings({ ...next, freqHz: s.freqHz });
    },
    reset() {
      for (const s of subs()) {
        s.transport.reset();
        s.pre?.reset();
        s.channel?.reset();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of subs()) {
        try { s.transport.dispose(); } catch { /* gone either way */ }
      }
      view = null;
    },
  };
}

/** Three cascaded k-boxcars as one kernel (length 3k − 2), summing to 1. */
function cic3(k) {
  let h = new Float64Array(k).fill(1);
  for (let pass = 1; pass < 3; pass++) {
    const next = new Float64Array(h.length + k - 1);
    for (let i = 0; i < h.length; i++) for (let j = 0; j < k; j++) next[i + j] += h[i];
    h = next;
  }
  const sum = k * k * k;
  return Float32Array.from(h, v => v / sum);
}

/**
 * The shared stage: the group centre shifted to DC, then
 * decimated by k = captureRate / stageRateFor(...) through a CIC3 kernel
 * evaluated only at the kept instants. The shifter writes straight into a
 * buffer that keeps the kernel's history in front of the block, so the
 * per-sample work is the shift alone; the symmetric kernel is folded (one
 * multiply per tap pair). `process(I, Q)` → `{ I, Q, rate }`, borrowed
 * until the next call; nothing is allocated once the scratch has grown.
 */
export class WideStage {
  constructor({ sampleRate, offsetHz, targetHz }) {
    this.targetHz = targetHz;
    this.offsetHz = offsetHz;
    this.sampleRate = 0;
    this.shifter = new FrequencyShifter(sampleRate, -offsetHz);
    this.bI = new Float32Array(0);
    this.bQ = new Float32Array(0);
    this.oI = new Float32Array(0);
    this.oQ = new Float32Array(0);
    this.out = { I: null, Q: null, rate: 0 };
    this.setSampleRate(sampleRate);
  }

  get rate() {
    return this.sampleRate / this.k;
  }

  setSampleRate(hz) {
    if (hz === this.sampleRate) return;
    this.sampleRate = hz;
    this.k = Math.max(1, Math.floor(hz / this.targetHz));
    this.kernel = cic3(this.k);
    this.hist = this.kernel.length - 1;
    this.bI = new Float32Array(0);
    this.bQ = new Float32Array(0);
    // The next kept instant, counted from the block's first sample.
    this.phase = this.k - 1;
    this.shifter.setFrequency(hz, -this.offsetHz);
    this.out.rate = hz / this.k;
  }

  setOffset(hz) {
    if (hz === this.offsetHz) return;
    this.offsetHz = hz;
    this.shifter.setFrequency(this.sampleRate, -hz);
  }

  reset() {
    this.shifter.reset();
    this.bI.fill(0);
    this.bQ.fill(0);
    this.phase = this.k - 1;
  }

  process(I, Q) {
    const n = I.length;
    const h = this.hist;
    if (this.bI.length < h + n) {
      const bI = new Float32Array(h + n);
      const bQ = new Float32Array(h + n);
      if (this.bI.length >= h) {
        bI.set(this.bI.subarray(0, h));
        bQ.set(this.bQ.subarray(0, h));
      }
      this.bI = bI;
      this.bQ = bQ;
    }
    const cap = Math.ceil(n / this.k) + 1;
    if (this.oI.length < cap) {
      this.oI = new Float32Array(cap);
      this.oQ = new Float32Array(cap);
    }
    const { bI, bQ, kernel, k, oI, oQ } = this;
    this.shifter.processBlock(I, Q, bI.subarray(h, h + n), bQ.subarray(h, h + n));
    const len = kernel.length;
    const half = len >> 1;
    const odd = (len & 1) === 1;
    let out = 0;
    let i = this.phase;
    for (; i < n; i += k) {
      // Stream samples i − len + 1 … i sit at buffer i … i + len − 1 (h = len − 1).
      const s = i;
      let accI = odd ? kernel[half] * bI[s + half] : 0;
      let accQ = odd ? kernel[half] * bQ[s + half] : 0;
      for (let j = 0; j < half; j++) {
        const c = kernel[j];
        const a = s + j;
        const b = s + len - 1 - j;
        accI += c * (bI[a] + bI[b]);
        accQ += c * (bQ[a] + bQ[b]);
      }
      oI[out] = accI;
      oQ[out] = accQ;
      out++;
    }
    this.phase = i - n;
    // Keep the last `h` samples in front for the next block.
    if (h > 0) {
      bI.copyWithin(0, n, n + h);
      bQ.copyWithin(0, n, n + h);
    }
    this.out.I = oI.subarray(0, out);
    this.out.Q = oQ.subarray(0, out);
    return this.out;
  }
}


// --- Multi-channel runs (moved out of DecoderHost so the engine chunk carries none of
// it until a multi-channel entry starts) -------------------

/**
 * A multi-channel run. A channel whose band leaves the
 * capture is not fed (and marked); the run says `outside` only when
 * every channel does. The shared stage takes the group's centre to DC at
 * capture / k (multiChannel.js), each sub-channel its frequency to DC at
 * the decoder's rate, and each channel's own decoder reads that.
 */
export function feedChannels(host, run, I, Q, rateHz, captureCentreHz) {
  const half = rateHz / 2;
  let changed = false;
  let fed = 0;
  for (const sub of run.subs) {
    const outside = Math.abs(sub.freqHz - captureCentreHz) + run.edgeHz > half;
    if (outside !== sub.outside) {
      sub.outside = outside;
      changed = true;
    }
    if (!outside) fed += 1;
  }
  if (changed) channelsChanged(host, run);
  if (fed === 0) {
    if (!run.outside) {
      run.outside = true;
      host.statusChanged(run);
    }
    return;
  }
  if (run.outside) {
    run.outside = false;
    host.statusChanged(run);
  }
  const t0 = host.now();
  try {
    if (run.worker) {
      // The Worker runs the same pipeline (multiRuntime.js); here only
      // the hand-off, with what changed riding in order with the blocks.
      if (rateHz !== run.sentRate || captureCentreHz !== run.sentCentre) {
        run.sentRate = rateHz;
        run.sentCentre = captureCentreHz;
        run.transport.control({ type: 'capture', rateHz, centreHz: captureCentreHz });
      }
      if (changed || run.sentChannels !== run.channelsView) sendChannels(run);
      run.transport.feed({ I, Q }, rateHz, host.wallNow());
    } else processChannels(run, I, Q, rateHz, captureCentreHz, host.wallNow());
  } catch {
    host.fail(run);
    return;
  }
  run.cpuMs += host.now() - t0;
}

/**
 * One capture block through a multi-channel run's stage and sub-channels
 * into its decoders: the main thread and the Worker run
 * this SAME function. `run` = { entry: { needs }, freqHz (the group
 * centre), target: { freqsHz }, stage, subs: [{ freqHz, outside, pre,
 * channel, transport }], rateHz }; subs marked outside are skipped.
 */
export function processChannels(run, I, Q, rateHz, captureCentreHz, atMs) {
  const offset = run.freqHz - captureCentreHz;
  // One channel needs no stage; its sub-channel reads the capture
  // (the single-channel path).
  let wide = { I, Q, rate: rateHz };
  let centreHz = captureCentreHz;
  if (run.subs.length > 1) {
    if (!run.stage) {
      const bw = run.entry.needs.bwHz ?? run.entry.needs.rateHz;
      const target = stageTargetHz(spanOf(run.target.freqsHz), bw, run.entry.needs.rateHz);
      run.stage = new WideStage({ sampleRate: rateHz, offsetHz: offset, targetHz: target });
    } else {
      run.stage.setSampleRate(rateHz);
      run.stage.setOffset(offset);
    }
    wide = run.stage.process(I, Q);
    centreHz = run.freqHz;
  }
  const needs = run.entry.needs;
  for (const sub of run.subs) {
    if (sub.outside) continue;
    const offsetHz = sub.freqHz - centreHz;
    let input = wide;
    if (run.stage) {
      // Behind the stage: a shift + CIC3 to SUB_MARGIN × bw, then the DecoderChannel at DC.
      if (!sub.pre) sub.pre = new WideStage({ sampleRate: wide.rate, offsetHz, targetHz: subTargetHz(needs.bwHz ?? needs.rateHz, needs.rateHz) });
      else {
        sub.pre.setSampleRate(wide.rate);
        sub.pre.setOffset(offsetHz);
      }
      input = sub.pre.process(wide.I, wide.Q);
    }
    const channelOffset = run.stage ? 0 : offsetHz;
    if (!sub.channel) {
      sub.channel = new DecoderChannel({ sampleRate: input.rate, offsetHz: channelOffset, outRateHz: needs.rateHz, bwHz: needs.bwHz ?? null });
    } else {
      sub.channel.setSampleRate(input.rate);
      sub.channel.setOffset(channelOffset);
    }
    const out = sub.channel.process(input.I, input.Q);
    run.rateHz = out.rate;
    sub.transport.feed(out, out.rate, atMs);
  }
}

export function applyChannels(host, run, freqsHz) {
  run.target = Object.freeze({ kind: 'freqs', freqsHz: Object.freeze([...freqsHz]) });
  run.freqHz = groupCentreHz(freqsHz);
  run.stage = null;
  if (!run.transport) return;
  const keep = new Map(run.subs.map(s => [s.freqHz, s]));
  const next = freqsHz.map(hz => {
    const old = keep.get(hz);
    if (old) {
      keep.delete(hz);
      old.channel = null;
      old.pre = null;
      return old;
    }
    return makeSub(host, run, hz);
  });
  for (const gone of keep.values()) {
    try { gone.transport?.dispose(); } catch { /* gone either way */ }
  }
  run.subs = next;
  channelsChanged(host, run, true);
}

/** The Worker's channel set and which of them the capture holds (after the blocks before it). */
function sendChannels(run) {
  run.sentChannels = run.channelsView;
  run.transport.control({ type: 'channels', freqsHz: run.subs.map(s => s.freqHz), outside: run.subs.map(s => s.outside) });
}

export function makeSub(host, run, freqHz) {
  // In a Worker run the main side keeps only the channel's place.
  if (run.worker) return { freqHz, pre: null, channel: null, decoder: null, transport: null, outside: false };
  const decoder = run.make({ rateHz: run.entry.needs.rateHz, settings: { ...run.settings, freqHz }, now: host.wallNow });
  return { freqHz, pre: null, channel: null, decoder, transport: createMainTransport({ decoder }), outside: false };
}

/** The run summary's per-channel list (a new frozen array only when a value changed). */
export function channelsChanged(host, run, quiet = false) {
  run.channelsView = Object.freeze(run.subs.map(s => Object.freeze({ freqHz: s.freqHz, outside: s.outside })));
  if (!quiet) host.emitRuns();
}

/** A multi-channel run's decoders (main thread) behind one merged transport. */
export async function channelTransport(host, run, module) {
  const entry = run.entry;
  if (entry.runsIn === 'worker') {
    // A worker channels entry's load.js must say how its blocks travel.
    const options = module.workerTransport;
    if (!options) throw new Error(`decoder ${entry.id}: no workerTransport`);
    if (typeof module.createWorker === 'function' && typeof globalThis.Worker === 'function') {
      const worker = module.createWorker();
      run.worker = true;
      run.subs = run.target.freqsHz.map(hz => makeSub(host, run, hz));
      channelsChanged(host, run, true);
      const transport = createWorkerTransport({
        worker, now: host.wallNow, tap: 'iq', rateHz: entry.needs.rateHz, settings: run.settings,
        intervalMs: publishIntervalFor(entry),
        ring: Number.isInteger(options.ring) && options.ring >= 2 ? options.ring : WORKER_RING,
        minSamples: Number.isInteger(options.minSamples) && options.minSamples > 0 ? options.minSamples : 0,
        init: { needs: { rateHz: entry.needs.rateHz, bwHz: entry.needs.bwHz ?? null } },
      });
      return { transport, runsIn: 'worker' };
    }
  }
  run.make = await resolveDecoderFactory(entry, module);
  const freqsHz = run.target.freqsHz;
  run.subs = freqsHz.map(hz => makeSub(host, run, hz));
  channelsChanged(host, run, true);
  return { transport: createMergedTransport({ subs: () => run.subs }), runsIn: 'main' };
}

