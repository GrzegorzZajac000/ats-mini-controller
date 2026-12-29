// "Dial: Volume" on official firmware 2.49+. Relative imports only:
// ConnectionService is reachable from the plain-Node suites.
//
// Holding the Volume item in the radio's menu switches the main-screen dial
// between tuning and volume (v2.49), and the
// remote `R` / `r` are that dial. With it on, every app control that steps the
// frequency with R/r (arrow keys, Cockpit knob, PiP, a bridge guest, WebMCP,
// the spectrum scan, seek, the tuning fallback) moves the volume instead: a
// scan would step it up to 63. The status frame does not carry the setting, so this
// learns it from the first frame after a rotation: the volume moved the way
// the dial turned and the frequency did not. Then ConnectionService refuses
// R/r until the person says the dial is back on tuning, and puts the volume
// back where it was.

import { hasDialFunction } from '../const/firmware.js';

// How many frames a rotation may go without changing anything before it is
// forgotten (a menu was open on the radio, the volume already at its limit).
const PENDING_FRAMES = 3;
// Volume corrections sent at most, each once two frames agree.
const RESTORE_TRIES = 3;

const ROTATE_COMMANDS = Object.freeze(['left', 'right']);
const IDLE = Object.freeze({ tripped: false, restoring: false });

export class DialVolumeError extends Error {
  constructor(message = 'the radio dial controls the volume') {
    super(message);
    this.name = 'DialVolumeError';
  }
}

export const isRotateCommand = name => ROTATE_COMMANDS.includes(name);

/** A single R/r press in the profile's own command map; longer payloads are other commands. */
export function isRotateWrite(payload, profile) {
  if (typeof payload !== 'string' || payload.length !== 1) return false;
  const { left, right } = profile?.commands ?? {};
  return payload === left || payload === right;
}

const applies = f => f?.profileId === 'official' && hasDialFunction(f.version);
const sameTuning = (a, b) => a.frequencyHz === b.frequencyHz && a.bandName === b.bandName && a.mode === b.mode;

export function createDialGuard() {
  let last = null; // the latest frame seen
  let pending = null; // { base, dir, frames }
  let restore = null; // { target, prev, tries }
  let tripped = false;
  let state = IDLE;

  const publish = () => {
    const restoring = restore !== null;
    if (state.tripped !== tripped || state.restoring !== restoring) state = Object.freeze({ tripped, restoring });
  };

  function stepRestore(f) {
    if (!restore) return 0;
    if (f.volume === restore.target) { restore = null; return 0; }
    if (restore.prev !== f.volume) { restore.prev = f.volume; return 0; }
    if (restore.tries >= RESTORE_TRIES) { restore = null; return 0; }
    restore.tries += 1;
    restore.prev = null; // wait for two agreeing frames after these presses land
    return restore.target - f.volume;
  }

  return {
    /** A rotation went out (+1 = R, -1 = r). */
    noteRotate(dir) {
      if (tripped || !applies(last)) return;
      if (pending) { pending.frames = 0; return; }
      pending = { base: last, dir: Math.sign(dir), frames: 0 };
    },

    /** Each status frame. `restore` = signed volume presses to send now (0 = none). */
    observe(f) {
      let didTrip = false;
      let presses = 0;
      if (pending && applies(f)) {
        const dv = f.volume - pending.base.volume;
        if (!sameTuning(f, pending.base)) pending = null;
        else if (dv !== 0 && Math.sign(dv) === pending.dir) {
          tripped = didTrip = true;
          restore = { target: pending.base.volume, prev: f.volume, tries: 0 };
          pending = null;
        } else if (dv !== 0 || ++pending.frames >= PENDING_FRAMES) pending = null;
      } else if (pending) pending = null;
      if (!didTrip) presses = stepRestore(f);
      last = f;
      publish();
      return { tripped: didTrip, restore: presses };
    },

    /** True while R/r must not go out. */
    refuses: () => tripped,

    /** The person says the dial tunes again; a volume correction under way finishes. */
    reset() { tripped = false; pending = null; publish(); },

    /** The connection or the profile changed: nothing carries over. */
    forget() { tripped = false; pending = null; restore = null; last = null; publish(); },

    get state() { return state; },
  };
}
