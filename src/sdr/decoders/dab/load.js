// App code (not a port).
// ETSI EN 300 401 (DAB) / TS 102 563 (DAB+): the `dab` entry's lazy module,
// reached only through its registry
// entry's load(). Worker only: no createDecoder and no
// loadDecoder, so a page without Workers lists the run as `unsupported`
// (reason `worker`) and nothing is decoded on the main thread. The Worker
// URL literal must sit in this file for Turbopack to emit the worker chunk.
//
// Inside the worker (worker.js): each block is `{ I, Q }` at exactly
// 2.048 MS/s; the block message's `ctl` array (`{ type: 'capture', rateHz,
// centreHz }`, first block and on change) reaches the decoder's control()
// first. Audio: `{ type: 'audio', L, R?, rateHz: 48_000, atMs }`.

/** Slots gathered to at least 131 072 samples (64 ms), four of them (ring ≥ 3). */
export const workerTransport = Object.freeze({ ring: 4, minSamples: 131_072 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
