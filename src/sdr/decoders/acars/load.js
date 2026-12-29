// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `acars` decoder's lazy module:
// reached only through its registry entry's load(), a production entry.
// Main thread.
export { createDecoder } from './decoder.js';
