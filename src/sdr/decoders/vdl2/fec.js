// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// The (25,20) header code, Reed–Solomon (255,249)
// over GF(2⁸) (p(x) = 0x187, roots α^120 … α^125, errors-and-erasures
// decoding after Lin and Costello) and the X¹⁵ + X + 1 scrambler.

// ---------------------------------------------------------------------------
// Scrambler: stages T1 … T15 as bits 0 … 14; f = T1 XOR T15; out = data XOR f;
// shift (T(k+1) ← Tk) and T1 ← f.

/** T1 … T15 = 1 1 0 1 0 0 1 0 1 0 1 1 0 0 1 (stage 1 is bit 0). */
export const PN_INIT = [1, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1].reduce((v, b, i) => v | (b << i), 0);

/** A PN generator loaded at the start of a burst (after the unique word). */
export function createScrambler() {
  let t = PN_INIT;
  return {
    /** The next PN bit. */
    next() {
      const f = (t & 1) ^ ((t >> 14) & 1);
      t = ((t << 1) & 0x7fff) | f;
      return f;
    },
    reset() { t = PN_INIT; },
  };
}

// ---------------------------------------------------------------------------
// Header FEC: v = [R1 R2 R3 TL1 … TL17], [P1 … P5] = v · Hᵀ.

const H_ROWS = [
  '00000000111111111111',
  '00111111000011111111',
  '11000111001100001111',
  '11011011010100110011',
  '01101001111001010101',
];
/** Column j (0-based) of H as a 5-bit value, P1/row 1 the most significant bit. */
export const HEADER_COLUMNS = Object.freeze(Array.from({ length: 20 }, (_, j) => H_ROWS.reduce((v, row) => (v << 1) | (row[j] === '1' ? 1 : 0), 0)));

/** The five parity bits for v (20 bits, 0/1), as a 5-bit value with P1 the most significant bit. */
export function headerParity(v) {
  let p = 0;
  for (let j = 0; j < 20; j++) if (v[j]) p ^= HEADER_COLUMNS[j];
  return p;
}

/**
 * The 25 received header bits (R, TL, P in transmitted order) → `{ tl }`
 * after correcting at most one bit, or null when the syndrome matches no
 * single error, the reserved bits are not 000 or TL is 0.
 */
export function decodeHeader(bits) {
  const v = Array.from(bits.slice(0, 20));
  let p = 0;
  for (let r = 0; r < 5; r++) p = (p << 1) | (bits[20 + r] & 1);
  const s = p ^ headerParity(v);
  if (s !== 0) {
    const j = HEADER_COLUMNS.indexOf(s);
    if (j >= 0) v[j] ^= 1;
    else if ((s & (s - 1)) !== 0) return null; // not a single error in P either
  }
  if (v[0] || v[1] || v[2]) return null;
  let tl = 0;
  for (let i = 0; i < 17; i++) tl |= (v[3 + i] & 1) << i;
  return tl > 0 ? { tl, corrected: s !== 0 } : null;
}

// ---------------------------------------------------------------------------
// GF(2⁸) on p(x) = x⁸ + x⁷ + x² + x + 1, polynomial basis, bit 7 = α⁷.

export const RS_POLY = 0x187;
export const RS_FIRST_ROOT = 120;
export const RS_CHECKS = 6;
export const RS_N = 255;
export const RS_K = 249;

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= RS_POLY;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
const div = (a, b) => (a === 0 ? 0 : EXP[LOG[a] + 255 - LOG[b]]);
const pow = e => EXP[((e % 255) + 255) % 255];

/** g(x) = ∏ (x − αⁱ), i = 120 … 125, coefficients highest degree first (g[0] = 1). */
export const RS_GENERATOR = (() => {
  let g = [1];
  for (let i = RS_FIRST_ROOT; i < RS_FIRST_ROOT + RS_CHECKS; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let k = 0; k < g.length; k++) {
      next[k] ^= g[k];
      next[k + 1] ^= mul(g[k], pow(i));
    }
    g = next;
  }
  return Object.freeze(g);
})();

/** The six checks c1 … c6 of `data` (≤ 249 octets, trailing zero fill implied). */
export function rsEncode(data) {
  const reg = new Uint8Array(RS_CHECKS);
  const feed = d => {
    const f = d ^ reg[0];
    for (let k = 0; k < RS_CHECKS - 1; k++) reg[k] = reg[k + 1] ^ mul(f, RS_GENERATOR[k + 1]);
    reg[RS_CHECKS - 1] = mul(f, RS_GENERATOR[RS_CHECKS]);
  };
  for (let i = 0; i < RS_K; i++) feed(i < data.length ? data[i] : 0);
  return reg;
}

/**
 * Errors-and-erasures decoding of one row. `cw` is the 255-octet
 * codeword in transmit layout (index j = d(j+1) for j < 249, index 249 + m =
 * check c(m+1)); `n` data octets are real (the rest of the data part is a
 * known zero fill); `erasures` lists the erased indices (the checks not sent).
 * Corrects `cw` in place (erasures are filled in). Returns the number of
 * received octets that were wrong (filled erasures not counted), or -1.
 */
export function rsDecode(cw, n, erasures = []) {
  const deg = j => RS_N - 1 - j; // index → power of x
  const S = new Uint8Array(RS_CHECKS);
  let any = false;
  for (let i = 0; i < RS_CHECKS; i++) {
    const root = RS_FIRST_ROOT + i;
    let s = 0;
    for (let j = 0; j < RS_N; j++) if (cw[j]) s ^= mul(cw[j], pow(root * deg(j)));
    S[i] = s;
    if (s) any = true;
  }
  if (!any) return 0;
  const f = erasures.length;
  if (f > RS_CHECKS) return -1;
  // Erasure locator Γ(x) = ∏ (1 − X x), coefficients lowest degree first.
  let lambda = [1];
  for (const j of erasures) {
    const X = pow(deg(j));
    const next = new Array(lambda.length + 1).fill(0);
    for (let k = 0; k < lambda.length; k++) {
      next[k] ^= lambda[k];
      next[k + 1] ^= mul(lambda[k], X);
    }
    lambda = next;
  }
  // Berlekamp–Massey started from Γ (Blahut's errors-and-erasures form).
  let B = lambda.slice();
  let L = f;
  for (let r = f + 1; r <= RS_CHECKS; r++) {
    let delta = 0;
    for (let k = 0; k < lambda.length; k++) if (r - 1 - k >= 0) delta ^= mul(lambda[k], S[r - 1 - k]);
    const xB = [0, ...B];
    if (delta === 0) {
      B = xB;
      continue;
    }
    const T = new Array(Math.max(lambda.length, xB.length)).fill(0);
    for (let k = 0; k < T.length; k++) T[k] = (lambda[k] ?? 0) ^ mul(delta, xB[k] ?? 0);
    if (2 * L <= r - 1 + f) {
      L = r + f - L;
      B = lambda.map(c => div(c, delta));
    } else B = xB;
    lambda = T;
  }
  while (lambda.length > 1 && lambda[lambda.length - 1] === 0) lambda.pop();
  const degree = lambda.length - 1;
  if (degree !== L || 2 * (L - f) + f > RS_CHECKS) return -1;
  // Ω(x) = S(x) Λ(x) mod x⁶.
  const omega = new Uint8Array(RS_CHECKS);
  for (let i = 0; i < RS_CHECKS; i++) for (let k = 0; k <= i && k < lambda.length; k++) omega[i] ^= mul(lambda[k], S[i - k]);
  // Chien search over the positions that exist: data octets and checks.
  const found = [];
  for (let j = 0; j < RS_N; j++) {
    if (j >= n && j < RS_K) continue;
    const xinv = pow(-deg(j));
    let v = 0;
    for (let k = lambda.length - 1; k >= 0; k--) v = mul(v, xinv) ^ lambda[k];
    if (v === 0) found.push(j);
  }
  if (found.length !== degree) return -1;
  let fixed = 0;
  for (const j of found) {
    const X = pow(deg(j));
    const xinv = pow(-deg(j));
    let om = 0;
    for (let k = RS_CHECKS - 1; k >= 0; k--) om = mul(om, xinv) ^ omega[k];
    let dl = 0; // Λ'(x): the odd-degree terms
    for (let k = 1; k < lambda.length; k += 2) dl ^= mul(lambda[k], pow(-deg(j) * (k - 1)));
    if (dl === 0) return -1;
    const e = mul(pow(deg(j) * (1 - RS_FIRST_ROOT)), div(om, dl));
    if (e) {
      cw[j] ^= e;
      if (!erasures.includes(j)) fixed += 1;
    }
  }
  return fixed;
}
