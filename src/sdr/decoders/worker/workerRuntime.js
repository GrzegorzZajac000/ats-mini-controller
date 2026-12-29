// App code (not a port).
// The inside of a decoder Worker. A
// worker decoder's own worker.js calls runDecoderWorker(self, createDecoder)
// and nothing else. Messages from the page: init, block (its buffers
// transferred), settings, reset, snapshot (a request), dispose. Answers:
// return (the block's buffers, transferred back), snapshot (the view only
// when its identity changed, the message count always), error (once; after
// it the runtime ignores everything, and the page terminates the worker).
// The decoder's clock is the time the page stamped on the block it is
// processing, so a file session's rows carry the file's own time.
// A decoder with takeRows() has its new image rows posted as
// { type: 'rows', deltas } just before each snapshot answer, every delta's
// buffer transferred (never cloned).

/**
 * @param {{ addEventListener: Function, postMessage: Function, close?: Function }} self
 * @param {(options: { rateHz: number, settings: object, now: () => number }) => object} createDecoder
 */
export function runDecoderWorker(self, createDecoder) {
  let decoder = null;
  let broken = false;
  let lastView = null;
  let clock = null;
  const now = () => clock ?? Date.now();
  /** Milliseconds spent in the decoder so far, for the card's CPU figure. */
  let cpuMs = 0;

  function fail(error) {
    if (broken) return;
    broken = true;
    try { decoder?.dispose(); } catch { /* the worker goes either way */ }
    decoder = null;
    self.postMessage({ type: 'error', message: String(error?.message ?? error ?? 'error') });
  }

  function needDecoder() {
    if (!decoder) throw new Error('decoder worker: no init');
    return decoder;
  }

  function onBlock(msg) {
    const d = needDecoder();
    const { I, Q, length, rateHz } = msg;
    clock = msg.atMs ?? null;
    const atMs = clock ?? Date.now();
    const t0 = performance.now();
    const i = length < I.length ? I.subarray(0, length) : I;
    // The decoder gets the block's stream time as its third argument.
    if (Q) d.process({ I: i, Q: length < Q.length ? Q.subarray(0, length) : Q }, rateHz, atMs);
    else d.process(i, rateHz, atMs);
    cpuMs += performance.now() - t0;
    if (Q) self.postMessage({ type: 'return', I, Q }, [I.buffer, Q.buffer]);
    else self.postMessage({ type: 'return', I }, [I.buffer]);
  }

  function postRows(d) {
    const deltas = d.takeRows();
    if (!Array.isArray(deltas) || deltas.length === 0) return;
    const transfer = [];
    for (const delta of deltas) {
      const buffer = delta?.data?.buffer;
      // An ArrayBuffer only (a SharedArrayBuffer cannot be transferred), once.
      if (Object.prototype.toString.call(buffer) === '[object ArrayBuffer]' && !transfer.includes(buffer)) transfer.push(buffer);
    }
    self.postMessage({ type: 'rows', deltas }, transfer);
  }

  function onSnapshot() {
    const d = needDecoder();
    if (typeof d.takeRows === 'function') postRows(d);
    const view = d.snapshot();
    const stats = d.stats();
    const messages = stats?.messages ?? 0;
    // What the decoder itself skipped (FT8's late slots) counts as the run's drops.
    const skipped = stats?.skipped ?? 0;
    if (view !== lastView) {
      lastView = view;
      self.postMessage({ type: 'snapshot', changed: true, view, messages, skipped, cpuMs });
    } else {
      self.postMessage({ type: 'snapshot', changed: false, messages, skipped, cpuMs });
    }
  }

  self.addEventListener('message', event => {
    if (broken) return;
    const msg = event?.data;
    if (!msg || typeof msg.type !== 'string') return;
    try {
      switch (msg.type) {
        case 'init':
          decoder = createDecoder({ rateHz: msg.rateHz, settings: msg.settings ?? {}, now });
          lastView = null;
          break;
        case 'block':
          onBlock(msg);
          break;
        case 'settings':
          needDecoder().setSettings(msg.settings ?? {});
          break;
        case 'reset':
          needDecoder().reset();
          break;
        case 'snapshot':
          onSnapshot();
          break;
        case 'dispose':
          broken = true;
          try { decoder?.dispose(); } finally {
            decoder = null;
            self.close?.();
          }
          break;
        default:
          break;
      }
    } catch (error) {
      fail(error);
    }
  });
}
