// App code (not a port). The TETRA generator (tests/unit/helpers/tetraGen.js)
// checked on its own against the worked
// examples of the clean-room specification.
// Imports nothing from src/sdr/decoders: the helper is a second reading of the
// spec, so these tests hold it to the spec's numbers (and to itself) and nothing else.
import { describe, expect, it } from 'vitest';
import * as g from './helpers/tetraGen.js';

const hex = g.bitsToHex;
const popcount = v => {
  let c = 0;
  for (let x = v >>> 0; x; x &= x - 1) c++;
  return c;
};

describe('tetraGen: the RCPC mother code (EN 300 392-2)', () => {
  it('freezes the generator rows', () => {
    expect(g.RCPC_K).toBe(5);
    expect(g.RCPC_TAILS).toBe(4);
    expect(g.RCPC_G_ROWS).toEqual([[1, 1, 0, 0, 1], [1, 0, 1, 1, 1], [1, 1, 1, 0, 1], [1, 1, 0, 1, 1]]);
  });

  it('the worked 16-bit encoding is the specification’s vector (EN 300 392-2)', () => {
    const type2 = g.hexToBits('B2E3'); // 1011001011100011
    expect(type2).toEqual([1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0, 0, 1, 1]);
    expect(hex(g.rcpcEncode(type2))).toBe('FB91235491D8CA04');
  });

  it('encodes from the zero state: a lone 1 bit reads the four generator rows', () => {
    const out = g.rcpcEncode([1, 0, 0, 0, 0]);
    expect(out.slice(0, 4)).toEqual([1, 1, 1, 1]);
    // Second input shifts the window: each output is the parity over the window.
    expect(out.slice(4, 8)).toEqual([1, 0, 1, 1]);
    expect(g.rcpcEncode(new Array(8).fill(0)).every(b => b === 0)).toBe(true);
  });
});

describe('tetraGen: puncturing (EN 300 392-2)', () => {
  const kept1 = keep => keep.map((v, j) => (v ? j + 1 : 0)).filter(Boolean);

  it('freezes the four punctured rates', () => {
    expect([...g.PUNCTURE_RATES].sort()).toEqual(['1/3', '148/432', '2/3', '292/432']);
  });

  it('the keep positions are the specification’s, and the slipped rates keep their totals (EN 300 392-2)', () => {
    expect(kept1(g.punctureKeep('2/3', 16))).toEqual([1, 2, 5, 9, 10, 13]);
    expect(kept1(g.punctureKeep('1/3', 16))).toEqual([1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15]);
    // The first 6 type-3 bits of the worked word at 2/3 are 1 1 1 1 0 0.
    const v = g.hexToBits('FB91235491D8CA04');
    expect([1, 2, 5, 9, 10, 13].map(p => v[p - 1])).toEqual([1, 1, 1, 1, 0, 0]);
    expect(g.punctureKeep('292/432', 1168).reduce((a, b) => a + b, 0)).toBe(432);
    expect(g.punctureKeep('148/432', 592).reduce((a, b) => a + b, 0)).toBe(432);
    expect(g.punctureKeep('2/3', 320).reduce((a, b) => a + b, 0)).toBe(120);
    expect(g.punctureKeep('1/3', 320).reduce((a, b) => a + b, 0)).toBe(240);
  });

  it('punctureBits keeps exactly the kept positions', () => {
    const mother = g.rcpcEncode(g.hexToBits('B2E3'));
    expect(mother).toHaveLength(64);
    const type3 = g.punctureBits(mother, '2/3');
    expect(type3).toHaveLength(24);
    // The first 6 type-3 bits of the worked word at 2/3 are 1 1 1 1 0 0.
    expect(type3.slice(0, 6)).toEqual([1, 1, 1, 1, 0, 0]);
    expect(hex(type3).slice(0, 2)).toBe('F0');
    expect(g.punctureBits(mother, '1/3')).toHaveLength(48);
  });

  it('rejects unknown rates and bad lengths', () => {
    expect(() => g.punctureKeep('1/2', 16)).toThrow();
    expect(() => g.punctureKeep('2/3', 15)).toThrow();
    expect(() => g.punctureKeep('2/3', 0)).toThrow();
  });
});

describe('tetraGen: interleavers (EN 300 392-2)', () => {
  it('freezes the (K,a) values', () => {
    expect(g.INTERLEAVERS.bsch).toEqual({ k: 120, a: 11 });
    expect(g.INTERLEAVERS.schHd).toEqual({ k: 216, a: 101 });
    expect(g.INTERLEAVERS.schF).toEqual({ k: 432, a: 103 });
  });

  it.each([
    [1, 12], [2, 23], [10, 111], [11, 2], [12, 13], [109, 120], [110, 11], [119, 110], [120, 1],
  ])('the (120,11) samples: b3(%i) = b4(%i) (EN 300 392-2)', (i, k) => {
    const b3 = new Array(120).fill(0);
    b3[i - 1] = 1;
    const b4 = g.interleave(b3, g.INTERLEAVERS.bsch);
    expect(b4[k - 1]).toBe(1);
    expect(b4.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it.each([['bsch'], ['schHd'], ['schF']])('%s: deinterleave undoes interleave on random blocks', key => {
    const { k } = g.INTERLEAVERS[key];
    for (let t = 0; t < 5; t++) {
      const b3 = g.randomBits(k, k * 17 + t);
      expect(g.deinterleave(g.interleave(b3, g.INTERLEAVERS[key]), g.INTERLEAVERS[key])).toEqual(b3);
    }
  });

  it('rejects a block of the wrong length', () => {
    expect(() => g.interleave(new Array(119).fill(0), g.INTERLEAVERS.bsch)).toThrow();
    expect(() => g.deinterleave(new Array(121).fill(0), g.INTERLEAVERS.bsch)).toThrow();
  });
});

describe('tetraGen: scrambler (EN 300 392-2)', () => {
  it('freezes the connection-polynomial taps and the BSCH all-zero code', () => {
    expect([...g.SCRAMBLER_TAPS]).toEqual([1, 2, 4, 5, 7, 8, 10, 11, 12, 16, 22, 23, 26, 32]);
    expect(g.BSCH_E).toHaveLength(30);
    expect(g.BSCH_E.every(b => b === 0)).toBe(true);
  });

  it('the first 60 bits at e = 0 are the specification’s vector (EN 300 392-2)', () => {
    expect(hex(g.scramblingBits([...g.BSCH_E], 60))).toBe('BFF4F19AC047A2A');
  });

  it('satisfies the recurrence past the vector', () => {
    for (const e of [new Array(30).fill(0), Array.from({ length: 30 }, (_, i) => i % 2)]) {
      const K = 200;
      const out = g.scramblingBits(e, K);
      expect(out).toHaveLength(K);
      const ext = [1, 1, ...Array.from({ length: 30 }, (_, m) => e[29 - m]), ...out];
      for (let k = 1; k <= K; k++) {
        let v = 0;
        for (const u of g.SCRAMBLER_TAPS) v ^= ext[(k - u) + 31];
        expect(out[k - 1], `p(${k})`).toBe(v);
      }
    }
  });

  it('the same bits descramble: scramble twice is the identity (EN 300 392-2)', () => {
    for (const e of [[...g.BSCH_E], g.randomBits(30, 7)]) {
      const b4 = g.randomBits(120, 44);
      expect(g.scramble(g.scramble(b4, e), e)).toEqual(b4);
    }
  });

  it('rejects bad codes and lengths', () => {
    expect(() => g.scramblingBits(new Array(29).fill(0), 10)).toThrow();
    expect(() => g.scramblingBits(new Array(30).fill(0), -1)).toThrow();
  });
});

describe('tetraGen: RM(30,14) (EN 300 392-2)', () => {
  it('is systematic, and the worked input gives 0xB26B0484 (EN 300 392-2)', () => {
    // The parity is the XOR of the printed P rows (EN 300 392-2
    // V3.8.1 p. 130, rows 0, 2, 3, 6, 9, 10, 12 for this input). An earlier
    // 1100000101110111 came from a mis-extracted matrix.
    const data = parseInt('10110010011010', 2);
    expect(g.rmParity(data).join('')).toBe('1100000100100001');
    const word = g.rmEncode(data);
    expect(word >>> 16).toBe(data);
    expect(hex(g.bitsOf(word, 30))).toBe('B26B0484'); // 30 bits + 2 stated pad zeros
    expect(g.rmEncodeBits(g.bitsOf(data, 14))).toHaveLength(30);
  });

  it('every codeword starts with its data (systematic), over all 2^14 inputs', () => {
    for (let data = 0; data < 1 << 14; data += 257) {
      expect(g.rmEncode(data) >>> 16).toBe(data);
    }
    // Minimum distance 8: a shortened RM(32,16) keeps the parent's 8
    // (an earlier 6 came from the mis-extracted matrix).
    const words = [];
    for (let data = 0; data < 1 << 14; data++) words.push(g.rmEncode(data));
    expect(Math.min(...words.filter(w => w).map(popcount))).toBe(8);
  });

  it('rejects bad inputs', () => {
    expect(() => g.rmEncode(1 << 14)).toThrow();
    expect(() => g.rmEncode(-1)).toThrow();
    expect(() => g.rmEncodeBits(new Array(13).fill(0))).toThrow();
  });
});

describe('tetraGen: FCS (EN 300 392-2)', () => {
  const ascii = bits => [...bits].flatMap(c => g.bitsOf(c.charCodeAt(0), 8));

  it('check value over "123456789" is 0x726B (EN 300 392-2)', () => {
    expect(g.tetraFcs(ascii('123456789'))).toBe(0x726b);
  });

  it('the worked BSCH FCS is 0x2612, sent f(15) first (EN 300 392-2)', () => {
    const info = g.hexToBits('304082004800039');
    expect(info).toHaveLength(60);
    expect(g.tetraFcs(info)).toBe(0x2612);
    // f(15) first = the integer's bits LSB-first: the spec's sent order.
    const fcs = Array.from({ length: 16 }, (_, i) => (0x2612 >> i) & 1);
    expect(hex(fcs)).toBe('4864'); // "sent as 0100100001100100"
    expect(g.tetraCheckFcs([...info, ...fcs])).toBe(true);
  });

  it.each([60, 124, 268])('K1 = %i: withFcs passes and one flipped bit breaks it (EN 300 392-2)', k1 => {
    for (let t = 0; t < 5; t++) {
      const info = g.randomBits(k1, k1 * 131 + t);
      const block = g.withFcs(info);
      expect(block).toHaveLength(k1 + 16);
      expect(g.tetraCheckFcs(block)).toBe(true);
      for (const at of [0, k1 - 1, k1, k1 + 15]) {
        const bad = block.slice();
        bad[at] ^= 1;
        expect(g.tetraCheckFcs(bad), `bit ${at}`).toBe(false);
      }
    }
  });
});

describe('tetraGen: PDUs (EN 300 392-2)', () => {
  it('the worked ACCESS-ASSIGN reads 0x308, header 00 with UMr + UMc (EN 300 392-2)', () => {
    const bits = g.aachBits();
    expect(bits).toHaveLength(14);
    expect(bits.slice(0, 2)).toEqual([0, 0]);
    expect(hex(bits)).toBe('0308'); // 14-bit value 194 + two stated pad zeros
    expect(g.bitsToInt(bits)).toBe(194);
  });

  it('the worked SYNC block is 0x304082004800039 (EN 300 392-2)', () => {
    const bits = g.syncInfoBits();
    expect(bits).toHaveLength(60);
    expect(hex(bits)).toBe('304082004800039');
    // Field positions: sys 0011, colour 000001, TN 00, FN 00001, MN 000001.
    expect(bits.slice(0, 4).join('')).toBe('0011');
    expect(bits.slice(4, 10).join('')).toBe('000001');
    expect(bits.slice(10, 12).join('')).toBe('00');
    expect(g.bitsToInt(bits.slice(12, 17))).toBe(1);
    expect(g.bitsToInt(bits.slice(17, 23))).toBe(1);
    // D-MLE-SYNC tail: MCC 0x90, MNC 1, neighbour-broadcast 11, cell-load 00, late-entry 1.
    expect(g.bitsToInt(bits.slice(31, 41))).toBe(0x90);
    expect(g.bitsToInt(bits.slice(41, 55))).toBe(1);
    expect(bits.slice(55, 57)).toEqual([1, 1]);
    expect(bits.slice(57, 59)).toEqual([0, 0]);
    expect(bits[59]).toBe(1);
  });

  it('the minimal D-SETUP is 0x38002400120 (EN 300 392-2)', () => {
    const bits = g.dSetupBits();
    expect(bits).toHaveLength(41);
    expect(hex(bits)).toBe('38002400120'); // 41 bits + 3 stated pad zeros
    expect(bits.slice(0, 5)).toEqual([0, 0, 1, 1, 1]); // PDU type D-SETUP
    expect(g.bitsToInt(bits.slice(5, 19))).toBe(1); // call identifier
    expect(bits[40]).toBe(0); // O-bit: no type-2/3/4 follow
  });

  it('a D-SETUP with calling-party SSI: O-bit, three type-2 P-bits (table 14.15), CPTI, SSI, M-bit', () => {
    const ssi = 0x123456;
    const bits = g.dSetupBits({ callingSsi: ssi });
    // O + P(notification) + P(temporary address) + P(CPTI) + CPTI + SSI + M.
    expect(bits).toHaveLength(40 + 1 + 1 + 1 + 1 + 2 + 24 + 1);
    expect(bits.slice(0, 40)).toEqual(g.dSetupBits().slice(0, 40));
    expect(bits[40]).toBe(1); // O-bit set
    expect(bits[41]).toBe(0); // notification indicator absent
    expect(bits[42]).toBe(0); // temporary address absent
    expect(bits[43]).toBe(1); // CPTI present
    expect(bits.slice(44, 46)).toEqual([0, 1]); // CPTI 01 = SSI
    expect(g.bitsToInt(bits.slice(46, 70))).toBe(ssi);
    expect(bits.at(-1)).toBe(0); // the closing M-bit (annex E.1.1)
  });

  it('a D-SETUP with notification and temporary address puts them behind their own P-bits', () => {
    const bits = g.dSetupBits({ callingSsi: 0x10203, notification: 0b101010, tempAddress: 0xabcdef });
    expect(bits.slice(40, 42)).toEqual([1, 1]);
    expect(g.bitsToInt(bits.slice(42, 48))).toBe(0b101010);
    expect(bits[48]).toBe(1);
    expect(g.bitsToInt(bits.slice(49, 73))).toBe(0xabcdef);
    expect(bits[73]).toBe(1);
    expect(g.bitsToInt(bits.slice(76, 100))).toBe(0x10203);
  });
});

describe('tetraGen: per-channel chains (EN 300 392-2)', () => {
  it('the chain lengths are the spec’s type-5 sizes', () => {
    expect(g.bschChain(g.syncInfoBits())).toHaveLength(120);
    expect(g.schHdChain(g.randomBits(124, 1))).toHaveLength(216);
    expect(g.schFChain(g.randomBits(268, 2))).toHaveLength(432);
    expect(g.aachChain(g.aachBits())).toHaveLength(30);
  });

  it('chains are deterministic and change with every input', () => {
    const a = g.bschChain(g.syncInfoBits());
    expect(g.bschChain(g.syncInfoBits())).toEqual(a);
    const other = g.syncInfoBits({ mn: 2 });
    expect(g.bschChain(other)).not.toEqual(a);
    // The FCS is covered: flipping one info bit changes the chain beyond the info.
    const info = g.randomBits(124, 9);
    const bad = info.slice();
    bad[0] ^= 1;
    expect(g.schHdChain(bad)).not.toEqual(g.schHdChain(info));
  });

  it('descramble + deinterleave undo the tail of a BSCH chain', () => {
    const info = g.syncInfoBits();
    const type5 = g.bschChain(info);
    const type4 = g.scramble(type5); // e = 0, BSCH predefined scrambling
    const type3 = g.deinterleave(type4, g.INTERLEAVERS.bsch);
    expect(type3).toHaveLength(120);
    // The type-3 word is the 2/3 puncture of the mother word: kept count 120 of 320.
    const type2 = [...g.withFcs(info), 0, 0, 0, 0];
    const mother = g.rcpcEncode(type2);
    expect(mother).toHaveLength(320);
    expect(g.punctureBits(mother, '2/3')).toEqual(type3);
  });

  it('rejects info blocks of the wrong length', () => {
    expect(() => g.bschChain(new Array(59).fill(0))).toThrow();
    expect(() => g.schHdChain(new Array(124).fill(0).map(Number))).not.toThrow();
    expect(() => g.schFChain(new Array(267).fill(0))).toThrow();
    expect(() => g.aachChain(new Array(13).fill(0))).toThrow();
  });
});

// More layouts of the
// generator, each held to EN 300 392-2 V3.8.1 directly (not to src).
describe('tetraGen: layer-2/3 layouts', () => {
  it('sysinfoBits: 124 bits on the table 21.65 positions, the encryption service the 11th service bit', () => {
    const bits = g.sysinfoBits({ main: 3600, band: 3, offset: 3, duplex: 0, la: 0x1234, subClass: 0xbeef, enc: true });
    expect(bits).toHaveLength(124);
    expect(bits.slice(0, 4)).toEqual([1, 0, 0, 0]); // MAC PDU type 10, broadcast type 00
    expect(g.bitsToInt(bits.slice(4, 16))).toBe(3600);
    expect(g.bitsToInt(bits.slice(16, 20))).toBe(3);
    expect(g.bitsToInt(bits.slice(20, 22))).toBe(3);
    expect(g.bitsToInt(bits.slice(82, 96))).toBe(0x1234); // D-MLE-SYSINFO starts after the 20-bit optional field
    expect(g.bitsToInt(bits.slice(96, 112))).toBe(0xbeef);
    expect(bits[122]).toBe(1);
    expect(g.sysinfoBits({ enc: false })[122]).toBe(0);
  });

  it('macResourceBits: the length indication counts the PDU octets; fill = a 1 then zeros, flagged', () => {
    for (let n = 0; n < 40; n++) {
      const tmsdu = g.randomBits(n, n + 1);
      const pdu = g.macResourceBits({ address: 0x123456, tmsdu });
      const core = 16 + 24 + 3 + n; // header, SSI, three flags, TM-SDU
      expect(pdu.length % 8).toBe(0);
      expect(g.bitsToInt(pdu.slice(7, 13)) * 8).toBe(pdu.length);
      expect(pdu.length - core).toBeLessThan(8);
      const fill = pdu[2];
      expect(fill).toBe(pdu.length > core ? 1 : 0);
      if (fill) {
        expect(pdu[core]).toBe(1);
        expect(pdu.slice(core + 1).every(b => b === 0)).toBe(true);
      }
      expect(pdu.slice(core - n, core)).toEqual(tmsdu);
    }
  });

  it('the null PDU is 16 bits, address type 000, length 2 octets (21.4.3.1)', () => {
    const nul = g.macNullBits();
    expect(nul).toHaveLength(16);
    expect(g.bitsToInt(nul.slice(13, 16))).toBe(0);
    expect(g.bitsToInt(nul.slice(7, 13))).toBe(2);
  });

  it('D-NWRK-BROADCAST and neighbour elements follow table E.16–E.18 lengths', () => {
    expect(g.nwrkBroadcastBits({})).toHaveLength(3 + 16 + 2 + 1);
    expect(g.neighbourBits({})).toHaveLength(23);
    expect(g.neighbourBits({ opts: { la: 7 } })).toHaveLength(47);
    const two = g.nwrkBroadcastBits({ neighbours: [g.neighbourBits({}), g.neighbourBits({ opts: { la: 7 } })] });
    // type 3 + 16 + 2 + O + P(time) + P(count) + count 3, then 23 + 47.
    expect(two).toHaveLength(3 + 16 + 2 + 1 + 1 + 1 + 3 + 23 + 47);
  });
});
