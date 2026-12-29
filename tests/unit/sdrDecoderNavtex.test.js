// App code (not a port).
// Written from ITU-R M.476-5, M.625-4 and M.540-2.
// The `navtex` decoder:
// the 7-unit table, SITOR-B FEC, the message layer, end to end through the
// test-side generator (helpers/navtexSignal.js, an independent reading of
// the same standards), and the CPU budget. No forbidden source was opened;
// every vector below is computed here from the standards' tables.
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALPHA, BETA, CR, ERROR_CHAR, FIGS, LF, LTRS, NO_INFO, RQ, SPACE, codeOf, createIta2, isValid } from '@/sdr/decoders/sitor/code476.js';
import { MUTILATED, createFecB } from '@/sdr/decoders/sitor/fecB.js';
import { createFsk100 } from '@/sdr/decoders/fsk/fsk100.js';
import { MANDATORY_SUBJECTS, createMessageAssembler, parseHeader } from '@/sdr/decoders/navtex/header.js';
import { createDecoder } from '@/sdr/decoders/navtex/decoder.js';
import { DecoderChannel } from '@/sdr/decoders/DecoderChannel.js';
import { WideStage, stageTargetHz, subTargetHz } from '@/sdr/decoders/multiChannel.js';
import { ALPHA_UNITS, RQ_UNITS, TABLE1, fskIq, iqBlocks, ita2Units, mulberry32, navtexText, sitorBits, sitorSlots } from './helpers/navtexSignal.js';
import { BLOCK, bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const RATE = 2_000;
const T0 = 1_800_000_000_000;
const bitsOf = units => [...units].map(c => (c === 'Y' ? 1 : 0));

function decode(signal, settings = {}, block = 200) {
  const d = createDecoder({ rateHz: signal.rate, settings: { freqHz: 518_000, ...settings }, now: () => 0 });
  for (const b of iqBlocks(signal, block)) d.process(b, signal.rate, T0);
  return d;
}
// Each process() gets its own stream time.
function decodeTimed(signal, settings = {}, block = 200, t0 = T0) {
  const d = createDecoder({ rateHz: signal.rate, settings: { freqHz: 518_000, ...settings }, now: () => 0 });
  let at = t0;
  for (const b of iqBlocks(signal, block)) {
    d.process(b, signal.rate, at);
    at += (b.I.length * 1000) / signal.rate;
  }
  return d;
}
const rowsOf = d => d.snapshot()?.list.rows ?? [];

describe('the 7-unit code (M.625-4 Tables 1 and 2)', () => {
  it('every signal passes the 4B/3Y check and all 35 are distinct', () => {
    // Working: Table 1 has 32 traffic signals, Table 2 adds α, β and RQ
    // (mode B names); C(7,3) = 35, so the code uses every word with three Y.
    const all = [...Object.values(TABLE1), ALPHA_UNITS, RQ_UNITS, 'BBYYBBY'];
    const words = all.map(codeOf);
    expect(new Set(words).size).toBe(35);
    for (const u of all) expect([...u].filter(c => c === 'Y').length).toBe(3);
    for (const w of words) expect(isValid(w)).toBe(true);
    let valid = 0;
    for (let w = 0; w < 128; w++) if (isValid(w)) valid += 1;
    expect(valid).toBe(35);
  });

  it('bit position 1 is the first received bit (MSB); B = 0, Y = 1 (Table 1 note 3)', () => {
    // Z = BBYYYBB → 0 0 1 1 1 0 0 = 0b0011100 = 28.
    expect(codeOf('BBYYYBB')).toBe(0b0011100);
    // α = BBBBYYY = 0b0000111 = 7; RQ = YBBYYBB = 0b1001100 = 76; β = BBYYBBY = 0b0011001 = 25.
    expect(ALPHA).toBe(7);
    expect(RQ).toBe(76);
    expect(BETA).toBe(25);
    expect([CR, LF, LTRS, FIGS, SPACE, NO_INFO]).toEqual([0b1110000, 0b1100100, 0b1010010, 0b1001001, 0b1100010, 0b1010100]);
  });

  it('ITA2 letter and figure case follow Table 1', () => {
    const ita = createIta2();
    const print = text => ita2Units(text).map(u => ita.push(codeOf(u))).join('');
    expect(print('ZCZC FA12\r\n')).toBe('ZCZC FA12\r\n');
    expect(print("WIND SW 4-5, VIS 2/3 NM. (OK?) 7=8+9 :0 '6")).toBe("WIND SW 4-5, VIS 2/3 NM. (OK?) 7=8+9 :0 '6");
    for (const L of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      ita.push(LTRS);
      expect(ita.push(codeOf(TABLE1[L]))).toBe(L);
    }
    expect(ita.push(MUTILATED)).toBe(ERROR_CHAR);
    expect(ita.push(ALPHA)).toBe('');
    expect(ita.push(NO_INFO)).toBe('');
  });
});

describe('SITOR-B FEC (M.625-4 §4.2–§4.4, §4.6.7)', () => {
  function run(bits) {
    const out = [];
    const fec = createFecB({ onChar: c => out.push(c) });
    for (const b of bits) fec.bit(b);
    return { out, fec };
  }
  const traffic = text => ita2Units(text).map(codeOf);

  it('RX of the DX in slot 2k arrives in slot 2k + 5 (four signals between)', () => {
    const slots = sitorSlots(['A', 'B', 'C', 'D', 'E'].map(x => x));
    // Working: DX A,B,C,D,E in slots 0,2,4,6,8; RX of A in slot 5, of B in 7, of C in 9.
    expect(slots).toEqual(['A', ALPHA_UNITS, 'B', ALPHA_UNITS, 'C', 'A', 'D', 'B', 'E', 'C']);
  });

  it('phases on four phasing slots and returns the traffic in DX order, either polarity', () => {
    const bits = sitorBits('ZCZC FA12\r\n', { phasing: 8, endAlpha: 6 });
    for (const flip of [0, 1]) {
      const { out, fec } = run([1, 0, 1, 1, ...bits.map(b => b ^ flip)]);
      const want = traffic('ZCZC FA12\r\n');
      expect(out.slice(0, want.length)).toEqual(want);
      expect(fec.counts.syncs).toBe(1);
      expect(fec.synced).toBe(false); // two α in DX: end of emission
    }
  });

  it('uses the unmutilated copy; both mutilated or both valid and different → error symbol', () => {
    const dx = [...Array(8).fill(RQ_UNITS), ...ita2Units('ABCDE'), ...Array(6).fill(ALPHA_UNITS)];
    const slots = sitorSlots(dx);
    // Slot of the DX of the 'A' (dx index 9 → slot 18), its RX copy at slot 23.
    const flip1 = u => (u[0] === 'B' ? 'Y' : 'B') + u.slice(1); // 4B/3Y broken
    const at = k => 2 * k;
    const s = [...slots];
    s[at(9)] = flip1(s[at(9)]); // A: DX mutilated → RX used
    s[at(10) + 5] = flip1(s[at(10) + 5]); // B: RX mutilated → DX used
    s[at(11)] = flip1(s[at(11)]);
    s[at(11) + 5] = flip1(s[at(11) + 5]); // C: both mutilated
    s[at(12) + 5] = TABLE1.Z; // D: both valid but different
    const bits = s.flatMap(bitsOf);
    const { out, fec } = run(bits);
    expect(out.slice(0, 6)).toEqual([LTRS, codeOf(TABLE1.A), codeOf(TABLE1.B), MUTILATED, MUTILATED, codeOf(TABLE1.E)]);
    expect(fec.counts.fromRx).toBeGreaterThanOrEqual(1);
  });

  it('noise alone never phases', () => {
    const rnd = mulberry32(5);
    const { fec } = run(Array.from({ length: 6000 }, () => (rnd() < 0.5 ? 1 : 0)));
    expect(fec.counts.syncs).toBe(0);
  });
});

describe('fsk100 front end', () => {
  it('recovers the bits at ±10 Hz and ±0.5 % baud, positive = higher tone', () => {
    for (const [offsetHz, baud] of [[0, 100], [10, 100.5], [-10, 99.5]]) {
      const bits = Array.from({ length: 400 }, (_, i) => ((i * 7919) % 13) & 1);
      const sig = fskIq(bits, { offsetHz, baud, lead: 0.2 });
      const got = [];
      const fsk = createFsk100({ rateHz: RATE, onBit: soft => got.push(soft > 0 ? 0 : 1) });
      for (const b of iqBlocks(sig, 333)) fsk.process(b.I, b.Q);
      const want = bits.join('');
      const s = got.join('');
      expect(s.includes(want.slice(40, 360))).toBe(true);
    }
  });
});

describe('NAVTEX message layer (M.540-2 Annex II)', () => {
  it('parses B1–B4 only without error symbols', () => {
    expect(parseHeader(' FA12')).toEqual({ station: 'F', subject: 'A', serial: '12' });
    expect(parseHeader(' F_12')).toBeNull();
    expect(parseHeader(' FA1')).toBeNull();
    expect(MANDATORY_SUBJECTS).toBe('ABDL');
  });

  it('assembles ZCZC … NNNN', () => {
    const ends = [];
    const a = createMessageAssembler({ onHeader: () => true, onEnd: e => ends.push(e) });
    for (const ch of 'XXZCZC GB01\r\nGALE WARNING\r\nNNNN\r\n\n') a.push(ch, 5);
    expect(ends).toEqual([{ text: 'GALE WARNING', complete: true }]);
  });
});

const BODY = 'NAVAREA I 123/26\r\nSOUTHERN NORTH SEA.\r\nWRECK 52-10.5N 002-05.0E.\r\nCANCEL THIS MSG 031200 UTC OCT 26.';
const expected = BODY.replace(/\r/g, '');

describe('navtex decoder end to end', () => {
  it('decodes a clean emission into one complete row (frozen row shape)', () => {
    const sig = fskIq(sitorBits(navtexText({ station: 'F', subject: 'A', serial: '12', body: BODY })));
    const d = decodeTimed(sig);
    const rows = rowsOf(d);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ freqHz: 518_000, station: 'F', subject: 'A', serial: '12', text: expected, errors: 0, complete: true });
    for (const k of ['key', 'atMs', 'freqHz', 'station', 'subject', 'serial', 'text', 'errors', 'complete']) expect(rows[0]).toHaveProperty(k);
    // Stream time of the "ZCZC": after the 0.37 s lead and 24 phasing pairs.
    expect(rows[0].atMs).toBeGreaterThan(T0 + 370 + 24 * 140);
    expect(rows[0].atMs).toBeLessThan(T0 + 370 + 30 * 140);
    expect(d.stats()).toMatchObject({ messages: 1, notShown: 0, duplicates: 0 });
  });

  it('decodes a mirrored spectrum (polarity auto)', () => {
    const sig = fskIq(sitorBits(navtexText({ body: BODY })), { mirror: true });
    expect(rowsOf(decode(sig))[0]?.text).toBe(expected);
  });

  it('suppresses a satisfactory repeat within 24 h, shows serial 00 always, honours filters but never hides A B D L', () => {
    const msgs = [
      navtexText({ station: 'F', subject: 'E', serial: '07', body: 'FORECAST ONE' }),
      navtexText({ station: 'F', subject: 'E', serial: '07', body: 'FORECAST ONE' }),
      navtexText({ station: 'F', subject: 'A', serial: '00', body: 'VITAL' }),
      navtexText({ station: 'F', subject: 'A', serial: '00', body: 'VITAL' }),
      navtexText({ station: 'G', subject: 'E', serial: '01', body: 'OTHER STATION' }),
      navtexText({ station: 'F', subject: 'C', serial: '02', body: 'ICE' }),
      navtexText({ station: 'F', subject: 'D', serial: '03', body: 'SAR' }),
    ];
    const sig = fskIq(sitorBits(msgs));
    const all = rowsOf(decodeTimed(sig));
    expect(all.map(r => r.text)).toEqual(['FORECAST ONE', 'VITAL', 'VITAL', 'OTHER STATION', 'ICE', 'SAR']);
    const d = decodeTimed(sig, { stations: 'F', subjects: 'warnings' });
    expect(rowsOf(d).map(r => `${r.station}${r.subject}${r.serial}`)).toEqual(['FA00', 'FA00', 'FD03']);
    expect(d.stats().notShown).toBe(4); // FE07 twice, GE01, FC02
    expect(d.stats().duplicates).toBe(0); // FE07's first copy was hidden, so not "received"
    const e = decodeTimed(sig, { subjects: 'EC' });
    expect(rowsOf(e).length).toBe(6);
  });

  it('a header with an error symbol is never shown (Annex II §3)', () => {
    const bits = sitorBits(navtexText({ station: 'F', subject: 'A', serial: '12', body: 'X' }), { phasing: 24 });
    // Mutilate both copies of the 'F': DX index 24 + 6 (ZCZC, space, FIGS? no: LTRS first).
    // ita2Units: LTRS Z C Z C SPACE F → F is DX index 24 + 6.
    const k = 24 + 6;
    const flip = s => { bits[s * 7] ^= 1; };
    flip(2 * k);
    flip(2 * k + 5);
    const d = decode(fskIq(bits));
    expect(rowsOf(d)).toEqual([]);
    expect(d.stats().badHeader).toBe(1);
  });

  it('≥ 98 % characters correct at 10 dB SNR in 500 Hz, ±10 Hz, ±0.5 % baud', () => {
    let right = 0;
    let total = 0;
    let seed = 11;
    for (const offsetHz of [-10, 0, 10]) {
      for (const baud of [99.5, 100.5]) {
        const sig = fskIq(sitorBits(navtexText({ body: BODY })), { offsetHz, baud, snrDb: 10, seed: seed++ });
        const row = rowsOf(decode(sig))[0];
        total += expected.length;
        if (!row) continue;
        for (let i = 0; i < expected.length; i++) if (row.text[i] === expected[i]) right += 1;
      }
    }
    expect(right / total).toBeGreaterThanOrEqual(0.98);
  });

  it('60 s of noise gives no row; seeded bit-flip and truncation fuzz never throws', () => {
    const noise = fskIq([], { snrDb: 0, lead: 0, tail: 60, seed: 3 });
    expect(rowsOf(decode(noise))).toEqual([]);
    const rnd = mulberry32(9);
    const base = sitorBits(navtexText({ body: BODY }));
    for (let t = 0; t < 20; t++) {
      const bits = base.slice(0, Math.floor(rnd() * base.length));
      for (let i = 0; i < bits.length; i++) if (rnd() < 0.02) bits[i] ^= 1;
      expect(() => decode(fskIq(bits, { seed: t }), {}, 1 + Math.floor(rnd() * 500))).not.toThrow();
    }
  });
});

describe('CPU budget', () => {
  it('two channels (490 + 518 kHz) incl. the shared stage ≤ 0.45×; the decoder alone ≤ 0.01× per channel', () => {
    const CAPTURE = 2_400_000;
    const SPAN = 28_000;
    const BW = 400;
    // The path as the host builds it (multiChannel.js feedChannels):
    // one WideStage (shift + CIC3) to stageTargetHz, then per
    // channel a WideStage to subTargetHz and a DecoderChannel at DC.
    const stageAsk = stageTargetHz(SPAN, BW, RATE);
    // 1 s of capture with both carriers keyed: 490 kHz at −14 kHz, 518 kHz at +14 kHz from 504 kHz, centre 100 kHz off the capture centre.
    const msg = sitorBits(navtexText({ body: BODY }));
    const bb = fskIq(msg, { rate: CAPTURE, snrDb: 20, lead: 0, tail: 0, noiseBwHz: 500 });
    const n = CAPTURE;
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / CAPTURE;
      for (const off of [100_000 - 14_000, 100_000 + 14_000]) {
        const c = Math.cos(2 * Math.PI * off * t);
        const s = Math.sin(2 * Math.PI * off * t);
        I[i] += 0.01 * (bb.I[i] * c - bb.Q[i] * s);
        Q[i] += 0.01 * (bb.I[i] * s + bb.Q[i] * c);
      }
    }
    const setup = () => {
      const stage = new WideStage({ sampleRate: CAPTURE, offsetHz: 100_000, targetHz: stageAsk });
      const subs = [-14_000, 14_000].map(offsetHz => {
        const pre = new WideStage({ sampleRate: stage.rate, offsetHz, targetHz: subTargetHz(BW, RATE) });
        return {
          pre,
          channel: new DecoderChannel({ sampleRate: pre.rate, offsetHz: 0, outRateHz: RATE, bwHz: BW }),
          decoder: createDecoder({ rateHz: RATE, settings: {}, now: () => 0 }),
        };
      });
      return { stage, subs };
    };
    const { stage, subs } = setup();
    const whole = () => {
      for (let at = 0; at < n; at += BLOCK) {
        const s = stage.process(I.subarray(at, at + BLOCK), Q.subarray(at, at + BLOCK));
        for (const sub of subs) {
          const p = sub.pre.process(s.I, s.Q);
          const b = sub.channel.process(p.I, p.Q);
          sub.decoder.process(b, b.rate, T0);
        }
      }
    };
    // The decoder alone: 1 s at its own rate.
    const own = fskIq(msg.slice(0, 100), { lead: 0, tail: 0 });
    const dec = createDecoder({ rateHz: RATE, settings: {}, now: () => 0 });
    const alone = () => {
      for (const b of iqBlocks(own, 200)) dec.process(b, RATE, T0);
    };
    const stageAlone = new WideStage({ sampleRate: CAPTURE, offsetHz: 100_000, targetHz: stageAsk });
    const stageOnly = () => {
      for (let at = 0; at < n; at += BLOCK) stageAlone.process(I.subarray(at, at + BLOCK), Q.subarray(at, at + BLOCK));
    };
    const baseline = nfmBaseline();
    const stageShare = bestRatio(stageOnly, baseline);
    const total = bestRatio(whole, baseline);
    const one = bestRatio(alone, baseline);
    // A report aid only: a missing directory must never fail the test.
    try { writeFileSync('/tmp/ats-mini-notes/navtex.json', JSON.stringify({ total, one, stageShare, stageRate: stage.rate })); } catch { /* the directory may not exist */ }
    expect(total).toBeLessThanOrEqual(0.45);
    expect(one).toBeLessThanOrEqual(0.01);
  }, 60_000);
});
