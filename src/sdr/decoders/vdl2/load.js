// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `vdl2` decoder's lazy module:
// reached only through its registry entry's load(), a production entry.
// createWorker() is the only place
// its Worker is built (the URL literal must sit in this file for Turbopack
// to emit the worker chunk); the decoder reaches the main thread
// only through loadDecoder() (the no-Worker fallback and the contract
// suite), so this chunk does not carry it.

/**
 * The capture-rate `iq` tap gathered into slots of at least 65 536 samples
 * (~27 ms at 2.4 MS/s), four of them (the floor is WORKER_IN_FLIGHT + 1).
 */
export const workerTransport = Object.freeze({ ring: 4, minSamples: 65_536 });

export const loadDecoder = () => import('./decoder.js');

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
