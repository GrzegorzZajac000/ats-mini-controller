// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `tetra` decoder's Worker script:
// the decoder behind the shared runtime. Built by Turbopack from
// load.js's `new URL('./worker.js', import.meta.url)`.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { createDecoder } from './decoder.js';

runDecoderWorker(self, createDecoder);
