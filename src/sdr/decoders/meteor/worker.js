// App code (not a port).
// The `meteor` decoder's Worker script:
// the shared runtime (worker/workerRuntime.js) around the decoder.
// Built by Turbopack from load.js's `new URL('./worker.js', import.meta.url)`.
// The factory is decoder.js's createDecoder (demodulator, frame
// decoder, planes as row deltas, the pass table). createDemodDecoder, the
// demodulator alone (an interim factory), stays for the demodulator's tests.
import { runDecoderWorker } from '../worker/workerRuntime.js';
import { MODES, createMeteorDemod, createSoftRing } from './demod.js';
import { createDecoder } from './decoder.js';

const IDLE_STATS = Object.freeze({ framesOk: 0, framesBad: 0, rsFixed: 0, rsFail: 0, packets: 0, mcus: 0, lostPackets: 0, cycleSlips: 0 });

const modeOf = setting => (MODES[setting] ? setting : 'qpsk72'); // 'auto' and the cut 80k mode: QPSK 72k for now

/** The demodulator as a decoder (an interim factory): the `lrpt` view and its stats, no frames. */
export function createDemodDecoder({ rateHz, settings = {} } = {}) {
  let rate = rateHz;
  let mode = modeOf(settings.mode);
  let receiverGrid = settings.receiverGrid ?? null;
  const ring = createSoftRing();
  const scratch = new Int8Array(ring.capacity);
  let demod = createMeteorDemod({ rateHz: rate, mode, ring });
  let view = null;
  let key = '';

  return {
    process(block, blockRate) {
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        demod = createMeteorDemod({ rateHz: rate, mode, ring });
      }
      demod.process(block.I, block.Q);
      while (ring.read(scratch) > 0) { /* the frame decoder reads these */ }
    },
    snapshot() {
      const s = demod.state();
      const status = s.locked ? 'locked' : s.everLocked ? 'lost' : 'searching';
      const freq = Math.round(s.freqOffsetHz / 10) * 10;
      const next = `${status}|${mode}|${freq}|${receiverGrid}`;
      if (next !== key || !view) {
        key = next;
        view = Object.freeze({
          table: Object.freeze({ columns: Object.freeze([]), rows: Object.freeze([]) }),
          lrpt: Object.freeze({ status, mode, freqOffsetHz: freq, framesOk: 0, framesBad: 0, channels: Object.freeze([]), truncated: false }),
          receiver: receiverGrid ? Object.freeze({ grid: receiverGrid }) : null,
          tle: null,
        });
      }
      return view;
    },
    stats() {
      return { messages: 0, ...IDLE_STATS, lockLost: demod.state().lockLost, mode };
    },
    setSettings(next = {}) {
      if ('receiverGrid' in next) receiverGrid = next.receiverGrid ?? null;
      if ('mode' in next && modeOf(next.mode) !== mode) {
        mode = modeOf(next.mode);
        demod.setMode(mode);
        ring.reset();
      }
    },
    reset() {
      demod.reset();
      ring.reset();
    },
    dispose() {
      ring.reset();
    },
  };
}

/** Runs the meteor decoder on `target` (a worker's `self`, or a test double). */
export function installMeteorWorker(target, factory = createDecoder) {
  runDecoderWorker(target, factory);
}

// eslint-disable-next-line no-undef
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) installMeteorWorker(self);
