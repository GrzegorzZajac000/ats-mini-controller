// App code (not a port).
// Viterbi decoding of rate 1/n convolutional codes with soft decisions
// (Lin & Costello, "Error Control Coding", 2nd ed., ch. 12: the trellis,
// add-compare-select and traceback); the DAB code is ETSI EN 300 401
// §11.1.1 (k = 7, octal 133, 171, 145, 133), the CCSDS one k = 7, 0x79/0x5B.
//
// Conventions:
// - A polynomial is an integer whose bit (k − 1) taps the CURRENT input
//   a_i and bit 0 taps a_{i−(k−1)}: octal 133 = 1011011 is
//   x = a_i ⊕ a_{i−2} ⊕ a_{i−3} ⊕ a_{i−5} ⊕ a_{i−6}.
// - `soft` holds n values per trellis step, in polynomial order
//   (soft[t·n + j]). Positive = the coded bit was 1, negative = 0, 0 = no
//   information (a punctured bit). `erasures[i] = 1` treats soft[i] as 0.
// - decode() returns one decided input bit per step (the k − 1 tail steps
//   of a terminated block included); it starts in the all-zero state and,
//   when `terminated` (the default), ends in it too, else at the best one.
// Path metrics are correlations (the larger, the likelier), in an
// Int32Array renormalised every RENORM_STEPS; decisions are one bit per
// state per step, reused between calls (grown, never per call).

const RENORM_STEPS = 256;
const NEG = -(2 ** 30);

const parity = v => {
  let x = v;
  x ^= x >>> 16;
  x ^= x >>> 8;
  x ^= x >>> 4;
  x ^= x >>> 2;
  x ^= x >>> 1;
  return x & 1;
};

/**
 * @param {{ k: number, polys: number[], softBits?: number }} options
 * `softBits` (2..8): soft values are clamped to ±(2^(softBits−1) − 1).
 * @returns {{ k: number, n: number, decode(soft: Int8Array, erasures?: Uint8Array, options?: { terminated?: boolean }): Uint8Array }}
 */
export function createViterbi({ k, polys, softBits = 8 } = {}) {
  if (!Number.isInteger(k) || k < 2 || k > 9) throw new Error('viterbi: k must be 2..9');
  if (!Array.isArray(polys) || polys.length < 1 || polys.length > 8) throw new Error('viterbi: 1..8 polynomials');
  for (const p of polys) if (!Number.isInteger(p) || p <= 0 || p >= 1 << k) throw new Error('viterbi: a polynomial outside k bits');
  if (!Number.isInteger(softBits) || softBits < 2 || softBits > 8) throw new Error('viterbi: softBits 2..8');
  const n = polys.length;
  const limit = (1 << (softBits - 1)) - 1;
  const states = 1 << (k - 1);
  const half = states >> 1;
  const patterns = 1 << n;
  // The output pattern of each register value (input bit at k − 1, state below it).
  const outOf = new Uint8Array(1 << k);
  for (let reg = 0; reg < 1 << k; reg++) {
    let pat = 0;
    for (let j = 0; j < n; j++) pat |= parity(reg & polys[j]) << j;
    outOf[reg] = pat;
  }
  const bm = new Int32Array(patterns);
  // Every polynomial taps both a_i and a_{i−(k−1)} (true of the DAB and the
  // NASA codes): flipping either end bit complements the output, so a
  // butterfly needs ONE branch metric, ±m (Lin & Costello §12.4).
  const ends = polys.every(p => (p & 1) && (p >> (k - 1)) & 1);
  const pat0 = new Uint8Array(half);
  for (let s = 0; s < half; s++) pat0[s] = outOf[s << 1];
  const words = Math.ceil(states / 32);
  const wide = half >= 32;
  const pm = new Int32Array(states);
  const next = new Int32Array(states);
  let decisions = new Uint32Array(0);
  const vals = new Int32Array(n);
  const lowBit = new Uint8Array(patterns);
  for (let j = 0; j < n; j++) lowBit[1 << j] = j;

  function decode(soft, erasures = null, { terminated = true } = {}) {
    if (!(soft instanceof Int8Array)) throw new Error('viterbi: soft must be an Int8Array');
    if (soft.length % n !== 0) throw new Error('viterbi: soft length is not a multiple of n');
    if (erasures && erasures.length < soft.length) throw new Error('viterbi: erasures shorter than soft');
    const steps = soft.length / n;
    const out = new Uint8Array(steps);
    if (steps === 0) return out;
    if (decisions.length < steps * words) decisions = new Uint32Array(steps * words);
    let cur = pm;
    let nxt = next;
    const dec = decisions;
    cur.fill(NEG);
    cur[0] = 0;
    for (let t = 0; t < steps; t++) {
      // Branch metric of every output pattern: Σ ±soft.
      const base = t * n;
      for (let j = 0; j < n; j++) {
        let v = erasures && erasures[base + j] ? 0 : soft[base + j];
        if (v > limit) v = limit;
        else if (v < -limit) v = -limit;
        vals[j] = v;
      }
      // bm[0] = −Σ v; setting bit j adds 2 v_j (built from the pattern below it).
      let sum = 0;
      for (let j = 0; j < n; j++) sum -= vals[j];
      bm[0] = sum;
      for (let pat = 1; pat < patterns; pat++) {
        const low = pat & -pat;
        bm[pat] = bm[pat ^ low] + 2 * vals[lowBit[low]];
      }
      // Butterflies: new states s (input 0) and s + half (input 1) share
      // the predecessors 2s and 2s + 1 (register = new state << 1 | x).
      const row = t * words;
      let lo = 0;
      let hi = 0;
      for (let s = 0; s < half; s++) {
        const p0 = cur[s << 1];
        const p1 = cur[(s << 1) | 1];
        let a0;
        let a1;
        let b0;
        let b1;
        if (ends) {
          const m = bm[pat0[s]];
          a0 = p0 + m;
          a1 = p1 - m;
          b0 = p0 - m;
          b1 = p1 + m;
        } else {
          const r0 = s << 1;
          const r1 = (s + half) << 1;
          a0 = p0 + bm[outOf[r0]];
          a1 = p1 + bm[outOf[r0 | 1]];
          b0 = p0 + bm[outOf[r1]];
          b1 = p1 + bm[outOf[r1 | 1]];
        }
        // Branch-free select (noise makes these decisions coin flips, and a
        // mispredicted branch costs more than the arithmetic): d = 1 when
        // the odd predecessor wins. |metrics| < 2^30, so a0 − a1 cannot overflow.
        const da = ((a0 - a1) >>> 31) & 1;
        const db = ((b0 - b1) >>> 31) & 1;
        nxt[s] = a0 + ((a1 - a0) & -da);
        nxt[s + half] = b0 + ((b1 - b0) & -db);
        lo |= da << (s & 31);
        hi |= db << (s & 31);
        // One decision word per 32 states (half is a multiple of 32 from k = 7).
        if (wide && (s & 31) === 31) {
          dec[row + (s >> 5)] = lo;
          dec[row + ((s + half) >> 5)] = hi;
          lo = 0;
          hi = 0;
        }
      }
      if (!wide) dec[row] = lo | (hi << half);
      const swap = cur;
      cur = nxt;
      nxt = swap;
      if ((t & (RENORM_STEPS - 1)) === RENORM_STEPS - 1) {
        let max = NEG;
        for (let s = 0; s < states; s++) if (cur[s] > max) max = cur[s];
        for (let s = 0; s < states; s++) cur[s] = cur[s] < NEG / 2 ? NEG : cur[s] - max;
      }
    }
    let state = 0;
    if (!terminated) {
      let max = cur[0];
      for (let s = 1; s < states; s++) if (cur[s] > max) { max = cur[s]; state = s; }
    }
    // Traceback: a state's top bit is the input that entered it.
    for (let t = steps - 1; t >= 0; t--) {
      out[t] = state >> (k - 2);
      const bit = (decisions[t * words + (state >> 5)] >>> (state & 31)) & 1;
      state = ((state << 1) | bit) & (states - 1);
    }
    return out;
  }

  return { k, n, decode };
}
