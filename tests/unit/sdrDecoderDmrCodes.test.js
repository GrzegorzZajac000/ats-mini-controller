// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The PHY's field decoders against the worked examples of the clean-room
// specification: Slot Type, EMB, TACT, the SYNC symbol strings, and the
// blanking sets.
import { describe, expect, it } from 'vitest';
import { BLANKED_DATA_TYPES, SYNC_HEX, blankDataInfo, blankVoice, hexToBits, syncSymbols } from '@/sdr/decoders/dmr/codes.js';
import { decodeCach, tactClean } from '@/sdr/decoders/dmr/cach.js';
import { decodeEmb, decodeSlotType, embWord, slotTypeWord } from '@/sdr/decoders/dmr/slotType.js';

// Worked example: CC 1, Data Type 1, BS data SYNC (66 hex digits = 264 bits).
const BURST_HEX = '028F083403680F981A203F20C46DFF57D75DF5DE33D8174813A004405401BB00AE';
const SIGNS = { '+': 1, '-': -1 };

describe('DMR PHY field decoders (worked examples)', () => {
  it('SYNC patterns read as the specification lists them', () => {
    const expected = {
      bsVoice: '+-++++---++--+--+-++--+-',
      bsData: '-+----+++--++-++-+--++-+',
      msVoice: '+---+--+++-+-++++--+---+',
      msData: '-+++-++---+-+----++-+++-',
      msRc: '+-+--+++++--+--+---++-+-',
      ts1Voice: '++-++++-+---+-+-+++-----',
      ts1Data: '--+----+-+++-+-+---+++++',
      ts2Voice: '+--+-----+++--++++-+++--',
      ts2Data: '-++-+++++---++----+---++',
      reserved: '-+-++-----++-++-+++--+-+',
    };
    for (const [name, text] of Object.entries(expected)) {
      expect(Array.from(syncSymbols(name)), name).toEqual(Array.from(text, c => SIGNS[c]));
    }
    expect(Object.keys(SYNC_HEX)).toEqual(Object.keys(expected));
  });

  it('the Voice LC Header burst: Slot Type CC 1 / DT 1 with no errors, and the SYNC where the specification puts it', () => {
    const bits = hexToBits(BURST_HEX);
    expect(bits.length).toBe(264);
    expect(slotTypeWord(bits)).toBe(0x11B8C);
    expect(decodeSlotType(bits)).toEqual({ ok: true, cc: 1, dt: 1, errors: 0 });
    expect(Array.from(bits.slice(108, 156)).join('')).toBe(Array.from(hexToBits(SYNC_HEX.bsData)).join(''));
  });

  it('Slot Type corrects 3 bit errors and detects 4 (Golay(20,8))', () => {
    const bits = hexToBits(BURST_HEX);
    for (const flips of [[98], [100, 160], [99, 157, 164]]) {
      const b = Uint8Array.from(bits);
      for (const i of flips) b[i] ^= 1;
      expect(decodeSlotType(b), flips.join()).toEqual({ ok: true, cc: 1, dt: 1, errors: flips.length });
    }
    const b = Uint8Array.from(bits);
    for (const i of [98, 101, 103, 158]) b[i] ^= 1;
    expect(decodeSlotType(b).ok).toBe(false);
  });

  it('EMB: CC 1, PI 0, LCSS 00/01/10/11 = 0x11E2 / 0x1391 / 0x1507 / 0x1774; corrects 2 bit errors', () => {
    const place = word => {
      const b = new Uint8Array(264);
      for (let i = 0; i < 8; i++) { b[108 + i] = (word >> (15 - i)) & 1; b[148 + i] = (word >> (7 - i)) & 1; }
      return b;
    };
    for (const [lcss, word] of [[0, 0x11E2], [1, 0x1391], [2, 0x1507], [3, 0x1774]]) {
      const b = place(word);
      expect(embWord(b)).toBe(word);
      expect(decodeEmb(b)).toEqual({ ok: true, cc: 1, pi: 0, lcss, errors: 0 });
      b[109] ^= 1; b[150] ^= 1;
      expect(decodeEmb(b)).toEqual({ ok: true, cc: 1, pi: 0, lcss, errors: 2 });
      b[112] ^= 1;
      expect(decodeEmb(b).ok).toBe(false);
    }
  });

  it('CACH 0xA47E20: AT 1, TC 0, LCSS 01, payload 01010011110000000; complement words are clean too', () => {
    const cach = hexToBits('A47E20');
    expect(decodeCach(cach)).toEqual({ ok: true, at: 1, tc: 0, lcss: 1, payload17: 0b01010011110000000, errors: 0 });
    expect(tactClean(cach)).toBe(true);
    // Polarity inversion complements the TACT bits (all at even positions): still a codeword, LCSS 01 -> 10.
    const inv = Uint8Array.from(cach);
    for (let i = 0; i < 24; i += 2) inv[i] ^= 1;
    expect(tactClean(inv)).toBe(true);
    expect(decodeCach(inv)).toMatchObject({ at: 0, tc: 1, lcss: 2 });
    // One damaged TACT bit is corrected.
    const bad = Uint8Array.from(cach);
    bad[4] ^= 1;
    expect(decodeCach(bad)).toMatchObject({ ok: true, at: 1, tc: 0, lcss: 1, errors: 1 });
  });

  it('the blanking sets', () => {
    const ones = () => new Uint8Array(264).fill(1);
    const v = ones();
    blankVoice(v, 'B');
    expect(v.slice(0, 108).every(x => x === 0) && v.slice(156).every(x => x === 0)).toBe(true);
    expect(v.slice(108, 156).every(x => x === 1)).toBe(true); // SYNC / EMB / embedded stay for B…E
    const f = ones();
    blankVoice(f, 'F');
    expect(f.slice(116, 148).every(x => x === 0)).toBe(true);
    expect(f.slice(108, 116).every(x => x === 1) && f.slice(148, 156).every(x => x === 1)).toBe(true); // EMB stays
    const d = ones();
    blankDataInfo(d);
    expect(d.slice(0, 98).every(x => x === 0) && d.slice(166).every(x => x === 0)).toBe(true);
    expect(d.slice(98, 166).every(x => x === 1)).toBe(true); // Slot Type and SYNC stay
    expect(BLANKED_DATA_TYPES).toEqual([0, 7, 11]); // rate 3/4 (8) and rate 1 (10) stay readable, judged by their CRCs
  });
});
