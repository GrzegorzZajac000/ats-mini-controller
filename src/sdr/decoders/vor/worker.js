// App code (not a port).
// ICAO Annex 10 Vol I §3.3 / §3.1.3 (see decoder.js). The `vor` decoder's Worker
// script: the shared runtime around the decoder. Built by Turbopack from load.js's
// `new URL('./worker.js', import.meta.url)`.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { createDecoder } from './decoder.js';

runDecoderWorker(self, createDecoder);
