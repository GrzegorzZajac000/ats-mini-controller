// App code (not a port).
// The FT4 decoder's lazy module:
// reached only through its registry entry's load(). createWorker() is the
// only place its Worker is built, and the URL literal must sit in this
// file for Turbopack to emit the worker chunk. The decoder
// itself reaches the main thread only through loadDecoder(), so
// this chunk does not carry it.

/**
 * Blocks gathered into quarter-slot pieces (1.875 s of 48 kHz audio,
 * 90 000 samples), eight of them (15 s, two slots), so the stream waits
 * while a slot's decode holds the Worker instead of being dropped.
 */
export const workerTransport = Object.freeze({ ring: 8, minSamples: 90_000 });

export const loadDecoder = () => import('./decoder.js');

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
