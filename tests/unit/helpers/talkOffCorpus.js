// App code (not a port).
// A mixed audio corpus for talk-off and false-detection tests: speech-like segments, music-like
// tones, keyed CW, a steady tone, DTMF, five-tone selcall and white noise.
// The decoders under test must find nothing in it. Speech and DTMF come from
// dtmfGen.js (ITU-T Q.23 and a source-filter voice model), selcall from
// selcallGen.js. The Morse table is the ITU-R M.1677 alphabet written out
// here, so the helpers share it without touching src/decoders/.
import { dtmfBurst, speechLike } from './dtmfGen.js';
import { selcallAudio, SELCALL_IDS } from './selcallGen.js';

export const MORSE_CODE = Object.freeze({
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
  N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
});

/** [[fromS, toS], ...] key-down windows of `text` at `wpm` (dit = 1.2 / wpm s), starting at `startS`. Word gap 7 units. */
export function morseWindows(text, wpm, startS = 0) {
  const dit = 1.2 / wpm;
  const on = [];
  let t = startS;
  [...String(text).toUpperCase()].forEach(ch => {
    if (ch === ' ') { t += 4 * dit; return; } // 3 already added after the previous letter
    const code = MORSE_CODE[ch];
    if (!code) return;
    [...code].forEach((el, ei) => {
      if (ei) t += dit;
      const len = el === '.' ? dit : 3 * dit;
      on.push([t, t + len]);
      t += len;
    });
    t += 3 * dit;
  });
  return { windows: on, endS: t };
}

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
const gaussOf = u => () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());

/** Key-down windows rendered as a tone with 4 ms raised-cosine edges. */
export function keyedTone(windows, seconds, { pitchHz = 700, rateHz = 48_000, amp = 0.3, edgeMs = 4 } = {}) {
  const n = Math.round(seconds * rateHz);
  const out = new Float32Array(n);
  const edge = (edgeMs / 1000) * rateHz;
  let phase = 0;
  const w = (2 * Math.PI * pitchHz) / rateHz;
  let wi = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rateHz;
    while (wi < windows.length && t > windows[wi][1] + edgeMs / 1000) wi++;
    let g = 0;
    if (wi < windows.length) {
      const [a, b] = windows[wi];
      if (t >= a && t <= b) g = Math.min(1, (i - a * rateHz) / edge, (b * rateHz - i) / edge);
      if (g < 0) g = 0;
    }
    out[i] = amp * g * Math.sin(phase);
    phase += w;
  }
  return out;
}

/** Piano-ish chords: three notes with five harmonics each, a new chord every 0.4 ... 1.2 s, slight vibrato. */
export function musicLike(seconds, seed = 1, rateHz = 48_000) {
  const u = rng(seed);
  const n = Math.round(seconds * rateHz);
  const out = new Float32Array(n);
  let at = 0;
  while (at < n) {
    const len = Math.min(n - at, Math.round((0.4 + 0.8 * u()) * rateHz));
    const notes = [0, 1, 2].map(() => 130.8 * 2 ** ((Math.floor(u() * 36)) / 12));
    const vib = 5 + 2 * u();
    for (let k = 0; k < len; k++) {
      const t = k / rateHz;
      const env = Math.min(1, k / (0.01 * rateHz)) * Math.exp(-1.5 * t);
      let s = 0;
      for (const f of notes) for (let h = 1; h <= 5; h++) s += Math.sin(2 * Math.PI * f * h * t + 0.002 * h * Math.sin(2 * Math.PI * vib * t)) / (h * h);
      out[at + k] = 0.1 * env * s;
    }
    at += len;
  }
  return out;
}

const KINDS = ['speech', 'music', 'cw', 'steady', 'dtmf', 'selcall', 'noise'];
export const TALKOFF_KINDS = Object.freeze([...KINDS]);

function makeSegment(kind, seconds, seed, rateHz) {
  const u = rng(seed);
  const n = Math.round(seconds * rateHz);
  switch (kind) {
    case 'speech':
      return speechLike(seconds, seed, { rateHz });
    case 'music':
      return musicLike(seconds, seed, rateHz);
    case 'cw': {
      const words = ['CQ DX DE SP5XYZ K', 'TEST 599 73', 'QRZ DE N0CALL', 'VVV VVV VVV'];
      const wpm = 12 + Math.floor(u() * 15);
      const { windows } = morseWindows(words[Math.floor(u() * words.length)], wpm, 0.2);
      const rep = [];
      const unit = windows.length ? windows[windows.length - 1][1] + 1 : 3;
      for (let t = 0; t < seconds; t += unit) for (const [a, b] of windows) rep.push([a + t, b + t]);
      return keyedTone(rep, seconds, { pitchHz: 500 + Math.floor(u() * 400), rateHz });
    }
    case 'steady': {
      const out = new Float32Array(n);
      const f = 300 + u() * 1700;
      for (let i = 0; i < n; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * f * i) / rateHz);
      return out;
    }
    case 'dtmf': {
      const out = new Float32Array(n);
      let at = 0;
      while (at < n) {
        const d = '0123456789ABCD*#'.charAt(Math.floor(u() * 16)) + '0123456789'.charAt(Math.floor(u() * 10));
        const b = dtmfBurst(d, { rateHz, seed: Math.floor(u() * 1e6), leadMs: 100, tailMs: 400 }).samples;
        out.set(b.subarray(0, Math.min(b.length, n - at)), at);
        at += b.length;
      }
      return out;
    }
    case 'selcall': {
      const out = new Float32Array(n);
      let at = 0;
      while (at < n) {
        const std = SELCALL_IDS[Math.floor(u() * SELCALL_IDS.length)];
        const digits = Array.from({ length: 5 }, () => Math.floor(u() * 10)).join('');
        const b = selcallAudio({ standard: std, digits, rateHz, leadMs: 200, tailMs: 600, seed: Math.floor(u() * 1e6) }).samples;
        out.set(b.subarray(0, Math.min(b.length, n - at)), at);
        at += b.length;
      }
      return out;
    }
    default: {
      const g = gaussOf(u);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = 0.1 * g();
      return out;
    }
  }
}

/**
 * Lazily yields `{ kind, samples }` segments (segmentS long, kinds in a seeded
 * shuffle, all of them before any repeats) until `seconds` are produced, so a
 * 10-minute corpus never sits in memory whole. Audio at `rateHz`, RMS 0.05 ... 0.2.
 */
export function* talkOffSegments({ seconds = 600, rateHz = 48_000, seed = 1, segmentS = 10, kinds = KINDS } = {}) {
  const u = rng(seed);
  let left = seconds;
  let round = 0;
  while (left > 1e-9) {
    const order = [...kinds].sort(() => u() - 0.5);
    for (const kind of order) {
      if (left <= 1e-9) return;
      const len = Math.min(segmentS, left);
      yield { kind, samples: makeSegment(kind, len, (seed + round * 131 + KINDS.indexOf(kind) * 17) >>> 0, rateHz) };
      left -= len;
    }
    round += 1;
  }
}

/** The whole corpus in one buffer: { samples, rateHz, segments: [{ kind, startSample, endSample }] }. */
export function talkOffCorpus({ seconds = 60, rateHz = 48_000, seed = 1, segmentS = 10, kinds = KINDS } = {}) {
  const parts = [...talkOffSegments({ seconds, rateHz, seed, segmentS, kinds })];
  const total = parts.reduce((a, p) => a + p.samples.length, 0);
  const samples = new Float32Array(total);
  const segments = [];
  let at = 0;
  for (const p of parts) {
    samples.set(p.samples, at);
    segments.push({ kind: p.kind, startSample: at, endSample: at + p.samples.length });
    at += p.samples.length;
  }
  return { samples, rateHz, segments };
}
