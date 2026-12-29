// The guest's control intents over the `ctl` DataChannel:
// tune, cmd, recall, release. Each request gets an id; the host answers
// `result { id, ok, reason? }`. A request without an answer times out, and
// one sent on a closed channel fails at once, so the UI never waits forever.
// The host enforces everything; this only keeps the bookkeeping.

export const RESULT_TIMEOUT_MS = 10000;

// Host refusal reasons (the host's RESULT_REASONS: the bridge's own plus
// useTuning's) → message keys under RemoteGuest.refusal. `range` (a frequency
// outside the radio's bands) reads like useTuning's `out-of-range`. Unknown
// reasons, and a refusal without one ('unknown'), get a generic message.
const REASON_KEYS = {
  lease: 'lease',
  control: 'control',
  rate: 'rate',
  slot: 'slot',
  radio: 'radio',
  range: 'outOfRange',
  command: 'command',
  busy: 'busy',
  'not-ready': 'notReady',
  'no-status': 'notReady',
  'mode-unknown': 'notReady',
  'out-of-range': 'outOfRange',
  partial: 'partial',
  unverifiable: 'unverifiable',
  error: 'error',
  timeout: 'timeout',
  disconnected: 'disconnected',
  unknown: 'unknown',
};

/** null for a refusal the user caused themselves by acting again (a newer tune replaced it). */
export function refusalKey(reason) {
  if (reason === 'superseded') return null;
  return Object.hasOwn(REASON_KEYS, reason) ? REASON_KEYS[reason] : 'unknown';
}

/**
 * send(msg) → true when the message went out. Resolves every request with
 * { ok: true, reason } or { ok: false, reason }.
 */
export function createIntents({ send, timeoutMs = RESULT_TIMEOUT_MS }) {
  let nextId = 1;
  const pending = new Map();

  function settle(id, outcome) {
    const entry = pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.resolve(outcome);
    return true;
  }

  function request(msg) {
    const id = nextId;
    nextId += 1;
    return new Promise(resolve => {
      const timer = setTimeout(() => settle(id, { ok: false, reason: 'timeout' }), timeoutMs);
      pending.set(id, { resolve, timer });
      if (!send({ ...msg, id })) settle(id, { ok: false, reason: 'disconnected' });
    });
  }

  return {
    tune: (hz, mode) => request(mode ? { t: 'tune', hz, mode } : { t: 'tune', hz }),
    command: name => request({ t: 'cmd', name }),
    recall: slotNumber => request({ t: 'recall', slotNumber }),
    release: () => { send({ t: 'release' }); },
    /** A `result` message; false when it answers nothing we asked. */
    handleResult: msg => settle(msg.id, msg.ok ? { ok: true, reason: msg.reason ?? null } : { ok: false, reason: msg.reason ?? 'unknown' }),
    cancelAll(reason = 'disconnected') {
      for (const id of [...pending.keys()]) settle(id, { ok: false, reason });
    },
    get pending() { return pending.size; },
  };
}
