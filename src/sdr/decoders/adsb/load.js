// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `adsb` decoder's lazy module:
// reached only through its registry entry's load(). createWorker() is the
// only place its Worker is built, and the URL literal must sit in this
// file for Turbopack to emit the worker chunk. The decoder
// itself is NOT in this chunk: a page with Workers fetches
// only this file and the worker; the main-thread fallback (no Worker) and
// the contract suite take it through loadDecoder(), which transport.js
// awaits. Otherwise the decoder rode twice, here and in the worker.

/** The decoder module for the main-thread fallback (transport.js). */
export const loadDecoder = () => import('./decoder.js');

/**
 * Magnitude blocks from the capture tap (2.4 MS/s) gathered
 * into slots of at least 65 536 samples (~27 ms, ~37 posts a second),
 * four of them.
 */
export const workerTransport = Object.freeze({ ring: 4, minSamples: 65_536 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
