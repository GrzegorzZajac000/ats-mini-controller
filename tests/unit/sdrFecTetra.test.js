// The TETRA FEC of the
// clean-room specification (the mother code and puncturing,
// the interleavers, the scrambler, the RM(30,14) code, the
// CRC-16). Every constant below is copied from that specification;
// none comes from anywhere else. The encoders in the
// tests are written from the equations (the generator polynomials, the
// spec's matrix layouts), not from the library's tables.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crcBits } from '@/sdr/decoders/fec/crc.js';
import { createViterbi } from '@/sdr/decoders/fec/viterbi.js';
import {
  BSCH_E,
  INTERLEAVERS,
  PUNCTURE_RATES,
  RCPC_K,
  RCPC_POLYS,
  RM_30_14,
  RM_GENERATOR,
  SCRAMBLER_TAPS,
  TETRA_CRC_POLY,
  deinterleave,
  depunctureRate,
  interleave,
  punctureKeep,
  scramblingBits,
  tetraCheckFcs,
  tetraFcs,
} from '@/sdr/decoders/tetra/codes.js';
import { loadProductRegistry } from './helpers/decoderRegistry.js';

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
const popcount = v => {
  let c = 0;
  for (let x = v >>> 0; x; x &= x - 1) c++;
  return c;
};
/** `hex` as bits, first digit's MSB first, exactly `count` bits. */
const bitsOfHex = (hex, count) => {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = (parseInt(hex[i >> 2], 16) >> (3 - (i & 3))) & 1;
  return out;
};
const hexOfBits = bits => {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) {
    let v = 0;
    for (let j = 0; j < 4; j++) v = (v << 1) | (bits[i + j] ?? 0);
    s += v.toString(16).toUpperCase();
  }
  return s;
};
const bitsOfBytes = bytes => Uint8Array.from(bytes.flatMap(b => Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1)));
const asciiBits = text => bitsOfBytes([...text].map(c => c.charCodeAt(0)));
/** All error patterns of exactly `w` bits in an n-bit word. */
function* patterns(n, w, from = 0, acc = 0) {
  if (w === 0) { yield acc >>> 0; return; }
  for (let i = from; i <= n - w; i++) yield* patterns(n, w - 1, i + 1, (acc | (1 << i)) >>> 0);
}

// --- The RCPC mother code --------------------------------
// Independent encoder written from the ETSI equations: V(4(k−1)+i) is the
// parity of the input window over generator row i (b2(k−j) = 0 for k ≤ j).

const G_ROWS = Object.freeze([
  [1, 1, 0, 0, 1], // G1(D) = 1 + D + D^4
  [1, 0, 1, 1, 1], // G2(D) = 1 + D^2 + D^3 + D^4
  [1, 1, 1, 0, 1], // G3(D) = 1 + D + D^2 + D^4
  [1, 1, 0, 1, 1], // G4(D) = 1 + D + D^3 + D^4
]);

function rcpcEncode(type2) {
  const out = new Uint8Array(type2.length * 4);
  for (let k = 1; k <= type2.length; k++) {
    for (let i = 0; i < 4; i++) {
      let v = 0;
      for (let j = 0; j < 5; j++) v ^= ((k - j >= 1 ? type2[k - 1 - j] & 1 : 0) & G_ROWS[i][j]);
      out[(k - 1) * 4 + i] = v;
    }
  }
  return out;
}

describe('mother code: the Viterbi check', () => {
  it('freezes the API: k = 5, polys [25, 23, 29, 27], soft order G1…G4', () => {
    expect(RCPC_K).toBe(5);
    expect([...RCPC_POLYS]).toEqual([25, 23, 29, 27]);
    expect([...PUNCTURE_RATES].sort()).toEqual(['1/3', '148/432', '2/3', '292/432']);
    const vit = createViterbi({ k: RCPC_K, polys: [...RCPC_POLYS] });
    expect(vit.k).toBe(5);
    expect(vit.n).toBe(4);
  });

  it('the worked 16-bit encoding is the specification’s vector', () => {
    const type2 = bitsOfHex('B2E3', 16); // 1011001011100011
    expect(hexOfBits(rcpcEncode(type2))).toBe('FB91235491D8CA04');
  });

  it('the puncture keep-positions are the specification’s', () => {
    const kept1 = positions => {
      const out = [];
      for (let j = 0; j < positions.length; j++) if (positions[j]) out.push(j + 1);
      return out;
    };
    expect(kept1(punctureKeep('2/3', 16))).toEqual([1, 2, 5, 9, 10, 13]);
    expect(kept1(punctureKeep('1/3', 16))).toEqual([1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15]);
    // The first 6 type-3 bits of the worked word at 2/3 are 1 1 1 1 0 0.
    const v = bitsOfHex('FB91235491D8CA04', 64);
    expect([1, 2, 5, 9, 10, 13].map(p => v[p - 1])).toEqual([1, 1, 1, 1, 0, 0]);
    // The slipping rates drop one base keep per `every` type-3 outputs.
    const dropped = (rate, motherLen) => {
      const keep = punctureKeep(rate, motherLen);
      const out = [];
      for (let k = 0; k < motherLen; k++) {
        const base = [0, 1, 4].includes(k % 8) || (rate === '148/432' && [2, 5, 6].includes(k % 8));
        if (base && !keep[k]) out.push(k + 1);
      }
      return out;
    };
    expect(dropped('292/432', 1168)).toEqual([173, 349, 525, 701, 877, 1053]);
    expect(dropped('148/432', 592)).toEqual([47, 95, 143, 191, 239, 287, 335, 383, 431, 479, 527, 575]);
    expect(punctureKeep('292/432', 1168).reduce((a, b) => a + b, 0)).toBe(432);
    expect(punctureKeep('148/432', 592).reduce((a, b) => a + b, 0)).toBe(432);
    expect(punctureKeep('2/3', 320).reduce((a, b) => a + b, 0)).toBe(120);
    expect(punctureKeep('1/3', 320).reduce((a, b) => a + b, 0)).toBe(240);
  });

  it.each([
    ['2/3', 80, 120],
    ['1/3', 80, 240],
    ['292/432', 292, 432],
    ['148/432', 148, 432],
  ])('decodes error-free at %s (terminated, hard decisions, full block)', (rate, type2Len, type3Len) => {
    const vit = createViterbi({ k: RCPC_K, polys: [...RCPC_POLYS] });
    const check = info => {
      const type2 = new Uint8Array(type2Len);
      type2.set(info, 0); // the last RCPC_TAILS inputs stay zero
      const mother = rcpcEncode(type2);
      const keep = punctureKeep(rate, mother.length);
      const soft3 = [];
      for (let k = 0; k < mother.length; k++) if (keep[k]) soft3.push(mother[k] ? 10 : -10);
      expect(soft3.length).toBe(type3Len);
      const soft = depunctureRate(Int8Array.from(soft3), rate, mother.length);
      expect(soft.length).toBe(mother.length);
      for (let k = 0; k < mother.length; k++) {
        if (keep[k]) expect(soft[k]).toBe(mother[k] ? 10 : -10);
        else expect(soft[k]).toBe(0); // a punctured bit carries no information
      }
      const back = vit.decode(soft);
      expect(Array.from(back)).toEqual(Array.from(type2));
    };
    check(new Uint8Array(type2Len - 4)); // all zero
    const ones = new Uint8Array(type2Len - 4).fill(1);
    check(ones); // all one
    const rand = rng(rate.length * 7919 + type2Len);
    for (let t = 0; t < 25; t++) {
      check(Uint8Array.from({ length: type2Len - 4 }, () => (rand() < 0.5 ? 1 : 0)));
    }
  });

  it('noisy soft bits still decode: measured well under the uncoded errors (reported; the specification sets no BER number)', () => {
    const vit = createViterbi({ k: RCPC_K, polys: [...RCPC_POLYS] });
    const rand = rng(92);
    const infoLen = 76;
    const info = Uint8Array.from({ length: infoLen }, () => (rand() < 0.5 ? 1 : 0));
    const type2 = new Uint8Array(infoLen + 4);
    type2.set(info, 0);
    const mother = rcpcEncode(type2);
    const keep = punctureKeep('2/3', mother.length);
    // ±20 signal with uniform ±24 noise: hard errors are frequent, the
    // terminated Viterbi word is not.
    let hardErrors = 0;
    const soft3 = [];
    for (let k = 0; k < mother.length; k++) {
      if (!keep[k]) continue;
      const noise = (rand() * 2 - 1) * 24;
      const s = (mother[k] ? 20 : -20) + noise;
      if ((s > 0 ? 1 : 0) !== mother[k]) hardErrors++;
      soft3.push(Math.max(-127, Math.min(127, Math.round(s))));
    }
    const back = vit.decode(depunctureRate(Int8Array.from(soft3), '2/3', mother.length));
    let softErrors = 0;
    for (let i = 0; i < type2.length; i++) if (back[i] !== type2[i]) softErrors++;
    expect(hardErrors).toBeGreaterThan(0); // the noise really hits
    expect(softErrors).toBeLessThanOrEqual(2); // measured 0 with seed 92
  });
});

// --- The shortened RM(30,14) code -------------------------------

/**
 * Independent encoder from the printed matrix: parity = XOR of the P rows of
 * set input bits. The rows are read off the rendered EN 300 392-2
 * V3.8.1 page 130 (equation 8.13), not the spec's text copy (seven rows of
 * which were shifted).
 */
function rmEncodeIndependent(data) {
  const rows = [
    '1001101101100000', '0010110111100000', '1111110000100000', '1110000000111100',
    '1001100000111010', '0101010000110110', '0010110000101110', '1111111111011111',
    '1000001100111001', '0100001010110101', '0010000110101101', '0001001001110011',
    '0000100101101011', '0000010011100111',
  ];
  const bits = Array.from({ length: 14 }, (_, j) => (data >> (13 - j)) & 1);
  let parity = 0;
  for (let j = 0; j < 14; j++) if (bits[j]) parity ^= parseInt(rows[j], 2);
  return (((data << 16) | parity) >>> 0) % 2 ** 30;
}

describe('RM(30,14): the AACH code', () => {
  it('is systematic with the printed rows (8.13), and every codeword decodes clean', () => {
    expect(RM_GENERATOR.length).toBe(14);
    for (const [j, row] of RM_GENERATOR.entries()) {
      expect(row >>> 16, `row ${j}`).toBe(1 << (13 - j)); // data bit j then 16 parity bits
      expect(row & 0xffff, `row ${j}`).toBe(parseInt([
        '1001101101100000', '0010110111100000', '1111110000100000', '1110000000111100',
        '1001100000111010', '0101010000110110', '0010110000101110', '1111111111011111',
        '1000001100111001', '0100001010110101', '0010000110101101', '0001001001110011',
        '0000100101101011', '0000010011100111',
      ][j], 2));
    }
    let min = Infinity;
    for (let data = 0; data < 1 << 14; data++) {
      const word = RM_30_14.encode(data);
      expect(word >>> 16).toBe(data);
      expect(word).toBe(rmEncodeIndependent(data)); // the equations, not the table
      if (data) min = Math.min(min, popcount(word));
      expect(RM_30_14.decode(word)).toMatchObject({ ok: true, data, corrected: 0 });
    }
    // A shortened RM(32,16) keeps dmin 8 (a count of 6 came from a
    // mis-extracted matrix). Radius 2 stays, with margin to detect 3–5.
    expect(min).toBe(8);
  });

  it('corrects every 1- and 2-bit error on sample codewords', () => {
    for (const data of [0, (1 << 14) - 1, 0x2b]) {
      const word = RM_30_14.encode(data);
      for (let w = 1; w <= 2; w++) {
        for (const e of patterns(30, w)) {
          const r = RM_30_14.decode((word ^ e) >>> 0);
          if (!(r.ok && r.data === data && r.corrected === w && r.word === word)) {
            throw new Error(`data ${data} error ${e.toString(2)} -> ${JSON.stringify(r)}`);
          }
        }
      }
    }
  });

  it('detects every 3-bit error, miscorrects none (4 060 / 0)', () => {
    for (const data of [0, (1 << 14) - 1, 0x2b]) {
      const word = RM_30_14.encode(data);
      let total = 0;
      let miscorrected = 0;
      let detected = 0;
      for (const e of patterns(30, 3)) {
        total++;
        const r = RM_30_14.decode((word ^ e) >>> 0);
        if (r.ok) {
          expect(r.word).not.toBe(word);
          expect(r.corrected).toBeGreaterThan(0);
          miscorrected++;
        } else {
          detected++;
          expect(r.corrected).toBe(0);
        }
      }
      expect({ patterns: total, miscorrected, detected }).toEqual({ patterns: 4060, miscorrected: 0, detected: 4060 });
    }
  });

  it('worked example: 10110010011010 → parity 1100000100100001 → 0xB26B0484', () => {
    const data = parseInt('10110010011010', 2);
    const word = RM_30_14.encode(data);
    expect((word & 0xffff).toString(2).padStart(16, '0')).toBe('1100000100100001');
    const wordBits = Uint8Array.from({ length: 30 }, (_, i) => (word >>> (29 - i)) & 1);
    expect(hexOfBits(wordBits)).toBe('B26B0484'); // 30 bits + 2 stated pad zeros
    expect(RM_30_14.decode(word)).toMatchObject({ ok: true, data });
  });

  it('bit-array words and integers are the same code', () => {
    const data = 0x2b1d & 0x3fff;
    const bitsIn = Uint8Array.from({ length: 14 }, (_, i) => (data >> (13 - i)) & 1);
    const wordBits = RM_30_14.encode(bitsIn);
    expect(wordBits).toBeInstanceOf(Uint8Array);
    expect(wordBits.length).toBe(30);
    wordBits[3] ^= 1;
    wordBits[11] ^= 1;
    const r = RM_30_14.decode(wordBits);
    expect(r.ok).toBe(true);
    expect(r.corrected).toBe(2);
    expect(Array.from(r.data)).toEqual(Array.from(bitsIn));
  });
});

// --- The CRC-16 / FCS --------------------------------------------
// Independent check: the preset term X^{K1}·ΣX^i flips the first 16 info
// bits before the generic division ([392-2 8.14–8.18]); the check value
// decides.

describe('CRC-16: the FCS rule', () => {
  it('freezes the polynomial: G(X) = X^16 + X^12 + X^5 + 1', () => {
    expect(TETRA_CRC_POLY).toBe(0x1021);
  });

  it('check value over "123456789" is 0x726B (two routes)', () => {
    expect(tetraFcs(asciiBits('123456789'))).toBe(0x726b);
    // The unreversed core: long division of 8.15 and serial division of
    // the first-16-flipped stream agree MSB-first…
    const bits = asciiBits('123456789');
    const flipped = Uint8Array.from(bits);
    for (let i = 0; i < 16; i++) flipped[i] ^= 1;
    const serial = crcBits({ width: 16, poly: 0x1021, init: 0, xorOut: 0xffff })(flipped);
    expect(serial).toBe(0xd64e);
    // …and the all-ones init expresses the same preset term.
    expect(crcBits({ width: 16, poly: 0x1021, init: 0xffff, xorOut: 0xffff })(bits)).toBe(serial);
    // …while the ascending presentation both worked numbers pin is its reversal.
    let rev = 0;
    for (let i = 0; i < 16; i++) rev |= ((serial >> i) & 1) << (15 - i);
    expect(rev).toBe(0x726b);
  });

  it('worked BSCH FCS: the worked SYNC block gives 0x2612, sent f(15) first', () => {
    const info = bitsOfHex('304082004800039', 60);
    expect(tetraFcs(info)).toBe(0x2612);
    // f(15) first = the integer's bits LSB-first: the spec's sent order.
    const fcs = Uint8Array.from({ length: 16 }, (_, i) => (0x2612 >> i) & 1);
    expect(hexOfBits(fcs)).toBe('4864'); // "sent as 0100100001100100"
    expect(tetraCheckFcs(Uint8Array.from([...info, ...fcs]))).toBe(true);
  });

  it.each([60, 124, 268])('K1 = %i: the receiver recomputes and compares', k1 => {
    const rand = rng(k1 * 131 + 7);
    for (let t = 0; t < 10; t++) {
      const info = Uint8Array.from({ length: k1 }, () => (rand() < 0.5 ? 1 : 0));
      const fcs = tetraFcs(info);
      expect(fcs).toBeGreaterThanOrEqual(0);
      expect(fcs).toBeLessThan(2 ** 16);
      const fcsBits = Uint8Array.from({ length: 16 }, (_, i) => (fcs >> i) & 1);
      const block = Uint8Array.from([...info, ...fcsBits]);
      expect(tetraCheckFcs(block)).toBe(true);
      // One flipped info bit or FCS bit breaks the check.
      for (const at of [0, k1 - 1, k1, k1 + 15]) {
        const bad = Uint8Array.from(block);
        bad[at] ^= 1;
        expect(tetraCheckFcs(bad), `bit ${at}`).toBe(false);
      }
    }
  });
});

// --- Scrambling --------------------------------------------------

describe('scrambler: the e = 0 sequence', () => {
  it('freezes the connection polynomial taps', () => {
    expect([...SCRAMBLER_TAPS]).toEqual([1, 2, 4, 5, 7, 8, 10, 11, 12, 16, 22, 23, 26, 32]);
    expect(BSCH_E.length).toBe(30);
    expect(Array.from(BSCH_E).every(b => b === 0)).toBe(true);
  });

  it('the first 60 bits are the specification’s vector', () => {
    expect(hexOfBits(scramblingBits(BSCH_E, 60))).toBe('BFF4F19AC047A2A');
  });

  it.each([new Uint8Array(30), Uint8Array.from({ length: 30 }, (_, i) => i % 2)])('satisfies the recurrence past the vector (%#)', e => {
    const K = 200;
    const out = scramblingBits(e, K);
    expect(out.length).toBe(K);
    // ext holds p(−31)…p(K): the init then the output.
    const ext = new Uint8Array(32 + K);
    ext[0] = 1;
    ext[1] = 1;
    for (let m = -29; m <= 0; m++) ext[m + 31] = e[-m];
    ext.set(out, 32);
    for (let k = 1; k <= K; k++) {
      let v = 0;
      for (const u of SCRAMBLER_TAPS) v ^= ext[(k - u) + 31];
      expect(out[k - 1], `p(${k})`).toBe(v);
    }
  });

  it('the same bits descramble: b5 = b4 + p twice is b4', () => {
    const rand = rng(44);
    for (const e of [new Uint8Array(30), Uint8Array.from({ length: 30 }, (_, i) => (i * 7 + 3) % 2)]) {
      const p = scramblingBits(e, 120);
      const b4 = Uint8Array.from({ length: 120 }, () => (rand() < 0.5 ? 1 : 0));
      const b5 = Uint8Array.from(b4, (b, i) => b ^ p[i]);
      expect(Array.from(Uint8Array.from(b5, (b, i) => b ^ p[i]))).toEqual(Array.from(b4));
    }
  });
});

// --- Interleaving -------------------------------------------------

describe('interleavers: the (K,a) maps round-trip', () => {
  it('freezes the (K,a) values', () => {
    expect(INTERLEAVERS.bsch).toEqual({ k: 120, a: 11 });
    expect(INTERLEAVERS.schHd).toEqual({ k: 216, a: 101 });
    expect(INTERLEAVERS.schF).toEqual({ k: 432, a: 103 });
  });

  it.each([
    [1, 12], [2, 23], [10, 111], [11, 2], [12, 13], [109, 120], [110, 11], [119, 110], [120, 1],
  ])('the (120,11) samples: b3(%i) = b4(%i)', (i, k) => {
    const b3 = new Uint8Array(120);
    b3[i - 1] = 1;
    const b4 = interleave(b3, INTERLEAVERS.bsch);
    expect(b4[k - 1]).toBe(1);
    expect(b4.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it.each([['bsch'], ['schHd'], ['schF']])('%s: deinterleave undoes interleave on random blocks', key => {
    const { k } = INTERLEAVERS[key];
    const rand = rng(k * 17 + 3);
    for (let t = 0; t < 5; t++) {
      const b3 = Uint8Array.from({ length: k }, () => (rand() < 0.5 ? 1 : 0));
      const b4 = interleave(b3, INTERLEAVERS[key]);
      expect(Array.from(deinterleave(b4, INTERLEAVERS[key]))).toEqual(Array.from(b3));
      const back = Uint8Array.from({ length: k }, () => (rand() < 0.5 ? 1 : 0));
      expect(Array.from(interleave(deinterleave(back, INTERLEAVERS[key]), INTERLEAVERS[key]))).toEqual(Array.from(back));
    }
  });

  it('rejects a block of the wrong length', () => {
    expect(() => interleave(new Uint8Array(119), INTERLEAVERS.bsch)).toThrow();
    expect(() => deinterleave(new Uint8Array(121), INTERLEAVERS.bsch)).toThrow();
  });
});

// --- The product surface: the registry entry and the stub ---------------

describe('the tetra registry entry and the Worker-only module', () => {
  it('is a production L0 entry (no flag, CSV and JSON exports), not pending', async () => {
    const on = await loadProductRegistry();
    expect([...on.PENDING_DECODER_IDS]).toEqual([]);
    const e = on.decoderById('tetra');
    expect(e).toMatchObject({
      id: 'tetra', family: 'professional', titleKey: 'tetra', legalClass: 'L0', runsIn: 'worker',
      needs: { tap: 'iq', rateHz: 72_000, bwHz: 25_000 },
    });
    expect([...e.views]).toEqual(['list', 'table']);
    expect([...e.exports]).toEqual(['csv', 'json']);
    expect(e.settings).toBeUndefined(); // no user filter (every MCCH slot is read)
    expect(e.hintHz).toBeUndefined(); // no band table yet
    expect(Object.isFrozen(e) && Object.isFrozen(e.needs)).toBe(true);
    expect(String(e.load)).toContain('/tetra/load.js');
    expect(() => on.validateDecoderEntry(e)).not.toThrow();
    expect(on.DECODERS.some(d => d.id === 'tetra')).toBe(true); // offered in production
    expect(on.visibleDecoders().some(d => d.id === 'tetra')).toBe(true);
  });

  it('tetra/load.js is the Worker-only module: workerTransport and createWorker from ./worker.js, no decoder', async () => {
    const on = await loadProductRegistry();
    const mod = await on.decoderById('tetra').load();
    expect(mod.workerTransport.ring).toBeGreaterThanOrEqual(3);
    expect(mod.workerTransport.minSamples).toBeGreaterThan(0);
    expect(typeof mod.createWorker).toBe('function');
    expect(mod.createDecoder).toBeUndefined();
    expect(mod.loadDecoder).toBeUndefined();
    const text = readFileSync('src/sdr/decoders/tetra/load.js', 'utf8');
    expect(text.split('\n').slice(0, 3)).toEqual([
      '// Clean-room implementation of TETRA V+D signalling decoding, written',
      '// from a specification built on ETSI EN 300 392-2',
      '// and textbooks. No GPL/LGPL decoder source was consulted.',
    ]);
    expect(text).toMatch(/new Worker\(new URL\('\.\/worker\.js', import\.meta\.url\), \{ type: 'module' \}\)/);
    expect(text).not.toMatch(/export\s+(?:const|function)\s+(?:createDecoder|loadDecoder)\b/);
  });
});
