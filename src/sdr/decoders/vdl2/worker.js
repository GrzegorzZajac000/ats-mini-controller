// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// The VDL2 decoder's Worker script:
// up to four channels behind the shared multi-channel runtime. Built
// by Turbopack from load.js's `new URL('./worker.js', import.meta.url)`.
import { runMultiWorker } from '../worker/multiRuntime.js';
import { createDecoder } from './decoder.js';

runMultiWorker(self, createDecoder);
