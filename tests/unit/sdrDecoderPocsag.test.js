// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `pocsag` decoder against the specification's worked examples and the independent builder
// (decoderFrames.js) through the fsk2 generator (pocsagSignal.js).
import { describe, expect, it } from 'vitest';
import { bchDecode, bchEncode, bchSyndrome } from '@/sdr/decoders/pocsag/bch.js';
import { alphaText, messageText, numericText } from '@/sdr/decoders/pocsag/codec.js';
import { createDecoder } from '@/sdr/decoders/pocsag/decoder.js';
import { pocsagAddress, pocsagCodeword, pocsagMessage, pocsagMessageWord, pocsagTransmission } from './helpers/decoderFrames.js';
import { pocsagTap } from './helpers/pocsagSignal.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { gaussian } from './helpers/aprsTestSignal.js';

const RATE = 48_000;
const T0 = 1_800_000_000_000;
const hex = v => `0x${(v >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;

function decode(signal, settings = {}, block = 960) {
  const d = createDecoder({ rateHz: RATE, settings, now: () => 0 });
  for (let at = 0; at < signal.length; at += block) d.process(signal.subarray(at, at + block), RATE, T0 + (at * 1000) / RATE);
  return d;
}
const rowsOf = d => d.snapshot()?.list.rows ?? [];
const seconds = (t, extra = 0.6) => t.bits.length / t.baud + 0.2 + extra;

describe('BCH(31,21) + parity (the clean-room specification)', () => {
  it('reproduces the worked examples', () => {
    expect(hex(bchEncode(0x0f9a42))).toBe('0x7CD215D8');
    expect(bchSyndrome(0x0f9a42 << 10)).toBe(0x2ec);
    expect(hex(bchEncode(0x0f5138))).toBe('0x7A89C197');
    expect(hex(bchEncode(0x0f123))).toBe('0x0789182E');
    expect([0x2b472, 0x95051].map(b => hex(bchEncode(0x100000 | b)))).toEqual(['0x95A393FC', '0xCA828ED1']);
    expect([0x84cb2, 0xa3333].map(b => hex(bchEncode(0x100000 | b)))).toEqual(['0xC2659709', '0xD1999F30']);
    expect(hex(bchEncode((135 << 2) | 0))).toBe('0x0010E46D');
    // Bits 5 and 17 flipped.
    expect(hex(0x0789182e ^ (1 << 27) ^ (1 << 15))).toBe('0x0F89982E');
    expect(bchSyndrome(0x0f89982e >>> 1)).toBe(0x2eb);
    const r = bchDecode(0x0f89982e);
    expect(r & 0x1fffff).toBe(0x0f123);
    expect(r >>> 21).toBe(2);
  });

  it('agrees with the independent builder on 2000 seeded information words', () => {
    let s = 7;
    for (let i = 0; i < 2000; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const info = s >>> 11;
      expect(bchEncode(info)).toBe(pocsagCodeword(info));
      expect(bchDecode(bchEncode(info))).toBe(info);
    }
  });

  it('corrects every 1- and 2-bit error of a codeword (31 + 465 in the block, 32 + 496 with parity) and never passes 3', () => {
    for (const cw of [0x0789182e, 0x7cd215d8, 0xc40806f3, pocsagAddress(1080, 0), pocsagMessageWord(0xfffff)]) {
      const info = bchDecode(cw);
      expect(info >>> 21).toBe(0);
      let ones = 0;
      let twos = 0;
      let threes = 0;
      for (let i = 0; i < 32; i++) {
        const a = cw ^ (2 ** i);
        expect(bchDecode(a)).toBe((info & 0x1fffff) | (1 << 21));
        ones += 1;
        for (let j = i + 1; j < 32; j++) {
          const b = a ^ (2 ** j);
          expect(bchDecode(b)).toBe((info & 0x1fffff) | (2 << 21));
          twos += 1;
          for (let k = j + 1; k < 32; k++) {
            expect(bchDecode(b ^ (2 ** k))).toBe(-1);
            threes += 1;
          }
        }
      }
      expect([ones, twos, threes]).toEqual([32, 496, 4960]);
    }
  });
});

describe('message text (the clean-room specification)', () => {
  it('decodes the worked examples', () => {
    expect(alphaText([0x2b472, 0x95051, 0x88100])).toBe('TEST 1');
    expect(alphaText([0x2b472, 0x95051, 0x88000])).toBe('TEST 1');
    expect(numericText([0x84cb2, 0xa3333])).toBe('123-45');
    expect(messageText(0, [])).toEqual({ kind: 'tone', text: '' });
    expect(messageText(1, [0x2b472, 0x95051, 0x88000])).toEqual({ kind: 'alpha', text: 'TEST 1' });
    // Auto on functions 1 and 2: printable 7-bit text reads as alpha, else numeric.
    expect(messageText(2, [0x84cb2, 0xa3333]).kind).toBe('alpha');
    expect(messageText(2, [0x00001])).toEqual({ kind: 'numeric', text: '00008' });
    expect(messageText(3, [0x84cb2], 'numeric').kind).toBe('numeric');
  });
});

describe('the pocsag decoder on the fm tap', () => {
  it('decodes the independent builder\'s messages at 1200 bit/s (alpha, numeric, tone, rubric RIC)', () => {
    const t = pocsagTransmission({ messages: [
      { ric: 123456, func: 3, text: 'TEST 1' },
      { ric: 1080, func: 0, digits: '123-45' },
      { ric: 2001, func: 1, tone: true },
      { ric: 1042, func: 3, text: 'Hello DAPNET, rubric 42.' },
    ] });
    const d = decode(pocsagTap({ bits: t.bits, seconds: seconds(t), offsetHz: 600 }), { freqHz: 439_987_500 });
    const rows = rowsOf(d);
    expect(rows.map(r => [r.ric, r.func, r.kind, r.text, r.baud])).toEqual([
      [123456, 'D', 'alpha', 'TEST 1', 1200],
      [1080, 'A', 'numeric', '123-45', 1200],
      [2001, 'B', 'tone', '', 1200],
      [1042, 'D', 'alpha', 'Hello DAPNET, rubric 42.', 1200],
    ]);
    for (const r of rows) {
      expect(r.freqHz).toBe(439_987_500);
      expect(r.fixedBits).toBe(0);
      expect(r.truncated).toBe(false);
      expect(r.atMs).toBeGreaterThan(T0);
      expect(Object.isFrozen(r)).toBe(true);
    }
    expect(d.stats()).toMatchObject({ messages: 4, syncs: 1 });
  });

  it.each([512, 1200, 2400])('detects %i bit/s within one preamble (auto)', baud => {
    const t = pocsagMessage({ ric: 333, func: 3, text: `rate ${baud}`, baud });
    const rows = rowsOf(decode(pocsagTap({ bits: t.bits, baud, seconds: seconds(t) })));
    expect(rows.map(r => [r.text, r.baud])).toEqual([[`rate ${baud}`, baud]]);
  });

  it('detects inverted polarity (auto), and a fixed polarity takes only its own', () => {
    const t = pocsagMessage({ ric: 77, func: 0, digits: '0123456789' });
    const inv = pocsagTap({ bits: t.bits, seconds: seconds(t), inverted: true });
    expect(rowsOf(decode(inv)).map(r => r.text)).toEqual(['0123456789']);
    expect(rowsOf(decode(inv, { invert: 'inverted' })).length).toBe(1);
    expect(rowsOf(decode(inv, { invert: 'normal' })).length).toBe(0);
    const norm = pocsagTap({ bits: t.bits, seconds: seconds(t) });
    expect(rowsOf(decode(norm, { invert: 'inverted' })).length).toBe(0);
  });

  it('a fixed rate runs only that chain; content forces the format', () => {
    const t = pocsagMessage({ ric: 50, func: 2, text: 'AB' });
    const sig = pocsagTap({ bits: t.bits, seconds: seconds(t) });
    expect(rowsOf(decode(sig, { baud: 512 })).length).toBe(0);
    expect(rowsOf(decode(sig, { baud: 1200 })).map(r => r.kind)).toEqual(['alpha']);
    expect(rowsOf(decode(sig, { baud: '1200', content: 'numeric' })).map(r => r.kind)).toEqual(['numeric']);
  });

  it('acquires mid-transmission on two SCs one batch apart', () => {
    const msgs = Array.from({ length: 12 }, (_, i) => ({ ric: 1000 + i * 8, func: 3, text: `message number ${i} with some text` }));
    const t = pocsagTransmission({ messages: msgs });
    // Cut the preamble and the first batch: the receiver joins on a later SC.
    const cut = t.bits.slice(576 + 544 + 100);
    const rows = rowsOf(decode(pocsagTap({ bits: cut, seconds: cut.length / 1200 + 0.8 })));
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) expect(r.text).toMatch(/^message number \d+ with some text$/);
  });

  it('corrects bit errors in the stream and counts them; an undecodable codeword truncates', () => {
    const t = pocsagMessage({ ric: 123456, func: 3, text: 'TEST 1' });
    const bits = [...t.bits];
    const at = 576 + 32; // slot 0, the address codeword
    for (const k of [4, 16]) bits[at + k] = bits[at + k] === '1' ? '0' : '1';
    const msg = at + 32 * 2; // the second message codeword
    for (const k of [1, 5, 9]) bits[msg + k] = bits[msg + k] === '1' ? '0' : '1';
    const s = bits.join('');
    const rows = rowsOf(decode(pocsagTap({ bits: s, seconds: s.length / 1200 + 0.8 })));
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ ric: 123456, fixedBits: 2, truncated: true });
    expect('TEST 1'.startsWith(rows[0].text)).toBe(true);
  });

  it('≥ 95 % of messages at 12 dB C/N in 12.5 kHz, ±100 ppm', () => {
    let sent = 0;
    let got = 0;
    for (const [i, ppm] of [100, -100, 100, -100].entries()) {
      const msgs = Array.from({ length: 8 }, (_, k) => ({ ric: 2000 + 37 * k + 1000 * i, func: k % 2 ? 0 : 3, ...(k % 2 ? { digits: `${k}${ppm}12345` } : { text: `Seed ${i} message ${k}` }) }));
      const t = pocsagTransmission({ messages: msgs });
      const rows = rowsOf(decode(pocsagTap({ bits: t.bits, seconds: seconds(t), cnDb: 12, seed: 11 + i, ppm, offsetHz: 300 * (i - 1.5) })));
      sent += msgs.length;
      for (const m of msgs) if (rows.some(r => r.ric === m.ric && r.text === (m.text ?? m.digits) && !r.truncated)) got += 1;
    }
    expect(got / sent).toBeGreaterThanOrEqual(0.95);
  }, 60_000);

  it('60 s of noise gives no row (sync gate)', () => {
    // A discriminator on complex noise alone (a 1-bit carrier 30 dB under it), and plain Gaussian noise.
    const tap = pocsagTap({ bits: '0', seconds: 60, cnDb: -30, seed: 5 });
    expect(rowsOf(decode(tap, {}, 4800))).toEqual([]);
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    const g = gaussian(5);
    const block = new Float32Array(4800);
    for (let s = 0; s < 600; s++) {
      for (let i = 0; i < block.length; i++) block[i] = g() * 1.5;
      d.process(block, RATE, T0 + s * 100);
    }
    expect(rowsOf(d)).toEqual([]);
    expect(d.stats().messages).toBe(0);
  }, 60_000);

  it('seeded bit-flip and truncation fuzz never throws', () => {
    const t = pocsagTransmission({ messages: [{ ric: 8, func: 3, text: 'fuzz' }, { ric: 16, func: 0, digits: '42' }] });
    let s = 31337;
    const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (let run = 0; run < 12; run++) {
      const bits = [...t.bits].map(b => (rnd() < 0.02 ? (b === '1' ? '0' : '1') : b));
      const cut = bits.slice(0, Math.floor(bits.length * (0.3 + 0.7 * rnd()))).join('');
      const sig = pocsagTap({ bits: cut, seconds: cut.length / 1200 + 0.3, seed: run });
      expect(() => {
        const d = decode(sig, {}, 1 + Math.floor(rnd() * 3000));
        d.snapshot();
        d.stats();
      }).not.toThrow();
    }
  }, 60_000);

  it('keeps at most 200 rows (live only)', () => {
    const msgs = Array.from({ length: 210 }, (_, k) => ({ ric: k * 8, func: 1, tone: true }));
    const t = pocsagTransmission({ messages: msgs });
    const d = decode(pocsagTap({ bits: t.bits, seconds: seconds(t) }));
    expect(d.stats().messages).toBe(210);
    expect(rowsOf(d).length).toBe(200);
    expect(d.snapshot().list.dropped).toBe(10);
  }, 60_000);

  it('≤ 0.02× of one NFM VfoChannel at 2.4 MS/s on 1 s of continuous 1200 bit/s traffic', () => {
    const msgs = Array.from({ length: 40 }, (_, k) => ({ ric: 100 + k, func: 3, text: 'continuous traffic for the budget' }));
    const t = pocsagTransmission({ messages: msgs, preambleBits: 576 });
    const sig = pocsagTap({ bits: t.bits, seconds: 1.2, leadS: 0 }).subarray(0, RATE);
    const run = () => {
      const d = createDecoder({ rateHz: RATE, now: () => 0 });
      for (let at = 0; at < sig.length; at += 960) d.process(sig.subarray(at, at + 960), RATE, T0);
    };
    const ratio = bestRatio(run, nfmBaseline());
    console.info(`pocsag ${ratio.toFixed(4)}×`);
    expect(ratio).toBeLessThanOrEqual(0.02);
  }, 120_000);
});
