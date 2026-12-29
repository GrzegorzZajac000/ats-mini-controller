// App code (not a port).
// The `sarsat` Worker script; the message layout follows Cospas-Sarsat C/S T.001,
// decoded in decoder.js.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { createDecoder } from './decoder.js';

runDecoderWorker(self, createDecoder);
