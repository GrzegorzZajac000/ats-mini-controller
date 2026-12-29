// App code (not a port).
// Follows: the multi-channel stage (multiChannel.js; Lyons, "Understanding
// Digital Signal Processing", CIC decimation), run inside a Worker.
// A multi-channel run in a
// Worker. The page ships the `iq` tap at the capture rate (transport.js's
// worker transport: pooled slots, transferred and handed back); this
// runtime runs THE SAME pipeline the main thread runs
// (multiChannel.js's processChannels: the wide stage, one sub-channel and
// one decoder per frequency) and answers with the merged view (rows
// newest LAST). No DOM.
//
// Messages in (carried by the
// shared transport): `init { settings, needs }`; `block` (alias `iq`)
// `{ I, Q, length, rateHz, atMs, ctl? }`, where `ctl` lists the `capture
// { rateHz, centreHz }` and `channels { freqsHz, outside }` messages that
// apply from this block on (they may also come on their own); `settings`;
// `reset`; `snapshot` (a request); `dispose` (alias `stop`).
// Messages out: `return` (the block's buffers), `snapshot { changed, view,
// messages, skipped }` (the contract's `output`), `error` (once; then the
// runtime frees everything and ignores the rest).
import { createMergedTransport, groupCentreHz, processChannels } from '../multiChannel.js';
import { createMainTransport } from '../transport.js';

/**
 * @param {{ entryNeeds?: { rateHz: number, bwHz?: number|null } | null,
 *   createDecoder: (o: { rateHz: number, settings: object, now: () => number }) => object,
 *   now?: () => number }} options
 */
export function createMultiRuntime({ entryNeeds = null, createDecoder, now = () => Date.now() }) {
  const run = { entry: { needs: entryNeeds }, freqHz: 0, target: { freqsHz: [] }, stage: null, subs: [], rateHz: 0 };
  let settings = {};
  let centreHz = 0;
  let disposed = false;
  const merged = createMergedTransport({ subs: () => run.subs });

  function makeSub(freqHz) {
    const decoder = createDecoder({ rateHz: run.entry.needs.rateHz, settings: { ...settings, freqHz }, now });
    return { freqHz, pre: null, channel: null, decoder, transport: createMainTransport({ decoder }), outside: false };
  }

  function freeScratch() {
    run.stage = null;
    for (const sub of run.subs) {
      sub.pre = null;
      sub.channel = null;
    }
  }

  const api = {
    init(next = {}) {
      if (next.needs) run.entry.needs = { ...next.needs, bwHz: next.needs.bwHz ?? undefined };
      if (next.settings) settings = next.settings;
    },
    setCapture(rateHz, centre) {
      centreHz = centre;
    },
    /** A new set rebuilds the stage (applyChannels); the same set with new `outside` flags keeps it. */
    setChannels(freqsHz, outside = []) {
      const same = freqsHz.length === run.subs.length && freqsHz.every((hz, i) => hz === run.subs[i].freqHz);
      if (!same) {
        const keep = new Map(run.subs.map(s => [s.freqHz, s]));
        run.subs = freqsHz.map(hz => {
          const old = keep.get(hz);
          if (!old) return makeSub(hz);
          keep.delete(hz);
          return old;
        });
        for (const gone of keep.values()) {
          try { gone.transport.dispose(); } catch { /* gone either way */ }
        }
        run.target = { freqsHz: [...freqsHz] };
        run.freqHz = groupCentreHz(freqsHz);
        freeScratch();
      }
      run.subs.forEach((sub, i) => { sub.outside = Boolean(outside[i]); });
    },
    process(I, Q, rateHz, atMs) {
      if (disposed || !run.entry.needs || run.subs.every(s => s.outside)) return;
      processChannels(run, I, Q, rateHz, centreHz, atMs);
    },
    snapshot: () => merged.snapshot(),
    stats() {
      let skipped = 0;
      for (const sub of run.subs) skipped += sub.transport.stats().drops ?? 0;
      return { messages: merged.stats().messages, skipped };
    },
    setSettings(next) {
      settings = next ?? {};
      merged.setSettings(settings);
    },
    reset() {
      run.stage?.reset();
      merged.reset();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      merged.dispose();
      freeScratch();
      run.subs = [];
    },
    /** For a test and the failure path: are the stage and every sub-channel's scratch gone? */
    scratchFree: () => run.stage === null && run.subs.every(s => s.pre === null && s.channel === null),

    /** One message from the page; returns the answers (each `{ msg, transfer }`). */
    handle(msg) {
      const out = [];
      if (disposed || !msg) return out;
      const control = c => {
        if (c.type === 'capture') api.setCapture(c.rateHz, c.centreHz);
        else if (c.type === 'channels') api.setChannels(c.freqsHz ?? [], c.outside ?? []);
      };
      switch (msg.type) {
        case 'init': api.init(msg); break;
        case 'capture':
        case 'channels': control(msg); break;
        case 'block':
        case 'iq': {
          for (const c of msg.ctl ?? []) control(c);
          const { I, Q } = msg;
          const n = msg.length ?? I.length;
          const atMs = msg.atMs ?? now();
          api.process(n < I.length ? I.subarray(0, n) : I, n < Q.length ? Q.subarray(0, n) : Q, msg.rateHz, atMs);
          out.push({ msg: { type: 'return', I, Q }, transfer: [I.buffer, Q.buffer] });
          break;
        }
        case 'settings': api.setSettings(msg.settings); break;
        case 'reset': api.reset(); break;
        case 'snapshot': {
          const view = api.snapshot();
          const { messages, skipped } = api.stats();
          if (view !== lastView) {
            lastView = view;
            out.push({ msg: { type: 'snapshot', changed: true, view, messages, skipped } });
          } else out.push({ msg: { type: 'snapshot', changed: false, messages, skipped } });
          break;
        }
        case 'dispose':
        case 'stop': api.dispose(); break;
        default: break;
      }
      return out;
    },
  };
  let lastView = null;
  return api;
}

/**
 * The inside of a multi-channel decoder Worker: a decoder's own worker.js
 * calls `runMultiWorker(self, createDecoder)` and nothing else. The
 * decoder's clock is the time the page stamped on the block.
 */
export function runMultiWorker(self, createDecoder, entryNeeds = null) {
  let clock = null;
  const runtime = createMultiRuntime({ entryNeeds, createDecoder, now: () => clock ?? Date.now() });
  let broken = false;
  self.addEventListener('message', event => {
    if (broken) return;
    const msg = event?.data;
    try {
      if (msg?.type === 'block' || msg?.type === 'iq') clock = msg.atMs ?? null;
      for (const { msg: answer, transfer } of runtime.handle(msg)) self.postMessage(answer, transfer ?? []);
      if (msg?.type === 'dispose' || msg?.type === 'stop') self.close?.();
    } catch (error) {
      broken = true;
      try { runtime.dispose(); } catch { /* the worker goes either way */ }
      self.postMessage({ type: 'error', message: String(error?.message ?? error ?? 'error') });
    }
  });
}
