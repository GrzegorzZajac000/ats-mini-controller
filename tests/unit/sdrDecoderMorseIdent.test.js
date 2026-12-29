// App code (not a port). The
// Morse ident reader. The signal is built here from public sources
// (ICAO Annex 10 Vol I §3.3.6.5 / §3.1.3.9: international Morse, about 7 wpm,
// 1 020 Hz ± 50 Hz, repeated) and ITU-R M.1677 timing (dash = 3 dits, gaps
// 1 / 3 / 7 dits). It imports nothing from src/sdr/decoders but the unit
// under test.
import { describe, expect, it } from 'vitest';
import { createMorseIdent } from '@/sdr/decoders/morse/ident.js';

const RATE = 8_000;
const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
  N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

/** Key-down intervals [from, to) in seconds for `text` repeated `repeats` times, `gapS` between repeats. */
function keying(text, { wpm = 7, repeats = 4, gapS = 6, leadS = 1 } = {}) {
  const dit = 1.2 / wpm;
  const on = [];
  let t = leadS;
  for (let rep = 0; rep < repeats; rep++) {
    [...text].forEach((ch, li) => {
      if (li) t += 3 * dit;
      [...MORSE[ch]].forEach((el, ei) => {
        if (ei) t += dit;
        const len = el === '.' ? dit : 3 * dit;
        on.push([t, t + len]);
        t += len;
      });
    });
    t += gapS;
  }
  return { on, end: t };
}

/** Audio: a keyed tone of `depth` amplitude over white noise of `sigma`. */
function identAudio(text, { pitchHz = 1020, depth = 0.1, sigma = 0.02, seed = 1, ...k } = {}) {
  const { on, end } = keying(text, k);
  const n = Math.round(end * RATE);
  const out = new Float32Array(n);
  const r = rng(seed);
  for (let i = 0; i < n; i++) out[i] = sigma * gauss(r);
  for (const [a, b] of on) {
    for (let i = Math.round(a * RATE); i < Math.min(n, Math.round(b * RATE)); i++) out[i] += depth * Math.sin((2 * Math.PI * pitchHz * i) / RATE);
  }
  return out;
}

function run(audio, { pitchHz = 1020, chunk = 1_000 } = {}) {
  const found = [];
  const id = createMorseIdent({ rateHz: RATE, pitchHz, onIdent: (text, info) => found.push({ text, ...info }) });
  for (let at = 0; at < audio.length; at += chunk) id.push(audio.subarray(at, at + chunk), (at / RATE) * 1000);
  return { found, id };
}

describe('morse/ident.js', () => {
  it('a 3-letter ident at 7 wpm, 10 % depth, is reported after two equal repeats, and only with that text', () => {
    const { found } = run(identAudio('ABC'));
    expect(found.length).toBeGreaterThanOrEqual(1);
    for (const f of found) expect(f.text).toBe('ABC');
  });

  it('is not reported after a single transmission', () => {
    const { found } = run(identAudio('ABC', { repeats: 1 }));
    expect(found).toEqual([]);
  });

  it('two different words one after the other are not an ident (equal repeats only)', () => {
    const a = identAudio('ABC', { repeats: 1, seed: 11 });
    const b = identAudio('XYZ', { repeats: 1, seed: 12 });
    const both = new Float32Array(a.length + b.length);
    both.set(a, 0);
    both.set(b, a.length);
    expect(run(both).found).toEqual([]);
  });

  it('a weak ident (about 12 dB tone-to-noise in 125 Hz) is still read, and with the tone 50 Hz off', () => {
    for (const [seed, off] of [[31, 0], [32, 50], [33, -50]]) {
      const { found } = run(identAudio('EUR', { sigma: 0.1, pitchHz: 1020 + off, seed, repeats: 5 }));
      expect(found.length).toBeGreaterThanOrEqual(1);
      for (const f of found) expect(f.text).toBe('EUR');
    }
  });

  it('a 4-letter localizer ident is read', () => {
    const { found } = run(identAudio('IGDN', { seed: 4 }));
    expect(found.length).toBeGreaterThanOrEqual(1);
    for (const f of found) expect(f.text).toBe('IGDN');
  });

  it.each([-50, -30, 0, 30, 50])('a tone %i Hz off the nominal pitch is tolerated', off => {
    const { found } = run(identAudio('KRK', { pitchHz: 1020 + off, seed: 5 }));
    expect(found.length).toBeGreaterThanOrEqual(1);
    for (const f of found) expect(f.text).toBe('KRK');
  });

  it('reports a plausible speed, a time inside the stream and an SNR', () => {
    const audio = identAudio('ABC');
    const { found } = run(audio);
    const f = found[0];
    expect(f.wpm).toBeGreaterThanOrEqual(5);
    expect(f.wpm).toBeLessThanOrEqual(10);
    expect(f.atMs).toBeGreaterThan(0);
    expect(f.atMs).toBeLessThanOrEqual((audio.length / RATE) * 1000 + 1);
    expect(Number.isFinite(f.snrDb)).toBe(true);
  });

  it('gives the same answer however the stream is cut into blocks', () => {
    const audio = identAudio('ABC', { seed: 9 });
    const a = run(audio, { chunk: 1_000 }).found.map(f => f.text);
    const b = run(audio, { chunk: 777 }).found.map(f => f.text);
    const c = run(audio, { chunk: 4_096 }).found.map(f => f.text);
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    expect(c.length).toBeGreaterThan(0);
    expect(new Set([...a, ...b, ...c])).toEqual(new Set(['ABC']));
  });

  it('noise alone gives no ident (several seeds, 3 minutes each)', () => {
    for (const seed of [1, 2, 3, 4]) {
      const r = rng(seed);
      const n = RATE * 180;
      const noise = new Float32Array(n);
      for (let i = 0; i < n; i++) noise[i] = 0.05 * gauss(r);
      expect(run(noise).found).toEqual([]);
    }
  }, 60_000);

  it('speech-like audio (syllable-keyed formant noise around the tone) gives no ident', () => {
    for (const seed of [1, 2, 3]) {
      const r = rng(100 + seed);
      const n = RATE * 180;
      const x = new Float32Array(n);
      let env = 0;
      let target = 0;
      let phase = 0;
      let f0 = 120;
      for (let i = 0; i < n; i++) {
        if (i % 1_200 === 0) {
          target = r() < 0.7 ? 0.2 + 0.4 * r() : 0;
          f0 = 90 + 80 * r();
        }
        env += (target - env) * 0.004;
        phase += (2 * Math.PI * f0) / RATE;
        // a glottal-ish buzz: harmonics up to 3.5 kHz, formants from the harmonic weights
        let s = 0;
        for (let h = 1; h * f0 < 3_500; h++) s += Math.sin(h * phase) / (1 + Math.abs(h * f0 - 900) / 300 + Math.abs(h * f0 - 1500) / 600);
        x[i] = env * 0.3 * s + 0.01 * gauss(r);
      }
      expect(run(x).found).toEqual([]);
    }
  }, 60_000);

  it('reset() forgets a half-heard ident', () => {
    const audio = identAudio('ABC', { repeats: 2 });
    const half = Math.floor(audio.length * 0.55);
    const found = [];
    const id = createMorseIdent({ rateHz: RATE, pitchHz: 1020, onIdent: t => found.push(t) });
    id.push(audio.subarray(0, half), 0);
    id.reset();
    id.push(audio.subarray(half), (half / RATE) * 1000);
    expect(found).toEqual([]);
  });
});
