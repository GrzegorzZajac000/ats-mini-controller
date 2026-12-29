// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The protocol constants: the RF sync words, the flag maps, the M-sequence
// and the callsign rules. Decoding runs through fec/crc.js, fec/viterbi.js
// and fec/lfsr.js, which stay generic: every polynomial, map and word
// lives here.

/** DV bit rate: 4 800 bit/s (96 bits per 20 ms). */
export const BIT_RATE = 4800;
/** One voice + data frame: 20 ms = 96 bits. */
export const FRAME_MS = 20;
export const FRAME_BITS = 96;
/** Voice frame: 72 bits, blanked (no codec description exists). */
export const VOICE_BITS = 72;
/** Slow-data frame: 24 bits, carried as-is. */
export const DATA_BITS = 24;
/** First slow-data frame and every 21st after it carry sync. */
export const SYNC_FRAME_EVERY = 21;
/** Radio header: 41 bytes = 328 bits. */
export const HEADER_BYTES = 41;
export const HEADER_BITS = 328;
/** Two zero tail bits close the convolutional code. */
export const TAIL_BITS = 2;
/** FEC input: 330 bits; coded output: 660 bits. */
export const CODED_BITS = 660;
/** Interleave depth: 24 rows. */
export const INTERLEAVE_ROWS = 24;
/** A call row closes after 1 s without frames. */
export const CALL_TIMEOUT_MS = 1000;

const bitsOfString = str => [...str].map(ch => Number(ch));

/** Bit sync: 64 bits of `10`. */
export const BIT_SYNC = Object.freeze(Array.from({ length: 32 }, () => [1, 0]).flat());
/** Frame sync: `111011001010000`, 15 bits. */
export const FRAME_SYNC = Object.freeze(bitsOfString('111011001010000'));
/** Terminator tail: `000100110101111` + `0`, 16 bits. */
export const TERMINATOR_TAIL = Object.freeze(bitsOfString('0001001101011110'));
/** Terminator: 32-bit modulation-type sync (value not in the spec) + the tail. */
export const TERMINATOR_BITS = 48;
/** M-sequence `1101000`, 7 bits, twice per sync frame. */
export const MSEQ = Object.freeze(bitsOfString('1101000'));
/** The 10-bit sync signal ahead of the M-sequences is not valued in the spec. */
export const SYNC_SIGNAL_BITS = 10;

/** Flag 1, bit 7: 1 = data packet (DD scope), 0 = voice. */
export const FLAG1_DATA = 0x80;
/** Flag 1, bit 6: via repeater. */
export const FLAG1_REPEATER = 0x40;
/** Flag 1, bit 5: interruption present. */
export const FLAG1_INTERRUPTION = 0x20;
/** Flag 1, bit 4: control signal. */
export const FLAG1_CONTROL = 0x10;
/** Flag 1, bit 3: urgent priority. */
export const FLAG1_URGENT = 0x08;

/** Flag 1 sub-functions, bits 2–0. */
export const SUB_FUNCTIONS = Object.freeze({
  0: 'NULL', 1: 'relay-unavailable', 2: 'no-reply', 3: 'ACK',
  4: 'resend-request', 5: 'spare', 6: 'auto-reply', 7: 'repeater-control',
});

/** Non-directed call: the companion field carries `CQCQCQ`. */
export const CQCQCQ = 'CQCQCQ';
/** Direct terminal-to-terminal: both repeater fields carry `DIRECT`. */
export const DIRECT = 'DIRECT';

/**
 * Parse Flag 1.
 * @returns {{ data: boolean, viaRepeater: boolean, interruption: boolean, control: boolean, urgent: boolean, subFunction: number, subFunctionName: string }}
 */
export function parseFlag1(byte) {
  const subFunction = byte & 0x07;
  return {
    data: (byte & FLAG1_DATA) !== 0,
    viaRepeater: (byte & FLAG1_REPEATER) !== 0,
    interruption: (byte & FLAG1_INTERRUPTION) !== 0,
    control: (byte & FLAG1_CONTROL) !== 0,
    urgent: (byte & FLAG1_URGENT) !== 0,
    subFunction,
    subFunctionName: SUB_FUNCTIONS[subFunction],
  };
}

/**
 * Parse Flag 2: upper half ID format descriptor, lower half manufacturer use.
 * @returns {{ id: number, manufacturer: number }}
 */
export function parseFlag2(byte) {
  return { id: (byte >>> 4) & 0x0f, manufacturer: byte & 0x0f };
}

/** Parse Flag 3: protocol-version match. */
export function parseFlag3(byte) {
  return { version: byte & 0xff };
}

/** Pad a callsign field with spaces to its width (blanks are space `$20`). */
export function padCallsign(text, width) {
  const s = String(text ?? '').slice(0, width);
  return s + ' '.repeat(Math.max(0, width - s.length));
}

/** A callsign field as shown: the raw ASCII with padding blanks trimmed. */
export function trimCallsign(text) {
  return String(text ?? '').replace(/[ ]+$/u, '');
}

/** First bit = MSB; the end is zero padded to a whole digit. */
export function bitsToHex(bits) {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) {
    let d = 0;
    for (let j = 0; j < 4; j++) d = d * 2 + ((bits[i + j] ?? 0) & 1);
    s += d.toString(16).toUpperCase();
  }
  return s;
}

/** Integer value of a bit array, first bit = MSB. */
export function bitsToInt(bits) {
  let v = 0;
  for (const b of bits) v = v * 2 + (b & 1);
  return v;
}

/** Hamming distance between two equal-length bit arrays. */
export function hammingDistance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) if ((a[i] & 1) !== (b[i] & 1)) d++;
  return d;
}

/**
 * Correlate `word` at `bits[at …]`: the error count, or null past maxErrors.
 * @returns {number|null}
 */
export function matchAt(bits, at, word, maxErrors) {
  if (at + word.length > bits.length) return null;
  let d = 0;
  for (let i = 0; i < word.length; i++) {
    if ((bits[at + i] & 1) !== word[i]) {
      if (++d > maxErrors) return null;
    }
  }
  return d;
}
