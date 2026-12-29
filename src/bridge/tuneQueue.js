// Tunes are never queued behind each other: while one runs,
// a newer tune replaces the one waiting, so spinning the dial never builds a
// backlog. run(intent) performs one tune and resolves with its result.
export function createTuneQueue(run) {
  let running = false;
  let waiting = null; // { intent, resolve }
  async function drain(intent, resolve) {
    running = true;
    try { resolve(await run(intent)); } catch (err) { resolve({ ok: false, reason: err?.message ?? 'failed' }); }
    running = false;
    if (waiting) { const next = waiting; waiting = null; drain(next.intent, next.resolve); }
  }
  return {
    push(intent) {
      return new Promise(resolve => {
        if (!running) { drain(intent, resolve); return; }
        if (waiting) waiting.resolve({ ok: false, reason: 'superseded' });
        waiting = { intent, resolve };
      });
    },
  };
}
