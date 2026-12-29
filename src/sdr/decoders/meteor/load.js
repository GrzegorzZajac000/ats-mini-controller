// App code (not a port).
// The `meteor` entry's lazy module,
// reached only through its registry entry's load(). createWorker() is the
// only place its Worker is built: the URL literal must sit in this file for
// Turbopack to emit the worker chunk.
//
// Worker only: no createDecoder and no loadDecoder, so a page
// without Workers lists the run as `unsupported` (reason `worker`).
// Inside the worker: blocks are `{ I, Q }` at the DecoderChannel's rate
// (≥ 150 kS/s); the decoder's settings carry `mode`, `tle` (the stored TLE
// text or null) and `receiverGrid`; it exposes `takeRows()`.

/** Four slots gathered to at least 16 384 samples. */
export const workerTransport = Object.freeze({ ring: 4, minSamples: 16_384 });

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
