// App code (not a port).
// The worker probe's Worker script:
// the probe decoder behind the shared runtime. Built by Turbopack
// from loadWorker.js's `new URL('./worker.js', import.meta.url)`.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { createDecoder } from './decoder.js';

runDecoderWorker(self, createDecoder);
