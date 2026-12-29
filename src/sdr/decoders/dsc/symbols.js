// App code (not a port).
// Written from ITU-R M.493-15.
//
// The DSC ten-bit symbols (Annex 1 §1.1.1, Table A1-1): bits 1–7 carry the
// symbol number 0–127 least significant bit first, bits 8–10 the count of
// B elements (0) among those seven, most significant bit first; Y = 1,
// B = 0. Any single wrong bit breaks the count, so it is always detected.
// A ten-bit register holds bit 1 in its bit 9 and bit 10 in its bit 0
// (the newest bit shifted in at the bottom).

/** register (10 bits, bit 1 of the symbol first in) → symbol 0–127, or −1. */
export const SYMBOL_OF = (() => {
  const t = new Int16Array(1024).fill(-1);
  for (let n = 0; n < 128; n++) t[symbolRegister(n)] = n;
  return t;
})();

/** The ten-bit register value of symbol n (Table A1-1, bit 1 in register bit 9). */
export function symbolRegister(n) {
  let reg = 0;
  let zeros = 0;
  for (let i = 0; i < 7; i++) {
    const b = (n >> i) & 1;
    if (b === 0) zeros += 1;
    reg = (reg << 1) | b;
  }
  return (reg << 3) | zeros;
}

// Table A1-3 and §3, §4, §6, §9.
export const DX_PHASING = 125;
export const RX_PHASING_FIRST = 111; // RX positions carry 111, 110, … 104
export const NO_INFO = 126;
export const EOS = Object.freeze([117, 122, 127]);
export const isEos = v => v === 117 || v === 122 || v === 127;

export const FORMAT = Object.freeze({ 102: 'area', 112: 'distress', 114: 'group', 116: 'allShips', 120: 'individual', 123: 'auto' });
export const CATEGORY = Object.freeze({ 100: 'routine', 108: 'safety', 110: 'urgency', 112: 'distress' });
export const NATURE = Object.freeze({
  100: 'fire', 101: 'flooding', 102: 'collision', 103: 'grounding', 104: 'listing', 105: 'sinking',
  106: 'adrift', 107: 'undesignated', 108: 'abandoning', 109: 'piracy', 110: 'mob', 112: 'epirb',
});
// First telecommand (Table A1-3), also the "subsequent communications" field (§8.1.4).
export const TELECOMMAND = Object.freeze({
  100: 'f3eAll', 101: 'f3eDuplex', 103: 'polling', 104: 'unable', 105: 'endOfCall', 106: 'data',
  109: 'j3e', 110: 'distressAck', 112: 'distressRelay', 113: 'fec', 115: 'arq', 118: 'test',
  121: 'position', 126: 'none',
});

/**
 * A call the decoder reads on (2026-11-03: every call,
 * routine ones included): a distress format (112, whose format gives the
 * priority) or any category of Table A1-3 (routine, safety, urgency,
 * distress). Another symbol in the category place is a broken call.
 */
export function isKnownCall(format, category) {
  return format === 112 || Object.hasOwn(CATEGORY, category);
}

/**
 * Time diversity (§1.2.1, §10.3): a copy that passes the B-count check is
 * used; two that pass and differ are an error (−1), resolved later by the
 * error-check character if it can be.
 */
export function mergeCopies(dx, rx) {
  if (dx >= 0 && rx >= 0) return dx === rx ? dx : -1;
  return dx >= 0 ? dx : rx;
}
