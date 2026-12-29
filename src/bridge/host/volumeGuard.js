// The shared volume: before sharing starts the radio is
// ramped to 47 of 63 and locked; a change on the radio's own knob (which no
// app can lock) is undone. The lock itself is ConnectionService's; this
// module holds its key, runs the ramp with it, and watches status frames.
//
// Dependencies are injected so the tests can drive it without a radio:
//   serial  { lockVolume(level) → key, unlockVolume(key), sendCommand(name, { volumeKey }) → Promise }
//   frames  { latest() → status | null, next(timeoutMs) → Promise<status | null> }
// sendCommand resolves once the command queue really wrote the press (50 ms
// apart, ~1 s each in a hidden tab, slower over BLE), so a burst is awaited
// before its settle window starts.
import { SHARE_VOLUME } from '../protocol.js';

/** How long a burst's presses get to show up in a status frame once the last one was written. */
export const RAMP_SETTLE_MS = 2000;
export const RAMP_MAX_ROUNDS = 4;
export const FRAME_WAIT_MS = 3000;
export const DRIFT_QUIET_MS = 1500;

const volumeOf = status => (status && Number.isInteger(status.volume) ? status.volume : null);

/** Resolves once every press settled (a rejected one is a lost press, re-measured), or at once on abort. */
function untilWritten(presses, signal) {
  const all = Promise.allSettled(presses);
  if (!signal) return all;
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => resolve();
    signal.addEventListener('abort', onAbort, { once: true });
    all.then(() => { signal.removeEventListener('abort', onAbort); resolve(); });
  });
}

/**
 * Presses volumeUp/volumeDown in bursts until a status frame reports
 * `target`, re-measuring after each burst (a press can be lost).
 * → { ok: true, volume } | { ok: false, reason: 'aborted' | 'noFrames' | 'stuck', volume }
 */
export async function rampVolume({ target, send, frames, now = () => performance.now(), signal, onProgress }) {
  let volume = volumeOf(frames.latest());
  for (let round = 0; round < RAMP_MAX_ROUNDS; round += 1) {
    if (signal?.aborted) return { ok: false, reason: 'aborted', volume };
    if (volume === null) {
      volume = volumeOf(await frames.next(FRAME_WAIT_MS));
      if (signal?.aborted) return { ok: false, reason: 'aborted', volume };
      if (volume === null) return { ok: false, reason: 'noFrames', volume };
    }
    onProgress?.(volume);
    if (volume === target) return { ok: true, volume };
    const count = Math.abs(target - volume);
    const name = target > volume ? 'volumeUp' : 'volumeDown';
    const presses = [];
    for (let i = 0; i < count; i += 1) presses.push(send(name));
    // Measuring before the queue wrote them all would press again on top of
    // presses still waiting: overshoot, then 'stuck'.
    await untilWritten(presses, signal);
    if (signal?.aborted) return { ok: false, reason: 'aborted', volume };
    const deadline = now() + RAMP_SETTLE_MS;
    let seen = false;
    while (now() < deadline) {
      const frame = await frames.next(Math.max(1, deadline - now()));
      if (signal?.aborted) return { ok: false, reason: 'aborted', volume };
      const v = volumeOf(frame);
      if (v === null) { if (!frame) break; continue; }
      seen = true;
      volume = v;
      onProgress?.(volume);
      if (volume === target) return { ok: true, volume };
    }
    if (!seen) return { ok: false, reason: 'noFrames', volume };
  }
  return { ok: false, reason: 'stuck', volume };
}

export function createVolumeGuard({ serial, frames, target = SHARE_VOLUME, now, setTimer = setTimeout, clearTimer = clearTimeout, onDrift, onRestored }) {
  let key = null;
  let ramping = false;
  let driftTimer = null;
  let lastOff = null; // the last off-target volume a timer was started for
  let failed = false; // a restore failed: no more automatic attempts this session
  const running = new Set(); // AbortControllers of the ramps in flight
  // Nothing is sent once the lock is gone (an unlocked ConnectionService would accept it).
  // → sendCommand's promise, which settles once the press was written.
  const send = name => (key ? serial.sendCommand(name, { volumeKey: key }) : undefined);
  const cancelDrift = () => { if (driftTimer !== null) clearTimer(driftTimer); driftTimer = null; };

  const guard = {
    /** Locks the radio volume (for the host's UI too) and keeps the key. */
    lock() {
      if (!key) key = serial.lockVolume(target);
      return key;
    },
    /** Ramps to the shared level with the lock's key; release() aborts it. */
    async ramp({ signal, onProgress } = {}) {
      guard.lock();
      cancelDrift();
      lastOff = null;
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      if (signal?.aborted) ctl.abort(); else signal?.addEventListener('abort', onAbort, { once: true });
      running.add(ctl);
      ramping = true;
      try {
        const result = await rampVolume({ target, send, frames, ...(now ? { now } : {}), signal: ctl.signal, onProgress });
        if (result.ok) failed = false;
        return result;
      } finally {
        running.delete(ctl);
        ramping = running.size > 0;
        signal?.removeEventListener('abort', onAbort);
      }
    },
    /** Every status frame while locked: a knob change is undone once the knob rests. */
    frame(status) {
      const v = volumeOf(status);
      if (!key || ramping || v === null) return;
      if (v === target) { cancelDrift(); lastOff = null; return; }
      if (failed || v === lastOff) return; // a repeat of the value being waited on must not restart the wait
      cancelDrift();
      lastOff = v;
      driftTimer = setTimer(async () => {
        driftTimer = null;
        lastOff = null;
        onDrift?.(v);
        let result;
        try {
          result = await guard.ramp();
        } catch {
          result = { ok: false, reason: 'error', volume: null };
        }
        if (result.reason === 'aborted') return;
        if (!result.ok) failed = true;
        onRestored?.(result);
      }, DRIFT_QUIET_MS);
    },
    /** Stops watching, ends any ramp in flight and gives the volume controls back. */
    release() {
      cancelDrift();
      for (const ctl of running) ctl.abort();
      lastOff = null;
      failed = false;
      if (key) serial.unlockVolume(key);
      key = null;
    },
    get locked() { return key !== null; },
    get ramping() { return ramping; },
  };
  return guard;
}
