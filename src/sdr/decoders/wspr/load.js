// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// The WSPR decoder's lazy module:
// reached only through its registry entry's load(). createWorker() is the
// only place its Worker is built (the URL literal must sit in this file for
// Turbopack to emit the worker chunk); the decoder reaches the main
// thread only through loadDecoder().

/**
 * Blocks gathered into 1.875 s pieces of 48 kHz audio (90 000 samples),
 * eight of them (15 s), so the stream waits while a slot's decode holds
 * the Worker instead of being dropped.
 */
export const workerTransport = Object.freeze({ ring: 8, minSamples: 90_000 });

export const loadDecoder = () => import('./decoder.js');

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
