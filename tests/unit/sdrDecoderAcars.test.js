// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `acars` decoder
// against the clean-room specification's worked example and the independent builder
// (decoderFrames.js acarsBlock) through the amMsk generator.
import { describe, expect, it } from 'vitest';
import { acarsCrc, createFramer } from '@/sdr/decoders/acars/block.js';
import { createDecoder, parseBlock } from '@/sdr/decoders/acars/decoder.js';
import { DecoderChannel } from '@/sdr/decoders/DecoderChannel.js';
import { acarsBlock } from './helpers/decoderFrames.js';
import { acarsIq, iqBlocks } from './helpers/acarsSignal.js';
import { BLOCK, bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const RATE = 24_000;
const T0 = 1_800_000_000_000;
const bytes = hex => Uint8Array.from(hex.match(/../g), h => parseInt(h, 16));
const EXAMPLE = '32AED3D0AD4CC1C215C83132025445D35483';

function decode(sig, settings = {}, size = 2400) {
  const d = createDecoder({ rateHz: RATE, settings, now: () => 0 });
  let at = T0;
  for (const b of iqBlocks(sig, RATE, size)) {
    d.process(b, RATE, at);
    at += (b.I.length * 1000) / RATE;
  }
  return d;
}
const rowsOf = d => d.snapshot()?.list.rows ?? [];

describe('BCS and block fields', () => {
  it('reproduces the self-check and the worked example', () => {
    expect(acarsCrc([...'123456789'].map(c => c.charCodeAt(0)))).toBe(0x2189);
    const covered = bytes(EXAMPLE);
    expect(acarsCrc(covered)).toBe(0x96bd);
    expect(acarsCrc([...covered, 0xbd, 0x96])).toBe(0);
    expect(acarsCrc([0x01, ...covered])).toBe(0x05f4);
    expect(acarsCrc(covered, 0xffff)).toBe(0x431f);
    const built = acarsBlock({ reg: '.SP-LAB', label: 'H1', blockId: '2', text: 'TEST' });
    expect(built.covered.replace(/\s/g, '').toUpperCase()).toBe(EXAMPLE);
    expect(built.bcs).toBe(0x96bd);
    expect(built.bits.length).toBe(336);
    expect(built.bits.slice(128, 168)).toBe('1101010101010100011010000110100010000000');
    expect(parseBlock(covered)).toMatchObject({ mode: '2', reg: 'SP-LAB', label: 'H1', blockId: '2', downlink: true, flight: '', text: 'TEST', more: false });
  });

  it('frames the builder\'s bits (and their complement) into the block with its BCS verdict', () => {
    const built = acarsBlock({ reg: 'N123XX', label: 'Q0', blockId: 'A', text: 'UPLINK TEXT' });
    for (const flip of [0, 1]) {
      const got = [];
      const counts = { syncs: 0, parityFail: 0, malformed: 0 };
      const f = createFramer({ onBlock: b => got.push(b), counts });
      let prev = 1;
      for (const ch of built.bits) {
        const bit = Number(ch);
        f.bit(bit ^ flip, bit === prev ? 0 : 1);
        prev = bit;
      }
      expect(got.length).toBe(1);
      expect(got[0].bcsOk).toBe(true);
      expect(parseBlock(got[0].covered)).toMatchObject({ reg: 'N123XX', label: 'Q0', blockId: 'A', downlink: false, text: 'UPLINK TEXT' });
    }
  });
});

describe('the acars decoder on the iq tap (24 kS/s)', () => {
  it('decodes a downlink, an uplink, a no-text block and the _DEL label through amMsk', () => {
    const blocks = [
      acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '2', msn: 'M01A', flight: 'LO0123', text: 'POS N52 E021' }),
      acarsBlock({ reg: 'SP-LAB', label: 'SQ', blockId: 'B', text: 'UPLINK\r\nLINE 2' }),
      acarsBlock({ reg: 'D-ABCD', label: '_\x7f', blockId: '5', ack: 'A' }),
    ];
    const d = decode(acarsIq({ hex: blocks.map(b => b.hex), seconds: 3.2, cnDb: 30, offsetHz: 900 }), { freqHz: 131_725_000 });
    expect(rowsOf(d).map(r => [r.direction, r.reg, r.flight, r.label, r.blockId, r.text, r.bcsOk, r.blocks])).toEqual([
      ['downlink', 'SP-LAB', 'LO0123', 'H1', '2', 'POS N52 E021', true, 1],
      ['uplink', 'SP-LAB', '', 'SQ', 'B', 'UPLINK\nLINE 2', true, 1],
      ['downlink', 'D-ABCD', '', '_DEL', '5', '', true, 1],
    ]);
    for (const r of rowsOf(d)) {
      expect(r.freqHz).toBe(131_725_000);
      expect(r.mode).toBe('2');
      expect(r.atMs).toBeGreaterThan(T0);
      expect(Object.isFrozen(r)).toBe(true);
    }
  });

  it('joins a two-block (ETB, ETX) message and shows a repeated block once', () => {
    const first = acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '1', msn: 'M02A', flight: 'LO0123', text: 'PART ONE ', more: true });
    const second = acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '2', msn: 'M02B', flight: 'LO0123', text: 'PART TWO' });
    const d = decode(acarsIq({ hex: [first.hex, first.hex, second.hex], seconds: 3.2, cnDb: 30 }));
    expect(rowsOf(d).map(r => [r.text, r.blocks, r.incomplete])).toEqual([['PART ONE PART TWO', 2, false]]);
    expect(d.stats().duplicates).toBe(1);
  });

  it('a multi-block message closes as incomplete at 16 blocks, without waiting for its 30 s', () => {
    // Downlink block ids are digits; a join needs only a new id, so 1, 2, 1, 2 …
    const hex = Array.from({ length: 16 }, (_, i) => acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: String(1 + (i % 2)), msn: `M04${'ABCDEFGHIJKLMNOP'[i]}`, flight: 'LO0123', text: `B${i} `, more: true }).hex);
    const d = decode(acarsIq({ hex, periodMs: 300, seconds: 4.9, cnDb: 30 }));
    const rows = rowsOf(d);
    expect(rows.map(r => [r.blocks, r.incomplete])).toEqual([[16, true]]);
    expect(rows[0].text.startsWith('B0 B1 ')).toBe(true);
    expect(d.stats().incomplete).toBe(1);
  }, 30_000);

  it('the character cap is 3 520 and the block cap 16 (exported limits)', async () => {
    const mod = await import('@/sdr/decoders/acars/decoder.js');
    expect(mod.MAX_JOIN_BLOCKS).toBe(16);
    expect(mod.MAX_JOIN_CHARS).toBe(3520);
  });

  it('shows an unfinished multi-block message as incomplete after 30 s', () => {
    const first = acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '1', msn: 'M03A', flight: 'LO0123', text: 'ALONE', more: true });
    const d = decode(acarsIq({ hex: [first.hex], periodMs: 40_000, seconds: 32, cnDb: 30 }));
    expect(rowsOf(d).map(r => [r.text, r.incomplete])).toEqual([['ALONE', true]]);
  }, 30_000);

  it('a parity-clean block with a bad BCS is shown with bcsOk false, counted, never joined; a parity error drops it', () => {
    const good = acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '3', text: 'CHECK ME', more: true });
    const b = bytes(good.hex);
    b[b.length - 3] ^= 0x01; // the BCS low byte: no parity there
    const p = bytes(good.hex);
    p[30] ^= 0x01; // a text character: parity breaks
    const toHex = a => Array.from(a, x => x.toString(16).padStart(2, '0')).join('');
    const d = decode(acarsIq({ hex: [toHex(b), toHex(p)], seconds: 2.2, cnDb: 30 }));
    expect(rowsOf(d).map(r => [r.text, r.bcsOk, r.blocks])).toEqual([['CHECK ME', false, 1]]);
    expect(d.stats()).toMatchObject({ bcsFail: 1, parityFail: 1 });
  });

  it('≥ 95 % of blocks at 15 dB C/N', () => {
    let sent = 0;
    let got = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const list = Array.from({ length: 10 }, (_, k) => acarsBlock({ reg: `SP-L${seed}${k}`, label: 'H1', blockId: String(k), msn: `M${k}0A`, flight: `LO${seed}${k}00`, text: `NOISE TEST ${seed} ${k} SOME LONGER TEXT 0123456789` }));
      const d = decode(acarsIq({ hex: list.map(b => b.hex), seconds: 10.2, cnDb: 15, seed, offsetHz: 400 * (seed - 2) }));
      sent += list.length;
      for (let k = 0; k < list.length; k++) if (rowsOf(d).some(r => r.reg === `SP-L${seed}${k}` && r.bcsOk)) got += 1;
    }
    expect(got / sent).toBeGreaterThanOrEqual(0.95);
  }, 60_000);

  it('60 s of noise gives no row; seeded fuzz never throws', () => {
    const d = decode(acarsIq({ hex: ['00'], depth: 0, seconds: 60, cnDb: -40, seed: 9 }), {}, 4800);
    expect(rowsOf(d)).toEqual([]);
    const built = acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '2', text: 'FUZZ' });
    let s = 7;
    const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (let run = 0; run < 10; run++) {
      const b = bytes(built.hex).map(x => (rnd() < 0.05 ? x ^ (1 << Math.floor(rnd() * 8)) : x));
      const cut = b.slice(0, Math.floor(b.length * (0.3 + 0.7 * rnd())));
      const hex = Array.from(cut, x => x.toString(16).padStart(2, '0')).join('');
      expect(() => decode(acarsIq({ hex: [hex], seconds: 0.6, cnDb: 20, seed: run }), {}, 1 + Math.floor(rnd() * 3000)).snapshot()).not.toThrow();
    }
  }, 60_000);

  it('≤ 0.05× per channel at 24 kS/s, and ≤ 0.5× with its DecoderChannel from 2.4 MS/s (splitFactor [10, 10])', () => {
    const list = Array.from({ length: 3 }, (_, k) => acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: String(k), text: 'BUDGET TRAFFIC '.repeat(3) }).hex);
    const sig = acarsIq({ hex: list, periodMs: 330, offsetMs: 0, seconds: 1, cnDb: 20 });
    const chans = iqBlocks(sig, RATE, 160);
    let aloneDecoded = 0;
    const alone = () => {
      const d = createDecoder({ rateHz: RATE, now: () => 0 });
      for (const b of chans) d.process(b, RATE, T0);
      aloneDecoded = d.stats().messages;
    };
    const r1 = bestRatio(alone, nfmBaseline());
    // The main side: the 2.4 MS/s capture through the DecoderChannel to 24 kS/s.
    const wide = acarsIq({ hex: list, periodMs: 330, offsetMs: 0, seconds: 1, rate: 2_400_000, cnDb: 20, offsetHz: 200_000 });
    const channel = new DecoderChannel({ sampleRate: 2_400_000, offsetHz: 200_000, outRateHz: RATE, bwHz: 20_000 });
    expect(channel.factor).toBe(100);
    expect(channel.pre.m).toBe(10);
    let decoded = 0;
    const main = () => {
      const d = createDecoder({ rateHz: RATE, now: () => 0 });
      for (let at = 0; at < wide.I.length; at += BLOCK) {
        const out = channel.process(wide.I.subarray(at, at + BLOCK), wide.Q.subarray(at, at + BLOCK));
        d.process({ I: out.I, Q: out.Q, rate: RATE }, RATE, T0);
      }
      decoded = d.stats().messages;
    };
    const r2 = bestRatio(main, nfmBaseline());
    console.info(`acars ${r1.toFixed(4)}× alone, ${r2.toFixed(3)}× with DecoderChannel`);
    expect(aloneDecoded).toBe(3);
    expect(decoded).toBe(3);
    expect(r1).toBeLessThanOrEqual(0.05);
    expect(r2).toBeLessThanOrEqual(0.5);
  }, 120_000);
});
