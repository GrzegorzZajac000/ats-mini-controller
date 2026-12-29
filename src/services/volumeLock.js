// The radio volume lock used while the radio is shared (remote bridge):
// a central gate in ConnectionService. Import-free on purpose:
// ConnectionService is reachable from the plain-Node suites.
//
// Every volume change in the app ends in one of two ConnectionService calls:
// sendCommand('volumeUp' | 'volumeDown') (sliders, dock, cockpit, PiP mute,
// the ↑/↓ keys, WebMCP's radio_command, all through the `command` event) or
// writeRaw('V' | 'v') (applying a shared config). While a lock is held both
// refuse, unless the caller presents the lock's own key: only the bridge's
// ramp to the shared level has it.

export const VOLUME_COMMANDS = Object.freeze(['volumeUp', 'volumeDown']);
export const UNLOCKED = Object.freeze({ locked: false, level: null });

export class VolumeLockedError extends Error {
  constructor(level) {
    super(`volume locked at ${level}`);
    this.name = 'VolumeLockedError';
    this.level = level;
  }
}

export const isVolumeCommand = name => VOLUME_COMMANDS.includes(name);

/**
 * A raw write that is a volume press: exactly one of the profile's volume
 * characters ('V' / 'v' on official and Monster). A longer payload is a
 * multi-character command whose own parser consumes the letters (a memory
 * write's "VHF", a theme dump), never a press.
 */
export function isVolumeWrite(payload, profile) {
  if (typeof payload !== 'string' || payload.length !== 1) return false;
  const chars = ['V', 'v', profile?.commands?.volumeUp, profile?.commands?.volumeDown];
  return chars.includes(payload);
}

/** State + key holder; ConnectionService owns one instance. */
export function createVolumeLock() {
  let key = null;
  let state = UNLOCKED;
  return {
    /** Takes the lock at `level` and returns the key; a new lock replaces the old key. */
    lock(level) {
      key = Object.freeze({ volumeKey: true });
      state = Object.freeze({ locked: true, level });
      return key;
    },
    /** Releases it when `k` is the current key. */
    unlock(k) {
      if (!key || k !== key) return false;
      key = null;
      state = UNLOCKED;
      return true;
    },
    /** True when a lock is held and `k` is not its key. */
    refuses(k) { return key !== null && k !== key; },
    get state() { return state; },
  };
}
