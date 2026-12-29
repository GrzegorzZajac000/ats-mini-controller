// App code (not a port).
// Written from ITU-R M.625-4 §4 (and M.476-5 §3.2): collective B-mode,
// forward error correction by time diversity.
//
// Each signal is sent twice: in a DX position and, after four other
// signals (280 ms), again in an RX position (§4.2); positions alternate
// DX, RX, DX, RX… so the RX copy of the DX signal sent in slot 2k arrives
// in slot 2k + 5. Phasing (§4.4.2): "phasing signal 2" (RQ) in the DX and
// "phasing signal 1" (α) in the RX positions. The receiver phases on α–RQ
// or RQ–α in adjacent slots plus at least two further phasing signals in
// the right positions (§4.4.3), i.e. four slots in a row; RQ fixes the DX
// position. It then uses the unmutilated copy of each signal; when both
// pass the 4B/3Y check but differ, both count as mutilated (§4.3)
// and the error symbol is shown. Two consecutive α in DX positions
// end the emission (§4.6.7.2); the last RX copy is still read.
//
// Polarity is not known in advance (a mirrored spectrum swaps the tones):
// the phasing search tries the received bits and their inverse.
import { ALPHA, RQ, isValid } from './code476.js';

/** Merged result for a signal neither copy delivered. */
export const MUTILATED = -1;

// Engineering constants (M.625-4 §4.6.6 leaves the "predetermined time"
// and "percentage" to the implementer): stand-by when more
// than half of the last 32 received signals fail the 4B/3Y check.
const LOSS_WINDOW = 32;
const LOSS_LIMIT = 16;

const pattern = (a, b, c, d) => ((a << 21) | (b << 14) | (c << 7) | d) >>> 0;
// The 28 bits of four phasing slots, newest last.
const RQ_LAST = pattern(ALPHA, RQ, ALPHA, RQ); // next slot is RX
const ALPHA_LAST = pattern(RQ, ALPHA, RQ, ALPHA); // next slot is DX
const MASK28 = 0x0fffffff;

/**
 * @param {{ onChar: (code: number) => void, onSync?: () => void, onLoss?: () => void }} handlers
 * onChar gets each merged signal in DX order: a 7-unit code word, or
 * MUTILATED. Phasing pairs are not reported.
 */
export function createFecB({ onChar, onSync = () => {}, onLoss = () => {} }) {
  let window = 0; // last 28 received bits (as received)
  let synced = false;
  let invert = 0;
  let nextDx = true;
  let word = 0;
  let nbits = 0;
  let d0 = RQ; let d1 = RQ; let d2 = RQ; // the last three DX signals, newest first
  let alphaRun = 0;
  let ending = false;
  const bad = new Uint8Array(LOSS_WINDOW);
  let badAt = 0;
  let badCount = 0;
  const counts = { syncs: 0, signals: 0, mutilated: 0, fromDx: 0, fromRx: 0, losses: 0 };

  function clearLoss() {
    bad.fill(0);
    badAt = 0;
    badCount = 0;
  }

  function acquire(inv, rxNext, chars) {
    synced = true;
    invert = inv;
    nextDx = !rxNext;
    word = 0;
    nbits = 0;
    // chars: the four phasing slots, oldest first, already de-inverted.
    if (rxNext) {
      d0 = chars[3]; d1 = chars[1]; d2 = RQ;
    } else {
      d0 = chars[2]; d1 = chars[0]; d2 = RQ;
    }
    alphaRun = 0;
    ending = false;
    clearLoss();
    counts.syncs += 1;
    onSync();
  }

  function lose() {
    if (!synced) return;
    synced = false;
    counts.losses += 1;
    onLoss();
  }

  function slot(code) {
    const valid = isValid(code);
    badCount += (valid ? 0 : 1) - bad[badAt];
    bad[badAt] = valid ? 0 : 1;
    badAt = (badAt + 1) % LOSS_WINDOW;
    if (nextDx) {
      nextDx = false;
      d2 = d1; d1 = d0; d0 = code;
      if (code === ALPHA) {
        if (++alphaRun >= 2) ending = true;
      } else alphaRun = 0;
    } else {
      nextDx = true;
      merge(d2, code);
      if (ending) {
        lose();
        return;
      }
    }
    if (badCount > LOSS_LIMIT) lose();
  }

  function merge(dx, rx) {
    // A phasing pair (RQ only ever goes in a DX position).
    if (dx === RQ) return;
    const dv = isValid(dx);
    const rv = isValid(rx);
    let out = MUTILATED;
    if (dv && rv) {
      if (dx === rx) {
        out = dx;
        counts.fromDx += 1;
      }
    } else if (dv) {
      out = dx;
      counts.fromDx += 1;
    } else if (rv) {
      out = rx;
      counts.fromRx += 1;
    }
    counts.signals += 1;
    if (out === MUTILATED) counts.mutilated += 1;
    onChar(out);
  }

  function phasing(bit) {
    window = ((window << 1) | bit) & MASK28;
    for (let inv = 0; inv < 2; inv++) {
      const w = inv ? ~window & MASK28 : window;
      const rxNext = w === RQ_LAST;
      if (!rxNext && w !== ALPHA_LAST) continue;
      // Already phased on this boundary and polarity (this bit completes
      // the slot, and that slot is a DX one exactly when RQ is newest).
      if (synced && nbits === 6 && invert === inv && nextDx === rxNext) return false;
      acquire(inv, rxNext, [(w >>> 21) & 0x7f, (w >>> 14) & 0x7f, (w >>> 7) & 0x7f, w & 0x7f]);
      return true;
    }
    return false;
  }

  return {
    counts,
    get synced() {
      return synced;
    },
    /** One hard bit as received: 1 = Y (the lower tone), 0 = B. */
    bit(b) {
      if (phasing(b) === true) return;
      if (!synced) return;
      word = ((word << 1) | (b ^ invert)) & 0x7f;
      if (++nbits < 7) return;
      nbits = 0;
      const w = word;
      word = 0;
      slot(w);
    },
    reset() {
      window = 0;
      synced = false;
      word = 0;
      nbits = 0;
      clearLoss();
    },
  };
}
