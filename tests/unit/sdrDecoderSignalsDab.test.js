// App code (not a port).
// The DAB+ and DTMF generators, read back by
// readers written here from the standards, not from the generators:
//
// - aac960.js: a raw_data_block reader for the subset ISO/IEC 13818-7 /
//   14496-3 syntax the builder uses (Tables 15–18, 20, 26, 28; Huffman
//   Tables A.1 and A.2 transcribed again below), the AudioSpecificConfig
//   bytes of the WebCodecs spike's table, and a reference IMDCT (14496-3 4.6.18:
//   x_n = 2/N Σ spec[k] cos(2π/N (n + n0)(k + ½)), n0 = (N/2 + 1)/2, sine
//   window, overlap-add) that turns the parsed frames into audio: the tone
//   sits at (k + ½)·fs/N for N = 1920 and moves for N = 2048 (the premise);
// - dtmfGen.js: Goertzel powers at the Q.23 frequencies, twist, offsets,
//   durations, SNR; speechLike's level and band;
// - dabGen.js: see its own describe block.
import { describe, expect, it } from 'vitest';
import { FFT } from '@/sdr/dsp/fft.js';
import { asc, silentFrame, toneFrameLc, toneHz, toneSequence } from './helpers/aac960.js';
import { DTMF_HIGH_HZ, DTMF_LOW_HZ, dtmfBurst, dtmfPair, speechLike } from './helpers/dtmfGen.js';

const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join(' ');

// ---- an independent AAC-LC subset reader --------------------------------------
// Table A.2 (spectrum codebook 1), the entries a single ±1 coefficient needs.
const CB1 = [
  [40, 1, 0x0], [41, 5, 0x14], [39, 5, 0x12], [43, 5, 0x16], [37, 5, 0x15],
  [49, 5, 0x13], [31, 5, 0x17], [67, 5, 0x10], [13, 5, 0x11],
];
const SWB_48 = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120];

function reader(bytes) {
  let pos = 0;
  return {
    bit() {
      if (pos >= bytes.length * 8) throw new Error('read past the end');
      const b = (bytes[pos >> 3] >> (7 - (pos & 7))) & 1;
      pos++;
      return b;
    },
    get(n) {
      let v = 0;
      for (let i = 0; i < n; i++) v = v * 2 + this.bit();
      return v;
    },
    get pos() { return pos; },
  };
}

function huff(r, table) {
  let code = 0;
  for (let len = 1; len <= 19; len++) {
    code = code * 2 + r.bit();
    const hit = table.find(([, l, c]) => l === len && c === code);
    if (hit) return hit[0];
  }
  throw new Error('no codeword');
}

/** Parses one raw_data_block of the builder's subset into 1024 coefficients (dequantised). */
function parseFrame(bytes) {
  const r = reader(bytes);
  const spec = new Float64Array(1024);
  const elements = [];
  for (;;) {
    const id = r.get(3);
    if (id === 7) break;
    elements.push(id);
    if (id === 6) {
      let cnt = r.get(4);
      if (cnt === 15) cnt += r.get(8) - 1;
      expect(r.get(4)).toBe(0); // EXT_FILL
      for (let i = 0; i < 8 * (cnt - 1) + 4; i++) r.bit();
      continue;
    }
    expect(id).toBe(0); // SCE
    expect(r.get(4)).toBe(0);
    const globalGain = r.get(8);
    expect(r.get(1)).toBe(0); // reserved
    expect(r.get(2)).toBe(0); // ONLY_LONG
    r.get(1); // window shape
    const maxSfb = r.get(6);
    expect(r.get(1)).toBe(0); // no predictor
    const cbOf = [];
    let k = 0;
    while (k < maxSfb) {
      const cb = r.get(4);
      let len = 0;
      let incr;
      while ((incr = r.get(5)) === 31) len += 31;
      len += incr;
      for (let i = 0; i < len; i++) cbOf.push(cb);
      k += len;
    }
    expect(k).toBe(maxSfb);
    let sf = globalGain;
    const sfOf = [];
    for (let b = 0; b < maxSfb; b++) {
      if (cbOf[b] === 0) continue;
      // Table A.1: only index 60 ('0') is used by the builder; anything else fails.
      expect(r.bit()).toBe(0);
      sfOf[b] = sf += 0;
    }
    expect(r.get(1)).toBe(0); // pulse
    expect(r.get(1)).toBe(0); // tns
    expect(r.get(1)).toBe(0); // gain control
    for (let b = 0; b < maxSfb; b++) {
      if (cbOf[b] === 0) continue;
      expect(cbOf[b]).toBe(1);
      for (let i = SWB_48[b]; i < SWB_48[b + 1]; i += 4) {
        let idx = huff(r, CB1);
        const w = Math.floor(idx / 27) - 1; idx -= (w + 1) * 27;
        const x = Math.floor(idx / 9) - 1; idx -= (x + 1) * 9;
        const y = Math.floor(idx / 3) - 1; idx -= (y + 1) * 3;
        const z = idx - 1;
        const gain = 2 ** (0.25 * (sfOf[b] - 100));
        [w, x, y, z].forEach((q, j) => { spec[i + j] = Math.sign(q) * Math.abs(q) ** (4 / 3) * gain; });
      }
    }
  }
  // Everything after ID_END is the zero pad to the byte.
  while (r.pos < bytes.length * 8) expect(r.bit()).toBe(0);
  return { spec, elements };
}

/** Reference IMDCT + sine window + overlap-add of a coefficient sequence; N = 2 × half. */
function synth(specs, half) {
  const N = 2 * half;
  const n0 = (N / 2 + 1) / 2;
  const out = new Float64Array(half * (specs.length + 1));
  for (let m = 0; m < specs.length; m++) {
    const spec = specs[m];
    for (let n = 0; n < N; n++) {
      let x = 0;
      for (let k = 0; k < half; k++) if (spec[k] !== 0) x += spec[k] * Math.cos(((2 * Math.PI) / N) * (n + n0) * (k + 0.5));
      out[m * half + n] += ((2 / N) * x) * Math.sin((Math.PI / N) * (n + 0.5));
    }
  }
  return out;
}

/** The measurement: the peak of a Hann-windowed 4096-point FFT and the level at a given frequency. */
function spectrumCheck(samples, from, rateHz = 48_000) {
  const n = 4096;
  const fft = FFT.ofLength(n);
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (let i = 0; i < n; i++) re[i] = samples[from + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  const oRe = new Float32Array(n);
  const oIm = new Float32Array(n);
  fft.transform(re, im, oRe, oIm);
  const db = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) db[i] = 10 * Math.log10(oRe[i] ** 2 + oIm[i] ** 2 + 1e-30);
  let peak = 1;
  for (let i = 1; i < n / 2; i++) if (db[i] > db[peak]) peak = i;
  const binHz = rateHz / n;
  return { peakHz: peak * binHz, peakDb: db[peak], dbAt: hz => db[Math.round(hz / binHz)] };
}

describe('aac960: hand-built AAC frames (ISO/IEC 14496-3 / 13818-7 syntax)', () => {
  it('silentFrame() is the WebCodecs spike\'s 00 c8 00 07', () => {
    expect(hex(silentFrame())).toBe('00 c8 00 07');
    expect(parseFrame(silentFrame()).spec.every(v => v === 0)).toBe(true);
  });

  it('asc() writes the spike\'s AudioSpecificConfig table (the core rate\'s index)', () => {
    const rows = [
      [{ sfIndex: 3, flf: 0 }, '11 88'], [{ sfIndex: 3, flf: 1 }, '11 8c'],
      [{ sfIndex: 5, flf: 0 }, '12 88'], [{ sfIndex: 5, flf: 1 }, '12 8c'],
      [{ sfIndex: 6, flf: 0 }, '13 08'], [{ sfIndex: 6, flf: 1 }, '13 0c'],
      [{ sbr: true, sfIndex: 6, flf: 0 }, '2b 09 88 00'], [{ sbr: true, sfIndex: 6, flf: 1 }, '2b 09 8a 00'],
      [{ sbr: true, sfIndex: 8, flf: 1 }, '2c 0a 8a 00'], [{ aot: 5, sfIndex: 9, flf: 1 }, '2c 8b 0a 00'],
      [{ ps: true, sfIndex: 6, flf: 0 }, 'eb 09 88 00'], [{ ps: true, sfIndex: 6, flf: 1 }, 'eb 09 8a 00'],
      [{ ps: true, sfIndex: 8, flf: 1 }, 'ec 0a 8a 00'], [{ aot: 29, sfIndex: 9, flf: 0 }, 'ec 8b 08 00'],
    ];
    for (const [opts, want] of rows) expect(hex(asc(opts)), JSON.stringify(opts)).toBe(want);
  });

  it('toneFrameLc parses back to exactly one ±1 line at the bin, for bins in several bands', () => {
    for (const bin of [0, 3, 39, 40, 47, 101]) {
      for (const sign of [1, -1]) {
        const { spec, elements } = parseFrame(toneFrameLc({ bin, sign, globalGain: 100 }));
        expect(elements).toEqual([0]);
        const nonZero = [...spec.keys()].filter(i => spec[i] !== 0);
        expect(nonZero).toEqual([bin]);
        expect(spec[bin]).toBe(sign);
      }
    }
  });

  it('globalGain scales the line by 2^((gg − 100)/4)', () => {
    expect(parseFrame(toneFrameLc({ globalGain: 140 })).spec[39]).toBeCloseTo(2 ** 10, 9);
  });

  it('`bytes` pads with fill elements to the exact length and still parses', () => {
    for (const bytes of [8, 9, 16, 17, 22, 40, 300, 600]) {
      const tone = toneFrameLc({ bytes });
      expect(tone.length).toBe(bytes);
      expect(parseFrame(tone).spec[39]).toBeCloseTo(2 ** 22.5, 3); // the default globalGain 190: about 0.19 of full scale out of Chromium's decoder
      const silent = silentFrame({ bytes });
      expect(silent.length).toBe(bytes);
      expect(parseFrame(silent).spec.every(v => v === 0)).toBe(true);
    }
    expect(() => toneFrameLc({ bytes: 3 })).toThrow(RangeError);
  });

  it('toneSequence follows +1, 0, −1, 0 and decodes to (k + ½)·fs/N: 987.5 Hz at N = 1920, 925.8 Hz at 2048 (the premise)', () => {
    const frames = toneSequence(16, { bin: 39 });
    const specs = frames.map(f => parseFrame(f).spec);
    expect(specs.map(s => s[39] === 0 ? 0 : Math.sign(s[39])).slice(0, 8)).toEqual([1, 0, -1, 0, 1, 0, -1, 0]);
    expect(toneHz({ flf: 1 })).toBe(987.5);
    expect(toneHz({ flf: 0 })).toBeCloseTo(925.78, 2);

    const pass = (audio, from) => {
      const s = spectrumCheck(audio, from);
      return Math.abs(s.peakHz - 987.5) <= 6 && s.peakDb - s.dbAt(925.78) >= 20;
    };
    const a960 = synth(specs.map(s => s.subarray(0, 960)), 960);
    expect(pass(a960, 1920)).toBe(true);
    // The same frames through a 1024 transform (a decoder ignoring frameLengthFlag) fail the check.
    const a1024 = synth(specs.map(s => s.subarray(0, 1024)), 1024);
    expect(pass(a1024, 2048)).toBe(false);
    expect(Math.abs(spectrumCheck(a1024, 2048).peakHz - 925.78)).toBeLessThanOrEqual(6);
    // And a constant coefficient is not a steady tone: the peak leaves 987.5 Hz (why toneSequence exists).
    const constant = synth(Array.from({ length: 16 }, () => specs[0].subarray(0, 960)), 960);
    expect(Math.abs(spectrumCheck(constant, 1920).peakHz - 987.5)).toBeGreaterThan(6);
  });
});

// ---- DTMF ---------------------------------------------------------------------
function goertzel(x, from, to, hz, rate) {
  const w = (2 * Math.PI * hz) / rate;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let n = from; n < to; n++) {
    const s0 = x[n] + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / ((to - from) ** 2 / 4); // ≈ amplitude²
}

describe('dtmfGen (ITU-T Q.23)', () => {
  it('maps all 16 keys to the Q.23 pairs', () => {
    expect(dtmfPair('1')).toEqual({ low: 697, high: 1209 });
    expect(dtmfPair('D')).toEqual({ low: 941, high: 1633 });
    expect(dtmfPair('*')).toEqual({ low: 941, high: 1209 });
    expect(dtmfPair('#')).toEqual({ low: 941, high: 1477 });
    expect(dtmfPair('0')).toEqual({ low: 941, high: 1336 });
    expect(dtmfPair('x')).toBeNull();
    const all = '123A456B789C*0#D';
    expect(new Set([...all].map(k => `${dtmfPair(k).low}/${dtmfPair(k).high}`)).size).toBe(16);
  });

  it('each digit carries its two tones and nothing at the other six', () => {
    const { samples, digits } = dtmfBurst('159D', { toneMs: 60, gapMs: 50, leadMs: 20 });
    expect(digits.map(d => d.key)).toEqual(['1', '5', '9', 'D']);
    for (const d of digits) {
      expect(d.endSample - d.startSample).toBe(2880);
      const pair = dtmfPair(d.key);
      for (const hz of [...DTMF_LOW_HZ, ...DTMF_HIGH_HZ]) {
        const p = goertzel(samples, d.startSample, d.endSample, hz, 48_000);
        if (hz === pair.low || hz === pair.high) expect(Math.sqrt(p)).toBeCloseTo(0.2, 1);
        else expect(p).toBeLessThan(0.0004);
      }
    }
    // The gaps and the lead are silent.
    expect(samples.subarray(0, 960).every(v => v === 0)).toBe(true);
    expect(samples.subarray(digits[0].endSample, digits[1].startSample).every(v => v === 0)).toBe(true);
  });

  it('twist, offsets and SNR are what they say', () => {
    const tw = dtmfBurst('1', { twistDb: 4, toneMs: 100 });
    const ratio = goertzel(tw.samples, 0, 4800, 1209, 48_000) / goertzel(tw.samples, 0, 4800, 697, 48_000);
    expect(10 * Math.log10(ratio)).toBeCloseTo(4, 0);
    const off = dtmfBurst('1', { offsetPct: 1.5, toneMs: 200 });
    expect(goertzel(off.samples, 0, 9600, 697 * 1.015, 48_000)).toBeGreaterThan(50 * goertzel(off.samples, 0, 9600, 697, 48_000));
    const noisy = dtmfBurst('5', { snrDb: 15, toneMs: 1000, seed: 3 });
    let p = 0;
    for (const v of noisy.samples) p += v * v;
    const tonePower = 0.2 * 0.2; // two tones of 0.2: (0.04 + 0.04) / 2
    expect(10 * Math.log10(tonePower / (p / noisy.samples.length - tonePower))).toBeCloseTo(15, 0);
    expect(dtmfBurst('5', { snrDb: 15, seed: 3 }).samples).toEqual(dtmfBurst('5', { snrDb: 15, seed: 3 }).samples);
  });

  it('speechLike: deterministic, RMS 0.1, energy below 4 kHz, voiced harmonics in the DTMF band', () => {
    const a = speechLike(2, 7);
    expect(a.length).toBe(96_000);
    expect(speechLike(2, 7)).toEqual(a);
    expect(speechLike(2, 8)).not.toEqual(a);
    let p = 0;
    for (const v of a) p += v * v;
    expect(Math.sqrt(p / a.length)).toBeCloseTo(0.1, 3);
    // Some energy around the DTMF groups (a talk-off test needs it), little above 5 kHz.
    const s = spectrumCheck(a, 20_000);
    expect(s.dbAt(1000)).toBeGreaterThan(s.dbAt(8000) + 20);
  });
});

// ---- DAB+ ---------------------------------------------------------------------
describe('dabGen: the DAB+ transmitter (EN 300 401, TS 102 563)', async () => {
  const dab = await import('./helpers/dabGen.js');
  const BLOCK_10B = 211_648_000; // EN 300 401 Annex: Band III block 10B

  it('the PRBS starts as Table 12 says and has period 511', () => {
    const p = dab.prbs(1100);
    expect([...p.subarray(0, 16)].join('')).toBe('0000011110111110');
    expect([...p.subarray(511, 527)]).toEqual([...p.subarray(0, 16)]);
  });

  it('crc16 is CRC-16/CCITT (init all ones) complemented; the Fire code leaves zero remainder', () => {
    const ascii = Uint8Array.from('123456789', c => c.charCodeAt(0));
    expect(dab.crc16(ascii)).toBe(~0x29b1 & 0xffff); // the catalogue's CRC-16/CCITT-FALSE check value 0x29B1
    const bytes = Uint8Array.of(0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x11);
    const f = dab.fireCode(bytes);
    expect(dab.fireCode(Uint8Array.of(...bytes, f >> 8, f & 0xff))).toBe(0);
    // A burst of 6 bit errors changes the code (it detects them).
    const hit = bytes.slice();
    hit[4] ^= 0b00111111;
    expect(dab.fireCode(hit)).not.toBe(f);
  });

  it('RS(120, 110): every word of rsProtect has zero syndromes at α^0 … α^9, data in place, parity in the last 10·s bytes', () => {
    const s = 6;
    const frame = Uint8Array.from({ length: 110 * s }, (_, i) => (i * 37 + 11) & 0xff);
    const out = dab.rsProtect(frame, s);
    expect(out.length).toBe(120 * s);
    expect([...out.subarray(0, 110 * s)]).toEqual([...frame]);
    for (let row = 0; row < s; row++) {
      const word = Uint8Array.from({ length: 120 }, (_, j) => out[row + j * s]);
      for (let p = 0; p < 10; p++) expect(dab.rsSyndrome(word, p), `row ${row} α^${p}`).toBe(0);
      word[50] ^= 1;
      expect([...Array(10).keys()].some(p => dab.rsSyndrome(word, p) !== 0)).toBe(true);
    }
  });

  it('the audio super frame: header fields, au_start (Table 8 and the sum rule), AU CRCs, Fire code', () => {
    for (const [cfg, numAus, first] of [[{ dacRate: 48_000, sbr: false }, 6, 11], [{ dacRate: 48_000, sbr: true }, 3, 6], [{ dacRate: 32_000, sbr: false }, 4, 8], [{ dacRate: 32_000, sbr: true }, 2, 5]]) {
      const s = 6;
      const sf = dab.superframe({ s, ...cfg, auOf: (n, bytes) => silentFrame({ bytes }) });
      const b = sf.bytes;
      expect(b.length).toBe(660);
      expect(sf.numAus).toBe(numAus);
      const bits = dab.bytesToBits(b);
      const num = (from, n) => bits.subarray(from, from + n).reduce((v, x) => v * 2 + x, 0);
      expect(num(16, 1)).toBe(0); // rfa
      expect(num(17, 1)).toBe(cfg.dacRate === 48_000 ? 1 : 0);
      expect(num(18, 1)).toBe(cfg.sbr ? 1 : 0);
      expect(num(21, 3)).toBe(0);
      const starts = [first];
      for (let n = 1; n < numAus; n++) starts.push(num(24 + 12 * (n - 1), 12));
      starts.push(660);
      for (let n = 0; n < numAus; n++) {
        const au = b.subarray(starts[n], starts[n + 1] - 2);
        expect(hex(au.subarray(0, 2))).toBe('00 c8');
        const crc = (b[starts[n + 1] - 2] << 8) | b[starts[n + 1] - 1];
        expect(crc).toBe(dab.crc16(au));
      }
      expect(dab.fireCode(Uint8Array.of(...b.subarray(2, 11), b[0], b[1]))).toBe(0);
    }
  });

  it('the frequency interleaver reproduces Table 25 and is a permutation of ±1 … ±768', () => {
    const k = dab.FREQ_MAP;
    // Table 25 prints d_13 = 1 067 next to Π(13) = 1 076 and k = 43: the k column is right, d is a typo.
    expect([...k.subarray(0, 13)]).toEqual([-513, -14, 329, 692, -733, 13, 680, 273, -36, 43, 85, -432, -318]);
    expect([k[1533], k[1534], k[1535]]).toEqual([652, 606, 197]);
    const set = new Set(k);
    expect(set.size).toBe(1536);
    expect(set.has(0)).toBe(false);
    expect(Math.max(...k)).toBe(768);
    expect(Math.min(...k)).toBe(-768);
  });

  it('PRS phases from Tables 23 and 24', () => {
    expect(dab.prsPhase(-768)).toBe(1); // h0,0 + 1
    expect(dab.prsPhase(-767)).toBe(3); // h0,1 = 2, + 1
    expect(dab.prsPhase(1)).toBe(3); // h0,0 + 3
    expect(dab.prsPhase(33)).toBe(1); // h3,0 + 1
    expect(dab.prsPhase(768)).toBe(1); // h1,31 = 0, + 1
    expect(() => dab.prsPhase(0)).toThrow();
  });

  it('the mother code\'s impulse response is 133, 171, 145, 133 octal; puncturing gives the Table 9 sizes', () => {
    const one = new Uint8Array(32);
    one[0] = 1;
    const coded = dab.convEncodePunctured(one, [[1, 24]]); // PI 24 keeps every bit of the block
    for (const [j, octal] of [[0, 0o133], [1, 0o171], [2, 0o145], [3, 0o133]]) {
      // Output j over steps 0 … 6 is the generator's taps from a_i (MSB) to a_{i−6}.
      const taps = [0, 1, 2, 3, 4, 5, 6].map(i => coded[4 * i + j]).join('');
      expect(taps, `x${j}`).toBe(octal.toString(2).padStart(7, '0'));
    }
    expect(dab.convEncodePunctured(new Uint8Array(768), dab.FIC_PROFILE).length).toBe(2304);
    for (const [level, cu] of [['1-A', 12], ['2-A', 8], ['3-A', 6], ['4-A', 4]]) {
      for (const n of [1, 2, 6, 12]) {
        const bits = new Uint8Array(192 * n);
        expect(dab.convEncodePunctured(bits, dab.eepProfile(level, n)).length, `${level} n=${n}`).toBe(cu * n * 64);
      }
    }
  });

  const SERVICES = [
    { sid: 0x3201, label: 'Radio Jeden', shortLabel: 'Jeden', subchannel: 1, bitrateKbps: 48, audio: 'tone' },
    { sid: 0x3202, label: 'Dwojka Test', subchannel: 2, bitrateKbps: 64, protection: '2-A' },
    { sid: 0x3203, label: 'Zakodowane', subchannel: 3, bitrateKbps: 32, ca: true },
  ];

  it('mode I framing: null symbol, guard intervals, PRS on symbol 1, the stated SNR', () => {
    const sig = dab.dabEnsemble({ ensemble: { eid: 0x3001, label: 'ATS MUX' }, services: SERVICES, frames: 1 });
    expect(sig.i.length).toBe(196_608);
    let nullPower = 0;
    for (let n = 0; n < 2656; n++) nullPower += sig.i[n] ** 2 + sig.q[n] ** 2;
    expect(nullPower).toBe(0);
    let p = 0;
    for (let n = 2656; n < 196_608; n++) p += sig.i[n] ** 2 + sig.q[n] ** 2;
    expect(Math.sqrt(p / (196_608 - 2656))).toBeCloseTo(0.2, 3);
    // Each symbol's first 504 samples repeat its last 504 (the cyclic prefix).
    for (const l of [1, 2, 40, 76]) {
      const at = 2656 + (l - 1) * 2552;
      for (const n of [0, 100, 503]) {
        expect(sig.i[at + n]).toBeCloseTo(sig.i[at + n + 2048], 5);
        expect(sig.q[at + n]).toBeCloseTo(sig.q[at + n + 2048], 5);
      }
    }
    // Symbol 1, sample m after the guard = Σ_k e^{jφ_k} e^{j2πkm/2048} (the definition, summed directly).
    const at = 2656 + 504;
    const scale = 0.2 / Math.sqrt(1536 / 2048 ** 2) / 2048;
    for (const m of [0, 7, 1000]) {
      let re = 0;
      let im = 0;
      for (let k = -768; k <= 768; k++) {
        if (k === 0) continue;
        const ph = (Math.PI / 2) * dab.prsPhase(k) + (2 * Math.PI * k * m) / 2048;
        re += Math.cos(ph);
        im += Math.sin(ph);
      }
      expect(sig.i[at + m]).toBeCloseTo(re * scale, 4);
      expect(sig.q[at + m]).toBeCloseTo(im * scale, 4);
    }
    // Noise: in the null symbol the power is the in-band noise × 2.048 / 1.536.
    const noisy = dab.dabEnsemble({ services: SERVICES.slice(0, 1), frames: 1, snrDb: 10, seed: 4 });
    let np = 0;
    for (let n = 0; n < 2656; n++) np += noisy.i[n] ** 2 + noisy.q[n] ** 2;
    const inBandNoise = (np / 2656) * (1_536_000 / 2_048_000);
    expect(10 * Math.log10(0.04 / inBandNoise)).toBeCloseTo(10, 0);
  });

  it('a frequency offset is a pure rotation; an echo adds a delayed copy', () => {
    const base = dab.dabEnsemble({ services: SERVICES.slice(0, 1), frames: 1 });
    const off = dab.dabEnsemble({ services: SERVICES.slice(0, 1), frames: 1, offsetHz: 25_000 });
    const n = 50_000;
    const w = (2 * Math.PI * 25_000 * n) / 2_048_000;
    expect(off.i[n]).toBeCloseTo(base.i[n] * Math.cos(w) - base.q[n] * Math.sin(w), 5);
    const echo = dab.dabEnsemble({ services: SERVICES.slice(0, 1), frames: 1, echo: { delaySamples: 205, gainDb: -6 } });
    expect(echo.i[n]).toBeCloseTo(base.i[n] + 10 ** (-6 / 20) * base.i[n - 205], 5);
  });

  it('the super frames reported are the ones on air: RS-checked, the tone service carries toneSequence AUs, the CA one random bytes', () => {
    const sig = dab.dabEnsemble({ services: SERVICES, frames: 2 });
    const [tone, plain, ca] = sig.services;
    expect(tone.sizeCu).toBe(36);
    expect(plain.sizeCu).toBe(64);
    expect(ca.startCu).toBe(36 + 64);
    expect(tone.superframes.length).toBeGreaterThan(0);
    const specs = tone.aus.flat().map(au => parseFrame(au).spec[39]);
    expect(specs.slice(0, 4).map(Math.sign)).toEqual([1, 0, -1, 0]);
    expect(ca.aus.flat()).toHaveLength(0);
  });

  it('dabLoop is 5 frames (480 ms) and repeats: a second loop is the same samples', () => {
    const loop = dab.dabLoop({ services: SERVICES.slice(0, 2) });
    expect(loop.i.length).toBe(5 * 196_608);
    expect(loop.firstCif % 20).toBe(0);
    expect(loop.services[0].superframes).toHaveLength(4);
    const again = dab.dabLoop({ services: SERVICES.slice(0, 2) });
    expect(again.i).toEqual(loop.i);
  });

  it('the decoder reads the generator\'s ensemble table (the cross-check between two readings of the standard)', async () => {
    const { createDecoder } = await import('@/sdr/decoders/dab/decoder.js');
    const sig = dab.dabEnsemble({ ensemble: { eid: 0x3001, label: 'ATS MUX' }, services: SERVICES, frames: 8, snrDb: 15, offsetHz: 10_000, ppm: 10, seed: 2 });
    const d = createDecoder({ rateHz: 2_048_000, settings: { freqHz: BLOCK_10B, service: 0 } });
    d.control({ type: 'capture', rateHz: 2_048_000, centreHz: BLOCK_10B });
    for (let at = 0; at < sig.i.length; at += 131_072) {
      d.process({ I: sig.i.subarray(at, at + 131_072), Q: sig.q.subarray(at, at + 131_072) }, 2_048_000, 1_000_000 + (at * 1000) / 2_048_000);
    }
    const view = d.snapshot();
    expect(view.ensemble?.ensembleLabel).toBe('ATS MUX');
    const rows = Object.fromEntries(view.table.rows.map(r => [r.serviceId, r.cells]));
    expect(rows[0x3201]?.label).toBe('Radio Jeden');
    expect(rows[0x3201]?.bitrateKbps).toBe(48);
    expect(rows[0x3201]?.codec).toBe('aac');
    expect(rows[0x3202]?.protection).toBe('EEP 2-A');
    expect(rows[0x3203]?.encrypted).toBe(true);
    expect(view.table.rows.find(r => r.serviceId === 0x3203)?.action).toBeUndefined();
    expect(view.table.rows.find(r => r.serviceId === 0x3201)?.action?.value).toBe(0x3201);
  }, 60_000);
});

describe('aac960.check960 (the measurement)', async () => {
  const { check960 } = await import('./helpers/aac960.js');
  const tone = (hz, n = 8000) => Float64Array.from({ length: n }, (_, i) => 0.2 * Math.sin((2 * Math.PI * hz * i) / 48_000));
  it('passes a 987.5 Hz tone and fails 925.8 Hz, 1000 Hz and silence-with-a-925.8-line', () => {
    expect(check960(tone(987.5)).pass).toBe(true);
    expect(check960(tone(925.78)).pass).toBe(false);
    expect(check960(tone(1000)).pass).toBe(false);
    const both = tone(987.5).map((v, i) => v + 0.05 * Math.sin((2 * Math.PI * 925.78 * i) / 48_000)); // only 12 dB apart
    expect(check960(both).pass).toBe(false);
    expect(() => check960(tone(987.5, 100))).toThrow(RangeError);
  });
});

// ---- the fake stick's DAB+ loop and DTMF transmitter ------------
// e2e/support/fakeRtlsdr.mjs plays `decodersDab`'s DAB+ ensemble from
// e2e/support/fakeDabLoop.mjs: dabLoop's OFDM carriers as quarter-turn
// indices, resynthesised in the page. These tests hold the fake's
// resynthesis to dabLoop's own I/Q with the same options, and the fake's
// copy of dtmfBurst to dtmfGen's. Re-record the data file after a change
// to dabGen or to FAKE_DAB_SPEC with SDR_FAKE_DAB_RECORD=1.
//
// The X-PAD dynamic label in service ONE's AUs (EN 300 401 §7.4: the DSE of
// ISO/IEC 14496-3 Table 4.10, then the byte-reversed X-PAD and the two
// F-PAD bytes; §7.4.5.2 the DL data group with its CRC) is a builder of its
// own here, written after the in sdrDecoderDabMsc.test.js: it is plumbing
// for the e2e, not an independent check of the DLS decoder.
describe('the fake stick\'s sample loops (decodersDab)', async () => {
  const { writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { deflateRawSync, inflateRawSync } = await import('node:zlib');
  const { dabLoop, crc16 } = await import('./helpers/dabGen.js');
  const { createFakeRtlsdrDevice, RTLSDR_SCENARIOS } = await import('../../e2e/support/fakeRtlsdr.mjs');
  const stored = await import('../../e2e/support/fakeDabLoop.mjs').catch(() => ({}));

  const TU = 2048;
  const GUARD = 504;
  const TS = TU + GUARD;
  const TNULL = 2656;
  const FRAME = TNULL + 76 * TS;

  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const dlGroup = chars => {
    const body = Uint8Array.from([(0 << 7) | (3 << 5) | (chars.length - 1), 0, ...chars]);
    const crc = crc16(body);
    return Uint8Array.from([...body, crc >> 8, crc & 0xff]);
  };
  const CI_LENGTHS = [4, 6, 8, 12, 16, 24, 32, 48];
  const padOf = bytes => {
    const li = CI_LENGTHS.findIndex(l => l >= bytes.length);
    const field = new Uint8Array(CI_LENGTHS[li]);
    field.set(bytes);
    const xpad = concat(Uint8Array.of((li << 5) | 2, 0), field);
    return concat(Uint8Array.from(xpad).reverse(), Uint8Array.of(0x20, 0x02));
  };
  const dse = pad => Uint8Array.from([0x80, pad.length, ...pad]);

  /** dabLoop's options for the fake's spec (the AU builder: tone on even AUs, silence on odd, DLS in each). */
  function loopOptions(spec) {
    const pad = padOf(dlGroup(Uint8Array.from(spec.dls.text, c => c.charCodeAt(0))));
    const head = dse(pad);
    const services = spec.services.map(sv => (sv.sid !== spec.dls.sid ? sv : {
      ...sv,
      au: (n, bytes) => concat(head, n % 2 === 1 ? silentFrame({ bytes: bytes - head.length }) : toneFrameLc({ bytes: bytes - head.length, sign: n % 4 === 0 ? 1 : -1 })),
    }));
    return { ensemble: spec.ensemble, services, amp: spec.amp, seed: spec.seed };
  }

  /** dabLoop's carriers as the data file stores them: per frame, symbol and carrier k (−768 … 768, no 0), 2 bits. */
  function quarters(loop) {
    const fft = FFT.ofLength(TU);
    const re = new Float32Array(TU);
    const im = new Float32Array(TU);
    const oRe = new Float32Array(TU);
    const oIm = new Float32Array(TU);
    const frames = loop.i.length / FRAME;
    const out = new Uint8Array((frames * 76 * 1536) / 4);
    const prev = new Float64Array(2 * TU);
    let idx = 0;
    for (let fr = 0; fr < frames; fr++) {
      for (let l = 1; l <= 76; l++) {
        const at = fr * FRAME + TNULL + (l - 1) * TS + GUARD;
        re.set(loop.i.subarray(at, at + TU));
        im.set(loop.q.subarray(at, at + TU));
        fft.transform(re, im, oRe, oIm);
        for (let k = -768; k <= 768; k++) {
          if (k === 0) continue;
          const b = (k + TU) % TU;
          let angle = Math.atan2(oIm[b], oRe[b]);
          if (l > 1) angle = Math.atan2(oIm[b] * prev[2 * b] - oRe[b] * prev[2 * b + 1], oRe[b] * prev[2 * b] + oIm[b] * prev[2 * b + 1]) - Math.PI / 4;
          const m = (((Math.round(angle / (Math.PI / 2)) % 4) + 4) % 4);
          out[idx >> 2] |= m << ((idx & 3) * 2);
          idx++;
          prev[2 * b] = oRe[b];
          prev[2 * b + 1] = oIm[b];
        }
      }
    }
    return out;
  }

  const FAKE_DAB_SPEC = {
    blockHz: 174_928_000, // EN 300 401 Annex: Band III block 5A, the first of the `dab` entry's hintHz
    ensemble: { eid: 0x4001, label: 'ATS TEST' },
    services: [
      { sid: 0x5001, label: 'ATS ONE', subchannel: 1, bitrateKbps: 96, protection: '3-A' },
      { sid: 0x5002, label: 'ATS TWO', subchannel: 2, bitrateKbps: 48, protection: '3-A' },
      { sid: 0x5003, label: 'ATS LOCK', subchannel: 3, bitrateKbps: 48, protection: '3-A', ca: true },
    ],
    dls: { sid: 0x5001, text: 'Tone 987.5 Hz' },
    amp: 1,
    seed: 1,
  };

  const loop = dabLoop(loopOptions(FAKE_DAB_SPEC));

  if (process.env.SDR_FAKE_DAB_RECORD === '1') {
    const data = deflateRawSync(quarters(loop), { level: 9 }).toString('base64');
    const lines = data.match(/.{1,120}/g).map(s => `  '${s}'`).join(',\n');
    writeFileSync(path.resolve(__dirname, '../../e2e/support/fakeDabLoop.mjs'), `// App code (not a port).
// GENERATED by tests/unit/sdrDecoderSignalsDab.test.js (SDR_FAKE_DAB_RECORD=1):
// The dabLoop ensemble (tests/unit/helpers/dabGen.js) for the fake stick's
// \`decodersDab\` scenario, as its OFDM carriers: per frame (5), symbol
// (76: the PRS as an absolute quarter turn, the rest as DQPSK
// e^{j(π/4 + m·π/2)}) and carrier k = −768 … 768 without 0, a 2-bit m,
// four to a byte from bit 0, deflated (raw), base64. Do not edit by hand.
export const FAKE_DAB_SPEC = Object.freeze(${JSON.stringify(FAKE_DAB_SPEC, null, 2)});

export const FAKE_DAB_DATA = [
${lines},
].join('');
`);
  }

  it('the data file is dabLoop with these options (re-record with SDR_FAKE_DAB_RECORD=1)', () => {
    expect(stored.FAKE_DAB_SPEC).toEqual(FAKE_DAB_SPEC);
    expect(Buffer.from(inflateRawSync(Buffer.from(stored.FAKE_DAB_DATA, 'base64')))).toEqual(Buffer.from(quarters(loop)));
  });

  it('the fake resynthesises dabLoop\'s I/Q from the data file (to float precision)', async () => {
    const device = createFakeRtlsdrDevice({}, globalThis);
    const { re, im } = await device.sampleLoop({ dabLoop: { data: stored.FAKE_DAB_DATA, rateHz: 2_048_000 } });
    expect(re.length).toBe(loop.i.length);
    let maxErr = 0;
    let power = 0;
    for (let n = 0; n < re.length; n++) {
      maxErr = Math.max(maxErr, Math.abs(re[n] - loop.i[n]), Math.abs(im[n] - loop.q[n]));
      power += loop.i[n] ** 2 + loop.q[n] ** 2;
    }
    expect(Math.sqrt(power / re.length)).toBeGreaterThan(0.5); // amp 1 during symbols, the null symbols zero
    expect(maxErr).toBeLessThan(1e-4);
  });

  it('the scenario plays that loop on block 5A at 2.048 MS/s only, and the DTMF transmitter on 145.500 MHz', async () => {
    const carriers = RTLSDR_SCENARIOS.decodersDab.carriers;
    const dab = carriers.find(c => c.dabLoop);
    expect(dab.hz).toBe(FAKE_DAB_SPEC.blockHz);
    expect(dab.dabLoop).toEqual({ data: stored.FAKE_DAB_DATA, rateHz: 2_048_000 });
    const { decoderById } = await import('@/sdr/decoders/registry.js');
    expect(decoderById('dab').hintHz[0]).toBe(dab.hz);
    const device = createFakeRtlsdrDevice({}, globalThis);
    const m = await device.sampleLoop(dab);
    const re = new Float32Array(4096);
    const im = new Float32Array(4096);
    // At exactly 2.048 MS/s the loop plays from the stream time, wrapping at 480 ms.
    const t0 = 0.479; // 980 992 samples in: the render crosses the loop's end
    expect(m.render(re, im, 4096, 2_048_000, t0)).toBe(true);
    const start = Math.round(t0 * 2_048_000);
    for (const k of [0, 1000, 2047, 2048, 4095]) {
      expect(re[k]).toBe(m.re[(start + k) % m.re.length]);
      expect(im[k]).toBe(m.im[(start + k) % m.im.length]);
    }
    // At any other rate: nothing.
    for (const rate of [2_400_000, 2_048_001.5, 1_024_000]) {
      expect(m.render(re, im, 4096, rate, t0), rate).toBe(false);
      expect(re.every(v => v === 0) && im.every(v => v === 0)).toBe(true);
    }
    const dtmf = carriers.find(c => c.dtmfFm);
    expect(dtmf.hz).toBe(145_500_000);
    expect(dtmf.dtmfFm).toMatchObject({ onMs: 2000, offMs: 6000 });
  });

  it('the fake\'s DTMF audio is dtmfBurst\'s, sample for sample', async () => {
    const carrier = RTLSDR_SCENARIOS.decodersDab.carriers.find(c => c.dtmfFm);
    const s = carrier.dtmfFm;
    const device = createFakeRtlsdrDevice({}, globalThis);
    const { audio } = await device.sampleLoop(carrier);
    const ref = dtmfBurst(s.digits, { toneMs: s.toneMs, gapMs: s.gapMs, leadMs: s.leadMs, amp: s.amp, seed: s.seed }).samples;
    expect(audio).toEqual(ref);
    // The burst fits the 2 s on-time.
    expect(audio.length / 48_000).toBeLessThan(s.onMs / 1000);
    // Several option sets agree too (the copy is the function, not one output).
    const fake = createFakeRtlsdrDevice({}, globalThis);
    for (const opts of [{ digits: '1', toneMs: 40, gapMs: 40, leadMs: 0, amp: 0.3, seed: 7 }, { digits: '*#D0', toneMs: 90, gapMs: 30, leadMs: 25, amp: 0.1, seed: 3 }]) {
      const got = await fake.sampleLoop({ dtmfFm: { ...opts, deviationHz: 3000 } });
      expect(got.audio).toEqual(dtmfBurst(opts.digits, opts).samples);
    }
  });
});
