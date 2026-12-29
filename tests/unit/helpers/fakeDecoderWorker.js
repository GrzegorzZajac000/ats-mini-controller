// App code (not a port). A fake decoder Worker for the transport tests: two ends of a message pair.
// postMessage(data, transfer) clones with structuredClone and its transfer
// list, so a transferred buffer is DETACHED on the sending side, as in a
// browser. Delivery waits for flush() (manual) unless `auto` is set, when
// it happens synchronously (the cost test: an instant worker).

function makeEnd() {
  const listeners = { message: new Set(), error: new Set(), messageerror: new Set() };
  return {
    listeners,
    addEventListener(type, fn) { listeners[type]?.add(fn); },
    removeEventListener(type, fn) { listeners[type]?.delete(fn); },
    listenerCount() { return Object.values(listeners).reduce((n, set) => n + set.size, 0); },
    dispatch(type, event) { for (const fn of [...(listeners[type] ?? [])]) fn(event); },
  };
}

/**
 * @param {{ auto?: boolean }} [options]
 * @returns {{ worker: object, self: object, flush: () => number, toWorker: object[], toMain: object[], posted: object[] }}
 */
export function createFakeWorkerPair({ auto = false } = {}) {
  const main = makeEnd();
  const inside = makeEnd();
  const toWorker = [];
  const toMain = [];
  /** Every message the main side posted (after cloning), in order. */
  const posted = [];
  let terminated = false;

  const deliverToWorker = data => inside.dispatch('message', { data });
  const deliverToMain = data => { if (!terminated) main.dispatch('message', { data }); };

  const worker = {
    ...main,
    terminated: () => terminated,
    terminateCalls: 0,
    postMessage(data, transfer = []) {
      if (terminated) return;
      const clone = structuredClone(data, { transfer });
      posted.push(clone);
      if (auto) deliverToWorker(clone);
      else toWorker.push(clone);
    },
    terminate() {
      worker.terminateCalls += 1;
      terminated = true;
      toWorker.length = 0;
      toMain.length = 0;
    },
    /** A script-level failure (the browser's ErrorEvent on the Worker). */
    fireError(message = 'boom') { main.dispatch('error', { message }); },
    fireMessageError() { main.dispatch('messageerror', {}); },
  };

  const self = {
    ...inside,
    closed: false,
    close() { self.closed = true; },
    postMessage(data, transfer = []) {
      if (terminated) return;
      const clone = structuredClone(data, { transfer });
      if (auto) deliverToMain(clone);
      else toMain.push(clone);
    },
  };

  /** Delivers everything queued, both ways, until quiet; returns the count delivered. */
  function flush() {
    let n = 0;
    while (toWorker.length || toMain.length) {
      while (toWorker.length) { deliverToWorker(toWorker.shift()); n++; }
      while (toMain.length) { deliverToMain(toMain.shift()); n++; }
    }
    return n;
  }

  return { worker, self, flush, toWorker, toMain, posted };
}
