// App code (not a port).
// Cospas-Sarsat C/S T.001 (see decoder.js). The `sarsat` decoder's lazy module,
// reached only through its registry entry's load(). createWorker() is the
// only place its Worker is built, and the URL literal must sit in this file
// for Turbopack to emit the worker chunk.

/** 120 kS/s IQ gathered into 8 192-sample slots (68 ms), four of them: the detector's window is one slot. */
export const workerTransport = Object.freeze({ ring: 4, minSamples: 8_192 });

/** The decoder for the main-thread fallback and the contract suite. */
export const loadDecoder = () => import('./decoder.js');

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
