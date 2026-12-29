// The two small generic FEC
// helpers fec/lfsr.js and fec/puncture.js. lfsr is checked against the
// CCSDS pseudo-random sequence that fec/ccsds.js already produces
// (CCSDS 131.0-B: h(x) = x^8 + x^7 + x^5 + x^3 + 1, every stage 1) and
// against the textbook 15-bit m-sequence; puncture against the way
// fec/viterbi.js reads soft input (0 = no information).
import { describe, expect, it } from 'vitest';
import { derandomise } from '@/sdr/decoders/fec/ccsds.js';
import { depuncture } from '@/sdr/decoders/fec/puncture.js';
import { lfsrSequence } from '@/sdr/decoders/fec/lfsr.js';
import { createViterbi } from '@/sdr/decoders/fec/viterbi.js';

describe('lfsrSequence', () => {
  it('s[i + width] = XOR of s[i + t] for t in taps; bit 0 of init is s[0]: x^4 + x + 1 has period 15 and eight ones', () => {
    const seq = lfsrSequence({ width: 4, taps: [1, 0], init: 0b0001 }, 30);
    expect(Array.from(seq.subarray(0, 15)).join('')).toBe('100010011010111');
    expect(Array.from(seq.subarray(15))).toEqual(Array.from(seq.subarray(0, 15)));
    expect(seq.subarray(0, 15).reduce((a, b) => a + b, 0)).toBe(8);
  });

  it('reproduces the CCSDS pseudo-random sequence of fec/ccsds.js (x^8 + x^7 + x^5 + x^3 + 1, all ones)', () => {
    const bytes = new Uint8Array(40);
    derandomise(bytes); // XOR with the sequence: zeros become the sequence
    const bits = lfsrSequence({ width: 8, taps: [7, 5, 3, 0], init: 0xff }, 320);
    for (let i = 0; i < 320; i++) expect(bits[i], `bit ${i}`).toBe((bytes[i >> 3] >> (7 - (i & 7))) & 1);
  });

  it('a maximal polynomial runs its full period of 2^w - 1 before repeating', () => {
    const seq = lfsrSequence({ width: 9, taps: [4, 0], init: 1 }, 1100);
    for (let i = 0; i < 1100 - 511; i++) expect(seq[i + 511]).toBe(seq[i]);
    // x^9 + x^4 + 1 is primitive: no shorter period.
    let shorter = false;
    for (const p of [1, 3, 7, 73, 511 / 7 | 0]) if (511 % p === 0 && p < 511 && seq.subarray(0, 511 - p).every((b, i) => b === seq[i + p])) shorter = true;
    expect(shorter).toBe(false);
  });

  it('validates its parameters', () => {
    expect(() => lfsrSequence({ width: 0, taps: [0], init: 1 }, 4)).toThrow();
    expect(() => lfsrSequence({ width: 4, taps: [4], init: 1 }, 4)).toThrow(/tap/);
    expect(() => lfsrSequence({ width: 4, taps: [0], init: 16 }, 4)).toThrow(/init/);
    expect(() => lfsrSequence({ width: 4, taps: [0], init: 1 }, -1)).toThrow();
    expect(lfsrSequence({ width: 4, taps: [0], init: 1 }, 0).length).toBe(0);
  });
});

describe('depuncture', () => {
  it('puts 0 at the punctured positions of a pattern and the input at the kept ones', () => {
    // Rate 2/3 from a rate-1/2 mother (n = 2): keep 1 1 1 0 of every four output bits.
    const soft = Int8Array.from([10, -20, 30, 40, -50, 60]);
    const out = depuncture(soft, { motherN: 2, period: 4, pattern: [1, 1, 1, 0] });
    expect(Array.from(out)).toEqual([10, -20, 30, 0, 40, -50, 60, 0]);
  });

  it('keeps a received 0 (an erased kept bit) as it is', () => {
    expect(Array.from(depuncture(Int8Array.from([0, -3, 0, 7]), { motherN: 2, period: 2, pattern: [1, 0] }))).toEqual([0, 0, -3, 0, 0, 0, 7, 0]);
  });

  it('accepts a keep(j) function, an explicit output length, and returns whole trellis steps', () => {
    const out = depuncture(Int8Array.from([1, 2, 3]), { motherN: 3, period: 3, keep: j => j !== 1, length: 9 });
    expect(Array.from(out)).toEqual([1, 0, 2, 3, 0, 0, 0, 0, 0]);
    expect(out.length % 3).toBe(0);
    const auto = depuncture(Int8Array.from([5, 6, 7, 8]), { motherN: 2, period: 2, pattern: [1, 0] });
    expect(Array.from(auto)).toEqual([5, 0, 6, 0, 7, 0, 8, 0]);
  });

  it('throws when the input does not fit the requested length or the pattern', () => {
    expect(() => depuncture(Int8Array.from([1, 2, 3, 4]), { motherN: 2, period: 4, pattern: [1, 1, 1, 0], length: 4 })).toThrow(/length/);
    expect(() => depuncture(Int8Array.from([1]), { motherN: 2, period: 4, pattern: [1, 1, 1] })).toThrow(/pattern/);
    expect(() => depuncture(Int8Array.from([1]), { motherN: 2, period: 4, pattern: [0, 0, 0, 0] })).toThrow(/keep/);
    expect(() => depuncture(Int8Array.from([1]), { motherN: 2, period: 4 })).toThrow();
    expect(() => depuncture(Int8Array.from([1]), { motherN: 0, period: 4, pattern: [1, 1, 1, 1] })).toThrow();
  });

  it('feeds fec/viterbi.js: a rate-2/3 punctured k = 3 code decodes through depuncture (0 = no information)', () => {
    const polys = [0b111, 0b101];
    const info = Uint8Array.from([1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1]);
    const bits = [...info, 0, 0];
    const coded = [];
    let s1 = 0;
    let s2 = 0;
    for (const b of bits) {
      coded.push((b ^ s1 ^ s2) & 1, (b ^ s2) & 1);
      s2 = s1;
      s1 = b;
    }
    const keep = [1, 1, 1, 0];
    const sent = coded.filter((_, i) => keep[i % 4]);
    const soft = Int8Array.from(sent, b => (b ? 100 : -100));
    const out = depuncture(soft, { motherN: 2, period: 4, pattern: keep, length: coded.length });
    const decoded = createViterbi({ k: 3, polys }).decode(out);
    expect(Array.from(decoded.subarray(0, info.length))).toEqual(Array.from(info));
  });
});
