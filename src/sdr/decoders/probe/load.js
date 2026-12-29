// App code (not a port).
// The probe decoder's lazy module: reached only through its registry
// entry's load(), in a build with NEXT_PUBLIC_SDR_DECODER_PROBE=1.
export { createDecoder } from './decoder.js';
