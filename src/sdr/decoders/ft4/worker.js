// App code (not a port).
// The FT4 decoder's Worker script:
// the decoder behind the shared runtime. Built by Turbopack from load.js's
// `new URL('./worker.js', import.meta.url)`.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { createDecoder } from './decoder.js';

runDecoderWorker(self, createDecoder);
