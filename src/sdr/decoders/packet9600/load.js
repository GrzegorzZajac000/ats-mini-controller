// App code (not a port).
// Follows: G3RUH 9600 baud modem, TAPR AX.25 v2.2 (see decoder.js).
// The `packet9600` decoder's lazy module,
// reached only through its registry entry's load().
export { createDecoder } from './decoder.js';
