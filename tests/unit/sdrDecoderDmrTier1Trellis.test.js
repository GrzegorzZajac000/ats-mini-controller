// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The rate-3/4 trellis vectors, the interleave,
// the CRC-32 / CRC-9 judges, rate-1 framing and the block octet formulae.
import { describe, expect, it } from 'vitest';
import {
  CRC32_CHECK_123456789, TRELLIS_CRC_MASKS, TRELLIS_INTERLEAVE,
  checkConfirmedBlock, checkMessageCrc32, crc32Plain, decodeTrellisBlock,
  deframeRate1, dmrCrc32, encodeConfirmedBlock, encodeTrellisBlock, frameRate1,
  octetsToTribits, rate1Octets, tribitsToOctets, userOctetCount,
} from '@/sdr/decoders/dmr/trellis.js';
import * as g from './helpers/dmrGen.js';

const txHex = tx => {
  let s = '';
  for (let i = 0; i < tx.length; i += 4) s += ((tx[i] << 3) | (tx[i + 1] << 2) | (tx[i + 2] << 1) | tx[i + 3]).toString(16).toUpperCase();
  return s;
};

describe('trellis worked examples', () => {
  it('the all-zero block: 196 bits, hex 2 x 49', () => {
    const tx = encodeTrellisBlock(new Array(18).fill(0));
    expect(tx).toHaveLength(196);
    expect(txHex(tx)).toBe('2'.repeat(49));
  });

  it('the FSM walk: tribits [1, 2, 0] open 11 01 01 11 10 10', () => {
    // Tribits [1, 2, 0] then zeros: bits 001 010 000 … = 0x28 first.
    expect(octetsToTribits([0x28, 0, 0]).slice(0, 3)).toEqual([1, 2, 0]);
    const tx = encodeTrellisBlock([0x28, ...new Array(17).fill(0)]);
    // Encoder dibits sit in TX order: enc dibit e at TX position enc[e].
    const at = e => TRELLIS_INTERLEAVE.indexOf(e) * 2;
    // Step 0 (state 0 + 1 → point 8 → 11 01), step 1 (state 1 + 2 → point 2
    // → 01 11), step 2 (state 2 + 0 → point 1 → 10 10).
    expect(tx.slice(at(0), at(0) + 4)).toEqual([1, 1, 0, 1]);
    expect(tx.slice(at(2), at(2) + 4)).toEqual([0, 1, 1, 1]);
    expect(tx.slice(at(4), at(4) + 4)).toEqual([1, 0, 1, 0]);
  });

  it('tribits round-trip through octets', () => {
    expect([...tribitsToOctets([1, 2, 0])]).toEqual([0x28, 0x00]); // 9 bits pad to 2 octets
    expect(octetsToTribits([...tribitsToOctets([7, 0, 5, 3, 1, 2, 4, 6])])).toEqual([7, 0, 5, 3, 1, 2, 4, 6]);
  });
});

describe('trellis round trips (own encoder vs decoder)', () => {
  const vectors = [
    new Array(18).fill(0),
    new Array(18).fill(0xff),
    Array.from({ length: 18 }, (_, i) => (i * 37 + 11) & 255),
  ];
  for (const [i, octets] of vectors.entries()) {
    it(`block ${i} decodes exact, and dmrGen's own encoder agrees bit for bit`, () => {
      const tx = encodeTrellisBlock(octets);
      expect(g.trellisEncode(octets)).toEqual(tx);
      const back = decodeTrellisBlock(tx);
      expect(back.ok).toBe(true);
      expect([...back.octets]).toEqual(octets);
    });
  }

  it('a 1-bit error still decodes (the trellis corrects it); the CRC judges, not the trellis', () => {
    const octets = Array.from({ length: 18 }, (_, i) => (i * 53 + 7) & 255);
    const tx = [...encodeTrellisBlock(octets)];
    tx[10] ^= 1;
    const back = decodeTrellisBlock(tx);
    expect(back.ok).toBe(true);
    expect([...back.octets]).toEqual(octets);
  });

  it('garbage lengths and nulls never throw', () => {
    expect(decodeTrellisBlock(null)).toEqual({ ok: false, octets: null });
    expect(decodeTrellisBlock(new Array(100).fill(0)).ok).toBe(false);
    expect(encodeTrellisBlock([1, 2, 3])).toBeNull();
  });
});

describe('CRC judges', () => {
  it('the anchor: plain CRC-32 of "123456789" is 0x89A1897F', () => {
    expect(crc32Plain([0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39])).toBe(CRC32_CHECK_123456789);
  });

  it('dmrCrc32 round-trips, and the word swap matters (it is not the plain value)', () => {
    const msg = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const stored = dmrCrc32(msg);
    expect(stored).toHaveLength(4);
    expect(checkMessageCrc32([...msg, ...stored])).toBe(true);
    const bad = [...msg, ...stored];
    bad[bad.length - 1] ^= 1;
    expect(checkMessageCrc32(bad)).toBe(false);
    expect(checkMessageCrc32(msg)).toBe(false); // no room for a CRC: false, never throws
    const r = crc32Plain(msg);
    const le = stored[0] | (stored[1] << 8) | (stored[2] << 16) | (stored[3] * 2 ** 24);
    expect((le >>> 0) === (r >>> 0)).toBe(false);
    // dmrGen's own CRC-32 agrees octet for octet.
    expect([...g.dmrCrc32(msg)]).toEqual([...stored]);
  });

  it('uses the Data Type CRC masks of [361-1] table B.21: rate 3/4 0x1FF, rate 1 0x10F', () => {
    // Rate 1/2 data continuation is 0x0F0; rate 3/4 is NOT.
    expect(TRELLIS_CRC_MASKS.rate34).toBe(0x1ff);
    expect(TRELLIS_CRC_MASKS.rate1).toBe(0x10f);
    expect(g.TRELLIS_MASKS).toEqual(TRELLIS_CRC_MASKS);
  });

  it('confirmed blocks round-trip for both Data Type masks; a flipped data bit fails', () => {
    for (const mask of [TRELLIS_CRC_MASKS.rate34, TRELLIS_CRC_MASKS.rate1]) {
      const data = Array.from({ length: 16 }, (_, i) => (i * 29 + mask) & 255);
      const blk = encodeConfirmedBlock(data, 17, mask);
      expect(blk).toHaveLength(18);
      const air = encodeTrellisBlock([...blk]);
      const back = decodeTrellisBlock(air);
      expect(back.ok).toBe(true);
      const chk = checkConfirmedBlock(back.octets, 16, mask);
      expect(chk.ok).toBe(true);
      expect(chk.serial).toBe(17);
      expect([...chk.data]).toEqual(data);
      // The wrong mask never passes.
      expect(checkConfirmedBlock(back.octets, 16, mask === TRELLIS_CRC_MASKS.rate34 ? TRELLIS_CRC_MASKS.rate1 : TRELLIS_CRC_MASKS.rate34).ok).toBe(false);
      // A flipped user bit fails the judge.
      const flipped = [...back.octets];
      flipped[3] ^= 1;
      expect(checkConfirmedBlock(flipped, 16, mask).ok).toBe(false);
      // dmrGen's own confirmed block passes the same judge.
      const gen = g.confirmedBlock({ data, serial: 17, mask });
      expect(checkConfirmedBlock(gen, 16, mask).ok).toBe(true);
    }
  });
});

describe('rate-1 framing', () => {
  it('192 info bits round-trip; non-zero pads fail; dmrGen agrees', () => {
    const info = Array.from({ length: 192 }, (_, i) => (i % 3 === 0 ? 1 : 0));
    const tx = frameRate1(info);
    expect(tx).toHaveLength(196);
    expect(tx.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(g.rate1Frame(info)).toEqual(tx);
    const back = deframeRate1(tx);
    expect(back.ok).toBe(true);
    expect(back.info).toEqual(info);
    const badPads = [...tx];
    badPads[0] = 1;
    expect(deframeRate1(badPads).ok).toBe(false);
    expect(deframeRate1(new Array(100).fill(0)).ok).toBe(false);
    expect(frameRate1([1, 0])).toBeNull();
  });

  it('rate-1 octets: 192 bits are 24 octets', () => {
    const info = Array.from({ length: 192 }, (_, i) => (i < 8 ? 1 : 0));
    expect([...rate1Octets(info)][0]).toBe(255);
    expect(rate1Octets(info)).toHaveLength(24);
  });
});

describe('block octet formulae (7)–(12)', () => {
  it.each([
    [{ coding: 'half', confirmed: false, bf: 3, hdrs: 0, pad: 0 }, 32], // (7)
    [{ coding: 'threeQuarter', confirmed: false, bf: 3, hdrs: 0, pad: 0 }, 50], // (8)
    [{ coding: 'one', confirmed: false, bf: 2, hdrs: 0, pad: 0 }, 44], // (9)
    [{ coding: 'threeQuarter', confirmed: true, bf: 2, hdrs: 0, pad: 0 }, 28], // (10)
    [{ coding: 'half', confirmed: true, bf: 2, hdrs: 0, pad: 0 }, 16], // (11)
    [{ coding: 'one', confirmed: true, bf: 1, hdrs: 0, pad: 0 }, 18], // (12)
    [{ coding: 'half', confirmed: false, bf: 4, hdrs: 1, pad: 2 }, 30],
  ])('%j → %i', (args, want) => {
    expect(userOctetCount(args)).toBe(want);
  });

  it('bad inputs give null, never throw', () => {
    expect(userOctetCount({ coding: 'nope', confirmed: false, bf: 1 })).toBeNull();
    expect(userOctetCount({ coding: 'half', confirmed: false, bf: 1.5 })).toBeNull();
  });
});
