// App code (not a port).
// The sub-audible signalling tables:
// the 50 CTCSS tones of EIA/TIA-603 and the 104 standard DCS codes (facts),
// and the DCS codeword: the 12 data bits are the octal code's 9 bits and the
// marker 100 (bit 11 set), coded by the cyclic Golay (23,12) code with the
// generator g(x) = 1 + x² + x⁴ + x⁵ + x⁶ + x¹⁰ + x¹¹ (0xC75; Lin and
// Costello, "Error Control Coding"): c(x) = x¹¹ d(x) + (x¹¹ d(x) mod g(x)),
// bit i the coefficient of xⁱ. On air the word is sent from bit 11 (the
// code's LSB) to 22, then the parity bits 0 to 10, over and over, at
// 134.4 bit/s NRZ (1 = +deviation); an inverted code sends every bit
// complemented. Imports nothing.

/** The EIA/TIA-603 CTCSS tones, Hz (the same list as the squelch's, src/sdr/tuning.js). */
export const CTCSS_TONES = Object.freeze([
  67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8,
  97.4, 100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3, 131.8,
  136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2, 165.5, 167.9, 171.3,
  173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5, 203.5,
  206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1,
]);

/** The standard DCS codes (three octal digits). */
export const DCS_CODES = Object.freeze(`023 025 026 031 032 036 043 047 051 053 054 065 071 072 073 074 114 115 116
122 125 131 132 134 143 145 152 155 156 162 165 172 174 205 212 223 225 226 243 244 245 246 251 252 255 261
263 265 266 271 274 306 311 315 325 331 332 343 346 351 356 364 365 371 411 412 413 423 431 432 445 446 452
454 455 462 464 465 466 503 506 516 523 526 532 546 565 606 612 624 627 631 632 645 654 662 664 703 712 723
731 732 734 743 754`.split(/\s+/));

export const DCS_BAUD = 134.4;
const GOLAY_G = 0xc75;
const MASK23 = 0x7fffff;

/** The 23-bit Golay codeword of an octal DCS code (bit i = the coefficient of xⁱ). */
export function dcsWord(code) {
  const data = parseInt(code, 8) | 0x800;
  let r = data << 11;
  for (let b = 22; b >= 11; b--) if ((r >> b) & 1) r ^= GOLAY_G << (b - 11);
  return ((data << 11) | r) & MASK23;
}

/** word rotated so that bit m is the word's bit (m + k) mod 23. */
export const rotate23 = (word, k) => ((word >>> k) | (word << (23 - k))) & MASK23;

/**
 * Every 23-bit window a listed code puts on air → its label index into
 * the returned `labels` ({ code, inverted }). A receiver that shifts each
 * new bit in at the top (bit 22) holds, after 23 bits, a rotation of the
 * word. Normal codes win a window they share with an inverted one (the
 * same bit cycle: DCS 023 normal is another code inverted, and the
 * receiver cannot tell them apart).
 */
export function dcsWindowTable() {
  const map = new Map();
  const labels = [];
  for (const inverted of [false, true]) {
    for (const code of DCS_CODES) {
      const word = inverted ? ~dcsWord(code) & MASK23 : dcsWord(code);
      let index = -1;
      for (let k = 0; k < 23; k++) {
        const key = rotate23(word, k);
        if (map.has(key)) continue;
        if (index < 0) {
          index = labels.length;
          labels.push(Object.freeze({ code, inverted }));
        }
        map.set(key, index);
      }
    }
  }
  return { map, labels };
}

/** "023N" / "047I" for a DCS tone ({ value, inverted }). */
export const dcsLabel = tone => `${tone.value}${tone.inverted ? 'I' : 'N'}`;
