// App code (not a port).
// The `dab` decoder's Worker script:
// the shared runtime (worker/workerRuntime.js, not edited) behind a
// thin wrapper that hands each block message's `ctl` array (the capture's
// rate and centre) to the decoder's control() before the runtime sees the
// block, and gives the decoder a `postAudio` for its 48 kHz PCM.
// Built by Turbopack from load.js's `new URL('./worker.js', import.meta.url)`.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { createDecoder } from './decoder.js';

/**
 * Runs the dab decoder on `target` (a worker's `self`, or a test double with
 * addEventListener / postMessage / close).
 */
export function installDabWorker(target, factory = createDecoder) {
  let current = null;
  const wrapped = {
    addEventListener(type, listener) {
      target.addEventListener(type, event => {
        const msg = event?.data;
        if (msg && msg.type === 'block' && Array.isArray(msg.ctl) && current) {
          for (const c of msg.ctl) {
            try {
              current.control(c);
            } catch {
              // A control message never breaks the stream: the block still goes through.
            }
          }
        }
        listener(event);
      });
    },
    postMessage: (message, transfer) => target.postMessage(message, transfer),
    close: () => target.close?.(),
  };
  // The decoder's PCM goes out with its buffers transferred.
  const postAudio = (msg, transfer) => target.postMessage(msg, transfer);
  runDecoderWorker(wrapped, options => {
    current = factory({ ...options, postAudio });
    return current;
  });
}

// eslint-disable-next-line no-undef
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) installDabWorker(self);
