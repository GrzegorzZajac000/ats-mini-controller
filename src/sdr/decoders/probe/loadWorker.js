// App code (not a port).
// The worker probe's lazy module: reached only through its
// registry entry's load(). createWorker() is the only place its Worker is
// built, and the URL literal must sit in this file for Turbopack to emit
// the worker chunk. createDecoder stays for the contract suite and
// for the main-thread fallback (a page without Workers).
export { createDecoder } from './decoder.js';

export function createWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
}
