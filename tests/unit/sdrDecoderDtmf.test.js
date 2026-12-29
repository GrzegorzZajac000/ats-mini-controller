// App code (not a port). The `dtmf` decoder: DTMF digits on a VFO's 48 kHz audio, receiver values from
// ITU-T Q.24 Table A-1 (Q.23 frequencies). Most
// signals come from the small generator below (own code, written from
// Q.23: two sine tones, one per group, plus seeded white noise).
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDecoder } from '@/sdr/decoders/dtmf/load.js';
import { DTMF_HIGH_HZ, DTMF_KEYS, DTMF_LOW_HZ, DTMF_RECEIVER } from '@/sdr/decoders/dtmf/detector.js';
import { goertzelPower } from '@/sdr/decoders/dtmf/goertzel.js';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { loadProductRegistry } from './helpers/decoderRegistry.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { dtmfBurst, speechLike as u1SpeechLike } from './helpers/dtmfGen.js';

const RATE = 48_000;
const BLOCK = 328; // the VFO loop's audio block at 2.4 MS/s
const START = 1_800_000_000_000;
const FREQ = 145_500_000;

// ---- the local generator (Q.23 facts only) --------------------------------
const LOW = [697, 770, 852, 941];
const HIGH = [1209, 1336, 1477, 1633];
const KEYS = '123A456B789C*0#D';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
}
const gaussOf = u => () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());

/**
 * Audio of `digits` (one string, one burst): each tone `toneMs`, `gapMs`
 * apart. `twistDb` = high group level over low group level; `lowPct` /
 * `highPct` shift each group's frequency; `interruptMs` cuts a hole in the
 * middle of every tone; `highHarmonicDb` adds the high tone's second
 * harmonic at that level re the tone. Noise is white over the 48 kHz audio band at
 * `snrDb` below the two tones' total power (null: none).
 */
function dtmfAudio(digits, { toneMs = 60, gapMs = 60, toneMsOf = null, gapMsOf = null, twistDb = 0, lowPct = 0, highPct = 0,
  amp = 0.2, snrDb = null, leadMs = 300, tailMs = 2000, seed = 1, interruptMs = 0, highHarmonicDb = null } = {}) {
  const u = rng(seed);
  const gauss = gaussOf(u);
  const parts = [];
  let total = Math.round((leadMs * RATE) / 1000);
  const plan = [];
  for (let i = 0; i < digits.length; i++) {
    const on = Math.round(((toneMsOf ? toneMsOf(i) : toneMs) * RATE) / 1000);
    const off = Math.round(((gapMsOf ? gapMsOf(i) : gapMs) * RATE) / 1000);
    plan.push({ at: total, on, key: KEYS.indexOf(digits[i]) });
    total += on + (i < digits.length - 1 ? off : 0);
  }
  total += Math.round((tailMs * RATE) / 1000);
  const out = new Float32Array(total);
  const ah = amp * 10 ** (twistDb / 20);
  for (const { at, on, key } of plan) {
    const fl = LOW[key >> 2] * (1 + lowPct / 100);
    const fh = HIGH[key & 3] * (1 + highPct / 100);
    const pl = u() * 2 * Math.PI;
    const ph = u() * 2 * Math.PI;
    const holeAt = Math.round((on - (interruptMs * RATE) / 1000) / 2);
    const holeEnd = holeAt + Math.round((interruptMs * RATE) / 1000);
    for (let n = 0; n < on; n++) {
      if (interruptMs > 0 && n >= holeAt && n < holeEnd) continue;
      out[at + n] = amp * Math.sin((2 * Math.PI * fl * n) / RATE + pl) + ah * Math.sin((2 * Math.PI * fh * n) / RATE + ph);
      if (highHarmonicDb !== null) out[at + n] += ah * 10 ** (highHarmonicDb / 20) * Math.sin((4 * Math.PI * fh * n) / RATE);
    }
  }
  if (snrDb !== null) {
    const sigma = Math.sqrt(((amp * amp + ah * ah) / 2) / 10 ** (snrDb / 10));
    for (let n = 0; n < total; n++) out[n] += sigma * gauss();
  }
  parts.push(out);
  return { samples: out, plan };
}

/**
 * Speech-shaped audio (own, for talk-off): a voiced source whose pitch glides
 * between 85 and 250 Hz, all its harmonics up to 3.8 kHz, shaped by three
 * two-pole formant resonances that sweep their usual ranges, a syllable envelope, unvoiced
 * hiss between syllables and short silences.
 */
function speechLike(seconds, seed) {
  const u = rng(seed);
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  const phases = new Float64Array(48);
  let f0 = 140;
  let f0Target = 140;
  const F = [500, 1500, 2500];
  const Ft = [500, 1500, 2500];
  const ranges = [[250, 900], [850, 2400], [2300, 3300]];
  const widths = [90, 120, 160];
  let env = 0;
  let syllableLeft = 0;
  let voiced = true;
  let level = 0.2;
  const gains = new Float64Array(48);
  const gauss = gaussOf(u);
  for (let i = 0; i < n; i++) {
    if (i % 480 === 0) { // every 10 ms: glide the parameters
      if (syllableLeft <= 0) {
        syllableLeft = Math.round((80 + u() * 260) / 10);
        voiced = u() < 0.75;
        level = u() < 0.15 ? 0 : 0.08 + u() * 0.25;
        f0Target = 85 + u() * 165;
        for (let k = 0; k < 3; k++) Ft[k] = ranges[k][0] + u() * (ranges[k][1] - ranges[k][0]);
      }
      syllableLeft -= 1;
      f0 += (f0Target - f0) * 0.15;
      for (let k = 0; k < 3; k++) F[k] += (Ft[k] - F[k]) * 0.2;
      for (let h = 1; h < 48; h++) {
        const hz = h * f0;
        let g = 0;
        if (hz < 3800) for (let k = 0; k < 3; k++) {
          // A two-pole resonance (|H| = 1 at F, bandwidth B), not a Gaussian:
          // its tails are what make voiced speech more than two pure partials.
          const r = hz / F[k];
          const b = widths[k] / F[k];
          g += b / Math.sqrt((1 - r * r) ** 2 + (r * b) ** 2) / (k + 1);
        }
        gains[h] = (g + 0.02) / Math.sqrt(h);
      }
    }
    env += ((voiced || level === 0 ? level : level * 0.3) - env) * 0.002;
    let s = 0;
    if (voiced) {
      for (let h = 1; h < 48; h++) {
        if (gains[h] < 0.005) continue;
        phases[h] += (2 * Math.PI * h * f0) / RATE;
        s += gains[h] * Math.sin(phases[h]);
      }
    } else s = gauss() * 0.5;
    out[i] = env * s;
  }
  return out;
}

/** The dtmfBurst with this file's lead and tail (300 ms, 2 s), samples only. */
const burst = (digits, opts = {}) => ({ samples: dtmfBurst(digits, { leadMs: 300, tailMs: 2000, ...opts }).samples });

const cut = samples => {
  const blocks = [];
  for (let at = 0; at < samples.length; at += BLOCK) blocks.push(samples.subarray(at, Math.min(at + BLOCK, samples.length)));
  return blocks;
};

function decode(samples, d = createDecoder({ rateHz: RATE, settings: { freqHz: FREQ }, now: () => 0 }), start = START) {
  let at = start;
  for (const b of cut(samples)) {
    d.process(b, RATE, at);
    at += (b.length * 1000) / RATE;
  }
  return { d, rows: d.snapshot()?.list?.rows ?? [], end: at };
}
const texts = rows => rows.map(r => r.text);

let spies;
beforeEach(() => { spies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Q.23 / Q.24 facts', () => {
  it('the eight frequencies and the 4 × 4 keypad (Q.23)', () => {
    expect([...DTMF_LOW_HZ]).toEqual(LOW);
    expect([...DTMF_HIGH_HZ]).toEqual(HIGH);
    expect(DTMF_KEYS).toBe(KEYS);
  });

  it('the receiver values sit inside Q.24 Table A-1 (AT&T and the European "Danish" column)', () => {
    const r = DTMF_RECEIVER;
    // Frequency: every operate limit (≤ 1.5 % + 2 Hz) inside the decision, every non-operate (≥ 3.5 %) outside.
    for (const f of [...LOW, ...HIGH]) {
      const limit = r.freqTolPct / 100 * f + r.freqTolHz;
      expect(limit).toBeGreaterThan(0.015 * f + 2);
      expect(limit).toBeLessThan(0.035 * f);
    }
    // Twist: +4 / −8 dB (AT&T) and ±6 dB (Danish) operate.
    expect(r.twistMaxDb).toBeGreaterThanOrEqual(6);
    expect(r.twistMinDb).toBeLessThanOrEqual(-8);
    // Timing: operate ≥ 40 ms, non-operate ≤ 20 ms, pause ≥ 40 ms, interruption ≤ 20 ms (Danish).
    expect(r.minToneMs).toBeGreaterThan(20);
    expect(r.minToneMs).toBeLessThan(40);
    expect(r.minPauseMs).toBeGreaterThan(20);
    expect(r.minPauseMs).toBeLessThan(40);
    expect(r.burstEndMs).toBe(1500);
    expect(Object.isFrozen(r)).toBe(true);
  });

  it('goertzelPower equals |DFT|² of the window', () => {
    const x = new Float32Array(160);
    for (let i = 0; i < x.length; i++) x[i] = Math.sin(i * 0.37) + 0.3 * Math.cos(i * 1.9);
    const w = (2 * Math.PI * 852) / 8000;
    let re = 0;
    let im = 0;
    for (let i = 0; i < x.length; i++) {
      re += x[i] * Math.cos(w * i);
      im -= x[i] * Math.sin(w * i);
    }
    expect(goertzelPower(x, x.length, 2 * Math.cos(w))).toBeCloseTo(re * re + im * im, 6);
  });
});

describe('digits', () => {
  it('all 16 digits in one burst; one row after 1.5 s, stamped with the stream time', () => {
    const { samples, plan } = dtmfAudio(KEYS);
    const { rows } = decode(samples);
    expect(texts(rows)).toEqual([KEYS]);
    const [row] = rows;
    expect(row).toMatchObject({ freqHz: FREQ, digits: 16, text: KEYS });
    const firstMs = START + (plan[0].at * 1000) / RATE;
    expect(Math.abs(row.atMs - firstMs)).toBeLessThanOrEqual(15);
    const last = plan.at(-1);
    const spanMs = ((last.at + last.on - plan[0].at) * 1000) / RATE;
    expect(Math.abs(row.durationMs - spanMs)).toBeLessThanOrEqual(25);
    expect(typeof row.key).toBe('string');
  });

  it('no row while the burst is open (less than 1.5 s after the last digit)', () => {
    const { samples } = dtmfAudio('42', { tailMs: 1200 });
    expect(decode(samples).rows).toEqual([]);
  });

  it('two bursts 2 s apart are two rows, oldest first', () => {
    const a = dtmfAudio('123', { tailMs: 2000 }).samples;
    const b = dtmfAudio('#9', { leadMs: 0, seed: 2 }).samples;
    const both = new Float32Array(a.length + b.length);
    both.set(a);
    both.set(b, a.length);
    expect(texts(decode(both).rows)).toEqual(['123', '#9']);
  });

  it('operates at ±1.5 % on either group, never at ±3.5 %', () => {
    for (const pct of [1.5, -1.5]) {
      expect(texts(decode(burst(KEYS, { lowPct: pct }).samples).rows)).toEqual([KEYS]);
      expect(texts(decode(burst(KEYS, { highPct: pct }).samples).rows)).toEqual([KEYS]);
      expect(texts(decode(burst(KEYS, { lowPct: pct, highPct: -pct }).samples).rows)).toEqual([KEYS]);
    }
    for (const pct of [3.5, -3.5, 5, -5]) {
      expect(decode(burst(KEYS, { lowPct: pct }).samples).rows).toEqual([]);
      expect(decode(burst(KEYS, { highPct: pct }).samples).rows).toEqual([]);
    }
  });

  it('twist +4 / −8 dB (AT&T) and ±6 dB (Danish) operate', () => {
    for (const twistDb of [4, -8, 6, -6]) {
      expect(texts(decode(burst(KEYS, { twistDb }).samples).rows)).toEqual([KEYS]);
    }
  });

  it('the corners: ±1.5 % on both groups with twist +4, −8 and +6 dB, at 15 dB SNR', () => {
    for (const offsetPct of [1.5, -1.5]) {
      for (const twistDb of [4, -8, 6]) {
        expect(texts(decode(burst(KEYS, { offsetPct, twistDb, snrDb: 15, seed: 3 }).samples).rows)).toEqual([KEYS]);
      }
    }
  });

  it('a single tone of either group is no digit (one and only one frequency of each group)', () => {
    const { samples } = burst(KEYS, { twistDb: -60 });
    expect(decode(samples).rows).toEqual([]);
    const { samples: s2 } = burst(KEYS, { twistDb: 60, amp: 0.2 * 1e-3 });
    expect(decode(s2).rows).toEqual([]);
  });

  it('a second harmonic at −10 dB is speech, not DTMF; one at −26 dB (inside Q.23\'s −20 dB distortion) operates', () => {
    expect(decode(dtmfAudio(KEYS, { highHarmonicDb: -10 }).samples).rows).toEqual([]);
    expect(texts(decode(dtmfAudio(KEYS, { highHarmonicDb: -26 }).samples).rows)).toEqual([KEYS]);
  });

  it('a pair gliding at 320 Hz/s (a speech partial) is no digit; one gliding at 40 Hz/s is', () => {
    const glide = rate => {
      const out = new Float32Array(Math.round(2.6 * RATE));
      const on = Math.round(0.045 * RATE);
      const at = Math.round(0.3 * RATE);
      for (let n = 0; n < on; n++) {
        const t = (n - on / 2) / RATE;
        // phase of f(t) = f0 + rate·t, centred on the Q.23 frequency
        const ph = f => 2 * Math.PI * (f * t + (rate * t * t) / 2);
        out[at + n] = 0.2 * Math.sin(ph(LOW[1])) + 0.2 * Math.sin(ph(HIGH[1]));
      }
      return out;
    };
    expect(decode(glide(320)).rows).toEqual([]);
    expect(texts(decode(glide(40)).rows)).toEqual(['5']);
  });

  it('a tone of 40 ms operates, one of 20 ms does not', () => {
    expect(texts(decode(burst(KEYS, { toneMs: 40, gapMs: 60 }).samples).rows)).toEqual([KEYS]);
    expect(decode(burst(KEYS, { toneMs: 20, gapMs: 60 }).samples).rows).toEqual([]);
  });

  it('a pause of 40 ms separates repeats; an interruption of 20 ms does not split a digit', () => {
    expect(texts(decode(burst('5555', { toneMs: 60, gapMs: 40 }).samples).rows)).toEqual(['5555']);
    expect(texts(decode(dtmfAudio('5', { toneMs: 120, interruptMs: 20 }).samples).rows)).toEqual(['5']);
    expect(texts(decode(dtmfAudio('5', { toneMs: 120, interruptMs: 10 }).samples).rows)).toEqual(['5']);
  });

  it('≥ 99 % of digits at 15 dB SNR (white noise over the audio band), durations 50–100 ms', () => {
    const u = rng(77);
    let want = 0;
    let got = 0;
    for (let n = 0; n < 40; n++) {
      let digits = '';
      for (let i = 0; i < 10; i++) digits += KEYS[Math.floor(u() * 16)];
      const tone = Array.from({ length: 10 }, () => 50 + u() * 50);
      const gap = Array.from({ length: 10 }, () => 50 + u() * 50);
      const { rows } = decode(dtmfAudio(digits, { toneMsOf: i => tone[i], gapMsOf: i => gap[i], snrDb: 15, seed: 1000 + n }).samples);
      want += digits.length;
      got += lcs(digits, rows.map(r => r.text).join(''));
      // Nothing extra either: no row holds more digits than were sent.
      expect(rows.map(r => r.text).join('').length).toBeLessThanOrEqual(digits.length);
    }
    globalThis.__dtmfAccuracy = got / want;
    expect(got / want).toBeGreaterThanOrEqual(0.99);
  }, 60_000);
});

it('≥ 99 % of digits at 15 dB SNR on the independent dtmfBurst (60 / 60 ms)', () => {
  const u = rng(78);
  let want = 0;
  let got = 0;
  for (let n = 0; n < 40; n++) {
    let digits = '';
    for (let i = 0; i < 10; i++) digits += KEYS[Math.floor(u() * 16)];
    const text = decode(burst(digits, { snrDb: 15, seed: 2000 + n }).samples).rows.map(r => r.text).join('');
    want += digits.length;
    got += lcs(digits, text);
    expect(text.length).toBeLessThanOrEqual(digits.length);
  }
  expect(got / want).toBeGreaterThanOrEqual(0.99);
}, 60_000);

function lcs(a, b) {
  const prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : Math.max(prev[j], prev[j - 1]);
      diag = up;
    }
  }
  return prev[b.length];
}

describe('talk-off and robustness', () => {
  it('60 s of noise and 60 s of speech-shaped audio (the helper\'s, two seeds; the local one, two seeds) give no digit', () => {
    const u = rng(5);
    const gauss = gaussOf(u);
    const noise = new Float32Array(60 * RATE);
    for (let i = 0; i < noise.length; i++) noise[i] = 0.2 * gauss();
    expect(decode(noise).rows).toEqual([]);
    for (const speech of [u1SpeechLike(60, 1), u1SpeechLike(60, 2), speechLike(60, 11), speechLike(60, 12)]) {
      const { d, rows } = decode(speech);
      expect(rows).toEqual([]);
      expect(d.stats().messages).toBe(0);
    }
  }, 120_000);

  it('fuzz: odd blocks, NaN, Infinity, clipping, rate changes, empty blocks never throw', () => {
    const u = rng(99);
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => 0 });
    let at = START;
    for (let i = 0; i < 400; i++) {
      const n = Math.floor(u() * 2000);
      const b = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const r = u();
        b[k] = r < 0.01 ? NaN : r < 0.02 ? Infinity : r < 0.03 ? -Infinity : (u() * 2 - 1) * (r < 0.5 ? 1 : 40);
      }
      const rate = u() < 0.05 ? [8000, 24_000, 44_100, 96_000][Math.floor(u() * 4)] : RATE;
      expect(() => d.process(b, rate, at)).not.toThrow();
      at += (n * 1000) / rate;
      if (u() < 0.02) d.reset();
      if (u() < 0.02) d.setSettings({ freqHz: 1 + Math.floor(u() * 1e9) });
    }
    expect(() => d.snapshot()).not.toThrow();
    // It still decodes afterwards (NaN does not poison the state).
    d.reset();
    expect(texts(decode(burst('0#', {}).samples, d, at).rows)).toEqual(['0#']);
  });

  it('a digit split across blocks of any length decodes the same', () => {
    const { samples } = burst('147*', { snrDb: 25 });
    for (const size of [1, 7, 160, 4096, 48_000]) {
      const d = createDecoder({ rateHz: RATE, settings: { freqHz: FREQ }, now: () => 0 });
      let at = START;
      for (let i = 0; i < samples.length; i += size) {
        const b = samples.subarray(i, i + size);
        d.process(b, RATE, at);
        at += (b.length * 1000) / RATE;
      }
      expect(texts(d.snapshot().list.rows)).toEqual(['147*']);
    }
  });
});

describe('CPU', () => {
  it('the decoder on 1 s of 48 kHz audio ≤ 0.01× of one NFM VfoChannel', () => {
    const baseline = nfmBaseline();
    const blocks = cut(burst('0123456789', { snrDb: 20, tailMs: 0, leadMs: 0 }).samples.subarray(0, RATE));
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => 0 });
    let at = START;
    const ratio = bestRatio(() => { for (const b of blocks) { d.process(b, RATE, at); at += (b.length * 1000) / RATE; } }, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B61: ratio };
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B61: ratio })}\n`);
    expect(ratio).toBeLessThanOrEqual(0.01);
  }, 60_000);
});

describe('dtmf is L0 and exports', () => {
  it('through a real host: the L0 entry runs on a VFO\'s audio and its output leaves as CSV and JSON holding the digits', async () => {
    const r = await loadProductRegistry();
    const entry = r.decoderById('dtmf');
    expect(legalRules(entry)).toEqual({ persist: true, export: true, bridge: false, notice: true });
    expect(entry.exports).toEqual(['csv', 'json']);
    const emit = vi.fn();
    let clock = 0;
    const host = new DecoderHost({ now: () => 0, wallNow: () => START + clock, emit });
    expect(await host.start(entry, { kind: 'vfo', vfoId: 'A' }, { freqHz: FREQ })).toEqual({ ok: true });
    await vi.waitFor(() => expect(host.runs()[0]?.status).not.toBe('starting'));
    const { samples } = burst('911', { snrDb: 25 });
    for (const b of cut(samples)) {
      host.feedAudio('A', b);
      clock += (b.length * 1000) / RATE;
      host.endBlock(clock);
    }
    const out = host.output('dtmf');
    expect(out.legalClass).toBe('L0');
    expect(legalRules(out)).toEqual({ persist: true, export: true, bridge: false, notice: true });
    expect(out.view.list.rows.map(x => x.text)).toEqual(['911']);
    for (const format of entry.exports) {
      const file = exportOutput(out, format);
      expect(file.ok, format).toBe(true);
      expect(await file.blob.text(), format).toContain('911');
    }
    host.stopAll('test');
  });

  it('a production registry offers dtmf', async () => {
    const r = await loadProductRegistry();
    expect(r.DECODERS.some(e => e.id === 'dtmf')).toBe(true);
    expect(r.decoderById('dtmf').exports).toEqual(['csv', 'json']);
  });

  it('every dtmf file is own code naming its standard', () => {
    for (const f of readdirSync('src/sdr/decoders/dtmf')) {
      const text = readFileSync(`src/sdr/decoders/dtmf/${f}`, 'utf8');
      const [l1, l2] = text.split('\n');
      expect(l1).toBe('// App code (not a port).');
      expect(l2).toMatch(/ITU-T Q\.2[34]|Lyons/);
      expect(text).not.toMatch(/multimon|GPL|LGPL/);
    }
  });
});
