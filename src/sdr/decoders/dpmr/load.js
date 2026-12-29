// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `dpmr` decoder's lazy module,
// reached only through its registry entry's load(), a production entry. Main thread: the 2 400 symbols/s FDMA
// signal needs no Worker. dPMR decodes no voice; a manufacturer-
// stopped block is flagged only, and no row is ever marked encrypted (the
// voice header holding the C bit is blanked whole).
export { createDecoder } from './decoder.js';
