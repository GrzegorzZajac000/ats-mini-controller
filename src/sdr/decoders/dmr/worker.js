// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `dmr` decoder's Worker script:
// the decoder behind the shared runtime. Built by Turbopack from
// load.js's `new URL('./worker.js', import.meta.url)`.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { createDecoder } from './decoder.js';

runDecoderWorker(self, createDecoder);
