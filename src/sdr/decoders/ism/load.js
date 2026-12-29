// App code (not a port).
// The `ism` decoder's lazy module:
// reached only through its registry entry's load(). Main thread (the CPU
// budget holds), so the decoder is this chunk.
export { createDecoder } from './decoder.js';
