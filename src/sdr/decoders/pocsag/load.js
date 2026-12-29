// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `pocsag` decoder's lazy module:
// reached only through its registry entry's load(), a production entry.
// Main thread.
export { createDecoder } from './decoder.js';
