// The ncdxf decoder fed by the REAL CW chain
// (a VfoChannel in CW mode, the audio the decoder tap receives), not only
// ncdxfGen's ideal tone. The beacon is a keyed carrier on the VFO's frequency
// (the schedule and key timing are the generator's: ncdxfGen.js, talkOffCorpus.js).
import { describe, expect, it } from 'vitest';
import { VfoChannel } from '@/sdr/vfo/vfo-channel.js';
import { createDecoder } from '@/sdr/decoders/ncdxf/load.js';
import { NCDXF_DASH_WINDOWS_MS, NCDXF_POWER_W, NCDXF_SLOT_MS, ncdxfBeaconAt } from './helpers/ncdxfGen.js';
import { morseWindows } from './helpers/talkOffCorpus.js';

const RATE = 48_000;
const T0 = Date.UTC(2026, 9, 30, 12, 0, 0);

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

/** Key envelope (amplitude) of seconds of a 14.100 MHz listen from T0 (UTC = stream time). */
function envelope(seconds, amp) {
  const n = Math.round(seconds * RATE);
  const env = new Float32Array(n);
  for (let slotMs = T0; slotMs < T0 + seconds * 1000; slotMs += NCDXF_SLOT_MS) {
    const b = ncdxfBeaconAt(slotMs + 1, 14_100_000);
    const keyed = morseWindows(b.call, 22, 0).windows.map(([a, c]) => [a, c, 0]);
    NCDXF_DASH_WINDOWS_MS.forEach(([a, c], i) => keyed.push([a / 1000, c / 1000, i]));
    for (const [a, c, lv] of keyed) {
      const i0 = Math.round(((slotMs - T0) / 1000 + a) * RATE);
      const i1 = Math.min(n, Math.round(((slotMs - T0) / 1000 + c) * RATE));
      const g = amp * Math.sqrt(NCDXF_POWER_W[lv] / 100);
      for (let i = i0; i < i1; i++) env[i] = g;
    }
  }
  return env;
}

function run({ seconds = 80, amp = 0.2, noise = 0.001, agc = 'medium', pitchHz = 700, offsetHz = 0 }) {
  const env = envelope(seconds, amp);
  const ch = new VfoChannel({ sampleRate: RATE, mode: 'cw', bandwidth: 500, cwPitchHz: pitchHz, agcPreset: agc, squelchEnabled: false });
  const d = createDecoder({ rateHz: RATE, settings: { freqHz: 14_100_000, pitchHz }, now: () => 0 });
  const u = rng(5);
  const g = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  const B = 480;
  let at = T0;
  for (let i = 0; i < env.length; i += B) {
    const m = Math.min(B, env.length - i);
    const I = new Float32Array(m);
    const Q = new Float32Array(m);
    for (let k = 0; k < m; k++) {
      const ph = (2 * Math.PI * offsetHz * (i + k)) / RATE;
      I[k] = env[i + k] * Math.cos(ph) + noise * g();
      Q[k] = env[i + k] * Math.sin(ph) + noise * g();
    }
    const audio = ch.process(I, Q);
    d.process(audio.slice(), RATE, at);
    at += (audio.length * 1000) / RATE;
  }
  return d.snapshot().table.rows.map(r => r.cells);
}

describe('ncdxf through the real CW VfoChannel', () => {
  for (const noise of [0.03, 0.1]) {
    it(`hears the beacon at a moderate SNR (noise ${noise})`, () => {
      expect(run({ noise }).some(r => r.state === 'heard')).toBe(true);
    }, 60_000);
  }
  it('hears nothing on noise alone', () => {
    expect(run({ amp: 0, noise: 0.003 }).some(r => r.state === 'heard')).toBe(false);
  }, 60_000);
  for (const agc of ['medium', 'off']) {
    it(`hears the scheduled beacon (agc ${agc}, noisy)`, () => {
      const rows = run({ agc, noise: 0.003 });
      expect(rows.some(r => r.state === 'heard')).toBe(true);
    }, 60_000);
    it(`hears an almost noiseless tone (agc ${agc})`, () => {
      const rows = run({ agc, noise: 1e-6 });
      expect(rows.some(r => r.state === 'heard')).toBe(true);
    }, 60_000);
  }
});
