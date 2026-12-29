// App code (not a port).
// Follows: ISO/IEC 13239 (HDLC flags, bit stuffing, abort, the 16-bit FCS)
// and TAPR AX.25 v2.2 (§3.6 flag, §3.8 FCS, §4.4 NRZI, octets LSB first).
// The shared HDLC core: pure, no
// imports; `aprs/` and `ais/` are its only users.
//
// fcs16 is the X.25 frame check sequence: the CRC of x^16 + x^12 + x^5 + 1,
// register preset to ones, bits taken LSB first (the reflected form, 0x8408),
// the result complemented. On the line it follows the frame low octet first,
// each octet LSB first like every other octet, so a receiver that compares
// `fcs16(frame) === lo | hi << 8` checks exactly what was sent.

const TABLE = (() => {
  const t = new Uint16Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x8408 : c >>> 1;
    t[n] = c;
  }
  return t;
})();

/** The FCS of the first `len` octets (all by default). */
export function fcs16(bytes, len = bytes.length) {
  let crc = 0xffff;
  for (let i = 0; i < len; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ bytes[i]) & 0xff];
  return (crc ^ 0xffff) & 0xffff;
}

/**
 * A stateful NRZI decoder: give it line levels (0/1), it returns the bits
 * (a change of level is a 0, no change a 1). `start` is the level before
 * the first one.
 */
export function nrziDecoder(start = 1) {
  let last = start ? 1 : 0;
  return level => {
    const lv = level ? 1 : 0;
    const bit = lv === last ? 1 : 0;
    last = lv;
    return bit;
  };
}

/**
 * An HDLC frame receiver, one bit at a time.
 *   onFrame(bytes, fcsOk): a frame between two flags, whole octets, inside
 *     the length window; `bytes` is a fresh copy WITHOUT its two FCS octets.
 *     A bad FCS is reported (fcsOk false) so the caller can count it.
 *   maxBytes / minBytes: the window for the frame without its FCS.
 *   nrzi: true when pushBit gets line levels (decoded here), false for bits.
 * Seven or more 1s abort the frame; a frame longer than the window is
 * abandoned until the next flag. stats() counts what it saw.
 */
export function createHdlcReceiver({ onFrame, maxBytes = 512, minBytes = 1, nrzi = true } = {}) {
  const limit = maxBytes + 2;
  const buf = new Uint8Array(limit);
  let lastLevel = 1;
  let ones = 0;
  let inFrame = false;
  let byte = 0;
  let nbits = 0;
  let len = 0;
  let frames = 0;
  let fcsBad = 0;
  let aborts = 0;

  function addBit(bit) {
    if (!inFrame) return;
    byte |= bit << nbits;
    if (++nbits === 8) {
      if (len >= limit) {
        inFrame = false;
        return;
      }
      buf[len++] = byte;
      byte = 0;
      nbits = 0;
    }
  }

  function flag() {
    // A flag's leading 0 and its first five 1s went in as data bits: a frame
    // of whole octets therefore ends with exactly 6 bits pending.
    if (inFrame && nbits === 6 && len >= minBytes + 2) {
      const n = len - 2;
      const ok = fcs16(buf, n) === (buf[n] | (buf[n + 1] << 8));
      frames += 1;
      if (!ok) fcsBad += 1;
      onFrame?.(buf.slice(0, n), ok);
    }
    inFrame = true;
    byte = 0;
    nbits = 0;
    len = 0;
  }

  return {
    pushBit(b) {
      let bit = b ? 1 : 0;
      if (nrzi) {
        const lv = bit;
        bit = lv === lastLevel ? 1 : 0;
        lastLevel = lv;
      }
      if (bit) {
        ones += 1;
        if (ones === 6) return; // a flag or an abort: not data
        if (ones === 7) {
          if (inFrame) aborts += 1;
          inFrame = false;
          return;
        }
        if (ones > 7) return;
        addBit(1);
        return;
      }
      const run = ones;
      ones = 0;
      if (run === 6) {
        flag();
        return;
      }
      if (run >= 7) return; // the 0 after an abort: still hunting
      if (run === 5) return; // a stuffed 0
      addBit(0);
    },
    reset() {
      lastLevel = 1;
      ones = 0;
      inFrame = false;
      byte = 0;
      nbits = 0;
      len = 0;
    },
    stats() {
      return { frames, fcsBad, aborts };
    },
  };
}
