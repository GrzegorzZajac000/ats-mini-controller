// App code (not a port).
// The AIS decoder's lazy module:
// reached only through its registry entry's load(). createWorker() is the
// only place its Worker is built, and the URL literal must sit in this
// file for Turbopack to emit the worker chunk. createDecoder
// stays for the contract suite and the main-thread fallback.
export { createDecoder } from './decoder.js';

/**
 * 96 kS/s IQ gathered into 4 800-sample
 * slots (50 ms), eight of them, so a GC pause in the Worker does not drop
 * a burst; the latency added is 50 ms.
 */
export const workerTransport = Object.freeze({ ring: 8, minSamples: 4_800 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
