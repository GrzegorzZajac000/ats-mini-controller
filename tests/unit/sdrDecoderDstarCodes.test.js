// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The D-STAR constants and FEC
// chain against the clean-room specification and its worked examples. Vectors here come
// from the specification (sync words, flag tables, the interleave map, the
// loopback); the air packets come from tests/unit/helpers/dstarGen.js.
import { describe, expect, it } from 'vitest';
import {
  BIT_RATE, BIT_SYNC, CALL_TIMEOUT_MS, CODED_BITS, DATA_BITS, FRAME_BITS,
  FRAME_SYNC, HEADER_BITS, HEADER_BYTES, INTERLEAVE_ROWS, MSEQ, SYNC_FRAME_EVERY,
  TERMINATOR_TAIL, VOICE_BITS, bitsToHex, bitsToInt, hammingDistance, matchAt,
  parseFlag1, parseFlag2, parseFlag3, padCallsign, trimCallsign,
} from '@/sdr/decoders/dstar/codes.js';
import {
  checkPfcs, computePfcs, convEncode, decodeHeaderBlock, headerToInputBits,
  inputBitsToHeader, interleave, deinterleave, scramble, scramblerBits,
} from '@/sdr/decoders/dstar/fec.js';
import { HEADER_FIELDS, HEADER_WIDTHS, headerWidthsOk, isVoiceHeader, parseHeader } from '@/sdr/decoders/dstar/header.js';
import * as g from './helpers/dstarGen.js';

describe('D-STAR sync words', () => {
  it('frame sync is 111011001010000 = ECA0 + pad 0', () => {
    expect(FRAME_SYNC).toHaveLength(15);
    expect([...FRAME_SYNC].join('')).toBe('111011001010000');
    expect(bitsToHex([...FRAME_SYNC, 0])).toBe('ECA0');
  });

  it('the terminator tail is 000100110101111 + 0', () => {
    expect(TERMINATOR_TAIL).toHaveLength(16);
    expect([...TERMINATOR_TAIL].join('')).toBe('0001001101011110');
  });

  it('the M-sequence is 1101000 = D0 + pad 0', () => {
    expect([...MSEQ].join('')).toBe('1101000');
    expect(bitsToHex([...MSEQ, 0])).toBe('D0');
  });

  it('GMSK bit sync is 64 bits of 10 = AA x 8', () => {
    expect(BIT_SYNC).toHaveLength(64);
    expect(bitsToHex(BIT_SYNC)).toBe('AAAAAAAAAAAAAAAA');
  });

  it('frame cadence: 72 + 24 bits per 20 ms = 4 800 bps', () => {
    expect(VOICE_BITS + DATA_BITS).toBe(FRAME_BITS);
    expect(BIT_RATE).toBe(4800);
    expect((FRAME_BITS * 1000) / BIT_RATE).toBe(20);
  });

  it('matchAt counts errors and gives up past the budget', () => {
    expect(matchAt([...FRAME_SYNC], 0, FRAME_SYNC, 2)).toBe(0);
    const oneOff = [...FRAME_SYNC];
    oneOff[3] ^= 1;
    expect(matchAt(oneOff, 0, FRAME_SYNC, 2)).toBe(1);
    expect(matchAt(oneOff, 0, FRAME_SYNC, 0)).toBeNull();
    expect(matchAt([1, 0], 0, FRAME_SYNC, 5)).toBeNull();
  });

  it('bitsToInt and hammingDistance agree', () => {
    expect(bitsToInt([1, 0, 1])).toBe(5);
    expect(hammingDistance([1, 0, 1], [1, 1, 1])).toBe(1);
  });
});

describe('D-STAR flags and callsigns', () => {
  it('Flag 1 parses bit-exact', () => {
    expect(parseFlag1(0x00)).toMatchObject({
      data: false, viaRepeater: false, interruption: false,
      control: false, urgent: false, subFunction: 0, subFunctionName: 'NULL',
    });
    expect(parseFlag1(0x80)).toMatchObject({ data: true });
    expect(parseFlag1(0x40)).toMatchObject({ viaRepeater: true });
    expect(parseFlag1(0x20)).toMatchObject({ interruption: true });
    expect(parseFlag1(0x10)).toMatchObject({ control: true });
    expect(parseFlag1(0x08)).toMatchObject({ urgent: true });
    expect(parseFlag1(0x07).subFunctionName).toBe('repeater-control');
    expect(parseFlag1(0x03).subFunctionName).toBe('ACK');
    expect(parseFlag1(0x01).subFunctionName).toBe('relay-unavailable');
  });

  it('Flags 2–3 parse as ID/manufacturer and version', () => {
    expect(parseFlag2(0x00)).toEqual({ id: 0, manufacturer: 0 });
    expect(parseFlag2(0x4a)).toEqual({ id: 4, manufacturer: 10 });
    expect(parseFlag3(0x00)).toEqual({ version: 0 });
  });

  it('callsigns pad with spaces and trim them back', () => {
    expect(padCallsign('SQ1ABC', 8)).toBe('SQ1ABC  ');
    expect(trimCallsign('SQ1ABC  ')).toBe('SQ1ABC');
    expect(trimCallsign('CQCQCQ  ')).toBe('CQCQCQ');
    expect(trimCallsign('        ')).toBe('');
  });

  it('the header layout is 3 + 8 + 8 + 8 + 8 + 4 + 2 = 41 bytes', () => {
    expect(HEADER_FIELDS).toHaveLength(9);
    expect(headerWidthsOk()).toBe(true);
    expect(HEADER_WIDTHS.reduce((a, b) => a + b, 0)).toBe(HEADER_BYTES);
    expect(HEADER_BITS).toBe(328);
  });
});

describe('D-STAR header FEC', () => {
  it('the convolutional encoder matches a hand vector (G1 = 111, G2 = 101, X1 first)', () => {
    // a = 1, state 00: X1 = 1, X2 = 1; a = 0, state 10: X1 = 1, X2 = 0.
    expect(convEncode([1, 0])).toEqual([1, 1, 1, 0]);
    expect(convEncode([0, 0, 0])).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('the interleaved stream opens with bits 0, 24, 48, … and round-trips', () => {
    const coded = Array.from({ length: CODED_BITS }, (_, i) => i % 2);
    const inter = interleave(coded);
    expect(inter.slice(0, 4)).toEqual([coded[0], coded[24], coded[48], coded[72]]);
    expect(deinterleave(inter)).toEqual(coded);
    expect(inter).toHaveLength(CODED_BITS);
    expect(INTERLEAVE_ROWS).toBe(24);
  });

  it('the scrambler inverts itself and continues across offsets', () => {
    const bits = Array.from({ length: 200 }, (_, i) => (i * 7 + 3) % 2);
    expect(scramble(scramble(bits))).toEqual(bits);
    expect(scramblerBits(660)).toHaveLength(660);
    const whole = scramble(bits, 40);
    const part = [...scramble(bits.slice(0, 120), 40), ...scramble(bits.slice(120), 160)];
    expect(whole).toEqual(part);
  });

  it('the loopback: an all-spaces voice header decodes with P_FCS ok', () => {
    const header = g.buildHeader({ flag1: 0x00, flag2: 0x00, flag3: 0x00, dstRpt: '', depRpt: '', companion: '', own1: '', own2: '' });
    expect(header).toHaveLength(41);
    const air = scramble(interleave(convEncode(headerToInputBits(header))), 0);
    const dec = decodeHeaderBlock(air);
    expect(dec.ok).toBe(true);
    expect(dec.header).toEqual(header);
    // ISO 3309: the FCS goes out low-order byte first.
    expect(computePfcs(header.slice(0, 39))).toBe((header[39] | (header[40] << 8)) & 0xffff);
    expect(checkPfcs(header)).toBe(true);
  });

  // [JARL] 2.1.1(11) names only
  // G(x) = x^16 + x^12 + x^5 + 1 "CRC-CCITT" and cites ISO 3309 for its FCS,
  // so P_FCS follows the ISO 3309 FCS-16 convention: register preset to all
  // ones, bits processed LSB-first (reflected), the ones-complement sent,
  // low-order byte first. The oracle below is a separate reflected bitwise
  // implementation (poly 0x1021 reflected = 0x8408), checked first against
  // the convention's standard check value.
  const iso3309Fcs = bytes => {
    let c = 0xffff;
    for (const b of bytes) {
      c ^= b & 0xff;
      for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0x8408 : c >>> 1;
    }
    return ~c & 0xffff;
  };
  it('P_FCS is the ISO 3309 FCS-16: the check value of "123456789" is 0x906E', () => {
    const ascii = [...'123456789'].map(ch => ch.charCodeAt(0));
    expect(iso3309Fcs(ascii)).toBe(0x906e);
    expect(computePfcs(ascii)).toBe(0x906e);
    expect(g.crc16(ascii)).toBe(0x906e);
  });

  it('P_FCS agrees with the ISO 3309 oracle on varied headers; the low byte goes first', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
    for (let n = 0; n < 50; n++) {
      const body = Array.from({ length: 39 }, () => Math.floor(rnd() * 256));
      const fcs = iso3309Fcs(body);
      expect(computePfcs(body)).toBe(fcs);
      expect(checkPfcs([...body, fcs & 0xff, fcs >>> 8])).toBe(true);
      if ((fcs & 0xff) !== fcs >>> 8) expect(checkPfcs([...body, fcs >>> 8, fcs & 0xff])).toBe(false);
    }
    const header = g.buildHeader({ own1: 'SP9XYZ' });
    const fcs = iso3309Fcs(header.slice(0, 39));
    expect(header.slice(39)).toEqual([fcs & 0xff, fcs >>> 8]);
  });

  it('a flipped header bit fails the P_FCS judge (the Viterbi output is never trusted on its own)', () => {
    const header = g.buildHeader({});
    const broken = [...header];
    broken[10] ^= 0x04;
    const air = scramble(interleave(convEncode(headerToInputBits(broken))), 0);
    const dec = decodeHeaderBlock(air);
    expect(dec.ok).toBe(false);
    expect(dec.header).toBeNull();
  });

  it('header bytes pack LSB-first and unpack back', () => {
    const header = g.buildHeader({ own1: 'SQ1ABC' });
    expect(inputBitsToHeader(headerToInputBits(header).slice(0, HEADER_BITS))).toEqual(header);
  });

  it('parseHeader names every field and flags the voice/data split', () => {
    const parsed = parseHeader(g.buildHeader({}));
    expect(parsed).toMatchObject({
      dstRpt: 'DIRECT', depRpt: 'DIRECT', companion: 'CQCQCQ',
      own1: 'SQ1ABC', direct: true, cq: true, data: false, pfcsOk: true,
    });
    expect(parsed.flags.subFunctionName).toBe('NULL');
    expect(isVoiceHeader(parsed)).toBe(true);
    const dataParsed = parseHeader(g.buildHeader({ flag1: 0x80 }));
    expect(dataParsed.data).toBe(true);
    expect(isVoiceHeader(dataParsed)).toBe(false);
  });

  it('a repeater-routed header is not direct', () => {
    const parsed = parseHeader(g.buildHeader({ dstRpt: 'SR1ABC A', depRpt: 'SR1ABC G', companion: 'CQCQCQ', flag1: 0x40 }));
    expect(parsed.direct).toBe(false);
    expect(parsed.flags.viaRepeater).toBe(true);
    expect(isVoiceHeader(parsed)).toBe(true);
  });

  it('SYNC_FRAME_EVERY is 21 and the timeout is 1 s', () => {
    expect(SYNC_FRAME_EVERY).toBe(21);
    expect(CALL_TIMEOUT_MS).toBe(1000);
  });
});
