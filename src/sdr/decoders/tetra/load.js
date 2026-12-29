// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `tetra` decoder's lazy module,
// reached only through its registry entry's load(), a production entry. Worker only: no createDecoder and
// no loadDecoder, so a page without Workers lists the run as `unsupported`.
// createWorker() is the only place its Worker is built: the URL literal must
// sit in this file for Turbopack to emit the worker chunk.
// The decoder reaches the main thread only through loadDecoder(),
// never a createDecoder here; TETRA decodes no voice, and an
// encrypted block is flagged only.

/** Eight slots of at least 1 020 samples (one 14.17 ms slot at 72 kS/s). */
export const workerTransport = Object.freeze({ ring: 8, minSamples: 1_020 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
