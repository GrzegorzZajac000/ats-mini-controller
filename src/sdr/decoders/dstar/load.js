// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `dstar` decoder's lazy module,
// reached only through its registry entry's load(), a production entry. Main thread: the 4 800 bit/s GMSK
// signal needs no Worker. D-STAR decodes no voice, and callsigns
// stay opaque display strings (amateur radio).
export { createDecoder } from './decoder.js';
