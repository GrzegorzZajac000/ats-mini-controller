// App code (not a port). The own FEC (and fec/ccsds.js: CCSDS 131.0-B's dual basis, interleaving
// and pseudo-random sequence, checked here against their definitions):
// fec/viterbi.js (Lin & Costello ch. 12; the DAB code of ETSI EN 300
// 401 §11.1.1) and fec/rs.js (Lin & Costello ch. 7; the DAB+ RS(120,110)
// of ETSI TS 102 563). The encoders here are written from the equations,
// not from the decoders' tables, so a shared misreading of a polynomial's
// bit order cannot pass both.
import { describe, expect, it } from 'vitest';
import { createCcsdsRs, derandomise, fromDualBasis, toDualBasis } from '@/sdr/decoders/fec/ccsds.js';
import { createRs } from '@/sdr/decoders/fec/rs.js';
import { createViterbi } from '@/sdr/decoders/fec/viterbi.js';

/** Seeded PRNG (mulberry32): uniform in [0, 1). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}
const randomBits = (n, rand) => Uint8Array.from({ length: n }, () => (rand() < 0.5 ? 1 : 0));

// --- Viterbi -----------------------------------------------------------

/** EN 300 401 §11.1.1, written as the delay equations (a[i − d], zero before the start). */
function dabEncode(bits) {
  const tail = 6;
  const a = new Uint8Array(bits.length + tail);
  a.set(bits);
  const at = (i, d) => (i - d >= 0 ? a[i - d] : 0);
  const out = new Uint8Array(4 * a.length);
  for (let i = 0; i < a.length; i++) {
    out[4 * i] = at(i, 0) ^ at(i, 2) ^ at(i, 3) ^ at(i, 5) ^ at(i, 6); // 133
    out[4 * i + 1] = at(i, 0) ^ at(i, 1) ^ at(i, 2) ^ at(i, 3) ^ at(i, 6); // 171
    out[4 * i + 2] = at(i, 0) ^ at(i, 1) ^ at(i, 4) ^ at(i, 6); // 145
    out[4 * i + 3] = at(i, 0) ^ at(i, 2) ^ at(i, 3) ^ at(i, 5) ^ at(i, 6); // 133
  }
  return { coded: out, steps: a.length };
}

/** The rate 1/2 code (0x79, 0x5B: octal 171, 133), delay equations too. */
function halfEncode(bits) {
  const a = new Uint8Array(bits.length + 6);
  a.set(bits);
  const at = (i, d) => (i - d >= 0 ? a[i - d] : 0);
  const out = new Uint8Array(2 * a.length);
  for (let i = 0; i < a.length; i++) {
    out[2 * i] = at(i, 0) ^ at(i, 1) ^ at(i, 2) ^ at(i, 3) ^ at(i, 6); // 0x79 = 1111001
    out[2 * i + 1] = at(i, 0) ^ at(i, 2) ^ at(i, 3) ^ at(i, 5) ^ at(i, 6); // 0x5B = 1011011
  }
  return { coded: out, steps: a.length };
}

/**
 * BPSK over AWGN at Eb/N0 for a code of `rate`, as soft Int8 values
 * (positive = bit 1). Es/N0 = Eb/N0 · rate; σ² = 1 / (2 Es/N0) at ±1.
 */
function channel(coded, { ebN0Db, rate, rand, scale = 32, keep = null }) {
  const esN0 = 10 ** (ebN0Db / 10) * rate;
  const sigma = Math.sqrt(1 / (2 * esN0));
  const soft = new Int8Array(coded.length);
  for (let i = 0; i < coded.length; i++) {
    if (keep && !keep(i)) continue; // punctured: 0, no information
    const r = (coded[i] ? 1 : -1) + sigma * gauss(rand);
    soft[i] = Math.max(-127, Math.min(127, Math.round(r * scale)));
  }
  return soft;
}

const errors = (a, b) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n += 1;
  return n;
};

const DAB = [0o133, 0o171, 0o145, 0o133];

describe('fec/viterbi.js', () => {
  it('decodes the DAB code noise-free, the tail included (k − 1 zero steps)', () => {
    const rand = rng(1);
    const bits = randomBits(1000, rand);
    const { coded, steps } = dabEncode(bits);
    const soft = Int8Array.from(coded, b => (b ? 100 : -100));
    const out = createViterbi({ k: 7, polys: DAB }).decode(soft);
    expect(out.length).toBe(steps);
    expect([...out.subarray(0, bits.length)]).toEqual([...bits]);
    expect([...out.subarray(bits.length)]).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('positive control: the polynomial bit order matters (a reversed polynomial set does not decode)', () => {
    const rand = rng(2);
    const bits = randomBits(500, rand);
    const soft = Int8Array.from(dabEncode(bits).coded, b => (b ? 100 : -100));
    const rev = p => parseInt(p.toString(2).padStart(7, '0').split('').reverse().join(''), 2);
    const out = createViterbi({ k: 7, polys: DAB.map(rev) }).decode(soft);
    // 145 octal is not a palindrome, so the reversed set is another code.
    expect(errors(out.subarray(0, bits.length), bits)).toBeGreaterThan(20);
  });

  it('DAB rate 1/4: error-free on 10^5 random bits at Eb/N0 4 dB (BER curve reported)', () => {
    const rand = rng(3);
    const bits = randomBits(100_000, rand);
    const { coded } = dabEncode(bits);
    const v = createViterbi({ k: 7, polys: DAB });
    const curve = {};
    for (const db of [1, 2, 3, 4]) {
      const out = v.decode(channel(coded, { ebN0Db: db, rate: 0.25, rand }));
      curve[db] = errors(out.subarray(0, bits.length), bits) / bits.length;
    }
    if (process.env.FEC_REPORT) console.log('DAB 1/4 BER', curve);
    expect(curve[4]).toBe(0);
    expect(curve[1]).toBeGreaterThan(curve[4]); // the channel is real
  });

  it('puncturing as erasures: 0 soft values and an erasure mask decode the same; punctured to rate 1/2 it still decodes', () => {
    const rand = rng(4);
    const bits = randomBits(20_000, rand);
    const { coded } = dabEncode(bits);
    // Keep x0 and x1 of every step (a rate 1/2 puncture of the 1/4 mother code).
    const keep = i => (i & 3) < 2;
    const soft = channel(coded, { ebN0Db: 5, rate: 0.5, rand, keep });
    const v = createViterbi({ k: 7, polys: DAB });
    const zeros = v.decode(soft);
    const filled = Int8Array.from(soft, (s, i) => (keep(i) ? s : 77)); // garbage where punctured
    const mask = Uint8Array.from(soft, (_, i) => (keep(i) ? 0 : 1));
    const masked = v.decode(filled, mask);
    expect([...masked]).toEqual([...zeros]);
    expect(errors(zeros.subarray(0, bits.length), bits)).toBe(0);
    // Positive control: the garbage, unmasked, hurts.
    expect(errors(v.decode(filled).subarray(0, bits.length), bits)).toBeGreaterThan(0);
  });

  it('rate 1/2 (0x79, 0x5B, the LRPT code): noise-free', () => {
    const rand = rng(5);
    const small = randomBits(800, rand);
    const clean = Int8Array.from(halfEncode(small).coded, b => (b ? 90 : -90));
    const v = createViterbi({ k: 7, polys: [0x79, 0x5b] });
    expect([...v.decode(clean).subarray(0, small.length)]).toEqual([...small]);
  });

  // A recheck: "0 errors at 4 dB" on one seed was luck
  // (textbook BER there is ~1e-5), so the curve is measured over 5 seeds ×
  // 2·10^5 bits a point and judged by its mean and maximum.
  it('rate 1/2 BER over 5 seeds × 2·10^5 bits at 3–6 dB: 4 dB mean ≤ 1e-4, 5 dB max ≤ 1e-5, 6 dB 0 of 10^6; hard decisions ≥ 10× worse at 4 dB', () => {
    const v = createViterbi({ k: 7, polys: [0x79, 0x5b] });
    const SEEDS = [101, 202, 303, 404, 505];
    const N = 200_000;
    const point = (db, hard) => SEEDS.map(seed => {
      const rand = rng(seed);
      const bits = randomBits(N, rand);
      let soft = channel(halfEncode(bits).coded, { ebN0Db: db, rate: 0.5, rand });
      // Positive control: hard decisions are soft values of ±1.
      if (hard) soft = Int8Array.from(soft, x => (x > 0 ? 1 : -1));
      return errors(v.decode(soft).subarray(0, N), bits) / N;
    });
    const curve = {};
    for (const db of [3, 4, 5, 6]) {
      const bers = point(db, false);
      curve[db] = { mean: bers.reduce((a, b) => a + b, 0) / bers.length, max: Math.max(...bers) };
    }
    const hard = point(4, true);
    const hardMean = hard.reduce((a, b) => a + b, 0) / hard.length;
    if (process.env.FEC_REPORT) console.log('1/2 BER (5 seeds × 2e5)', curve, 'hard 4 dB', hardMean);
    expect(curve[4].mean).toBeLessThanOrEqual(1e-4);
    expect(curve[5].max).toBeLessThanOrEqual(1e-5);
    expect(curve[6].max).toBe(0);
    expect(curve[3].mean).toBeGreaterThan(curve[5].mean); // the channel is real
    expect(hardMean).toBeGreaterThan(0);
    expect(hardMean).toBeGreaterThanOrEqual(10 * curve[4].mean);
  }, 60_000);

  // A speed of this machine, not of the code alone: CI (CPU_BUDGETS=skip) leaves it out.
  it.skipIf(process.env.CPU_BUDGETS === 'skip')('throughput: K=7 rate 1/2 decodes ≥ 1 Mbit/s in Node', () => {
    const rand = rng(9);
    const bits = randomBits(200_000, rand);
    const soft = channel(halfEncode(bits).coded, { ebN0Db: 4, rate: 0.5, rand });
    const v = createViterbi({ k: 7, polys: [0x79, 0x5b] });
    v.decode(soft);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      v.decode(soft);
      best = Math.min(best, performance.now() - t0);
    }
    const mbps = bits.length / best / 1000;
    if (process.env.FEC_REPORT) console.log('Viterbi r1/2 Mbit/s', mbps);
    expect(mbps).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ['k = 3, (7, 5)', 3, [0b111, 0b101]],
    ['k = 4 with a polynomial missing its last tap (the general branch)', 4, [0b1101, 0b1110]],
    ['k = 5, rate 1/3', 5, [0b10011, 0b11101, 0b11111]],
    ['k = 9, rate 1/2 (561, 753 octal)', 9, [0o561, 0o753]],
  ])('round-trips %s noise-free (any k, any n; taps read as delays: bit d below the top = a_{i−d})', (_, k, polys) => {
    const rand = rng(k * 11);
    const bits = randomBits(600, rand);
    const a = new Uint8Array(bits.length + k - 1);
    a.set(bits);
    const coded = [];
    for (let i = 0; i < a.length; i++) {
      for (const p of polys) {
        let x = 0;
        for (let d = 0; d < k; d++) if ((p >> (k - 1 - d)) & 1 && i - d >= 0) x ^= a[i - d];
        coded.push(x ? 60 : -60);
      }
    }
    const out = createViterbi({ k, polys }).decode(Int8Array.from(coded));
    expect([...out.subarray(0, bits.length)]).toEqual([...bits]);
    expect([...out.subarray(bits.length)].every(x => x === 0)).toBe(true);
  });

  it('an unterminated stream decodes from the best end state', () => {
    const rand = rng(6);
    const bits = randomBits(300, rand);
    const { coded } = dabEncode(bits);
    const cut = Int8Array.from(coded.subarray(0, 4 * bits.length), b => (b ? 100 : -100));
    const out = createViterbi({ k: 7, polys: DAB }).decode(cut, undefined, { terminated: false });
    expect(out.length).toBe(bits.length);
    expect([...out]).toEqual([...bits]);
  });

  it('refuses bad options and a soft length that is not a multiple of n; never throws on any soft value', () => {
    expect(() => createViterbi({ k: 1, polys: [1] })).toThrow();
    expect(() => createViterbi({ k: 10, polys: [0o1001, 0o1777] })).toThrow();
    expect(() => createViterbi({ k: 7, polys: [] })).toThrow();
    expect(() => createViterbi({ k: 7, polys: [0o200] })).toThrow(); // a tap past k
    const v = createViterbi({ k: 7, polys: DAB });
    expect(() => v.decode(new Int8Array(7))).toThrow();
    const rand = rng(7);
    const wild = Int8Array.from({ length: 4 * 500 }, () => Math.floor(rand() * 256) - 128);
    expect(() => v.decode(wild)).not.toThrow();
    expect(v.decode(new Int8Array(0)).length).toBe(0);
  });

  // A speed of this machine, not of the code alone: CI (CPU_BUDGETS=skip) leaves it out.
  it.skipIf(process.env.CPU_BUDGETS === 'skip')('throughput: K=7 rate 1/4 decodes ≥ 2 Mbit/s in Node (≥ 4× the FIC + one 128 kbit/s service)', () => {
    const rand = rng(8);
    const bits = randomBits(200_000, rand);
    const soft = channel(dabEncode(bits).coded, { ebN0Db: 3, rate: 0.25, rand });
    const v = createViterbi({ k: 7, polys: DAB });
    v.decode(soft); // warm-up
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      v.decode(soft);
      best = Math.min(best, performance.now() - t0);
    }
    const mbps = bits.length / best / 1000;
    if (process.env.FEC_REPORT) console.log('Viterbi Mbit/s', mbps);
    expect(mbps).toBeGreaterThanOrEqual(2);
  });
});

// --- Reed–Solomon -------------------------------------------------------

/** GF(2^8) by shift-and-xor (no tables), field polynomial `poly`. */
function gfMul(a, b, poly) {
  let r = 0;
  let x = a;
  let y = b;
  while (y) {
    if (y & 1) r ^= x;
    y >>= 1;
    x <<= 1;
    if (x & 0x100) x ^= poly;
  }
  return r;
}
function gfPow(a, e, poly) {
  let r = 1;
  for (let i = 0; i < e; i++) r = gfMul(r, a, poly);
  return r;
}

/**
 * A systematic encoder from the definition: g(x) = Π (x − α^(prim·(fcr+i))),
 * parity = data·x^(n−k) mod g; bytes[0] is the highest-degree coefficient.
 */
function rsEncoder({ n, k, gfPoly = 0x11d, fcr = 0, prim = 1 }) {
  let g = [1];
  for (let i = 0; i < n - k; i++) {
    const root = gfPow(2, (prim * (fcr + i)) % 255, gfPoly);
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j]; // × x
      next[j + 1] ^= gfMul(g[j], root, gfPoly);
    }
    g = next;
  }
  return data => {
    const reg = [...data, ...new Array(n - k).fill(0)];
    for (let i = 0; i < data.length; i++) {
      const c = reg[i];
      if (c === 0) continue;
      for (let j = 1; j < g.length; j++) reg[i + j] ^= gfMul(g[j], c, gfPoly);
    }
    return Uint8Array.from([...data, ...reg.slice(data.length)]);
  };
}

/** Syndromes all zero: the word is a codeword (the definition, not the decoder). */
function isCodeword(word, { gfPoly = 0x11d, fcr = 0, prim = 1, parity }) {
  for (let i = 0; i < parity; i++) {
    const root = gfPow(2, (prim * (fcr + i)) % 255, gfPoly);
    let s = 0;
    for (const b of word) s = gfMul(s, root, gfPoly) ^ b;
    if (s !== 0) return false;
  }
  return true;
}

function corrupt(word, count, rand) {
  const out = Uint8Array.from(word);
  const positions = new Set();
  while (positions.size < count) positions.add(Math.floor(rand() * word.length));
  for (const p of positions) out[p] ^= 1 + Math.floor(rand() * 255);
  return out;
}

describe('fec/rs.js', () => {
  const dab = rsEncoder({ n: 120, k: 110 });
  const randomData = (len, rand) => Uint8Array.from({ length: len }, () => Math.floor(rand() * 256));

  it('the test encoder makes codewords (positive control for the definition)', () => {
    const rand = rng(20);
    const word = dab(randomData(110, rand));
    expect(isCodeword(word, { parity: 10 })).toBe(true);
    word[3] ^= 1;
    expect(isCodeword(word, { parity: 10 })).toBe(false);
  });

  it('RS(120,110), p(x) = x^8+x^4+x^3+x^2+1: corrects every pattern of ≤ 5 byte errors in 10^4 seeded words, in place', () => {
    const rand = rng(21);
    const rs = createRs({ n: 120, k: 110 });
    let fixed = 0;
    for (let w = 0; w < 10_000; w++) {
      const word = dab(randomData(110, rand));
      const count = w % 6; // 0..5
      const bad = corrupt(word, count, rand);
      const result = rs.decode(bad);
      if (!result.ok || result.corrected !== count || bad.some((b, i) => b !== word[i])) {
        throw new Error(`word ${w}: ${count} errors → ${JSON.stringify(result)}`);
      }
      fixed += result.corrected;
    }
    expect(fixed).toBeGreaterThan(20_000);
  });

  it('6 or more errors: reported, never thrown; a failed word is left as it came; a decode that says ok is a codeword', () => {
    const rand = rng(22);
    const rs = createRs({ n: 120, k: 110 });
    let failed = 0;
    let total = 0;
    for (let w = 0; w < 4000; w++) {
      const word = dab(randomData(110, rand));
      const bad = corrupt(word, 6 + (w % 20), rand);
      const before = Uint8Array.from(bad);
      let result;
      expect(() => { result = rs.decode(bad); }).not.toThrow();
      total += 1;
      if (!result.ok) {
        failed += 1;
        expect([...bad]).toEqual([...before]);
        expect(result.corrected).toBe(0);
      } else {
        expect(isCodeword(bad, { parity: 10 })).toBe(true);
      }
    }
    if (process.env.FEC_REPORT) console.log('RS(120,110) beyond t: failure reported', failed, 'of', total);
    expect(failed / total).toBeGreaterThan(0.99);
  });

  it('the shortened form { n: 255, k: 245, shorten: 135 } is the same code as { n: 120, k: 110 }', () => {
    const rand = rng(23);
    const a = createRs({ n: 120, k: 110 });
    const b = createRs({ n: 255, k: 245, shorten: 135 });
    for (let w = 0; w < 200; w++) {
      const word = dab(randomData(110, rand));
      const x = corrupt(word, w % 7, rand);
      const y = Uint8Array.from(x);
      expect(b.decode(y)).toEqual(a.decode(x));
      expect([...y]).toEqual([...x]);
    }
  });

  it('is generic over (n, k, gfPoly, fcr, prim): RS(255,223) with p = 0x187, fcr 112, prim 11 corrects 16 errors', () => {
    const rand = rng(24);
    const opts = { n: 255, k: 223, gfPoly: 0x187, fcr: 112, prim: 11 };
    const enc = rsEncoder(opts);
    const rs = createRs(opts);
    for (let w = 0; w < 200; w++) {
      const word = enc(randomData(223, rand));
      expect(isCodeword(word, { ...opts, parity: 32 })).toBe(true);
      const count = w % 17;
      const bad = corrupt(word, count, rand);
      const result = rs.decode(bad);
      expect(result).toEqual({ ok: true, corrected: count });
      expect([...bad]).toEqual([...word]);
    }
    // Positive control: the same word under fcr 0 is not decoded right.
    const word = enc(randomData(223, rand));
    const bad = corrupt(word, 3, rand);
    createRs({ ...opts, fcr: 0 }).decode(bad);
    expect([...bad]).not.toEqual([...word]);
  });

  it('refuses bad options and a wrong word length', () => {
    expect(() => createRs({ n: 256, k: 200 })).toThrow();
    expect(() => createRs({ n: 120, k: 120 })).toThrow();
    expect(() => createRs({ n: 120, k: 110, gfPoly: 0x11b })).toThrow(); // AES's polynomial: not primitive
    expect(() => createRs({ n: 120, k: 110, prim: 5 })).toThrow(); // 5 divides 255
    expect(() => createRs({ n: 255, k: 245, shorten: 245 })).toThrow();
    expect(() => createRs({ n: 120, k: 110 }).decode(new Uint8Array(119))).toThrow();
  });

  // A speed of this machine, not of the code alone: CI (CPU_BUDGETS=skip) leaves it out.
  it.skipIf(process.env.CPU_BUDGETS === 'skip')('throughput: RS(120,110) ≥ 50 000 words/s with 0..5 errors a word', () => {
    const rand = rng(25);
    const rs = createRs({ n: 120, k: 110 });
    const words = Array.from({ length: 2000 }, (_, w) => corrupt(dab(randomData(110, rand)), w % 6, rand));
    const work = words.map(w => Uint8Array.from(w));
    const run = () => {
      for (let i = 0; i < words.length; i++) {
        work[i].set(words[i]);
        rs.decode(work[i]);
      }
    };
    run();
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      run();
      best = Math.min(best, performance.now() - t0);
    }
    const perSec = words.length / (best / 1000);
    if (process.env.FEC_REPORT) console.log('RS words/s', perSec);
    expect(perSec).toBeGreaterThanOrEqual(50_000);
  });
});

// --- CCSDS 131.0-B ------------------------------------------

const CCSDS = { n: 255, k: 223, gfPoly: 0x187, fcr: 112, prim: 11 };

/**
 * The Berlekamp dual basis from its definition (CCSDS 131.0-B §4 and Annex
 * F): with β = α^117 in GF(2^8) mod F(x) = x^8+x^7+x^2+x+1, the dual-basis
 * bits of z are Tr(z·β^k), k = 0..7, bit k sent first (the byte's MSB).
 * Written from the trace, not from the matrix the code uses.
 */
function dualByTrace(z) {
  const P = CCSDS.gfPoly;
  const trace = v => {
    let sum = v;
    let t = v;
    for (let i = 1; i < 8; i++) {
      t = gfMul(t, t, P);
      sum ^= t;
    }
    return sum; // 0 or 1
  };
  const beta = gfPow(2, 117, P);
  let out = 0;
  let bk = 1;
  for (let k = 0; k < 8; k++) {
    if (trace(gfMul(z, bk, P))) out |= 0x80 >> k;
    bk = gfMul(bk, beta, P);
  }
  return out;
}

describe('fec/ccsds.js', () => {
  const enc = rsEncoder(CCSDS);
  const randomData = (len, rand) => Uint8Array.from({ length: len }, () => Math.floor(rand() * 256));

  /** I conventional codewords → one interleaved dual-basis block (byte j from word j mod I). */
  function block(rand, I = 4) {
    const words = Array.from({ length: I }, () => enc(randomData(223, rand)));
    const out = new Uint8Array(255 * I);
    for (let j = 0; j < out.length; j++) out[j] = dualByTrace(words[j % I][Math.floor(j / I)]);
    return out;
  }

  /** `counts[w]` byte errors in word w, at distinct symbol positions. */
  function corruptWords(bytes, counts, rand, I = 4) {
    const out = Uint8Array.from(bytes);
    counts.forEach((count, w) => {
      const pos = new Set();
      while (pos.size < count) pos.add(Math.floor(rand() * 255));
      for (const p of pos) out[p * I + w] ^= 1 + Math.floor(rand() * 255);
    });
    return out;
  }

  it('the dual basis: toDualBasis is the trace definition on all 256 bytes, and T·T⁻¹ = T⁻¹·T = I', () => {
    for (let z = 0; z < 256; z++) {
      expect(toDualBasis(z), `z = ${z}`).toBe(dualByTrace(z));
      expect(fromDualBasis(toDualBasis(z))).toBe(z);
      expect(toDualBasis(fromDualBasis(z))).toBe(z);
    }
    // A bijection, linear over GF(2), 0 ↦ 0.
    expect(new Set(Array.from({ length: 256 }, (_, z) => toDualBasis(z))).size).toBe(256);
    expect(toDualBasis(0)).toBe(0);
    expect(toDualBasis(0x5a ^ 0xc3)).toBe(toDualBasis(0x5a) ^ toDualBasis(0xc3));
  });

  it('a clean block decodes ok with nothing corrected; the test encoder makes CCSDS codewords', () => {
    const rand = rng(30);
    const rs = createCcsdsRs();
    expect(rs.length).toBe(1020);
    expect(rs.interleave).toBe(4);
    const b = block(rand);
    const copy = Uint8Array.from(b);
    expect(rs.decodeBlock(b)).toEqual({ ok: true, corrected: 0, words: [0, 1, 2, 3].map(() => ({ ok: true, corrected: 0 })) });
    expect([...b]).toEqual([...copy]);
    expect(isCodeword(enc(randomData(223, rand)), { ...CCSDS, parity: 32 })).toBe(true);
  });

  it('interleave 4 corrects ≤ 16 byte errors in EACH of its 4 words over 10^3 seeded blocks, in place', () => {
    const rand = rng(31);
    const rs = createCcsdsRs({ interleave: 4 });
    let total = 0;
    for (let n = 0; n < 1000; n++) {
      const good = block(rand);
      const counts = [0, 1, 2, 3].map(w => (n * 4 + w * 5) % 17); // 0..16 a word
      if (n % 10 === 0) counts.fill(16);
      const bad = corruptWords(good, counts, rand);
      const result = rs.decodeBlock(bad);
      if (!result.ok || result.words.some((w, i) => !w.ok || w.corrected !== counts[i]) || bad.some((b, i) => b !== good[i])) {
        throw new Error(`block ${n}: ${JSON.stringify(counts)} → ${JSON.stringify(result)}`);
      }
      expect(result.corrected).toBe(counts.reduce((a, b) => a + b, 0));
      total += result.corrected;
    }
    expect(total).toBeGreaterThan(30_000);
  });

  it('17+ errors in one word: that word fails (left as it came), the others are corrected, nothing throws', () => {
    const rand = rng(32);
    const rs = createCcsdsRs();
    let failed = 0;
    const runs = 300;
    for (let n = 0; n < runs; n++) {
      const good = block(rand);
      const badWord = n % 4;
      const counts = [3, 7, 0, 16];
      counts[badWord] = 17 + (n % 30);
      const bad = corruptWords(good, counts, rand);
      const before = Uint8Array.from(bad);
      let result;
      expect(() => { result = rs.decodeBlock(bad); }).not.toThrow();
      expect(result.ok).toBe(false);
      for (let w = 0; w < 4; w++) {
        if (w === badWord) continue;
        expect(result.words[w]).toEqual({ ok: true, corrected: counts[w] });
        for (let p = 0; p < 255; p++) expect(bad[p * 4 + w]).toBe(good[p * 4 + w]);
      }
      if (!result.words[badWord].ok) {
        failed += 1;
        expect(result.words[badWord].corrected).toBe(0);
        for (let p = 0; p < 255; p++) expect(bad[p * 4 + badWord]).toBe(before[p * 4 + badWord]);
      }
    }
    // A miscorrection past t is possible in principle (≈ 1/16! for RS(255,223)); none expected here.
    expect(failed).toBe(runs);
  });

  it('positive controls: without the dual-basis conversion, or at the wrong depth, a corrupted block is not repaired', () => {
    const rand = rng(33);
    const good = block(rand);
    const bad = corruptWords(good, [2, 2, 2, 2], rand);
    const conventional = Uint8Array.from(bad);
    createCcsdsRs({ dualBasis: false }).decodeBlock(conventional);
    expect([...conventional]).not.toEqual([...good]);
    const wrongDepth = Uint8Array.from(bad.subarray(0, 255 * 2));
    expect(createCcsdsRs({ interleave: 2 }).decodeBlock(wrongDepth).ok).toBe(false);
    // And a conventional-basis block decodes with dualBasis false.
    const conv = Uint8Array.from(good, b => fromDualBasis(b));
    const convBad = corruptWords(conv, [5, 0, 1, 16], rand);
    const r = createCcsdsRs({ dualBasis: false }).decodeBlock(convBad);
    expect(r.ok).toBe(true);
    expect([...convBad]).toEqual([...conv]);
  });

  it('interleave 1 is one word; bad options and a wrong length throw; random bytes never throw', () => {
    const rand = rng(34);
    const one = createCcsdsRs({ interleave: 1 });
    expect(one.length).toBe(255);
    const word = Uint8Array.from(enc(randomData(223, rand)), dualByTrace);
    const bad = corruptWords(word, [9], rand, 1);
    expect(one.decodeBlock(bad)).toEqual({ ok: true, corrected: 9, words: [{ ok: true, corrected: 9 }] });
    expect([...bad]).toEqual([...word]);
    expect(() => createCcsdsRs({ interleave: 0 })).toThrow();
    expect(() => createCcsdsRs({ interleave: 9 })).toThrow();
    expect(() => createCcsdsRs({ interleave: 1.5 })).toThrow();
    const rs = createCcsdsRs();
    expect(() => rs.decodeBlock(new Uint8Array(1019))).toThrow();
    for (let n = 0; n < 50; n++) expect(() => rs.decodeBlock(randomData(1020, rand))).not.toThrow();
  });

  it('the pseudo-random sequence: h(x) = x^8+x^7+x^5+x^3+1 from all ones, first 40 bits FF 48 0E C0 9A (CCSDS 131.0-B §10), period 255 bytes, its own inverse', () => {
    // The sequence from its recurrence: a[n+8] = a[n+7] ⊕ a[n+5] ⊕ a[n+3] ⊕ a[n].
    const bits = new Uint8Array(255 * 8 * 2);
    for (let i = 0; i < 8; i++) bits[i] = 1;
    for (let n = 0; n + 8 < bits.length; n++) bits[n + 8] = bits[n + 7] ^ bits[n + 5] ^ bits[n + 3] ^ bits[n];
    const seq = new Uint8Array(510);
    for (let i = 0; i < seq.length; i++) for (let b = 0; b < 8; b++) seq[i] |= bits[i * 8 + b] << (7 - b);
    expect([...seq.subarray(0, 5)]).toEqual([0xff, 0x48, 0x0e, 0xc0, 0x9a]);
    const zeros = new Uint8Array(1020);
    expect(derandomise(zeros)).toBe(zeros);
    for (let i = 0; i < 1020; i++) expect(zeros[i], `byte ${i}`).toBe(seq[i % 255]);
    expect([...zeros.subarray(0, 5)]).toEqual([0xff, 0x48, 0x0e, 0xc0, 0x9a]);
    // Offset: the same sequence started at byte `offset` (mod 255).
    const part = derandomise(new Uint8Array(40), 300);
    expect([...part]).toEqual([...seq.subarray(45, 85)]);
    const rand = rng(35);
    const data = randomData(1020, rand);
    const twice = derandomise(derandomise(Uint8Array.from(data)));
    expect([...twice]).toEqual([...data]);
  });

  // The error mix is the choice: 0..8 byte errors a
  // word, half of t, asserted; the worst case 16 a word is reported.
  // A speed of this machine, not of the code alone: CI (CPU_BUDGETS=skip) leaves it out.
  it.skipIf(process.env.CPU_BUDGETS === 'skip').each([[8, true], [16, false]])('throughput: ≥ 5 000 CCSDS blocks/s (1020 bytes, interleave 4, 0..%i errors a word) with derandomising', (maxErrors, asserted) => {
    const rand = rng(36);
    const rs = createCcsdsRs();
    const blocks = Array.from({ length: 300 }, (_, n) => corruptWords(block(rand), [0, 1, 2, 3].map(w => (n + 7 * w) % (maxErrors + 1)), rand));
    const work = blocks.map(b => Uint8Array.from(b));
    const run = () => {
      for (let i = 0; i < blocks.length; i++) {
        work[i].set(blocks[i]);
        derandomise(work[i]);
        derandomise(work[i]);
        rs.decodeBlock(work[i]);
      }
    };
    run();
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      run();
      best = Math.min(best, performance.now() - t0);
    }
    const perSec = blocks.length / (best / 1000);
    if (process.env.FEC_REPORT) console.log('CCSDS blocks/s, 0..', maxErrors, 'errors a word:', perSec);
    if (asserted) expect(perSec).toBeGreaterThanOrEqual(5000);
    else expect(perSec).toBeGreaterThan(0);
  });
});
