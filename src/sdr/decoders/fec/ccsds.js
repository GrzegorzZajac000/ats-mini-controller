// App code (not a port).
// CCSDS 131.0-B (TM Synchronization and Channel Coding): the RS(255,223)
// code in the Berlekamp dual basis with interleaving (§4, Annex F), and the
// pseudo-random sequence (§10).
// Decoding goes through ./rs.js: field F(x) = x^8+x^7+x^2+x+1 (0x187),
// g(x) = Π_{j=112}^{143} (x − α^(11j)), i.e. fcr 112, prim 11.

import { createRs } from './rs.js';

// The conventional → dual basis matrix T (CCSDS 131.0-B Annex F), one row
// per conventional bit, MSB first: row i is the dual image of 0x80 >> i.
// It is z ↦ (Tr(z·β^k))_{k=0..7} with β = α^117, the k = 0 bit the MSB
// (the test checks every byte against that trace definition).
const T_ROWS = [0x8d, 0xef, 0xec, 0x86, 0xfa, 0x99, 0xaf, 0x7b];
const TO_DUAL = new Uint8Array(256);
const FROM_DUAL = new Uint8Array(256);
for (let z = 0; z < 256; z++) {
  let d = 0;
  for (let i = 0; i < 8; i++) if ((z << i) & 0x80) d ^= T_ROWS[i];
  TO_DUAL[z] = d;
  FROM_DUAL[d] = z;
}

/** Conventional → dual basis, one byte (CCSDS 131.0-B Annex F). */
export function toDualBasis(byte) {
  return TO_DUAL[byte & 0xff];
}

/** Dual → conventional basis, one byte (T⁻¹). */
export function fromDualBasis(byte) {
  return FROM_DUAL[byte & 0xff];
}

/**
 * @param {{ interleave?: number, dualBasis?: boolean }} [options]
 * interleave I (1..8): a block is 255·I bytes, byte j belongs to word
 * j mod I (symbol ⌊j / I⌋), the 32·I check bytes last. dualBasis: the
 * symbols on the wire are in the Berlekamp dual basis (CCSDS), converted
 * to the conventional basis to decode and back after.
 * @returns {{ length: number, interleave: number,
 *   decodeBlock(bytes: Uint8Array): { ok: boolean, corrected: number, words: { ok: boolean, corrected: number }[] } }}
 * decodeBlock corrects in place (a failed word is left as it came) and
 * never throws on data; `ok` is every word ok, `corrected` their sum.
 */
export function createCcsdsRs({ interleave = 4, dualBasis = true } = {}) {
  if (!Number.isInteger(interleave) || interleave < 1 || interleave > 8) throw new Error('ccsds: interleave must be 1..8');
  const I = interleave;
  const length = 255 * I;
  const rs = createRs({ n: 255, k: 223, gfPoly: 0x187, fcr: 112, prim: 11 });
  const word = new Uint8Array(255);
  const into = dualBasis ? FROM_DUAL : null;
  const back = dualBasis ? TO_DUAL : null;

  function decodeBlock(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== length) throw new Error(`ccsds: a block is ${length} bytes`);
    const words = [];
    let ok = true;
    let corrected = 0;
    for (let w = 0; w < I; w++) {
      for (let s = 0, j = w; s < 255; s++, j += I) word[s] = into ? into[bytes[j]] : bytes[j];
      const r = rs.decode(word);
      if (r.ok && r.corrected > 0) {
        for (let s = 0, j = w; s < 255; s++, j += I) bytes[j] = back ? back[word[s]] : word[s];
      }
      ok &&= r.ok;
      corrected += r.corrected;
      words.push({ ok: r.ok, corrected: r.corrected });
    }
    return { ok, corrected, words };
  }

  return { length, interleave: I, decodeBlock };
}

// The pseudo-random sequence: h(x) = x^8+x^7+x^5+x^3+1, every stage 1 at
// the start of each frame (just after the ASM), so a[n+8] = a[n+7] ⊕ a[n+5]
// ⊕ a[n+3] ⊕ a[n]; it begins FF 48 0E C0 9A and repeats every 255 bits,
// i.e. every 255 bytes as bytes.
const PN = new Uint8Array(255);
{
  let reg = 0xff; // bit 7 = a[n], bit 0 = a[n+7]
  for (let i = 0; i < 255 * 8; i++) {
    const out = (reg >> 7) & 1;
    PN[i >> 3] |= out << (7 - (i & 7));
    const fb = (reg ^ (reg >> 2) ^ (reg >> 4) ^ (reg >> 7)) & 1; // a[n+7] ⊕ a[n+5] ⊕ a[n+3] ⊕ a[n]
    reg = ((reg << 1) | fb) & 0xff;
  }
}

/**
 * XOR `bytes` in place with the CCSDS pseudo-random sequence (h(x) = x^8 +
 * x^7 + x^5 + x^3 + 1, all ones at the start of each frame), starting at
 * sequence byte `offset` (the period is 255 bytes). Its own inverse.
 * @returns {Uint8Array} bytes
 */
export function derandomise(bytes, offset = 0) {
  let p = ((offset % 255) + 255) % 255;
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] ^= PN[p];
    p = p === 254 ? 0 : p + 1;
  }
  return bytes;
}
