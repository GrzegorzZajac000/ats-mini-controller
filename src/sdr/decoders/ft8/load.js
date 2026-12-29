// App code (not a port).
// The FT8 decoder's lazy module:
// reached only through its registry entry's load(). createWorker() is the
// only place its Worker is built, and the URL literal must sit in this
// file for Turbopack to emit the worker chunk. createDecoder
// stays for the contract suite and the main-thread fallback.
export { createDecoder } from './decoder.js';

/**
 * Blocks gathered into half-second slots, sixteen of them (8 s
 * of audio), so the stream waits while a slot's decode (about 1 to 3 s)
 * holds the Worker, instead of being dropped.
 */
export const workerTransport = Object.freeze({ ring: 16, minSamples: 24_000 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
