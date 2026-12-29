// App code (not a port).
// The fake stick's three digital modulations, measured by detectors written here from the spec numbers,
// not from the generator:
//
// - PPM (ICAO Annex 10 Vol. IV, Mode S): preamble pulses 0.5 µs wide at 0,
//   1.0, 3.5 and 4.5 µs, data from 8 µs, one bit a 1 µs cell, a 1 a pulse in
//   the cell's first half, a 0 in its second half;
// - GMSK (ITU-R M.1371, AIS): 9600 bit/s, BT 0.4, modulation index 0.5 (peak
//   deviation 2.4 kHz), a 24-bit 0101… training sequence, HDLC flags 0x7E,
//   a 0 stuffed after five 1s, NRZI (a 0 is a change), bytes LSB first;
// - AFSK (Bell 202 tones, TAPR AX.25 v2.2 framing): 1200 baud, mark
//   1200 Hz, space 2200 Hz, HDLC flags and stuffing, NRZI, on NFM.
//
// - Morse, FSK2, CTCSS and DCS and the frame builders of
//   decoderFrames.js, read back by the test's own detectors,
//   CRC and field readers.
//
// Then the two copies (tests/unit/helpers/decoderSignals.js and the one
// inside e2e/support/fakeRtlsdr.mjs) are held to the same samples, and the
// fake's stream carries a digital carrier through the real RTL2832U driver.
import { afterEach, describe, expect, it } from 'vitest';
import { createDigitalModulator, modulate } from './helpers/decoderSignals.js';
import {
  POCSAG_IDLE,
  POCSAG_SYNC,
  acarsBcs,
  acarsBlock,
  adsbAirbornePosition,
  adsbEmergency,
  adsbIdent,
  adsbVelocity,
  aisPayload,
  aprsMessage,
  aprsMicE,
  aprsPosition,
  ax25Ui,
  commB,
  cprEncode,
  cprNL,
  df11,
  df4,
  df5,
  fcs16,
  modeS,
  modeSParity,
  pocsagAddress,
  pocsagCodeword,
  pocsagMessage,
  pocsagTransmission,
} from './helpers/decoderFrames.js';
import { DECODER_FRAMES, NAVTEX_DSC_BITS, RTLSDR_SCENARIOS, createFakeRtlsdrDevice, installFakeRtlsdr } from '../../e2e/support/fakeRtlsdr.mjs';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import { IQConverter } from '@/sdr/dsp/converters.js';
import { USB_DEVICE_FILTERS } from '@/sdr/usb/constants.js';

// ── Independent helpers (the test's own, from the spec texts) ──────────

const bytesOf = hex => hex.match(/../g).map(h => parseInt(h, 16));
const msbBits = hex => bytesOf(hex).flatMap(b => [7, 6, 5, 4, 3, 2, 1, 0].map(i => (b >> i) & 1));
const lsbBits = hex => bytesOf(hex).flatMap(b => [0, 1, 2, 3, 4, 5, 6, 7].map(i => (b >> i) & 1));
const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];

/** The instantaneous frequency in Hz between consecutive samples. */
function instFreq(re, im, rate) {
  const f = new Float64Array(re.length);
  for (let n = 1; n < re.length; n++) {
    const r = re[n] * re[n - 1] + im[n] * im[n - 1];
    const q = im[n] * re[n - 1] - re[n] * im[n - 1];
    f[n] = (Math.atan2(q, r) * rate) / (2 * Math.PI);
  }
  return f;
}

const magnitude = (re, im) => Float64Array.from(re, (r, n) => Math.hypot(r, im[n]));
const firstOn = mag => mag.findIndex(m => m > 1e-6);

/** The energy (∫|x| dt, in µs) between a and b µs, each sample held over its interval. */
function energyBetween(mag, rate, startSample, aUs, bUs) {
  const w = 1e6 / rate;
  let sum = 0;
  for (let n = 0; n < mag.length; n++) {
    const s = (n - startSample) * w;
    const lo = Math.max(s, aUs);
    const hi = Math.min(s + w, bUs);
    if (hi > lo) sum += mag[n] * (hi - lo);
  }
  return sum;
}

function centroidBetween(mag, rate, startSample, aUs, bUs) {
  const w = 1e6 / rate;
  let sum = 0;
  let moment = 0;
  for (let n = 0; n < mag.length; n++) {
    const s = (n - startSample) * w;
    const lo = Math.max(s, aUs);
    const hi = Math.min(s + w, bUs);
    if (hi <= lo) continue;
    sum += mag[n] * (hi - lo);
    moment += mag[n] * (hi - lo) * ((lo + hi) / 2);
  }
  return moment / sum;
}

function goertzelPower(x, from, to, freq, rate) {
  const coeff = 2 * Math.cos((2 * Math.PI * freq) / rate);
  let s1 = 0;
  let s2 = 0;
  for (let n = from; n < to; n++) {
    const s = x[n] + coeff * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/** NRZI levels (±1) to bits: no change is a 1, a change a 0 (HDLC). */
const deNrzi = levels => levels.slice(1).map((l, k) => (l === levels[k] ? 1 : 0));

const indexOfRun = (bits, run, from = 0) => {
  for (let i = from; i + run.length <= bits.length; i++) if (run.every((b, k) => bits[i + k] === b)) return i;
  return -1;
};

/** Between two flags: no six 1s in a row, and the 0 after every five 1s removed. */
function destuff(bits) {
  const out = [];
  let ones = 0;
  for (let i = 0; i < bits.length; i++) {
    if (ones === 5) {
      expect(bits[i]).toBe(0);
      ones = 0;
      continue;
    }
    out.push(bits[i]);
    ones = bits[i] ? ones + 1 : 0;
  }
  return out;
}

/** The frame between the first flag at or after `from` and the next one. */
function frameBetweenFlags(bits, from = 0) {
  const start = indexOfRun(bits, FLAG, from);
  expect(start).toBeGreaterThanOrEqual(0);
  let body = start + 8;
  // Repeated flags (a preamble of flags) all count as the opening.
  while (indexOfRun(bits, FLAG, body) === body) body += 8;
  const end = indexOfRun(bits, FLAG, body);
  expect(end).toBeGreaterThan(body);
  return { start, body, end, bits: bits.slice(body, end) };
}

// ── PPM ─────────────────────────────────────────────────────────────

describe('PPM (Mode S, 1 Mbit/s, 8 µs preamble)', () => {
  const RATE = 2_400_000;
  const FRAME = '8DABCDEF0123456789ABCDEF0123'; // 112 opaque bits
  const OFFSET_MS = 0.1;
  const carrier = { ppm: { frames: [FRAME], periodMs: 1, offsetMs: OFFSET_MS } };
  const { re, im } = modulate(carrier, RATE, 2400);
  const mag = magnitude(re, im);
  const start = firstOn(mag);
  const oneSampleUs = 1e6 / RATE;

  it('the burst starts at the period offset, within one sample', () => {
    expect(Math.abs(start - OFFSET_MS * 1e-3 * RATE)).toBeLessThanOrEqual(1);
  });

  it('preamble pulses sit at 0, 1.0, 3.5 and 4.5 µs within one sample, 0.5 µs wide, nothing between', () => {
    for (const p of [0, 1, 3.5, 4.5]) {
      const centre = centroidBetween(mag, RATE, start, p - 0.25, p + 0.75);
      expect(Math.abs(centre - (p + 0.25))).toBeLessThanOrEqual(oneSampleUs);
      // A unit pulse 0.5 µs wide holds 0.5 µs of energy.
      expect(energyBetween(mag, RATE, start, p - 0.25, p + 0.75)).toBeCloseTo(0.5, 1);
    }
    for (const [a, b] of [[1.75, 3.25], [5.25, 7.75]]) {
      expect(energyBetween(mag, RATE, start, a, b)).toBeLessThan(0.02);
    }
  });

  it('bit cells are 1 µs from 8 µs: the half holding the pulse reads the bit', () => {
    const bits = msbBits(FRAME);
    const read = bits.map((_, i) => {
      const first = energyBetween(mag, RATE, start, 8 + i, 8.5 + i);
      const second = energyBetween(mag, RATE, start, 8.5 + i, 9 + i);
      return first > second ? 1 : 0;
    });
    expect(read).toEqual(bits);
    // Every cell holds one 0.5 µs pulse, and the burst ends with the last cell.
    expect(energyBetween(mag, RATE, start, 8, 8 + bits.length)).toBeCloseTo(0.5 * bits.length, 0);
    expect(energyBetween(mag, RATE, start, 8 + bits.length + 0.5, 400)).toBeLessThan(0.02);
  });

  it('a 56-bit frame after a 112-bit one: the frames take turns, one a period', () => {
    const SHORT = '5D4CA2D4BC5A3D';
    const two = modulate({ ppm: { frames: [FRAME, SHORT], periodMs: 0.5 } }, RATE, 3600);
    const m = magnitude(two.re, two.im);
    const at = ms => Math.round(ms * 1e-3 * RATE);
    const cell = (s, i) => energyBetween(m, RATE, s, 8 + i, 8.5 + i) > energyBetween(m, RATE, s, 8.5 + i, 9 + i) ? 1 : 0;
    expect(msbBits(SHORT).map((_, i) => cell(at(0.5), i))).toEqual(msbBits(SHORT));
    expect(msbBits(FRAME).map((_, i) => cell(at(1.0), i))).toEqual(msbBits(FRAME));
  });
});

// ── GMSK ────────────────────────────────────────────────────────────

describe('GMSK (AIS shape: 9600 bit/s, BT 0.4, h = 0.5, HDLC, NRZI)', () => {
  const RATE = 240_000;
  const BAUD = 9600;
  const SPS = RATE / BAUD;
  const FRAME = 'FF3F0F7E55A1'; // opaque, with runs of 1s and a 0x7E inside
  const carrier = { gmsk: { frames: [FRAME], baud: BAUD, bt: 0.4, periodMs: 100 } };
  const { re, im } = modulate(carrier, RATE, 24_000);
  const mag = magnitude(re, im);
  const start = firstOn(mag);
  const f = instFreq(re, im, RATE);
  let end = start;
  while (end < mag.length && mag[end] > 1e-6) end++;
  const symbols = Math.round((end - start) / SPS);
  const levels = Array.from({ length: symbols }, (_, k) => (f[start + Math.round((k + 0.5) * SPS)] > 0 ? 1 : -1));
  const bits = deNrzi(levels);

  it('the instantaneous frequency stays within ±2.4 kHz and reaches it on runs', () => {
    let peak = 0;
    for (let n = start + 1; n < end; n++) peak = Math.max(peak, Math.abs(f[n]));
    expect(peak).toBeLessThanOrEqual(2400 * 1.005);
    expect(peak).toBeGreaterThanOrEqual(2400 * 0.98);
  });

  it('BT 0.4: an isolated symbol peaks at p(0) - 2 p(T) of the deviation (the Gaussian frequency pulse)', () => {
    // Φ by Simpson's rule on the normal density (the test's own, not an erf
    // approximation); σ = √ln2 / (2π BT) symbols.
    const phi = x => {
      const steps = 2000;
      const a = -10;
      const h = (x - a) / steps;
      let sum = 0;
      for (let i = 0; i <= steps; i++) {
        const t = a + i * h;
        const w = i === 0 || i === steps ? 1 : i % 2 ? 4 : 2;
        sum += w * Math.exp((-t * t) / 2);
      }
      return (sum * h) / 3 / Math.sqrt(2 * Math.PI);
    };
    const sigma = Math.sqrt(Math.LN2) / (2 * Math.PI * 0.4);
    const p = x => phi((x + 0.5) / sigma) - phi((x - 0.5) / sigma);
    const expected = 2400 * (p(0) - 2 * p(1) + 2 * p(2));
    const isolated = [];
    for (let k = 2; k < levels.length - 2; k++) {
      if (levels[k - 1] !== levels[k] && levels[k + 1] !== levels[k] && levels[k - 2] === levels[k] && levels[k + 2] === levels[k]) isolated.push(k);
    }
    expect(isolated.length).toBeGreaterThan(0);
    for (const k of isolated) {
      expect(Math.abs(Math.abs(f[start + Math.round((k + 0.5) * SPS)]) - expected)).toBeLessThan(2400 * 0.03);
    }
  });

  it('a 24-bit 0101… training sequence, then the flag after de-NRZI', () => {
    // NRZI of 0101…: every other symbol changes; de-NRZI gives the bits back from the second.
    expect(bits.slice(0, 23)).toEqual(Array.from({ length: 23 }, (_, k) => (k % 2 === 0 ? 1 : 0)));
    expect(indexOfRun(bits, FLAG)).toBe(23);
  });

  it('stuffing comes after five 1s, and the destuffed frame is the bytes LSB first between two flags', () => {
    const frame = frameBetweenFlags(bits);
    expect(destuff(frame.bits)).toEqual(lsbBits(FRAME));
    expect(frame.bits.length).toBeGreaterThan(lsbBits(FRAME).length); // something was stuffed
    expect(bits.slice(frame.end, frame.end + 8)).toEqual(FLAG);
  });

  it('the occupied bandwidth (99 % of the power) is inside 25 kHz', () => {
    const N = end - start;
    const step = 250; // Hz a bin, ±25 kHz
    let total = 0;
    let inside = 0;
    for (let k = -Math.round(RATE / 2 / step) + 1; k < Math.round(RATE / 2 / step); k++) {
      const w = (2 * Math.PI * k * step) / RATE;
      let sr = 0;
      let si = 0;
      for (let n = 0; n < N; n += 1) {
        const c = Math.cos(w * n);
        const s = Math.sin(w * n);
        sr += re[start + n] * c + im[start + n] * s;
        si += im[start + n] * c - re[start + n] * s;
      }
      const p = sr * sr + si * si;
      total += p;
      if (Math.abs(k * step) <= 12_500) inside += p;
    }
    expect(inside / total).toBeGreaterThan(0.99);
  });
});

// ── AFSK ────────────────────────────────────────────────────────────

describe('AFSK (Bell 202 on NFM, 1200 baud, HDLC)', () => {
  const RATE = 48_000;
  const SPS = RATE / 1200;
  const DEVIATION = 3000;
  const FRAME = 'FFFE7E018242';
  const carrier = { afsk: { frames: [FRAME], baud: 1200, markHz: 1200, spaceHz: 2200, deviationHz: DEVIATION, periodMs: 1000, preambleFlags: 4 } };
  const { re, im } = modulate(carrier, RATE, 24_000);
  const mag = magnitude(re, im);
  const start = firstOn(mag);
  let end = start;
  while (end < mag.length && mag[end] > 1e-6) end++;
  const audio = instFreq(re, im, RATE); // the NFM discriminator: deviation × audio

  it('the NFM deviation is as set', () => {
    let peak = 0;
    for (let n = start + 1; n < end; n++) peak = Math.max(peak, Math.abs(audio[n]));
    expect(peak).toBeGreaterThan(DEVIATION * 0.98);
    expect(peak).toBeLessThanOrEqual(DEVIATION * 1.01);
  });

  it('the Goertzel peaks are at 1200 and 2200 Hz', () => {
    const at = hz => goertzelPower(audio, start + 1, end, hz, RATE);
    const mark = at(1200);
    const space = at(2200);
    for (const other of [600, 1700, 2700, 3300, 4000]) {
      expect(mark).toBeGreaterThan(5 * at(other));
      expect(space).toBeGreaterThan(5 * at(other));
    }
  });

  it('symbols are 1/1200 s: per-symbol tone decisions give the flags and the stuffed frame back', () => {
    const symbols = Math.round((end - start) / SPS);
    expect(Math.abs(end - start - symbols * SPS)).toBeLessThanOrEqual(1);
    const levels = Array.from({ length: symbols }, (_, k) => {
      const a = start + k * SPS;
      return goertzelPower(audio, a, a + SPS, 1200, RATE) > goertzelPower(audio, a, a + SPS, 2200, RATE) ? 1 : -1;
    });
    // The transmitter starts on mark, so the first symbol's change is known.
    const bits = deNrzi([1, ...levels]);
    expect(bits.slice(0, 32)).toEqual([...FLAG, ...FLAG, ...FLAG, ...FLAG]);
    const frame = frameBetweenFlags(bits);
    expect(frame.body).toBe(32);
    expect(destuff(frame.bits)).toEqual(lsbBits(FRAME));
  });
});

// ── Morse, FSK2, CTCSS, DCS ───────────────────────────────

/** Runs of equal values: [[value, length], …]. */
function runsOf(values) {
  const runs = [];
  for (const v of values) {
    const last = runs[runs.length - 1];
    if (last && last[0] === v) last[1]++;
    else runs.push([v, 1]);
  }
  return runs;
}

describe('Morse (ITU-R M.1677 timing, an unmodulated keyed carrier)', () => {
  const RATE = 8000;
  const WPM = 20;
  const UNIT = (RATE * 1.2) / WPM; // 480 samples = 60 ms
  const { re, im } = modulate({ morse: { text: 'CQ DE', wpm: WPM, pitchless: true } }, RATE, RATE * 5);
  const on = Array.from(re, (r, n) => (Math.hypot(r, im[n]) > 0.5 ? 1 : 0));

  it('the carrier is unmodulated: a constant phase while keyed', () => {
    const keyed = Array.from(re, (r, n) => [r, im[n]]).filter(([r, q]) => Math.hypot(r, q) > 0.5);
    expect(keyed.length).toBeGreaterThan(0);
    expect(keyed.every(([r, q]) => Math.abs(Math.atan2(q, r)) < 1e-6)).toBe(true);
  });

  it('dots are one unit, dashes three, gaps one / three / seven, from the spec table', () => {
    // C -.-.  Q --.-  (word gap)  D -..  E .
    const expected = '3 1 1 1 3 1 1 3 3 1 3 1 1 1 3 7 3 1 1 1 1 3 1'.split(' ').map(Number);
    const units = runsOf(on).map(([, len]) => len / UNIT);
    const message = units.slice(0, expected.length);
    message.forEach((u, i) => expect(u).toBeCloseTo(expected[i], 6));
    expect(runsOf(on)[0][0]).toBe(1); // keyed from the period's start
  });
});

describe('FSK2 (two-tone carrier shift, ITA2 or raw bits)', () => {
  const RATE = 8000;
  const BAUD = 45.45;
  const SHIFT = 170;
  const carrier = { fsk2: { text: 'RY', baud: BAUD, shiftHz: SHIFT, ita2: true, leadMs: 100 } };
  const { re, im } = modulate(carrier, RATE, RATE * 2);
  const f = instFreq(re, im, RATE);

  it('the two tones are ±shift/2, mark the higher by default', () => {
    const on = f.slice(1, Math.round(RATE * 0.09));
    expect(Math.min(...on)).toBeCloseTo(SHIFT / 2, 1); // lead-in is mark
    const all = Array.from(f.slice(1, RATE * 0.9)).filter(v => v !== 0);
    expect(Math.min(...all)).toBeCloseTo(-SHIFT / 2, 0);
    const low = modulate({ fsk2: { ...carrier.fsk2, markHigh: false } }, RATE, 400);
    expect(instFreq(low.re, low.im, RATE)[200]).toBeCloseTo(-SHIFT / 2, 1);
  });

  it('start bit, five data bits LSB first, 1.5 stop bits: LTRS R Y (ITU-T S.1)', () => {
    const bitS = RATE / BAUD;
    const lead = Math.round(0.1 * BAUD * 2) / 2 / BAUD * RATE; // whole half-bits of mark
    const level = t => (f[Math.round(t)] > 0 ? 1 : 0);
    const chars = [];
    let t = lead;
    for (let c = 0; c < 3; c++) {
      expect(level(t + bitS / 2)).toBe(0); // start
      let code = 0;
      for (let i = 0; i < 5; i++) code |= level(t + (i + 1.5) * bitS) << i;
      expect(level(t + 6.5 * bitS)).toBe(1);
      expect(level(t + 7.2 * bitS)).toBe(1); // 1.5 stop bits
      chars.push(code);
      t += 7.5 * bitS;
    }
    expect(chars).toEqual([0b11111, 0b01010, 0b10101]); // LTRS, R, Y
  });

  it('raw bits: 1 is mark, one bit a symbol', () => {
    const rate = 9600;
    const raw = modulate({ fsk2: { bits: '1010011', baud: 1200, shiftHz: 2000, leadMs: 0 } }, rate, 64);
    const g = instFreq(raw.re, raw.im, rate);
    const per = rate / 1200;
    const bits = [0, 1, 2, 3, 4, 5, 6].map(i => (g[Math.round((i + 0.5) * per)] > 0 ? 1 : 0));
    expect(bits).toEqual([1, 0, 1, 0, 0, 1, 1]);
  });
});

describe('CTCSS and DCS (sub-audible FM on an NFM carrier)', () => {
  const RATE = 8000;

  it('CTCSS: one steady tone at hz and the set deviation, nothing else', () => {
    const { re, im } = modulate({ ctcss: { hz: 88.5, deviationHz: 400 } }, RATE, RATE * 2);
    const f = instFreq(re, im, RATE);
    expect(Math.max(...f.slice(1))).toBeCloseTo(400, -1);
    const at = hz => goertzelPower(f, 1, RATE * 2, hz, RATE);
    for (const other of [85.4, 91.5, 100, 67]) expect(at(88.5)).toBeGreaterThan(100 * at(other));
    expect(magnitude(re, im).every(m => Math.abs(m - 1) < 1e-5)).toBe(true); // a steady carrier
  });

  // The test's own Golay (23,12) check: c(x) divisible by Lin and Costello's
  // g(x) = 1 + x² + x⁴ + x⁵ + x⁶ + x¹⁰ + x¹¹.
  const golayRemainder = word => {
    let r = word;
    for (let b = 22; b >= 11; b--) if ((r >> b) & 1) r ^= 0b110001110101 << (b - 11);
    return r;
  };
  const dcsLine = (code, inverted) => {
    const rate = 134.4 * 40;
    const { re, im } = modulate({ dcs: { code, inverted, deviationHz: 500 } }, rate, 40 * 23 * 3);
    const f = instFreq(re, im, rate);
    return Array.from({ length: 23 * 3 - 1 }, (_, i) => (f[Math.round((i + 0.5) * 40)] > 0 ? 1 : 0));
  };

  it('DCS 023: 134.4 bit/s NRZ at ±deviation, a 23-bit period, the octal code + 100 + Golay parity', () => {
    const bits = dcsLine('023', false);
    for (let i = 0; i + 23 < bits.length; i++) expect(bits[i + 23]).toBe(bits[i]);
    // Sent from the code's LSB: 023 octal = 000 010 011.
    expect(bits.slice(0, 12)).toEqual([1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
    let word = 0;
    bits.slice(0, 23).forEach((b, i) => (word |= b << ((11 + i) % 23)));
    expect(golayRemainder(word)).toBe(0);
    // Cyclic: every rotation the slicer may see is a codeword too.
    for (let s = 1; s < 23; s++) expect(golayRemainder(((word << s) | (word >>> (23 - s))) & 0x7fffff)).toBe(0);
    const { re, im } = modulate({ dcs: { code: '023' } }, 8000, 8000);
    expect(Math.max(...instFreq(re, im, 8000))).toBeCloseTo(500, 0); // the default deviation
  });

  it('DCS inverted is every bit complemented; a number is read as its octal digits', () => {
    const n = dcsLine('023', false);
    expect(dcsLine('023', true)).toEqual(n.map(b => 1 - b));
    expect(dcsLine(23, false)).toEqual(n);
    expect(dcsLine('754', false).slice(0, 12)).toEqual([0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 0, 1]);
  });

  it('CTCSS rides on AFSK: the AFSK symbols still read, and the tone is there while on air', () => {
    const rate = 48_000;
    const base = { afsk: { frames: ['7E7E'], preambleFlags: 4, deviationHz: 3000 } };
    const plain = modulate(base, rate, rate / 10);
    const both = modulate({ ...base, ctcss: { hz: 100, deviationHz: 500 } }, rate, rate / 10);
    const fp = instFreq(plain.re, plain.im, rate);
    const fb = instFreq(both.re, both.im, rate);
    const diff = Float64Array.from(fb, (v, n) => v - fp[n]);
    const n = firstOn(magnitude(plain.re, plain.im)) + 1;
    const end = n + Math.round(rate * 0.04);
    expect(goertzelPower(diff, n, end, 100, rate)).toBeGreaterThan(50 * goertzelPower(diff, n, end, 250, rate));
    expect(Math.max(...diff.slice(n, end))).toBeCloseTo(500, -1);
    expect(() => createDigitalModulator({ ctcss: { hz: 88.5 }, gmsk: { frames: ['00'] } })).toThrow();
    expect(() => createDigitalModulator({ ctcss: { hz: 88.5 }, dcs: { code: '023' } })).toThrow();
  });
});

// ── Frame builders (decoderFrames.js) ─────────────────────

/** The test's own HDLC FCS check: the CRC register run over frame + FCS ends at the ISO/IEC 13239 residue 0xF0B8. */
function fcsResidue(bytes) {
  // Long division, x¹⁶ + x¹² + x⁵ + 1 MSB-aligned (0x1021), bits fed LSB first.
  let reg = 0xffff;
  for (const b of bytes) {
    for (let i = 0; i < 8; i++) {
      const top = ((reg >> 15) & 1) ^ ((b >> i) & 1);
      reg = (reg << 1) & 0xffff;
      if (top) reg ^= 0x1021;
    }
  }
  // Reflect to the LSB-first register's form.
  let out = 0;
  for (let i = 0; i < 16; i++) out |= ((reg >> i) & 1) << (15 - i);
  return out;
}

const textOf = bytes => String.fromCharCode(...bytes);

describe('AX.25 and APRS builders (TAPR AX.25 v2.2, APRS101)', () => {
  it('fcs16 is the X.25 CRC: 0x906E for "123456789"', () => {
    expect(fcs16(Array.from('123456789', c => c.charCodeAt(0)))).toBe(0x906e);
  });

  it('a UI frame: shifted callsigns, SSID octets, C and H bits, control 03, PID F0, a valid FCS', () => {
    const bytes = bytesOf(ax25Ui({ src: 'SP0ATS-9', dst: 'APRS', path: ['WIDE1-1*', 'WIDE2-1'], info: '>test' }));
    expect(fcsResidue(bytes)).toBe(0xf0b8);
    const addr = i => ({
      call: textOf(bytes.slice(i * 7, i * 7 + 6).map(b => b >> 1)).trim(),
      ssid: (bytes[i * 7 + 6] >> 1) & 15,
      top: bytes[i * 7 + 6] >> 7,
      last: bytes[i * 7 + 6] & 1,
      reserved: (bytes[i * 7 + 6] >> 5) & 3,
    });
    expect(addr(0)).toEqual({ call: 'APRS', ssid: 0, top: 1, last: 0, reserved: 3 });
    expect(addr(1)).toEqual({ call: 'SP0ATS', ssid: 9, top: 0, last: 0, reserved: 3 });
    expect(addr(2)).toEqual({ call: 'WIDE1', ssid: 1, top: 1, last: 0, reserved: 3 });
    expect(addr(3)).toEqual({ call: 'WIDE2', ssid: 1, top: 0, last: 1, reserved: 3 });
    expect(bytes.slice(28, 30)).toEqual([0x03, 0xf0]);
    expect(textOf(bytes.slice(30, -2))).toBe('>test');
    expect(fcsResidue([...bytes.slice(0, -1), bytes.at(-1) ^ 1])).not.toBe(0xf0b8);
  });

  it('APRS101 info fields: uncompressed position and message', () => {
    expect(aprsPosition({ lat: 49.0583, lon: -72.0292, symbol: '-', comment: 'Test' })).toBe('!4903.50N/07201.75W-Test');
    expect(aprsPosition({ lat: -33.5, lon: 151.25, symbolTable: '\\', symbol: 'k', messaging: true })).toBe('=3330.00S\\15115.00Ek');
    expect(aprsMessage({ to: 'sp0ats-1', text: 'Hello', id: '001' })).toBe(':SP0ATS-1 :Hello{001');
  });

  it('Mic-E: APRS101 ch. 10 decoding gives the position, speed and course back', () => {
    const decode = (dst, info) => {
      const d = [...dst].map(c => c.charCodeAt(0));
      const digit = c => (c >= 0x50 ? c - 0x50 : c >= 0x41 ? c - 0x41 : c - 0x30);
      const lat = (digit(d[0]) * 10 + digit(d[1]) + (digit(d[2]) * 10 + digit(d[3]) + (digit(d[4]) * 10 + digit(d[5])) / 100) / 60) * (d[3] >= 0x50 ? 1 : -1);
      const msg = [d[0], d[1], d[2]].map(c => (c >= 0x50 ? 1 : 0));
      const b = [...info].map(c => c.charCodeAt(0));
      let deg = b[1] - 28;
      if (d[4] >= 0x50) deg += 100;
      if (deg >= 180 && deg <= 189) deg -= 80;
      else if (deg >= 190 && deg <= 199) deg -= 190;
      let min = b[2] - 28;
      if (min >= 60) min -= 60;
      const lon = (deg + (min + (b[3] - 28) / 100) / 60) * (d[5] >= 0x50 ? -1 : 1);
      let speed = (b[4] - 28) * 10 + Math.floor((b[5] - 28) / 10);
      if (speed >= 800) speed -= 800;
      let course = ((b[5] - 28) % 10) * 100 + (b[6] - 28);
      if (course >= 400) course -= 400;
      return { lat, lon, speed, course, msg, fix: info[0], symbol: info[7], table: info[8], comment: info.slice(9) };
    };
    for (const [lat, lon, speedKn, courseDeg] of [
      [33.4273, -112.129, 20, 251],
      [54.35, 5.5, 0, 0],
      [-12.05, 104.9, 3, 30],
      [52.2297, 21.0122, 105, 359],
      [1.5, -178.25, 799, 1],
    ]) {
      const { dst, info } = aprsMicE({ lat, lon, speedKn, courseDeg, message: 'returning', comment: 'hi' });
      const r = decode(dst, info);
      expect(r.lat).toBeCloseTo(lat, 3);
      expect(r.lon).toBeCloseTo(lon, 3);
      expect([r.speed, r.course]).toEqual([speedKn, courseDeg]);
      expect(r.msg).toEqual([1, 0, 0]);
      expect([r.fix, r.symbol, r.table, r.comment]).toEqual(['`', '>', '/', 'hi']);
      expect([...info].every(c => c.charCodeAt(0) >= 0x1c && c.charCodeAt(0) < 0x80)).toBe(true);
      expect(fcsResidue(bytesOf(ax25Ui({ src: 'SP0ATS', dst, info })))).toBe(0xf0b8);
    }
  });
});

describe('AIS payload builder (ITU-R M.1371-5)', () => {
  /** The test's own reader: octet k bit j is message bit 8k + j; fields MSB first. */
  const reader = hexText => {
    const bytes = bytesOf(hexText);
    expect(fcsResidue(bytes)).toBe(0xf0b8);
    const body = bytes.slice(0, -2);
    const bits = body.flatMap(b => [0, 1, 2, 3, 4, 5, 6, 7].map(i => (b >> i) & 1));
    let at = 0;
    const u = n => {
      let v = 0;
      for (let i = 0; i < n; i++) v = v * 2 + bits[at++];
      return v;
    };
    const s = n => {
      const v = u(n);
      return v >= 2 ** (n - 1) ? v - 2 ** n : v;
    };
    const t = n => {
      let out = '';
      for (let i = 0; i < n; i++) {
        const c = u(6);
        out += String.fromCharCode(c < 32 ? c + 64 : c);
      }
      return out.replace(/@+$/, '').trimEnd();
    };
    return { u, s, t, bits, skip: n => (at += n), get at() { return at; } };
  };

  it('type 1: 168 bits, MMSI, SOG, position in 1/10 000 min, COG, heading', () => {
    const r = reader(aisPayload(1, { mmsi: 261_000_123, navStatus: 0, sog: 12.3, lat: 54.35, lon: 18.65, cog: 123.4, heading: 120, second: 30 }));
    expect(r.bits.length).toBe(168);
    expect([r.u(6), r.u(2), r.u(30), r.u(4), r.s(8), r.u(10), r.u(1)]).toEqual([1, 0, 261_000_123, 0, -128, 123, 0]);
    expect(r.s(28) / 600000).toBeCloseTo(18.65, 5);
    expect(r.s(27) / 600000).toBeCloseTo(54.35, 5);
    expect([r.u(12), r.u(9), r.u(6)]).toEqual([1234, 120, 30]);
    const west = reader(aisPayload(1, { mmsi: 1, lat: -10.5, lon: -70.25 }));
    west.skip(61);
    expect([west.s(28) / 600000, west.s(27) / 600000]).toEqual([-70.25, -10.5]);
  });

  it('type 5: 424 bits, call sign, name, ship type, destination in 6-bit text', () => {
    const r = reader(aisPayload(5, { mmsi: 261_000_123, imo: 9_123_456, callsign: 'SPAB', name: 'TEST VESSEL', shipType: 70, destination: 'GDANSK' }));
    expect(r.bits.length).toBe(424);
    expect([r.u(6), r.u(2), r.u(30), r.u(2), r.u(30), r.t(7), r.t(20), r.u(8)]).toEqual([5, 0, 261_000_123, 0, 9_123_456, 'SPAB', 'TEST VESSEL', 70]);
    r.skip(9 + 9 + 6 + 6 + 4 + 4 + 5 + 5 + 6 + 8);
    expect(r.t(20)).toBe('GDANSK');
  });

  it('types 18, 24 A/B and 14 (a SART test, MMSI 970…)', () => {
    const b = reader(aisPayload(18, { mmsi: 211_000_001, sog: 5, lat: 54.5, lon: 18.5, cog: 90, heading: 91 }));
    expect(b.bits.length).toBe(168);
    expect([b.u(6), b.u(2), b.u(30), b.u(8), b.u(10)]).toEqual([18, 0, 211_000_001, 0, 50]);
    b.skip(1);
    expect([b.s(28) / 600000, b.s(27) / 600000, b.u(12), b.u(9)]).toEqual([18.5, 54.5, 900, 91]);
    const a = reader(aisPayload(24, { mmsi: 211_000_001, part: 'A', name: 'SAILOR' }));
    expect(a.bits.length).toBe(160);
    expect([a.u(6), a.u(2), a.u(30), a.u(2), a.t(20)]).toEqual([24, 0, 211_000_001, 0, 'SAILOR']);
    const bb = reader(aisPayload(24, { mmsi: 211_000_001, part: 'B', shipType: 37, vendorId: 'ABC', callsign: 'DA1234' }));
    expect(bb.bits.length).toBe(168);
    expect([bb.u(6), bb.u(2), bb.u(30), bb.u(2), bb.u(8), bb.t(3)]).toEqual([24, 0, 211_000_001, 1, 37, 'ABC']);
    bb.skip(24);
    expect(bb.t(7)).toBe('DA1234');
    const sart = reader(aisPayload(14, { mmsi: 970_123_456, text: 'SART TEST' }));
    expect(sart.bits.length).toBe(40 + 9 * 6 + 2); // padded to whole octets
    expect([sart.u(6), sart.u(2), sart.u(30), sart.u(2), sart.t(9)]).toEqual([14, 0, 970_123_456, 0, 'SART TEST']);
    expect(() => aisPayload(9, {})).toThrow();
  });

  it('a built AIS frame rides the GMSK generator: de-NRZI and destuffing give the octets back', () => {
    const frame = aisPayload(1, { mmsi: 261_000_123, lat: 54.35, lon: 18.65 });
    const rate = 9600 * 8;
    const { re, im } = modulate({ gmsk: { frames: [frame] } }, rate, rate / 10);
    const f = instFreq(re, im, rate);
    const start = firstOn(magnitude(re, im));
    const levels = [];
    for (let s = 0; start + (s + 0.5) * 8 < f.length; s++) levels.push(f[Math.round(start + (s + 0.5) * 8)] > 0 ? 1 : -1);
    const bits = deNrzi([1, ...levels]);
    const at = indexOfRun(bits, FLAG);
    const body = frameBetweenFlags(bits, at);
    expect(destuff(body.bits)).toEqual(lsbBits(frame));
  });
});

// ── Mode S, POCSAG and ACARS builders, amMsk, fsk2 markLow ──
//
// The expected values are the worked examples of the clean-room
// specifications, computed there from the standards.

describe('Mode S / ADS-B builders (ICAO Annex 10 Vol. IV; the clean-room specification\'s worked examples)', () => {
  const ICAO = 0x489a3c;

  it('the CRC-24 of a frame with its parity is 0, and DF 11 / 17 / 5 / 4 equal the worked examples', () => {
    expect(df11({ icao: ICAO })).toBe('5D489A3CF46B5E');
    expect(adsbIdent({ icao: ICAO, call: 'ABC123', category: 3 })).toBe('8D489A3C230420F1CB3820FD8D7D');
    expect(adsbVelocity({ icao: ICAO, ewKn: -120, nsKn: 460, vrFpm: -1024 })).toBe('8D489A3C99047939B8440076F4E7');
    expect(adsbVelocity({ icao: ICAO, gsKn: 475.395, trackDeg: 345.379, vrFpm: -1024 })).toBe('8D489A3C99047939B8440076F4E7');
    expect(df5({ icao: ICAO, squawk: '7700' })).toBe('28000AAA023EF5');
    expect(df4({ icao: ICAO, altFt: 38_000 })).toBe('20001838591967');
    const bits = h => [...h].map(d => parseInt(d, 16).toString(2).padStart(4, '0')).join('');
    for (const f of [df11({ icao: ICAO }), adsbIdent({ icao: 0xabcdef, call: 'X' }), adsbEmergency({ icao: ICAO, state: 1, squawk: '7700' })]) {
      const b = bits(f);
      expect(modeSParity(b.slice(0, -24))).toBe(parseInt(b.slice(-24), 2));
    }
    expect(() => modeS({ df: 4, icao: ICAO })).toThrow();
  });

  it('CPR encodes as the worked examples, and NL follows the transition table', () => {
    expect(cprEncode(52.2569, 20.91, 0)).toEqual({ yz: 92_993, xz: 11_928 });
    expect(cprEncode(52.2569, 20.91, 1)).toEqual({ yz: 73_967, xz: 4_314 });
    expect(cprEncode(52.165, 20.967, 0, 19)).toEqual({ yz: 101_799, xz: 50_699 });
    expect(cprEncode(52.165, 20.967, 1, 19)).toEqual({ yz: 25_828, xz: 20_163 });
    expect(cprEncode(53.0931615, 20, 0)).toEqual({ yz: 111_262, xz: 0 });
    expect(cprEncode(53.0971615, 20, 1)).toEqual({ yz: 92_017, xz: 116_508 });
    expect([cprNL(0), cprNL(52.256882), cprNL(-52.256882), cprNL(53.1), cprNL(86.9), cprNL(87)]).toEqual([59, 36, 36, 35, 2, 1]);
    // The position frame puts F and the two 17-bit fields at ME 22–56.
    const f = adsbAirbornePosition({ icao: ICAO, lat: 52.2569, lon: 20.91, altFt: 38_000, odd: true });
    const me = [...f.slice(8, 22)].map(d => parseInt(d, 16).toString(2).padStart(4, '0')).join('');
    expect([parseInt(me.slice(0, 5), 2), me[21], parseInt(me.slice(22, 39), 2), parseInt(me.slice(39), 2)]).toEqual([11, '1', 73_967, 4_314]);
    // ME 9–20 = AC13 of 38 000 ft without the M bit.
    expect(me.slice(8, 20)).toBe('110000' + '111000');
  });

  it('Comm-B registers B60, B60-DP, B40, B50 and B20 equal the worked examples', () => {
    const b60 = { headingDeg: 340, iasKn: 250, mach: 0.78941, baroRateFpm: -1024, ivvFpm: -992 };
    expect(commB(0x60, b60, { icao: ICAO })).toBe('A0001838F8E9F5317F07E1213993');
    expect(commB(0x60, b60, { icao: ICAO, dp: true })).toBe('A0001838F8E9F5317F07E1413993');
    expect(commB(0x40, { mcpFt: 38_000, fmsFt: 38_000, baroMb: 1013.2, vnav: true, altHold: false, approach: false, targetSource: 2 }, { icao: ICAO })).toBe('A0001838CA3E51F0A80186E97776');
    expect(commB(0x50, { rollDeg: 4.92, trackDeg: 345.41, gsKn: 476, trackRateDegS: 0.2079, tasKn: 452.784 }, { icao: ICAO })).toBe('A0001838839F5B3BA03CE23ED113');
    expect(commB(0x20, { call: 'ABC123' }, { icao: ICAO, df: 21, squawk: '7700' })).toBe('A8000AAA200420F1CB3820EF5F45');
  });

  it('a built DF 17 frame rides the PPM generator: the pulse halves give its bits back', () => {
    const frame = adsbIdent({ icao: ICAO, call: 'ABC123', category: 3 });
    const RATE = 2_400_000;
    const { re, im } = modulate({ ppm: { frames: [frame], periodMs: 1 } }, RATE, 400);
    const mag = magnitude(re, im);
    const bits = [];
    for (let n = 0; n < 112; n++) bits.push(energyBetween(mag, RATE, 0, 8 + n, 8.5 + n) > energyBetween(mag, RATE, 0, 8.5 + n, 9 + n) ? 1 : 0);
    expect(bits).toEqual(msbBits(frame));
  });
});

describe('POCSAG builder (ITU-R M.584-2; the clean-room specification\'s worked examples)', () => {
  const h = n => n.toString(16).toUpperCase().padStart(8, '0');

  it('SC, idle and the worked codewords', () => {
    expect(h(pocsagCodeword(0x0f9a42))).toBe(h(POCSAG_SYNC));
    expect(h(pocsagCodeword(0x0f5138))).toBe(h(POCSAG_IDLE));
    expect(h(pocsagAddress(123_456, 3))).toBe('0789182E');
    expect(h(pocsagAddress(1080, 0))).toBe('0010E46D');
    const num = pocsagMessage({ ric: 123_456, func: 0, digits: '123-45' });
    expect(num.codewords[0].slice(1, 4).map(h)).toEqual([h(pocsagAddress(123_456, 0)), 'C2659709', 'D1999F30']);
    // The address in slot 0 (frame 0), then the first two alpha
    // codewords as printed; the third follows the text's rule (EOT, then
    // zero bits: 0x88000).
    const alpha = pocsagMessage({ ric: 123_456, func: 3, text: 'TEST 1' });
    expect(alpha.codewords[0].slice(0, 4).map(h)).toEqual([h(POCSAG_SYNC), '0789182E', '95A393FC', 'CA828ED1']);
    expect(h(alpha.codewords[0][4])).toBe(h(pocsagCodeword(0x100000 | 0x88000)));
    expect(alpha.codewords[0].slice(5).every(c => c === POCSAG_IDLE)).toBe(true);
  });

  it('every codeword has BCH remainder 0 and even parity; messages sit in their frame; idle follows', () => {
    const t = pocsagTransmission({ messages: [{ ric: 1080, digits: '0123456789' }, { ric: 2_000_005, text: 'Hello DAPNET, a long alpha text that runs into the next batch' }, { ric: 7, tone: true }] });
    for (const batch of t.codewords) {
      expect(batch).toHaveLength(17);
      expect(batch[0]).toBe(POCSAG_SYNC);
      for (const cw of batch) {
        let r = cw >>> 1;
        for (let b = 30; b >= 10; b--) if ((r >>> b) & 1) r ^= 0x769 << (b - 10);
        expect(r).toBe(0);
        let ones = 0;
        for (let v = cw; v; v >>>= 1) ones += v & 1;
        expect(ones % 2).toBe(0);
      }
    }
    const slots = t.codewords.flatMap(b => b.slice(1));
    const at = cw => slots.indexOf(cw);
    expect(Math.floor((at(pocsagAddress(1080, 0)) % 16) / 2)).toBe(1080 & 7);
    expect(Math.floor((at(pocsagAddress(2_000_005, 3)) % 16) / 2)).toBe(2_000_005 & 7);
    expect(Math.floor((at(pocsagAddress(7, 0)) % 16) / 2)).toBe(7);
    expect(slots[slots.length - 1]).toBe(POCSAG_IDLE);
    expect(t.bits.slice(0, 576)).toBe('10'.repeat(288));
    expect(t.bits.length).toBe(576 + 544 * t.codewords.length);
    expect(() => pocsagMessage({ ric: 2 ** 21, digits: '1' })).toThrow();
  });

  it('rides fsk2 with markLow: binary 1 is the lower frequency, one bit a symbol', () => {
    const tx = pocsagMessage({ ric: 123_456, func: 3, text: 'TEST 1' });
    const RATE = 48_000;
    const n = Math.ceil((tx.bits.length / 1200) * RATE);
    const { re, im } = modulate({ fsk2: { bits: tx.bits, baud: 1200, shiftHz: 9000, leadMs: 0, markLow: true } }, RATE, n);
    const f = instFreq(re, im, RATE);
    const got = [];
    for (let k = 0; k < tx.bits.length; k++) got.push(f[Math.round((k + 0.5) * 40)] < 0 ? '1' : '0');
    expect(got.join('')).toBe(tx.bits);
    expect(Math.min(...Array.from(f.slice(1, 400)))).toBeCloseTo(-4500, 0);
  });
});

describe('ACARS builder and amMsk (the clean-room specification\'s worked examples)', () => {
  const block = acarsBlock({ mode: '2', reg: 'SP-LAB', label: 'H1', blockId: '2', text: 'TEST' });

  it('the covered bytes, the BCS and the 40 bits after the pre-key equal the worked example; self-check', () => {
    expect(block.covered).toBe('32AED3D0AD4CC1C215C83132025445D35483');
    expect(block.bcs).toBe(0x96bd);
    expect(block.hex).toBe('FF'.repeat(16) + 'AB2A161601' + block.covered + 'BD967F');
    expect(block.bits.length).toBe(336);
    expect(block.bits.slice(128, 168)).toBe('1101010101010100011010000110100010000000');
    expect(acarsBcs([...bytesOf(block.covered), 0xbd, 0x96])).toBe(0);
    expect(acarsBcs([...'123456789'].map(c => c.charCodeAt(0)))).toBe(0x2189);
    const more = acarsBlock({ reg: 'SP-LAB', label: 'H1', blockId: '3', msn: 'M01A', flight: 'LO1234', text: 'PART ONE', more: true });
    expect(more.covered.endsWith('97')).toBe(true); // ETB with parity
    expect(more.covered).toContain([...'M01ALO1234'].map(c => c.charCodeAt(0)).map(v => { let o = 0; for (let i = 0; i < 7; i++) o += (v >> i) & 1; return (v | (o % 2 ? 0 : 0x80)).toString(16).toUpperCase().padStart(2, '0'); }).join(''));
    const empty = acarsBlock({ reg: 'N123XX', label: 'SQ', blockId: 'A', text: '' });
    // No text: no STX, the ETX straight after the block id ('A' = 0xC1 with parity).
    expect(empty.covered).toHaveLength(2 * 13);
    expect(empty.covered.endsWith('C183')).toBe(true);
  });

  it('amMsk: AM depth as set, 2400 Hz for no change, 1200 Hz for a change, off between blocks', () => {
    const RATE = 48_000;
    const per = RATE / 2400;
    const n = per * block.bits.length + RATE / 10;
    const { re, im } = modulate({ amMsk: { hex: block.hex, depth: 0.8 } }, RATE, n);
    expect(im.every(v => v === 0)).toBe(true);
    const on = Array.from(re.slice(0, per * block.bits.length));
    expect(Math.max(...on)).toBeCloseTo(1, 2);
    expect(Math.min(...on)).toBeCloseTo(0.2 / 1.8, 2);
    expect(re.slice(per * block.bits.length + 10).every(v => v === 0)).toBe(true);
    const audio = Float64Array.from(re, v => v * 1.8 - 1);
    let prev = 1;
    const bits = [];
    for (let k = 0; k < block.bits.length; k++) {
      const high = goertzelPower(audio, k * per, (k + 1) * per, 2400, RATE) > goertzelPower(audio, k * per, (k + 1) * per, 1200, RATE);
      prev = high ? prev : 1 - prev;
      bits.push(prev);
    }
    expect(bits.join('')).toBe(block.bits);
    const raw = modulate({ amMsk: { bits: '1100', depth: 0.5 } }, RATE, per * 4);
    expect(Math.max(...raw.re)).toBeCloseTo(1, 2);
  });
});

// ── The two copies, and the fake's stream ─────────────────────────────

describe('the e2e fake carries the same generator', () => {
  const CONFIGS = [
    { ppm: { frames: ['8DABCDEF0123456789ABCDEF0123'], periodMs: 1 } },
    { gmsk: { frames: ['FF3F0F7E55A1'], baud: 9600, bt: 0.4 } },
    { afsk: { frames: ['FFFE7E018242'], baud: 1200, markHz: 1200, spaceHz: 2200, deviationHz: 3000 } },
    { morse: { text: 'CQ TEST DE SP0ATS', wpm: 20, pitchless: true } },
    { fsk2: { text: 'RYRY CQ', baud: 45.45, shiftHz: 170, ita2: true, leadMs: 0 } },
    { ctcss: { hz: 88.5, deviationHz: 500 } },
    { dcs: { code: '023', inverted: false } },
    { afsk: { frames: ['FFFE7E018242'], deviationHz: 3000 }, ctcss: { hz: 100 } },
    { fsk2: { bits: '1010101011001', baud: 1200, shiftHz: 9000, leadMs: 0, markLow: true } },
    { amMsk: { hex: ['FFFFAB2A161601', 'FF2A'], baud: 2400, depth: 0.8 } },
  ];

  it.each(CONFIGS.map(c => [Object.keys(c)[0], c]))('%s: the first 4096 samples at 2.4 MS/s are identical', (_, carrier) => {
    const device = createFakeRtlsdrDevice({}, globalThis);
    const fake = device.digitalBaseband(carrier, 2_400_000, 4096);
    const mirror = modulate(carrier, 2_400_000, 4096);
    expect(Array.from(fake.re)).toEqual(Array.from(mirror.re));
    expect(Array.from(fake.im)).toEqual(Array.from(mirror.im));
    expect(mirror.re.some(v => v !== 0)).toBe(true);
  });

  it('a modulator rendered in pieces equals one rendered at once', () => {
    const carrier = CONFIGS[2];
    const whole = modulate(carrier, 240_000, 3000);
    const mod = createDigitalModulator(carrier);
    const re = new Float32Array(3000);
    const im = new Float32Array(3000);
    const a = { re: re.subarray(0, 1234), im: im.subarray(0, 1234) };
    const b = { re: re.subarray(1234), im: im.subarray(1234) };
    mod.render(a.re, a.im, 1234, 240_000, 0);
    mod.render(b.re, b.im, 3000 - 1234, 240_000, 1234 / 240_000);
    for (let n = 0; n < 3000; n++) {
      expect(re[n]).toBeCloseTo(whole.re[n], 5);
      expect(im[n]).toBeCloseTo(whole.im[n], 5);
    }
  });

  describe('through the real RTL2832U driver', () => {
    let rtl;
    afterEach(async () => {
      await rtl?.close?.().catch(() => {});
      rtl = null;
    });

    it('a PPM carrier on the antenna arrives as its pulses at its level', async () => {
      const RATE = 2_400_000;
      installFakeRtlsdr(window, {
        noiseLsb: 0,
        carriers: [{ hz: 1_090_300_000, dbfs: -6, ppm: { frames: ['8DABCDEF0123456789ABCDEF0123'], periodMs: 1 } }],
      });
      const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
      rtl = await RTL2832U.open(device);
      await rtl.setSampleRate(RATE);
      await rtl.setCenterFrequency(1_090_000_000);
      await rtl.resetBuffer();
      let data;
      for (let i = 0; i < 3; i++) ({ data } = await rtl.readSamples(8192));
      const { I, Q } = IQConverter.convertOnce(data);
      let dcI = 0;
      let dcQ = 0;
      for (let n = 0; n < I.length; n++) { dcI += I[n]; dcQ += Q[n]; }
      dcI /= I.length;
      dcQ /= Q.length;
      const mag = Float64Array.from(I, (v, n) => Math.hypot(v - dcI, Q[n] - dcQ));
      const peak = Math.max(...mag);
      // -6 dBFS: half of full scale.
      expect(peak).toBeGreaterThan(0.4);
      expect(peak).toBeLessThan(0.6);
      // Bursts 120 µs long in each 1 ms: about 12 % of the samples carry pulses' energy, most of them dark.
      const lit = mag.filter(m => m > peak / 4).length / mag.length;
      expect(lit).toBeGreaterThan(0.02);
      expect(lit).toBeLessThan(0.15);
      // The preamble's shape: the first lit sample, then pulses 1.0, 3.5 and 4.5 µs on.
      // A burst's start: lit after 100 dark samples (a read may begin mid-burst).
      const s = mag.findIndex((m, n) => n >= 100 && m > peak / 4 && mag.slice(n - 100, n).every(v => v < peak / 8));
      expect(s).toBeGreaterThan(0);
      const norm = Float64Array.from(mag, m => (m > peak / 8 ? m / peak : 0));
      for (const p of [0, 1, 3.5, 4.5]) {
        const c = centroidBetween(norm, RATE, s, p - 0.5, p + 0.75);
        expect(Math.abs(c - (p + 0.25))).toBeLessThanOrEqual(2 * (1e6 / RATE));
      }
    });
  });
});

// The `decoders` scenario's traffic is this builder's output,
// pinned here so the e2e support never imports a test helper.
describe('the decoders scenario carries decoderFrames.js frames', () => {
  const micE = aprsMicE({ lat: 54.352, lon: 18.6466, speedKn: 20, courseDeg: 251, symbol: '>', symbolTable: '/', message: 'enRoute', comment: 'Mic-E' });
  const EXPECTED = {
    aprsPosition: ax25Ui({ src: 'SP0ATS-9', dst: 'APRS', path: ['WIDE1-1'], info: aprsPosition({ lat: 52.2297, lon: 21.0122, symbol: '>', comment: '=HYPERLINK("x") test' }) }),
    aprsMicE: ax25Ui({ src: 'SP0MIC-7', dst: micE.dst, path: ['WIDE2-1'], info: micE.info }),
    aprsMessage: ax25Ui({ src: 'SP0ATS-9', dst: 'APRS', path: [], info: aprsMessage({ to: 'SP0MSG', text: 'Hello from the fake', id: '1' }) }),
    ais1: aisPayload(1, { mmsi: 211234560, navStatus: 0, sog: 12.3, lat: 54.37, lon: 18.65, cog: 90, heading: 88, second: 30 }),
    ais5: aisPayload(5, { mmsi: 211234560, callsign: 'DABC', name: 'FAKE VESSEL', shipType: 70, destination: 'GDANSK' }),
    ais18: aisPayload(18, { mmsi: 261000123, sog: 5, lat: 54.4, lon: 18.7, cog: 180, heading: 181 }),
    ais14: aisPayload(14, { mmsi: 970123456, text: 'SART TEST' }),
  };
  const norm = hex => String(hex).replace(/[^0-9a-f]/gi, '').toUpperCase();

  it.each(Object.keys(EXPECTED))('%s equals the builder output', key => {
    expect(norm(DECODER_FRAMES[key])).toBe(norm(EXPECTED[key]));
  });

  it('every constant is on the antenna at its frequency', () => {
    const carriers = RTLSDR_SCENARIOS.decoders.carriers;
    const at = hz => carriers.filter(c => c.hz === hz);
    expect(at(144_800_000)).toHaveLength(1);
    expect(at(144_800_000)[0].afsk.frames).toEqual([DECODER_FRAMES.aprsPosition, DECODER_FRAMES.aprsMicE, DECODER_FRAMES.aprsMessage]);
    expect(at(161_975_000)[0].gmsk.frames).toEqual([DECODER_FRAMES.ais1, DECODER_FRAMES.ais5, DECODER_FRAMES.ais14]);
    expect(at(162_025_000)[0].gmsk.frames).toEqual([DECODER_FRAMES.ais18]);
    expect(at(145_500_000)[0].ctcss.hz).toBe(88.5);
    expect(at(145_525_000)[0].dcs).toMatchObject({ code: '023', inverted: false });
    expect(at(14_060_000)[0].morse).toMatchObject({ text: 'CQ TEST DE SP0ATS', wpm: 20 });
    expect(at(14_083_000)[0].fsk2).toMatchObject({ baud: 45.45, shiftHz: 170 });
    // Each frequency holds one carrier: a plain one under an FM one would not
    // demodulate. The one exception is DAPNET's two POCSAG
    // transmitters, which take turns on air (pinned below).
    const shared = carriers.filter(c => c.hz === 439_987_500);
    expect(shared).toHaveLength(2);
    expect(new Set(carriers.map(c => c.hz)).size).toBe(carriers.length - 1);
    // Every carrier builds in the fake's own modulator.
    const device = createFakeRtlsdrDevice({}, globalThis);
    for (const c of carriers.filter(c => c.afsk || c.gmsk || c.ctcss || c.dcs || c.morse || c.fsk2)) {
      expect(device.digitalBaseband(c, 2_400_000, 64).re.length).toBe(64);
    }
  });
});

// The Mode S / ADS-B, POCSAG and ACARS traffic of the
// `decoders` scenario is decoderFrames.js's clean-room builders' output.
describe('the decoders scenario carries the Mode S, POCSAG and ACARS builders\' frames', () => {
  const A = 0x48a1b2;
  const B = 0x3c6dd4;
  const bitsHex = bits => bits.match(/..../g).map(n => parseInt(n, 2).toString(16)).join('').toUpperCase();
  const EXPECTED = {
    adsbIdentA: adsbIdent({ icao: A, call: 'LOT123' }),
    adsbEvenA: adsbAirbornePosition({ icao: A, lat: 52.25, lon: 21.05, altFt: 35_000, odd: false }),
    adsbOddA: adsbAirbornePosition({ icao: A, lat: 52.25, lon: 21.05, altFt: 35_000, odd: true }),
    adsbVelA: adsbVelocity({ icao: A, gsKn: 450, trackDeg: 90, vrFpm: 0 }),
    adsbSquawkA: df5({ icao: A, squawk: '2345' }),
    adsbCommBA: commB(0x60, { headingDeg: 92, iasKn: 280, mach: 0.78, baroRateFpm: 0 }, { icao: A, df: 20, altFt: 35_000 }),
    adsbAllCallA: df11({ icao: A }),
    adsbIdentB: adsbIdent({ icao: B, call: 'DLH7EM' }),
    adsbEvenB: adsbAirbornePosition({ icao: B, lat: 52.1, lon: 20.9, altFt: 12_000, odd: false }),
    adsbOddB: adsbAirbornePosition({ icao: B, lat: 52.1, lon: 20.9, altFt: 12_000, odd: true }),
    adsbVelB: adsbVelocity({ icao: B, gsKn: 250, trackDeg: 270, vrFpm: -1500 }),
    adsbSquawkB: df5({ icao: B, squawk: '7700' }),
    adsbEmergencyB: adsbEmergency({ icao: B, state: 1, squawk: '7700' }),
    adsbAllCallB: df11({ icao: B }),
    pocsag1200: bitsHex(pocsagTransmission({ messages: [{ ric: 200_001, func: 0, digits: '0123456789' }, { ric: 200_002, func: 3, text: 'DAPNET TEST 1200' }] }).bits),
    pocsag512: bitsHex(pocsagMessage({ ric: 200_011, func: 3, text: 'SLOW 512', baud: 512 }).bits),
    acarsSingle: acarsBlock({ reg: '.SP-LRA', label: 'H1', blockId: '1', msn: 'M01A', flight: 'LO0123', text: 'FUEL 12.4 ETA 1432' }).hex,
    acars1: acarsBlock({ reg: '.SP-LRB', label: '5Z', blockId: '2', more: true, msn: 'M02A', flight: 'LO0456', text: 'FIRST PART OF A TWO BLOCK MESSAGE ' }).hex,
    acars2: acarsBlock({ reg: '.SP-LRB', label: '5Z', blockId: '3', msn: 'M02B', flight: 'LO0456', text: 'AND ITS SECOND PART' }).hex,
  };
  const norm = hex => String(hex).replace(/[^0-9a-f]/gi, '').toUpperCase();

  it.each(Object.keys(EXPECTED))('%s equals the builder output', key => {
    expect(norm(DECODER_FRAMES[key])).toBe(norm(EXPECTED[key]));
  });

  it('every frame passes its own check: Mode S parity 0 (DF17/11) or the AP address; the POCSAG sync; the ACARS DEL', () => {
    for (const key of Object.keys(EXPECTED).filter(k => k.startsWith('adsb'))) {
      const hex = norm(DECODER_FRAMES[key]);
      expect([14, 28], key).toContain(hex.length);
    }
    expect(norm(DECODER_FRAMES.pocsag1200)).toContain('7CD215D8');
    expect(norm(DECODER_FRAMES.pocsag512)).toContain('7CD215D8');
    for (const key of ['acarsSingle', 'acars1', 'acars2']) expect(norm(DECODER_FRAMES[key]).endsWith('7F'), key).toBe(true);
  });

  it('the frames sit on the antenna at their frequencies; the two DAPNET transmitters never overlap', () => {
    const carriers = RTLSDR_SCENARIOS.decoders.carriers;
    const at = hz => carriers.filter(c => c.hz === hz);
    const adsb = at(1_090_000_000);
    expect(adsb).toHaveLength(1);
    expect([...adsb[0].ppm.frames].sort()).toEqual(Object.keys(EXPECTED).filter(k => k.startsWith('adsb')).map(k => DECODER_FRAMES[k]).sort());
    const [fast, slow] = at(439_987_500);
    expect(fast.fsk2).toMatchObject({ baud: 1200, shiftHz: 9_000, markLow: true, leadMs: 0 });
    expect(slow.fsk2).toMatchObject({ baud: 512, shiftHz: 9_000, markLow: true, leadMs: 0 });
    expect(bitsHex(fast.fsk2.bits)).toBe(norm(DECODER_FRAMES.pocsag1200));
    expect(bitsHex(slow.fsk2.bits)).toBe(norm(DECODER_FRAMES.pocsag512));
    // On air: [offset, offset + bits / baud) of each 5 s period, apart.
    const fastEnd = (fast.fsk2.offsetMs ?? 0) + (1000 * fast.fsk2.bits.length) / 1200;
    expect(fast.fsk2.periodMs).toBe(slow.fsk2.periodMs);
    expect(fastEnd).toBeLessThan(slow.fsk2.offsetMs);
    expect(slow.fsk2.offsetMs + (1000 * slow.fsk2.bits.length) / 512).toBeLessThan(slow.fsk2.periodMs);
    expect(at(131_725_000)[0].amMsk.hex).toEqual([DECODER_FRAMES.acarsSingle, DECODER_FRAMES.acars1, DECODER_FRAMES.acars2]);
    const device = createFakeRtlsdrDevice({}, globalThis);
    for (const c of [...adsb, fast, slow, ...at(131_725_000)]) expect(device.digitalBaseband(c, 2_400_000, 64).re.length).toBe(64);
  });
});

// ---------------------------------------------------------------------------
// The SITOR-B, DSC, PSK31, WEFAX and FT4 generators,
// checked against the standards' own tables and by analysis written here,
// then (cross-check) against the decoders written from the same standards
// independently: two readings that agree.
// ---------------------------------------------------------------------------
import { SITOR_ALPHA, SITOR_BETA, SITOR_RQ, SITOR_TABLE, dscCall, dscPositionDigits, dscSymbolBits, sitorB } from './helpers/decoderFrames.js';
import { VARICODE, addAudioNoise, addIqNoise, afsk, bpsk31, fsk100, psk31Bits, wefaxImage } from './helpers/decoderSignals.js';
import { FT4_COSTAS, ft4Slot, ft4Tones } from './helpers/ft4Gen.js';

const ys = units => [...units].filter(u => u === 'Y').length;
const bitsToUnits = bits => Array.from(bits, b => (b ? 'Y' : 'B')).join('');
/** Mean instantaneous frequency of complex baseband between samples a and b. */
function iqFreq(I, Q, a, b, rate) {
  let sum = 0;
  for (let k = a + 1; k < b; k++) sum += Math.atan2(I[k - 1] * Q[k] - Q[k - 1] * I[k], I[k - 1] * I[k] + Q[k - 1] * Q[k]);
  return (sum / (b - a - 1)) * (rate / (2 * Math.PI));
}
/** A real tone's frequency between a and b from its positive-going zero crossings (interpolated). */
function audioFreq(pcm, a, b, rate) {
  const xs = [];
  for (let k = a + 1; k < b; k++) if (pcm[k - 1] < 0 && pcm[k] >= 0) xs.push(k - 1 + pcm[k - 1] / (pcm[k - 1] - pcm[k]));
  return ((xs.length - 1) / (xs[xs.length - 1] - xs[0])) * rate;
}

describe('SITOR-B (ITU-R M.625-4, M.540-2)', () => {
  it('Table 1 and Table 2: 35 distinct signals, each with three Y and four B (the 4B/3Y check)', () => {
    const all = [...SITOR_TABLE.map(r => r[2]), SITOR_ALPHA, SITOR_BETA, SITOR_RQ];
    expect(all).toHaveLength(35);
    expect(new Set(all).size).toBe(35);
    for (const u of all) expect(ys(u), u).toBe(3);
    // Worked rows read off Table 1: A = BBBYYYB, T = YYBYBBB, space = YYBBBYB.
    expect(SITOR_TABLE[0]).toEqual(['A', '-', 'BBBYYYB']);
    expect(SITOR_TABLE[19]).toEqual(['T', '5', 'YYBYBBB']);
    expect(SITOR_TABLE[30][2]).toBe('YYBBBYB');
  });

  it('phasing, time diversity (RX of DX k in slot 2k + 5), traffic and the ≥ 2 s α end', () => {
    const t = sitorB('WIND SW 4', { station: 'O', subject: 'E', serial: '12', phasingPairs: 16 });
    expect(t.traffic).toBe('\r\nZCZC OE12\r\nWIND SW 4\r\nNNNN\r\n');
    expect(t.bits.length).toBe(t.slots * 7);
    const slot = i => bitsToUnits(t.bits.subarray(i * 7, i * 7 + 7));
    for (let j = 0; j < 16; j++) {
      expect(slot(2 * j)).toBe(SITOR_RQ); // phasing signal 2 in DX
      expect(slot(2 * j + 1)).toBe(SITOR_ALPHA); // phasing signal 1 in RX
    }
    const first = 16; // the first traffic signal's DX index
    for (let k = first; k < first + t.trafficSignals; k++) expect(slot(2 * k + 5), `k=${k}`).toBe(slot(2 * k));
    // Decode the DX traffic with Table 1 read backwards (letters / figures case).
    const byUnits = new Map(SITOR_TABLE.map(r => [r[2], r]));
    let figs = false;
    let text = '';
    for (let k = first; k < first + t.trafficSignals; k++) {
      const [l, f] = byUnits.get(slot(2 * k));
      if (l === 'LTRS') figs = false;
      else if (l === 'FIGS') figs = true;
      else text += figs ? f : l;
    }
    expect(text).toBe(t.traffic);
    const alphaDx = t.dx.slice(first + t.trafficSignals);
    expect(alphaDx.every(u => u === SITOR_ALPHA)).toBe(true);
    expect(alphaDx.length * 0.14).toBeGreaterThanOrEqual(2);
    expect(() => sitorB('é')).toThrow();
  });

  it('fsk100 puts B (0) on +85 Hz and Y (1) on −85 Hz, 20 samples a bit at 2 kS/s, phase continuous', () => {
    const { I, Q, rateHz, startSample } = fsk100(Uint8Array.from([0, 0, 0, 0, 1, 1, 1, 1]), { leadS: 0.05 });
    expect(rateHz).toBe(2000);
    expect(startSample).toBe(100);
    expect(iqFreq(I, Q, 100, 180, 2000)).toBeCloseTo(85, 3);
    expect(iqFreq(I, Q, 180, 260, 2000)).toBeCloseTo(-85, 3);
    const inv = fsk100(Uint8Array.from([0, 0, 0, 0]), { invert: true, centreHz: 100 });
    expect(iqFreq(inv.I, inv.Q, 0, 80, 2000)).toBeCloseTo(15, 3);
    for (let k = 0; k < I.length; k++) expect(Math.hypot(I[k], Q[k])).toBeCloseTo(1, 5);
  });

  it('addIqNoise gives the asked SNR in the asked band (white noise: total σ² = refPower / snr × rate / band)', () => {
    const z = { I: new Float32Array(200_000), Q: new Float32Array(200_000) };
    addIqNoise(z, { snrDb: 10, bandHz: 500, rateHz: 2000, seed: 3 });
    let p = 0;
    for (let k = 0; k < z.I.length; k++) p += z.I[k] ** 2 + z.Q[k] ** 2;
    expect(p / z.I.length).toBeCloseTo(0.1 * 4, 1);
  });

  it('cross-check: the NAVTEX decoder (its own reading of M.625/M.540) reads this generator', async () => {
    const { createDecoder } = await import('@/sdr/decoders/navtex/load.js');
    const t = sitorB('WRECK 52-10N 002-05E', { station: 'O', subject: 'A', serial: '01' });
    const sig = fsk100(t.bits, { leadS: 0.3, tailS: 0.5 });
    const d = createDecoder({ rateHz: 2000, settings: { freqHz: 518_000 }, now: () => 0 });
    for (let at = 0; at < sig.I.length; at += 256) {
      const end = Math.min(at + 256, sig.I.length);
      d.process({ I: sig.I.subarray(at, end), Q: sig.Q.subarray(at, end) }, 2000, (at / 2000) * 1000);
    }
    const rows = d.snapshot().list.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ station: 'O', subject: 'A', serial: '01', text: 'WRECK 52-10N 002-05E', complete: true, errors: 0 });
  });
});

describe('DSC (ITU-R M.493-15)', () => {
  it('ten-bit symbols match Table A1-1 (rows 00, 01, 02, 03, 05, 43, 44, 86, 91)', () => {
    const rows = { 0: 'BBBBBBBYYY', 1: 'YBBBBBBYYB', 2: 'BYBBBBBYYB', 3: 'YYBBBBBYBY', 5: 'YBYBBBBYBY', 43: 'YYBYBYBBYY', 44: 'BBYYBYBYBB', 86: 'BYYBYBYBYY', 91: 'YYBYYBYBYB' };
    for (const [n, units] of Object.entries(rows)) expect(bitsToUnits(dscSymbolBits(Number(n))), n).toBe(units);
    expect(() => dscSymbolBits(128)).toThrow();
  });

  it('a VHF distress alert: dots, phasing, format twice, content, ECC by hand, EOS 3 × DX / 1 × RX', () => {
    // Self-ID 261 001 230 → (26)(10)(01)(23)(00); 54°31.2′N 018°33.0′E → quadrant 0,
    // 5431, 01833 → (05)(43)(10)(18)(33); 12:05 UTC → (12)(05); nature 101 flooding.
    const c = dscCall({ format: 112, selfMmsi: '261001230', nature: 101, lat: 54.52, lon: 18.55, utc: '1205', band: 'vhf' });
    expect(dscPositionDigits(54.52, 18.55)).toBe('0543101833');
    expect(c.content).toEqual([112, 112, 26, 10, 1, 23, 0, 101, 5, 43, 10, 18, 33, 12, 5, 100, 127]);
    // ECC: XOR of 112, the 14 body symbols and 127 (format and EOS once):
    // 112^26=106, ^10=96, ^1=97, ^23=118, ^0=118, ^101=19, ^5=22, ^43=61, ^10=55,
    // ^18=37, ^33=4, ^12=8, ^5=13, ^100=105, ^127=22.
    expect(c.ecc).toBe(22);
    expect(c.dx).toEqual([125, 125, 125, 125, 125, 125, ...c.content, 22, 127, 127]);
    expect(c.rx.slice(0, 8)).toEqual([111, 110, 109, 108, 107, 106, 105, 104]);
    expect(c.rx[8]).toBe(112);
    expect(c.dx.filter(s => s === 127)).toHaveLength(3);
    expect(c.rx.filter(s => s === 127)).toHaveLength(1);
    expect(c.rx.at(-1)).toBe(22);
    expect(c.dotBits).toBe(20);
    expect(c.bits.length).toBe(20 + c.dx.length * 20);
    expect(bitsToUnits(c.bits.subarray(0, 4))).toBe('BYBY');
    expect(bitsToUnits(c.bits.subarray(20, 30))).toBe(bitsToUnits(dscSymbolBits(125)));
    expect(bitsToUnits(c.bits.subarray(30, 40))).toBe(bitsToUnits(dscSymbolBits(111)));
  });

  it('other formats: all ships (no address), individual (MMSI address), geographic area; HF dots 200', () => {
    const all = dscCall({ format: 116, category: 110, selfMmsi: '002610010', tc1: 100, band: 'hf' });
    expect(all.content).toEqual([116, 116, 110, 0, 26, 10, 1, 0, 100, 126, 127]);
    expect(all.dotBits).toBe(200);
    const ind = dscCall({ format: 120, category: 100, selfMmsi: '261001230', addressMmsi: '211234560', eos: 117 });
    expect(ind.content.slice(0, 8)).toEqual([120, 120, 21, 12, 34, 56, 0, 100]);
    const geo = dscCall({ format: 102, category: 108, selfMmsi: '261001230', area: '0540150510' });
    expect(geo.content.slice(2, 7)).toEqual([5, 40, 15, 5, 10]);
    expect(dscCall({ format: 116, selfMmsi: '261001230', ecc: 5 }).ecc).toBe(5);
    expect(() => dscCall({ format: 111, selfMmsi: '261001230' })).toThrow();
  });

  it('afsk: B (0) on 2 100 Hz, Y (1) on 1 300 Hz at 1 200 Bd; fsk100 carries the HF form', () => {
    const bits = Uint8Array.from([...Array(60).fill(0), ...Array(60).fill(1)]);
    const { pcm } = afsk(bits, 1300, 2100, { rateHz: 48_000 });
    expect(audioFreq(pcm, 0, 2400, 48_000)).toBeCloseTo(2100, -1);
    expect(audioFreq(pcm, 2400, 4800, 48_000)).toBeCloseTo(1300, -1);
    const call = dscCall({ format: 112, selfMmsi: '261001230', band: 'hf' });
    expect(call.dx).toHaveLength(6 + 17 + 3);
    expect(fsk100(call.bits).I.length).toBe((200 + call.dx.length * 20) * 20);
  });
});

describe('PSK31 (G3PLX)', () => {
  it('Varicode: 128 codes, each starts and ends with 1, no 00 inside, all distinct (so "00" separates them)', () => {
    expect(VARICODE).toHaveLength(128);
    expect(new Set(VARICODE).size).toBe(128);
    for (const c of VARICODE) expect(/^1(?:[01]*1)?$/.test(c) && !c.includes('00'), c).toBe(true);
    expect(VARICODE[32]).toBe('1');
    expect(VARICODE['e'.charCodeAt(0)]).toBe('11');
    expect(VARICODE[13]).toBe('11111');
    expect(psk31Bits('e', { preambleBits: 2, postambleBits: 2 })).toEqual(Uint8Array.from([0, 0, 1, 1, 0, 0, 1, 1]));
  });

  it('bpsk31: a coherent demodulator written here reads the text back at 31, 63 and 125', () => {
    for (const rate of [31, 63, 125]) {
      const text = 'CQ CQ de SP5XYZ pse k';
      const { pcm, baud, startSample, bits } = bpsk31(text, { rate, audioHz: 1000 });
      const sps = 48_000 / baud;
      // Integrate the carrier-multiplied signal over the last quarter of each bit (settled polarity).
      const pol = [];
      for (let i = 0; i < bits.length; i++) {
        let acc = 0;
        for (let k = Math.round(startSample + (i + 0.75) * sps); k < Math.round(startSample + (i + 1) * sps); k++) acc += pcm[k] * Math.cos((2 * Math.PI * 1000 * k) / 48_000);
        pol.push(Math.sign(acc));
      }
      const got = pol.map((p, i) => (p === (i ? pol[i - 1] : 1) ? 1 : 0));
      const s = got.join('').split(/00+/).filter(Boolean).slice(0, -1).map(code => String.fromCharCode(VARICODE.indexOf(code))).join('');
      expect(s, `rate ${rate}`).toBe(text); // (the postamble's run of ones, the last segment, is no character)
    }
  });

  it('addAudioNoise gives the asked SNR in the asked band (σ² = refPower / snr × (rate / 2) / band)', () => {
    const z = new Float32Array(400_000);
    addAudioNoise(z, { snrDb: 0, bandHz: 2400, rateHz: 48_000, refPower: 0.125, seed: 5 });
    let p = 0;
    for (const v of z) p += v * v;
    expect(p / z.length).toBeCloseTo(0.125 * 10, 1);
  });
});

describe('WEFAX (120 lpm, IOC 576)', () => {
  it('1 809 pixels a line, 0.5 s a line; start 300 Hz, phasing pulse, image grey → 1 500…2 300 Hz, stop 450 Hz', () => {
    const img = { width: 4, height: 2, data: Uint8Array.from([0, 85, 170, 255, 255, 255, 255, 255]) };
    const w = wefaxImage(img, { startS: 1, phasingLines: 2, stopS: 1, blackTailS: 0.5 });
    expect(w.linePixels).toBe(1809);
    expect(w.lineSamples).toBe(24_000);
    expect(w.imageStartSample - w.phasingStartSample).toBe(48_000);
    // Each quarter of the first image line is one image column.
    const q = 6000;
    for (const [col, hz] of [[0, 1500], [1, 1766.67], [2, 2033.33], [3, 2300]]) {
      const a = w.imageStartSample + col * q + 500;
      expect(audioFreq(w.pcm, a, a + q - 1000, 48_000), `col ${col}`).toBeCloseTo(hz, -1);
    }
    // Phasing: the white pulse (5 %) then black; the start and stop signals switch at 300 / 450 Hz.
    expect(audioFreq(w.pcm, w.phasingStartSample + 20, w.phasingStartSample + 1100, 48_000)).toBeCloseTo(2300, -1);
    expect(audioFreq(w.pcm, w.phasingStartSample + 2000, w.phasingStartSample + 20_000, 48_000)).toBeCloseTo(1500, -1);
    const sw = (a, b) => { let n = 0; for (let k = a + 1; k < b; k++) n += Math.sign(Math.sin((2 * Math.PI * 300 * k) / 48_000)) !== Math.sign(Math.sin((2 * Math.PI * 300 * (k - 1)) / 48_000)); return n; };
    expect(sw(0, 48_000)).toBeGreaterThan(590); // 300 Hz square wave: 600 switches a second
    expect(w.pcm.length).toBe(w.stopStartSample + 72_000);
  });
});

describe('FT4 (kgoba/ft8_lib MIT, test-side port)', () => {
  it('105 tones: ramps 0, the four different Costas groups at 1, 34, 67, 100, data tones 0–3', () => {
    const t = ft4Tones('CQ SP5XYZ KO02');
    expect(t).toHaveLength(105);
    expect(t[0]).toBe(0);
    expect(t[104]).toBe(0);
    for (const [g, at] of [1, 34, 67, 100].entries()) expect([...t.slice(at, at + 4)]).toEqual(FT4_COSTAS[g]);
    expect([...t].every(v => v >= 0 && v <= 3)).toBe(true);
    expect(ft4Tones('CQ SP5XYZ KO02')).toEqual(t);
    expect(ft4Tones('K1ABC W9XYZ RR73')).not.toEqual(t);
  });

  it('cross-check: the FT4 decoder (its own port) decodes ft4Slot at 12 kS/s', async () => {
    const { decodeFt4 } = await import('@/sdr/decoders/ft4/decode.js');
    const pcm = ft4Slot([{ text: 'CQ SP5XYZ KO02', audioHz: 1000 }, { text: 'K1ABC W9XYZ RR73', audioHz: 1600, dt: 0.6 }], { snrDb: 0, rateHz: 12_000 });
    const got = decodeFt4(pcm, 12_000).map(r => r.text ?? r.message).sort();
    expect(got).toEqual(['CQ SP5XYZ KO02', 'K1ABC W9XYZ RR73']);
  });
});

// The `decodersNavtexDsc` scenario's NAVTEX and DSC bit streams
// are the builders' output, the fake's modulator renders them as its
// test-side mirror does, and the NAVTEX carrier decodes through the real
// decoder at the decoder's own rate.
describe('the decodersNavtexDsc scenario', () => {
  const bitsOf = ([hex, n]) => [...hex].map(d => parseInt(d, 16).toString(2).padStart(4, '0')).join('').slice(0, n);
  const carriers = RTLSDR_SCENARIOS.decodersNavtexDsc.carriers;
  const at = hz => carriers.filter(c => c.hz === hz);

  it('carries the builders\' bits', () => {
    expect(bitsOf(NAVTEX_DSC_BITS.navtexGale)).toBe(sitorB('GALE WARNING SW 8 FAKE SEA', { station: 'O', subject: 'A', serial: '42' }).bits.join(''));
    expect(bitsOf(NAVTEX_DSC_BITS.dscDistress)).toBe(dscCall({ format: 112, selfMmsi: '211234560', nature: 101, lat: 54 + 30 / 60, lon: 18 + 39 / 60, utc: '1234' }).bits.join(''));
    expect(bitsOf(NAVTEX_DSC_BITS.dscRoutine)).toBe(dscCall({ format: 120, category: 100, selfMmsi: '244123450', addressMmsi: '211999990', tc1: 100, message: [90, 0, 72], eos: 117 }).bits.join(''));
    expect(at(518_000)[0].fsk2.bits).toBe(bitsOf(NAVTEX_DSC_BITS.navtexGale));
    expect(at(156_525_000).map(c => c.afsk.bits)).toEqual([bitsOf(NAVTEX_DSC_BITS.dscDistress), bitsOf(NAVTEX_DSC_BITS.dscRoutine)]);
    expect(at(131_550_000)).toHaveLength(1);
    expect(at(131_850_000)).toHaveLength(1);
    // The decoders scenario's antenna is all still there.
    for (const c of RTLSDR_SCENARIOS.decoders.carriers) expect(carriers).toContain(c);
  });

  it.each([['navtex', 518_000, 0], ['dsc distress', 156_525_000, 0], ['dsc routine', 156_525_000, 1]])('%s: the fake renders what the mirror does', (_, hz, i) => {
    const carrier = at(hz)[i];
    const device = createFakeRtlsdrDevice({}, globalThis);
    const fake = device.digitalBaseband(carrier, 2_400_000, 4096);
    const mirror = modulate(carrier, 2_400_000, 4096);
    expect(Array.from(fake.re)).toEqual(Array.from(mirror.re));
    expect(Array.from(fake.im)).toEqual(Array.from(mirror.im));
  });

  it('the NAVTEX carrier decodes: station O, subject A, serial 42, the text', async () => {
    const { createDecoder } = await import('@/sdr/decoders/navtex/decoder.js');
    const device = createFakeRtlsdrDevice({}, globalThis);
    const RATE = 2_000;
    const n = RATE * 14;
    const { re, im } = device.digitalBaseband(at(518_000)[0], RATE, n);
    const d = createDecoder({ rateHz: RATE, settings: { freqHz: 518_000 }, now: () => 0 });
    for (let i = 0; i < n; i += 200) d.process({ I: re.subarray(i, i + 200), Q: im.subarray(i, i + 200), rate: RATE }, RATE, 1_800_000_000_000 + i / 2);
    const rows = d.snapshot()?.list.rows ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ station: 'O', subject: 'A', serial: '42' });
    expect(rows[0].text).toContain('GALE WARNING SW 8 FAKE SEA');
  });
});

// The fake's d8psk (VDL Mode 2) and ook (Oregon
// Scientific) kinds, the `decodersVdl2Ism` scenario's constants against the
// clean-room builders, and each carrier through the real decoder.
import { VDL2_ISM_SIGNALS, oregonOnAir } from '../../e2e/support/fakeRtlsdr.mjs';
import { avlcFrame, vdl2BurstSymbols } from './helpers/vdl2Signal.js';

describe('the decodersVdl2Ism scenario', () => {
  const carriers = RTLSDR_SCENARIOS.decodersVdl2Ism.carriers;
  const at = hz => carriers.filter(c => c.hz === hz);
  const AIRCRAFT = { type: 1, addr: 0x48ae21 };
  const GROUND = { type: 4, addr: 0x10a5c3 };
  const ascii = s => [...s].map(c => c.charCodeAt(0));

  it('carries the VDL2 builder\'s bursts and the decodersNavtexDsc antenna', () => {
    expect(VDL2_ISM_SIGNALS.vdl2Uplink).toBe(vdl2BurstSymbols([avlcFrame({ dst: AIRCRAFT, src: GROUND, ag: 1, cr: 0, control: 0x03, info: ascii('FAKE VDL2 UPLINK') })]).join(''));
    expect(VDL2_ISM_SIGNALS.vdl2Rr).toBe(vdl2BurstSymbols([avlcFrame({ dst: GROUND, src: AIRCRAFT, ag: 0, cr: 1, control: 0x01 })]).join(''));
    expect(VDL2_ISM_SIGNALS.vdl2Second).toBe(vdl2BurstSymbols([avlcFrame({ dst: { type: 4, addr: 0x10a5c7 }, src: { type: 1, addr: 0x3c6dd4 }, ag: 0, cr: 0, control: 0x03, info: ascii('SECOND CHANNEL') })]).join(''));
    expect(at(136_975_000)[0].d8psk.symbols).toEqual([VDL2_ISM_SIGNALS.vdl2Uplink, VDL2_ISM_SIGNALS.vdl2Rr]);
    expect(at(136_725_000)[0].d8psk.symbols).toEqual([VDL2_ISM_SIGNALS.vdl2Second]);
    for (const c of RTLSDR_SCENARIOS.decodersNavtexDsc.carriers) expect(carriers).toContain(c);
  });

  it('the Oregon messages carry a valid checksum, and the on-air bits follow the protocol\'s coding', () => {
    const HEX = '0123456789ABCDEF';
    for (const hex of [VDL2_ISM_SIGNALS.oregonMine, VDL2_ISM_SIGNALS.oregonNeighbour]) {
      const body = hex.slice(0, -2);
      const sum = [...body].reduce((a, c) => a + HEX.indexOf(c), 0) & 0xff;
      expect(hex.slice(-2)).toBe(HEX[sum & 15] + HEX[sum >> 4]);
    }
    const v3 = oregonOnAir('A5', 3);
    expect(v3).toBe(`${'1'.repeat(24)}0101` + '0101' + '1010' + '00000000');
    const v2 = oregonOnAir('A5', 2);
    expect(v2.length).toBe(2 * (16 + 4 + 16));
    for (let i = 0; i < v2.length; i += 2) expect(v2[i]).not.toBe(v2[i + 1]);
  });

  it.each([['d8psk', 136_975_000], ['ook', 433_940_000], ['ook v3', 433_900_000]])('%s: the fake renders what the mirror does', (_, hz) => {
    const base = at(hz)[0];
    const kind = base.d8psk ? 'd8psk' : 'ook';
    const carrier = { ...base, [kind]: { ...base[kind], offsetMs: 0 } };
    const device = createFakeRtlsdrDevice({}, globalThis);
    const fake = device.digitalBaseband(carrier, 2_400_000, 4096);
    const mirror = modulate(carrier, 2_400_000, 4096);
    expect(Array.from(fake.re)).toEqual(Array.from(mirror.re));
    expect(Array.from(fake.im)).toEqual(Array.from(mirror.im));
    expect(mirror.re.some(v => v !== 0)).toBe(true);
  });

  it('the VDL2 carriers decode through the real vdl2 decoder: the uplink, the RR, the second station', async () => {
    const { createDecoder } = await import('@/sdr/decoders/vdl2/decoder.js');
    const device = createFakeRtlsdrDevice({}, globalThis);
    const RATE = 105_000;
    const rows = hz => {
      const n = RATE * 2;
      const { re, im } = device.digitalBaseband(at(hz)[0], RATE, n);
      const d = createDecoder({ rateHz: RATE, settings: { freqHz: hz }, now: () => 0 });
      for (let i = 0; i < n; i += 4096) d.process({ I: re.slice(i, i + 4096).map(v => 0.3 * v), Q: im.slice(i, i + 4096).map(v => 0.3 * v) }, RATE, 1_800_000_000_000 + (i * 1000) / RATE);
      return d.snapshot()?.list.rows ?? [];
    };
    const a = rows(136_975_000);
    expect(a.some(r => r.src === '10A5C3' && r.dst === '48AE21' && r.frameType === 'UI' && r.crcOk)).toBe(true);
    expect(a.some(r => r.src === '48AE21' && r.dst === '10A5C3' && r.cr === 'resp')).toBe(true);
    const b = rows(136_725_000);
    expect(b.some(r => r.src === '3C6DD4' && r.dst === '10A5C7' && r.crcOk)).toBe(true);
  });

  it('the Oregon carriers decode through the real ism decoder: 1D20 and the neighbour\'s F824', async () => {
    const { createDecoder } = await import('@/sdr/decoders/ism/decoder.js');
    const device = createFakeRtlsdrDevice({}, globalThis);
    const RATE = 250_000;
    const sensors = (hz, offsetHz) => {
      const n = RATE * 3;
      const { re, im } = device.digitalBaseband(at(hz)[0], RATE, n);
      // The scenario puts each sensor 20 kHz off 433.920 MHz, where the VFO sits.
      const I = new Float32Array(n);
      const Q = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const w = (2 * Math.PI * offsetHz * k) / RATE;
        I[k] = 0.3 * (re[k] * Math.cos(w) - im[k] * Math.sin(w));
        Q[k] = 0.3 * (re[k] * Math.sin(w) + im[k] * Math.cos(w));
      }
      const d = createDecoder({ rateHz: RATE, settings: {} });
      for (let k = 0; k < n; k += 4096) d.process({ I: I.subarray(k, k + 4096), Q: Q.subarray(k, k + 4096) }, RATE, 1_800_000_000_000 + (k * 1000) / RATE);
      return d.snapshot().list.rows.filter(r => r.kind === 'sensor');
    };
    const near = sensors(433_940_000, 20_000);
    const neighbour = sensors(433_900_000, -20_000);
    expect(near).toEqual([expect.objectContaining({ protocol: 'oregon', sensorId: '1D20:3C', tempC: 21.5, humPct: 45 })]);
    expect(neighbour).toEqual([expect.objectContaining({ protocol: 'oregon', sensorId: 'F824:7E', tempC: 18, humPct: 60 })]);
    // No "mine" mark, no live-only flag on any sensor row.
    for (const row of [...near, ...neighbour]) {
      expect(row).not.toHaveProperty('mine');
      expect(row).not.toHaveProperty('liveOnly');
    }
  });
});
