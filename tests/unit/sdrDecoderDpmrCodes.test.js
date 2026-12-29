// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The dPMR FEC chains field-exact
// against the generator (tests/unit/helpers/dpmrGen.js): the sync
// words and preamble, the FS4 complement, the channel-code
// entry, the Hamming rows with radius-1 decode, the interleaver
// opens and round-trips, the CRC-7/CRC-8 judges and the scrambler.
// The generator is the second reading of the clean-room specification; no test vector comes
// from the web. IDs in examples are made up.
import { describe, expect, it } from 'vitest';
import {
  CHANNEL_CODES, COMM_FORMATS, COMM_MODES, FS1, FS2, FS3, FS4, PREAMBLE_UNIT,
  bitsToInt, ccNumberOf, hammingDistance,
} from '@/sdr/decoders/dpmr/codes.js';
import {
  MI_MAP, TCH_MAP, decodeCchField, decodeEndHalf, decodeMiField, descramble,
  hammingDecode, hammingEncode, invertMap, applyMap, crc7, crc8, scramblerBits,
} from '@/sdr/decoders/dpmr/fec.js';
import * as g from './helpers/dpmrGen.js';

const hexOf = bits => {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) {
    let d = 0;
    for (let j = 0; j < 4; j++) d = d * 2 + (bits[i + j] ?? 0);
    s += d.toString(16).toUpperCase();
  }
  return s;
};

describe('dPMR sync words', () => {
  it('are the table values', () => {
    expect(hexOf(FS1)).toBe('57FF5F75D577');
    expect(hexOf(FS2)).toBe('5FF77D');
    expect(hexOf(FS3)).toBe('7DDFF5');
    expect(hexOf(FS4)).toBe('FD55F5DF7FDD');
    expect(hexOf(PREAMBLE_UNIT)).toBe('5F');
    expect(FS1).toHaveLength(48);
    expect(FS2).toHaveLength(24);
    expect(FS3).toHaveLength(24);
    expect(FS4).toHaveLength(48);
  });

  it('FS4 is the dibit-wise symbol complement of FS1', () => {
    expect(FS4).toHaveLength(FS1.length);
    for (let k = 0; k < FS1.length; k += 2) {
      expect(FS4[k]).toBe(FS1[k] ^ 1);
      expect(FS4[k + 1]).toBe(FS1[k + 1]);
    }
    // One correlator serves both: FS1 anti-correlates with FS4.
    expect(hammingDistance(FS1, FS4)).toBe(24);
  });
});

describe('channel code', () => {
  it('number 0 is 575F77 (f = 446.003125 MHz on the 6.25 kHz raster)', () => {
    const f = 446.003125;
    const frac = f / 0.4 - Math.floor(f / 0.4);
    expect(64 * frac - 0.5).toBeCloseTo(0, 9);
    expect(CHANNEL_CODES[0]).toBe(0x575f77);
    expect(ccNumberOf(0x575f77)).toBe(0);
    expect(ccNumberOf(0x123456)).toBeNull();
  });

  it('the generator agrees on the pinned entry', () => {
    expect(hexOf(g.hexToBits('575F77'))).toBe('575F77');
    expect(bitsToInt(g.hexToBits('575F77'))).toBe(0x575f77);
  });
});

describe('Hamming(12,8)', () => {
  it('encodes the worked examples', () => {
    expect(hammingEncode([0, 0, 0, 0, 0, 0, 0, 0])).toBe(0x000);
    expect(hammingEncode([1, 0, 0, 0, 0, 0, 0, 0])).toBe(0x80e);
    expect(g.hammingEncodeByte(0x00)).toBe(0x000);
    expect(g.hammingEncodeByte(0x80)).toBe(0x80e);
  });

  it('round-trips every byte, and corrects every single-bit error', () => {
    for (let b = 0; b < 256; b++) {
      const info = Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1);
      const word = hammingEncode(info);
      const plain = hammingDecode(word);
      expect(plain).toEqual({ ok: true, byte: b, corrected: 0 });
      for (let p = 0; p < 12; p++) {
        const hit = hammingDecode(word ^ (1 << (11 - p)));
        expect(hit.ok).toBe(true);
        expect(hit.byte).toBe(b);
        expect(hit.corrected).toBe(1);
      }
    }
  });

  it('decoder and generator rows are the same code', () => {
    for (let b = 0; b < 256; b += 17) {
      const info = Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1);
      expect(hammingEncode(info)).toBe(g.hammingEncodeByte(b));
    }
  });
});

describe('interleavers', () => {
  it('open with the first rows of tables 7.3/7.4', () => {
    expect(TCH_MAP.slice(0, 6)).toEqual([0, 12, 24, 36, 48, 60]);
    expect(g.TCH_MAP.slice(0, 6)).toEqual([0, 12, 24, 36, 48, 60]);
    const miFirst = [0, 12, 24, 36, 48, 60, 72, 84, 96, 108];
    expect(MI_MAP.slice(0, 10)).toEqual(miFirst);
    expect(g.MI_MAP.slice(0, 10)).toEqual(miFirst);
  });

  it('de-interleave inverts interleave', () => {
    const r = g.rng(3);
    for (const map of [TCH_MAP, g.MI_MAP]) {
      const vec = Array.from({ length: map.length }, () => (r() < 0.5 ? 0 : 1));
      expect(invertMap(applyMap(vec, map), map)).toEqual(vec);
    }
  });
});

describe('CRC judges and scrambler', () => {
  it('generator fields decode clean, and fail the CRC on three flipped bits', () => {
    const r = g.rng(11);
    const mi = Array.from({ length: 72 }, () => (r() < 0.5 ? 0 : 1));
    const cch = Array.from({ length: 41 }, () => (r() < 0.5 ? 0 : 1));
    const miAir = g.encodeMiField(mi);
    const cchAir = g.encodeCchField(cch);
    expect(decodeMiField(miAir)).toMatchObject({ ok: true, corrected: 0 });
    expect(decodeMiField(miAir).info).toEqual(mi);
    expect(decodeCchField(cchAir)).toMatchObject({ ok: true });
    expect(decodeCchField(cchAir).info).toEqual(cch);
    // Three spread flips overwhelm radius-1 Hamming; the CRC is the judge.
    const flip3 = [...miAir];
    [5, 60, 110].forEach(p => { flip3[p] ^= 1; });
    expect(decodeMiField(flip3).ok).toBe(false);
    const flipC = [...cchAir];
    [2, 40, 70].forEach(p => { flipC[p] ^= 1; });
    expect(decodeCchField(flipC).ok).toBe(false);
    // One flipped on-air bit is corrected, still ok.
    const flip1 = [...miAir];
    flip1[33] ^= 1;
    expect(decodeMiField(flip1)).toMatchObject({ ok: true, corrected: 1 });
    expect(decodeMiField(flip1).info).toEqual(mi);
  });

  it('the END repeat descrambles to the same half twice', () => {
    const r = g.rng(23);
    const info = Array.from({ length: 17 }, () => (r() < 0.5 ? 0 : 1));
    const { half0, half1 } = g.encodeEndHalf(info);
    const span = descramble([...half0, ...half1]);
    const d0 = decodeEndHalf(span.slice(0, 36));
    const d1 = decodeEndHalf(span.slice(36, 72));
    expect(d0).toMatchObject({ ok: true });
    expect(d1).toMatchObject({ ok: true });
    expect(d0.info).toEqual(info);
    expect(d1.info).toEqual(info);
  });

  it('descramble is an involution and both scramblers agree', () => {
    expect(scramblerBits(0)).toHaveLength(0);
    expect([...scramblerBits(9)]).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect([...scramblerBits(200)]).toEqual(g.scramblerBits(200));
    const r = g.rng(5);
    const vec = Array.from({ length: 120 }, () => (r() < 0.5 ? 0 : 1));
    expect(descramble(descramble(vec))).toEqual(vec);
  });

  it('crc widths reject a swapped judge', () => {
    const r = g.rng(9);
    const mi = Array.from({ length: 72 }, () => (r() < 0.5 ? 0 : 1));
    const air = g.encodeMiField(mi);
    // A CRC-7 judge over a CRC-8 field fails (lengths differ too).
    expect(decodeCchField(air.slice(0, 72)).ok).toBe(false);
    expect(crc7([0, 0, 0, 0, 0, 0, 0])).toBe(0);
    expect(crc8([0, 0, 0, 0, 0, 0, 0, 0])).toBe(0);
  });
});

describe('names', () => {
  it('covers the mode and format maps', () => {
    expect(Object.keys(COMM_FORMATS)).toHaveLength(4);
    expect(Object.keys(COMM_MODES)).toHaveLength(7);
    expect(COMM_MODES[0]).toBe('voice');
    expect(COMM_MODES[4]).toBe('T3_packet');
  });
});
