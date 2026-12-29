// App code (not a port).
// Follows: TAPR AX.25 v2.2 and APRS Protocol Reference 1.0.1 (see decoder.js).
// The `aprs` decoder's lazy module:
// reached only through its registry entry's load().
export { createDecoder } from './decoder.js';
