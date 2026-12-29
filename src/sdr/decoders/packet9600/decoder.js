// App code (not a port).
// Follows: G3RUH 9600 baud modem (scrambler 1 + X^12 + X^17, direct FSK), TAPR
// AX.25 v2.2 (HDLC framing, NRZI, UI frames), APRS Protocol Reference 1.0.1.
// The `packet9600` decoder:
// 48 kS/s IQ of a 25 kHz channel → g3ruh.js (discriminator, DC tracking,
// matched low-pass, DPLL at 9600) → the descrambler → the shared HDLC core
// (NRZI on) → AX.25 UI → APRS. The sources do not say whether the TNC's NRZI
// goes in before the scrambler on transmit or after it. For receiving it
// does not matter: the descrambler (1 + D^12 + D^17) and NRZI decoding
// (1 + D, plus a complement) are both linear filters over GF(2), so they
// commute and the same bits come out either way (the tests send both
// orders). Rows are the monitor lines of the `aprs` decoder; frames that
// pass the FCS but are not UI frames are counted in stats().otherFrames,
// and frames with a bad FCS in stats().fcsBad. No `fm` tap: the IQ is the
// input.
import { createHdlcReceiver } from '../hdlc/hdlc.js';
import { parseAx25 } from '../aprs/ax25.js';
import { createDescrambler, createG3ruh } from './g3ruh.js';

const MAX_ROWS = 500;
// AX.25 UI: two addresses, control and PID; at most 8 digipeaters and 256 info octets.
const MIN_FRAME = 16;
const MAX_FRAME = 14 + 56 + 2 + 256;

/** The info field (one char a byte) as text: UTF-8 when it is valid, control characters as a middle dot. */
function infoText(raw) {
  let s = raw;
  const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0));
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { s = raw; }
  return s.replace(/[\x00-\x1f\x7f]/g, '·');
}

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let rate = rateHz;
  let blockAt = null;
  const rows = [];
  let dropped = 0;
  let messages = 0;
  let fcsBad = 0;
  let otherFrames = 0;
  let dirty = true;
  let view = null;

  function onFrame(bytes, ok) {
    if (!ok) {
      fcsBad += 1;
      return;
    }
    const frame = parseAx25(bytes);
    if (!frame) {
      otherFrames += 1;
      return;
    }
    messages += 1;
    rows.push(Object.freeze({
      key: `p${messages}`,
      atMs: Number.isFinite(blockAt) ? blockAt : now(),
      freqHz,
      text: `${frame.header}:${infoText(frame.info)}`,
    }));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    dirty = true;
  }

  // Descramble the line bits, then HDLC decodes NRZI.
  const hdlc = createHdlcReceiver({ onFrame, minBytes: MIN_FRAME, maxBytes: MAX_FRAME, nrzi: true });
  let desc = createDescrambler();
  const onLevel = lv => hdlc.pushBit(desc(lv));
  let front = createG3ruh({ rateHz: rate, onLevel });

  function restart() {
    front.reset();
    hdlc.reset();
    desc = createDescrambler();
  }

  return {
    process(block, blockRate, atMs) {
      if (!block?.I || !block?.Q) return;
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        front = createG3ruh({ rateHz: rate, onLevel });
        restart();
      }
      blockAt = Number.isFinite(atMs) ? atMs : now();
      front.process(block.I, block.Q);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
      return view;
    },
    stats() {
      return { messages, fcsBad, otherFrames };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
    },
    reset() {
      restart();
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      view = null;
    },
  };
}
