// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
// The block framer and the BCS of the clean-room specification: pre-key
// detection on the tone decisions, the 32-bit `+ * SYN SYN` sync (exact,
// or ≤ 2 errors right after a pre-key; its complement means the bits are
// inverted), SOH, characters LSB first with odd parity from the mode
// character to the suffix, the two raw BCS bytes and DEL. The BCS
// convention is the specification's (named constants, one place to change).

export const SOH = 0x01;
export const STX = 0x02;
export const ETX = 0x03;
export const ETB = 0x17;
export const DEL = 0x7f;
/** + * SYN SYN with parity, each LSB first: bit k of this word is the k-th bit sent. */
export const SYNC_WORD = 0x16162aab;
export const PREKEY_BITS = 32;
const PREKEY_CHANGES = 2;
const SYNC_ERRORS = 2;
const SYNC_AFTER_PREKEY = 16;
const MAX_CHARS = 240;

// BCS_COVERS = mode … suffix as sent (parity included); reflected 0x8408, init 0, no final XOR.
export const BCS_INIT = 0x0000;
export const BCS_POLY_REFLECTED = 0x8408;
export const BCS_XOROUT = 0x0000;

const BCS_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let r = i;
  for (let k = 0; k < 8; k++) r = r & 1 ? (r >>> 1) ^ BCS_POLY_REFLECTED : r >>> 1;
  BCS_TABLE[i] = r;
}

/** The BCS register over `bytes`, from `reg` (BCS_INIT by default). */
export function acarsCrc(bytes, reg = BCS_INIT, from = 0, to = bytes.length) {
  let r = reg;
  for (let i = from; i < to; i++) r = (r >>> 8) ^ BCS_TABLE[(r ^ bytes[i]) & 0xff];
  return r ^ BCS_XOROUT;
}

const oddParity = b => {
  let v = b & 0xff;
  v ^= v >>> 4;
  v ^= v >>> 2;
  v ^= v >>> 1;
  return (v & 1) === 1;
};

function popcount(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}

/**
 * @param {{ onBlock: (block: object) => void, counts: object }} options
 * `counts` gets syncs, parityFail, malformed. onBlock gets { covered
 * (Uint8Array as sent), bcsOk, bcs, suffix }.
 */
export function createFramer({ onBlock, counts }) {
  let index = 0;
  let changes = 0;
  let changeReg = 0;
  let prekeyAt = -1e9;
  let reg = 0;
  let state = 'hunt';
  let byte = 0;
  let nb = 0;
  const chars = new Uint8Array(MAX_CHARS + 4);
  let nc = 0;
  let tail = 0;
  let bcs = 0;
  let flip = 0;

  function hunt() {
    state = 'hunt';
    reg = 0;
    flip = 0;
  }

  function bit(b, change) {
    const i = index++;
    const out = changeReg >>> 31;
    changeReg = ((changeReg << 1) | change) >>> 0;
    changes += change - out;
    if (i >= PREKEY_BITS && changes <= PREKEY_CHANGES) prekeyAt = i;
    if (state === 'hunt') {
      reg = ((reg >>> 1) | (b << 31)) >>> 0;
      const de = popcount(reg ^ SYNC_WORD);
      const dc = 32 - de;
      const near = prekeyAt >= i - 31 - SYNC_AFTER_PREKEY;
      const limit = near ? SYNC_ERRORS : 0;
      if (de <= limit || dc <= limit) {
        // The complement means every later bit is inverted.
        flip = dc < de ? 1 : 0;
        counts.syncs += 1;
        state = 'soh';
        byte = 0;
        nb = 0;
      }
      return;
    }
    byte |= (b ^ flip) << nb;
    if (++nb < 8) return;
    const c = byte;
    byte = 0;
    nb = 0;
    if (state === 'soh') {
      if (c === SOH) {
        state = 'chars';
        nc = 0;
      } else hunt();
      return;
    }
    if (state === 'chars') {
      chars[nc++] = c;
      const v = c & 0x7f;
      if (v === ETX || v === ETB) {
        state = 'bcs';
        tail = 0;
        bcs = 0;
      } else if (nc >= MAX_CHARS) {
        counts.malformed += 1;
        hunt();
      }
      return;
    }
    if (state === 'bcs') {
      bcs |= c << (8 * tail);
      if (++tail === 2) state = 'del';
      return;
    }
    // state 'del'
    hunt();
    if ((c & 0x7f) !== DEL) {
      counts.malformed += 1;
      return;
    }
    const covered = chars.slice(0, nc);
    for (let k = 0; k < nc; k++) {
      if (!oddParity(covered[k])) {
        counts.parityFail += 1;
        return;
      }
    }
    const crc = acarsCrc([bcs & 0xff, bcs >>> 8], acarsCrc(covered));
    onBlock({ covered, bcs, bcsOk: crc === 0, suffix: covered[nc - 1] & 0x7f });
  }

  function reset() {
    index = 0;
    changes = 0;
    changeReg = 0;
    prekeyAt = -1e9;
    hunt();
  }

  return { bit, reset };
}
