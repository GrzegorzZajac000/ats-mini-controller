// App code (not a port).
// Written from ITU-R M.476-5, M.625-4 and M.540-2.
// The `navtex` decoder's lazy module:
// reached only through its registry entry's load(). Main thread;
// one instance per channel of a multi-channel run.
export { createDecoder } from './decoder.js';
