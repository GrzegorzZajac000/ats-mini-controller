// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The rate-3/4 trellis code ([361-1 B.2.4]: 48 tribits in, 98 dibits out,
// terminated by one 000 flush tribit), the rate-1 framing ([361-1 B.2.5]),
// the message CRC-32 and confirmed-block CRC-9 ([361-1 B.3.9, B.3.10]), and
// the data block octet formulae ([361-1 8.2.2], formulae (7)–(12)). The
// trellis output is never trusted on its own: a block is `ok` only when its
// CRC-9 (confirmed blocks) and, for last blocks, the message CRC-32 also
// pass. Never throws.
import { crcBits } from '../fec/crc.js';

/** FSM table ([361-1 table B.7]): TABLE[state][input tribit] = constellation point 0–15. */
export const TRELLIS_TABLE = Object.freeze([
  Object.freeze([0, 8, 4, 12, 2, 10, 6, 14]),
  Object.freeze([4, 12, 2, 10, 6, 14, 0, 8]),
  Object.freeze([1, 9, 5, 13, 3, 11, 7, 15]),
  Object.freeze([5, 13, 3, 11, 7, 15, 1, 9]),
  Object.freeze([3, 11, 7, 15, 1, 9, 5, 13]),
  Object.freeze([7, 15, 1, 9, 5, 13, 3, 11]),
  Object.freeze([2, 10, 6, 14, 0, 8, 4, 12]),
  Object.freeze([6, 14, 0, 8, 4, 12, 2, 10]),
]);

/**
 * Constellation → dibit pair ([361-1 table B.8]), each dibit as [bit 1, bit 0]
 * with the [361-1 table 10.3] mapping (01 → +3, 00 → +1, 10 → −1, 11 → −3).
 */
export const TRELLIS_CONSTELLATION = Object.freeze([
  Object.freeze([[0, 0], [1, 0]]), Object.freeze([[1, 0], [1, 0]]),
  Object.freeze([[0, 1], [1, 1]]), Object.freeze([[1, 1], [1, 1]]),
  Object.freeze([[1, 1], [1, 0]]), Object.freeze([[0, 1], [1, 0]]),
  Object.freeze([[1, 0], [1, 1]]), Object.freeze([[0, 0], [1, 1]]),
  Object.freeze([[1, 1], [0, 1]]), Object.freeze([[0, 1], [0, 1]]),
  Object.freeze([[1, 0], [0, 0]]), Object.freeze([[0, 0], [0, 0]]),
  Object.freeze([[0, 0], [0, 1]]), Object.freeze([[1, 0], [0, 1]]),
  Object.freeze([[0, 1], [0, 0]]), Object.freeze([[1, 1], [0, 0]]),
]);

/**
 * Interleave ([361-1 table B.10]): TX position `p` (0…97) carries encoder
 * dibit `enc[p]` (the binding column; table B.10's Trellis_Dibit(97)…(0)
 * numbers the same dibits in TX order).
 */
export const TRELLIS_INTERLEAVE = Object.freeze([
  0, 1, 8, 9, 16, 17, 24, 25, 32, 33, 40, 41, 48, 49, 56, 57, 64, 65, 72, 73, 80, 81, 88, 89, 96, 97,
  2, 3, 10, 11, 18, 19, 26, 27, 34, 35, 42, 43, 50, 51, 58, 59, 66, 67, 74, 75, 82, 83, 90, 91,
  4, 5, 12, 13, 20, 21, 28, 29, 36, 37, 44, 45, 52, 53, 60, 61, 68, 69, 76, 77, 84, 85, 92, 93,
  6, 7, 14, 15, 22, 23, 30, 31, 38, 39, 46, 47, 54, 55, 62, 63, 70, 71, 78, 79, 86, 87, 94, 95,
]);

/** CRC masks over the confirmed-block CRC-9 ([361-1 B.3.12] table B.21: rate ¾ is 1FF, 0F0 is rate ½). */
export const TRELLIS_CRC_MASKS = Object.freeze({ rate34: 0x1ff, rate1: 0x10f });

const CRC9 = crcBits({ width: 9, poly: 0x059, init: 0, xorOut: 0x1ff });
const CRC32_PLAIN = crcBits({ width: 32, poly: 0x04c11db7, init: 0, xorOut: 0 });

/** Octets (MSB first) → tribits (value 0–7, MSB left), tribit 0 first. */
export function octetsToTribits(octets) {
  const bits = [];
  for (const o of octets) for (let b = 7; b >= 0; b--) bits.push((o >> b) & 1);
  const out = [];
  for (let i = 0; i < bits.length; i += 3) out.push((bits[i] << 2) | (bits[i + 1] << 1) | bits[i + 2]);
  return out;
}

/** Tribits (value 0–7) → octets, MSB first. */
export function tribitsToOctets(tribits) {
  const bits = [];
  for (const t of tribits) bits.push((t >> 2) & 1, (t >> 1) & 1, t & 1);
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((b, i) => {
    if (b) out[(i / 8) | 0] |= 1 << (7 - (i % 8));
  });
  return out;
}

/**
 * 18 octets → the 196 TX bits in transmit order ([361-1 B.2.4] + B.10):
 * 48 data tribits plus one 000 flush tribit through the FSM, then the
 * interleave. Test vector: 18 zero octets → hex `2` × 49.
 */
export function encodeTrellisBlock(octets18) {
  const tribits = octetsToTribits(octets18);
  if (tribits.length !== 48) return null;
  const enc = new Array(98);
  let state = 0;
  for (let i = 0; i <= 48; i++) {
    const input = i < 48 ? tribits[i] : 0;
    const pair = TRELLIS_CONSTELLATION[TRELLIS_TABLE[state][input]];
    enc[2 * i] = pair[0];
    enc[2 * i + 1] = pair[1];
    state = input;
  }
  const tx = new Array(196);
  for (let p = 0; p < 98; p++) {
    const d = enc[TRELLIS_INTERLEAVE[p]];
    tx[2 * p] = d[0];
    tx[2 * p + 1] = d[1];
  }
  return tx;
}

/**
 * The 196 TX bits (burst order: bits 0…97 then 166…263) → { ok, octets }.
 * Hard-decision Viterbi over the 8-state trellis (terminated: the flush
 * tribit drives the encoder back toward state 0), then the inverse
 * interleave. `ok` is false on a bad length or a non-zero end state; the
 * CRC-9 / CRC-32 judges in dataBlocks.js decide trust, never this flag.
 */
export function decodeTrellisBlock(tx196) {
  try {
    if (!tx196 || tx196.length !== 196) return { ok: false, octets: null };
    const rx = Array.from(tx196, v => (v ? 1 : 0));
    // De-interleave: encoder dibit e sits at the TX position p with enc[p] = e.
    const at = new Array(98);
    for (let p = 0; p < 98; p++) at[TRELLIS_INTERLEAVE[p]] = p;
    const obs = [];
    for (let t = 0; t < 49; t++) {
      const p0 = at[2 * t];
      const p1 = at[2 * t + 1];
      obs.push([rx[2 * p0], rx[2 * p0 + 1], rx[2 * p1], rx[2 * p1 + 1]]);
    }
    const STEPS = 49;
    const NEG = -(2 ** 30);
    const agree = (pt, o) => {
      const pair = TRELLIS_CONSTELLATION[pt];
      return (pair[0][0] === o[0] ? 1 : 0) + (pair[0][1] === o[1] ? 1 : 0)
        + (pair[1][0] === o[2] ? 1 : 0) + (pair[1][1] === o[3] ? 1 : 0);
    };
    let metric = new Int32Array(8).fill(NEG);
    let next = new Int32Array(8);
    metric[0] = 0;
    const prev = new Uint8Array(STEPS * 8);
    for (let t = 0; t < STEPS; t++) {
      next.fill(NEG);
      for (let ns = 0; ns < 8; ns++) {
        let best = NEG;
        let bs = 0;
        for (let s = 0; s < 8; s++) {
          const m = metric[s] + agree(TRELLIS_TABLE[s][ns], obs[t]);
          if (m > best) { best = m; bs = s; }
        }
        next[ns] = best;
        prev[t * 8 + ns] = bs;
      }
      const swap = metric;
      metric = next;
      next = swap;
    }
    if (metric[0] <= NEG / 2) return { ok: false, octets: null };
    const tribits = new Array(STEPS);
    let state = 0;
    for (let t = STEPS - 1; t >= 0; t--) {
      tribits[t] = state;
      state = prev[t * 8 + state];
    }
    // The flush tribit (the path into state 0) carries no user bit.
    return { ok: true, octets: tribitsToOctets(tribits.slice(0, 48)) };
  } catch {
    return { ok: false, octets: null };
  }
}

// ---- confirmed blocks ([361-1 8.2.2], B.3.10, B.3.12) ------------------------
//
// Trailer layout (the spec's convention: the serial is "sent last", appended after
// the block data, with the check field ahead of it): data octets, then the
// 9-bit CRC (MSB first), then the 7-bit serial (MSB first). The CRC runs over
// data bits + serial bits, XOR the Data Type mask before the compare.

/** Split a confirmed block's octets → { data, serial, received9 }. */
export function splitConfirmedBlock(octets, dataOctets) {
  const data = Uint8Array.from(octets.slice(0, dataOctets));
  const hi = octets[dataOctets] ?? 0;
  const lo = octets[dataOctets + 1] ?? 0;
  return {
    data,
    serial: lo & 0x7f,
    received9: ((hi << 1) | (lo >> 7)) & 0x1ff,
    serialBits: bitsOf(lo & 0x7f, 7),
  };
}

function bitsOf(value, width) {
  const out = new Array(width);
  for (let i = 0; i < width; i++) out[i] = (value >> (width - 1 - i)) & 1;
  return out;
}

function bitsOfOctets(octets) {
  const out = [];
  for (const o of octets) out.push(...bitsOf(o & 255, 8));
  return out;
}

/**
 * Build a confirmed block's octets: data + CRC-9 (masked) + serial.
 * `mask` is TRELLIS_CRC_MASKS.rate34 (DT 8) or .rate1 (DT 10).
 */
export function encodeConfirmedBlock(data, serial, mask) {
  const serialBits = bitsOf(serial & 0x7f, 7);
  const sent = (CRC9([...bitsOfOctets(data), ...serialBits], 0, 8 * data.length + 7) ^ mask) & 0x1ff;
  return Uint8Array.from([...data, (sent >> 1) & 255, ((sent & 1) << 7) | (serial & 0x7f)]);
}

/**
 * Judge a confirmed block: the CRC-9 over serial + user data, XOR the Data
 * Type mask ([361-1 B.3.12]). → { ok, data, serial }.
 */
export function checkConfirmedBlock(octets, dataOctets, mask) {
  try {
    const { data, serial, received9, serialBits } = splitConfirmedBlock(octets, dataOctets);
    const computed = CRC9([...bitsOfOctets(data), ...serialBits], 0, 8 * data.length + 7);
    if (((computed ^ mask) & 0x1ff) !== received9) return { ok: false, data: null, serial: null };
    return { ok: true, data, serial };
  } catch {
    return { ok: false, data: null, serial: null };
  }
}

// ---- message CRC-32 ([361-1 B.3.9]) ------------------------------------------
// Over user data + pad octets (never the serial or CRC-9). Words are 16-bit
// MSO/LSO pairs, but the division runs LSO-first per word (figure B.8B);
// init 0x00000000; no inversion. The spec's convention: swap each 16-bit word's
// octets, plain MSB-first division, then store the remainder
// little-octet-first. The usual check value (0x89A1897F for
// "123456789") is the plain division without the word swap: a unit-test
// anchor, not the on-air value.

/** The plain MSB-first CRC-32 of "123456789" (a unit-test anchor). */
export const CRC32_CHECK_123456789 = 0x89a1897f;

/** The plain (no word swap) CRC-32 of octets, MSB first. */
export function crc32Plain(octets) {
  return CRC32_PLAIN(bitsOfOctets(octets), 0, 8 * octets.length);
}

/** The on-air message CRC-32 of octets → 4 octets in storage order. */
export function dmrCrc32(octets) {
  const swapped = [];
  for (let i = 0; i < octets.length; i += 2) {
    if (i + 1 < octets.length) swapped.push(octets[i + 1] & 255, octets[i] & 255);
    else swapped.push(0, octets[i] & 255);
  }
  const r = CRC32_PLAIN(bitsOfOctets(swapped), 0, 8 * swapped.length);
  return Uint8Array.from([r & 255, (r >> 8) & 255, (r >> 16) & 255, (r >>> 24) & 255]);
}

/** → true when the last 4 octets of `stream` are the message CRC-32 of the rest. */
export function checkMessageCrc32(stream) {
  try {
    if (!stream || stream.length < 4) return false;
    const body = Array.from(stream.slice(0, -4));
    const want = dmrCrc32(body);
    for (let i = 0; i < 4; i++) if ((stream[stream.length - 4 + i] & 255) !== want[i]) return false;
    return true;
  } catch {
    return false;
  }
}

// ---- rate 1 ([361-1 B.2.5]) ---------------------------------------------------
// 192 payload bits + four zero pad bits P(0…3) = 196 bits, sent TX(195) =
// I(191) first … TX(0) last. The spec's convention for the unspecified pad seat:
// the pads ride TX(3…0) (sent last), so I[i] = TX(i + 4).

/** 192 info bits → 196 TX bits (pads TX(3…0) are zero). */
export function frameRate1(info192) {
  if (!info192 || info192.length !== 192) return null;
  const tx = new Array(196).fill(0);
  for (let i = 0; i < 192; i++) tx[i + 4] = info192[i] ? 1 : 0;
  return tx;
}

/** 196 TX bits → { ok, info }. `ok` is false unless the four pads are zero. */
export function deframeRate1(tx196) {
  try {
    if (!tx196 || tx196.length !== 196) return { ok: false, info: null };
    for (let i = 0; i < 4; i++) if (tx196[i]) return { ok: false, info: null };
    return { ok: true, info: Array.from(tx196.slice(4, 196), v => (v ? 1 : 0)) };
  } catch {
    return { ok: false, info: null };
  }
}

/** 192 info bits → octets (24 for unconfirmed; 22 data + trailer for confirmed). */
export function rate1Octets(info192) {
  const out = new Uint8Array(24);
  info192.forEach((b, i) => {
    if (b) out[(i / 8) | 0] |= 1 << (7 - (i % 8));
  });
  return out;
}

// ---- block octet formulae ([361-1 8.2.2], (7)–(12)) ----------------------------
// BF = Blocks-To-Follow from the data header, hdrs = additional headers,
// pad = Pad Octet Count. The last block of every packet carries the 4-octet
// message CRC-32; pad octets sit ahead of it.

/** Data octets per block by coding and confirmation. */
export const BLOCK_DATA_OCTETS = Object.freeze({
  half: Object.freeze({ unconfirmed: 12, confirmed: 10 }),
  threeQuarter: Object.freeze({ unconfirmed: 18, confirmed: 16 }),
  one: Object.freeze({ unconfirmed: 24, confirmed: 22 }),
});

/**
 * User (message) octets of a packet: (7) 12×(BF−hdrs)−4−pad,
 * (8) 18×(BF−hdrs)−4−pad, (9) 24×(BF−hdrs)−4−pad,
 * (11) 10×(BF−hdrs)−4−pad, (10) 16×(BF−hdrs)−4−pad,
 * (12) 22×(BF−hdrs)−4−pad.
 */
export function userOctetCount({ coding, confirmed, bf, hdrs = 0, pad = 0 }) {
  const per = BLOCK_DATA_OCTETS[coding]?.[confirmed ? 'confirmed' : 'unconfirmed'];
  if (per === undefined || !Number.isInteger(bf) || !Number.isInteger(hdrs) || !Number.isInteger(pad)) return null;
  return per * (bf - hdrs) - 4 - pad;
}
