// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `dmr` decoder's lazy module,
// reached only through its registry entry's load(), a production entry. Worker only: no createDecoder and
// no loadDecoder, so a page without Workers lists the run as `unsupported`.
// createWorker() is the only place its Worker is built: the URL literal must
// sit in this file for Turbopack to emit the worker chunk.

/** Eight slots of at least 1 200 samples (50 ms at 24 kS/s). */
export const workerTransport = Object.freeze({ ring: 8, minSamples: 1_200 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
