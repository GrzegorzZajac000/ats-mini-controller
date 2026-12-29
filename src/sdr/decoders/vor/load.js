// App code (not a port).
// ICAO Annex 10 Vol I §3.3 (VOR), §3.1.3 (localizer): the `vor` entry's lazy
// module, reached only through its
// registry entry's load(). createWorker() is the only place its Worker is
// built: the URL literal must sit in this file for Turbopack to emit the
// worker chunk.
//
// Worker only: no createDecoder and no loadDecoder, so a page without
// Workers lists the run as `unsupported`, and aviation/query.js stays out of
// every main-thread graph. Blocks are `{ I, Q }` at 32 kS/s.

/** 32 kS/s blocks gathered into slots of at least 4 096 samples (128 ms). */
export const workerTransport = Object.freeze({ ring: 4, minSamples: 4_096 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
