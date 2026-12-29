// App code (not a port).
// DTMF bursts and a speech-shaped talk-off signal for the tests. From ITU-T Q.23 (the two groups:
// 697 / 770 / 852 / 941 Hz and 1209 / 1336 / 1477 / 1633 Hz, the 4 × 4
// keypad) and, for speechLike, the textbook source–filter model of voiced
// speech (a glottal pitch train shaped by three formant resonances).
// Imports nothing.

export const DTMF_LOW_HZ = Object.freeze([697, 770, 852, 941]);
export const DTMF_HIGH_HZ = Object.freeze([1209, 1336, 1477, 1633]);
export const DTMF_KEYPAD = Object.freeze(['123A', '456B', '789C', '*0#D']);

/** The two Q.23 frequencies of a key: { low, high } in Hz, or null. */
export function dtmfPair(key) {
  const k = String(key).toUpperCase();
  for (let row = 0; row < 4; row++) {
    const col = DTMF_KEYPAD[row].indexOf(k);
    if (col >= 0) return { low: DTMF_LOW_HZ[row], high: DTMF_HIGH_HZ[col] };
  }
  return null;
}

/** A seeded uniform PRNG (mulberry32). */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A standard normal source on a uniform one (Box–Muller). */
export function gauss(uniform) {
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

/**
 * Audio of one burst of `digits` (a string of keypad keys): each digit a
 * tone pair `toneMs` long, `gapMs` of silence between digits, `leadMs`
 * before the first and `tailMs` after the last.
 *
 * - `twistDb`: the high group's level over the low group's (+4 = high 4 dB
 *   louder). `amp` is the low tone's amplitude.
 * - `offsetPct`: both tones off their Q.23 frequency by that percentage
 *   (`lowPct` / `highPct` move one group alone and win over it).
 * - `snrDb`: white Gaussian noise at that many dB below the tone pair's mean
 *   power (over the whole 0 … rate/2 band), across the whole buffer; null
 *   for none.
 * - Each tone starts at a seeded random phase.
 *
 * Returns { samples: Float32Array, rateHz, digits: [{ key, startSample, endSample }] }.
 */
export function dtmfBurst(digits, {
  toneMs = 60, gapMs = 60, twistDb = 0, offsetPct = 0, lowPct, highPct, snrDb = null,
  amp = 0.2, leadMs = 0, tailMs = 0, rateHz = 48_000, seed = 1,
} = {}) {
  const keys = [...String(digits)];
  const pairs = keys.map(key => {
    const pair = dtmfPair(key);
    if (!pair) throw new RangeError(`not a DTMF key: ${key}`);
    return pair;
  });
  const toN = ms => Math.round((ms * rateHz) / 1000);
  const toneN = toN(toneMs);
  const gapN = toN(gapMs);
  const total = toN(leadMs) + keys.length * toneN + Math.max(0, keys.length - 1) * gapN + toN(tailMs);
  const out = new Float32Array(total);
  const u = rng(seed);
  const lowMul = 1 + (lowPct ?? offsetPct) / 100;
  const highMul = 1 + (highPct ?? offsetPct) / 100;
  const highAmp = amp * 10 ** (twistDb / 20);
  const marks = [];
  let at = toN(leadMs);
  for (let d = 0; d < keys.length; d++) {
    const wl = (2 * Math.PI * pairs[d].low * lowMul) / rateHz;
    const wh = (2 * Math.PI * pairs[d].high * highMul) / rateHz;
    const pl = 2 * Math.PI * u();
    const ph = 2 * Math.PI * u();
    for (let n = 0; n < toneN; n++) out[at + n] = amp * Math.sin(wl * n + pl) + highAmp * Math.sin(wh * n + ph);
    marks.push({ key: keys[d], startSample: at, endSample: at + toneN });
    at += toneN + gapN;
  }
  if (snrDb !== null && snrDb !== undefined) {
    const power = (amp * amp + highAmp * highAmp) / 2;
    const sigma = Math.sqrt(power / 10 ** (snrDb / 10));
    const g = gauss(rng(seed ^ 0x9e3779b9));
    for (let n = 0; n < total; n++) out[n] += sigma * g();
  }
  return { samples: out, rateHz, digits: marks };
}

// Three formant ranges (Hz) and bandwidths of adult voiced speech (textbook
// source–filter model): the formants glide inside them, one target a syllable.
const FORMANTS = Object.freeze([
  { lo: 300, hi: 900, bw: 90 },
  { lo: 900, hi: 2500, bw: 120 },
  { lo: 2400, hi: 3300, bw: 180 },
]);

/**
 * `seconds` of a speech-shaped signal for talk-off tests (no digit should be
 * found in it): syllables of 120 … 320 ms at 3 … 6 a second with short pauses;
 * each voiced syllable a pitch train (f0 gliding inside 90 … 260 Hz, every
 * harmonic up to 4 kHz) whose harmonics are weighted by three formant
 * resonances gliding between random targets; one syllable in five is an
 * unvoiced (noise) burst. RMS about 0.1. Deterministic for a seed.
 *
 * Returns a Float32Array at `rateHz`.
 */
export function speechLike(seconds, seed = 1, { rateHz = 48_000 } = {}) {
  const total = Math.round(seconds * rateHz);
  const out = new Float32Array(total);
  const u = rng(seed);
  const g = gauss(rng(seed ^ 0x51ed27));
  const between = (lo, hi) => lo + (hi - lo) * u();
  const maxHarm = 40;
  const phase = new Float64Array(maxHarm + 1);
  let f0 = between(100, 220);
  const formant = FORMANTS.map(f => between(f.lo, f.hi));
  let at = 0;
  while (at < total) {
    const syll = Math.round(between(0.12, 0.32) * rateHz);
    const pause = Math.round(between(0.03, 0.18) * rateHz);
    const voiced = u() >= 0.2;
    const f0To = Math.min(260, Math.max(90, f0 * between(0.8, 1.25)));
    const formTo = FORMANTS.map(f => between(f.lo, f.hi));
    const end = Math.min(total, at + syll);
    const n0 = at;
    for (let n = at; n < end; n++) {
      const x = (n - n0) / syll; // 0 … 1 across the syllable
      const env = Math.sin(Math.PI * x) ** 2; // rise and fall, no click
      if (!voiced) {
        out[n] = 0.06 * env * g();
        continue;
      }
      const pitch = f0 + (f0To - f0) * x;
      let s = 0;
      for (let h = 1; h <= maxHarm; h++) {
        const fh = pitch * h;
        if (fh > 4000) break;
        phase[h] += (2 * Math.PI * fh) / rateHz;
        // The harmonic's weight: the sum of three resonance curves at fh, with a
        // −6 dB/octave glottal tilt.
        let w = 0;
        for (let i = 0; i < 3; i++) {
          const fc = formant[i] + (formTo[i] - formant[i]) * x;
          const d = (fh - fc) / FORMANTS[i].bw;
          w += (i === 0 ? 1 : i === 1 ? 0.6 : 0.3) / (1 + d * d);
        }
        s += (w / h) * Math.sin(phase[h]);
      }
      out[n] = 0.12 * env * s;
    }
    f0 = f0To;
    for (let i = 0; i < 3; i++) formant[i] = formTo[i];
    at = end + pause;
  }
  // Normalise to RMS 0.1.
  let p = 0;
  for (let n = 0; n < total; n++) p += out[n] * out[n];
  const rms = Math.sqrt(p / Math.max(1, total));
  if (rms > 0) for (let n = 0; n < total; n++) out[n] *= 0.1 / rms;
  return out;
}
