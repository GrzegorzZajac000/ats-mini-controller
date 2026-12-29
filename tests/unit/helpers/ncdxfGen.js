// App code (not a port).
// The NCDXF/IARU International Beacon Project schedule and slot audio for the
// tests. Written from
// public sources (ncdxf.org/beacon, IARU, cross-checked with Wikipedia and G7RDX):
//   - five frequencies, 14.100 18.110 21.150 24.930 28.200 MHz;
//   - 18 beacons in a fixed order, a 10 s slot each, a 180 s cycle starting at
//     minute :00 UTC with 4U1UN on 14.100 MHz; at the end of a slot a beacon
//     steps to the next higher band and the next beacon takes the band it left;
//   - in a slot: the call sign at 22 wpm, then four one-second dashes at
//     100 W, 10 W, 1 W and 100 mW (10 dB steps), the call sign and the first
//     dash at 100 W.
// What the record does not give, chosen here (the decoder must use what the
// NCDXF recordings show; a real recording is the real check): the call sign starts at 0 s
// (22 wpm: 3.2 s for 4U1UN, 3.9 s for VK6RBP, so it is over by 4 s), the dashes
// are 1 s long and start 1.5 s apart from 4 s (4-5, 5.5-6.5, 7-8, 8.5-9.5 s);
// the wrap of the band index inside a cycle is modulo 18.
// Imports only talkOffCorpus.js (the Morse table and key timing).
import { morseWindows } from './talkOffCorpus.js';

export const NCDXF_FREQS_HZ = Object.freeze([14_100_000, 18_110_000, 21_150_000, 24_930_000, 28_200_000]);
export const NCDXF_CALLS = Object.freeze([
  '4U1UN', 'VE8AT', 'W6WX', 'KH6RS', 'ZL6B', 'VK6RBP', 'JA2IGY', 'RR9O', 'VR2B', '4S7B', 'ZS6DN', '5Z4B', '4X6TU', 'OH2B', 'CS3B', 'LU4AA', 'OA4B', 'YV5B',
]);
export const NCDXF_SLOT_MS = 10_000;
export const NCDXF_CYCLE_MS = 180_000;
/** The four dash windows inside a slot, ms from its start. */
export const NCDXF_DASH_WINDOWS_MS = Object.freeze([[4000, 5000], [5500, 6500], [7000, 8000], [8500, 9500]]);
export const NCDXF_POWER_W = Object.freeze([100, 10, 1, 0.1]);

/** The beacon on `freqHz` (or a frequency index 0-4) at UTC epoch `atMs`: { index, call, slotStartMs } or null off the five frequencies. */
export function ncdxfBeaconAt(atMs, freqHz) {
  const fi = freqHz >= 0 && freqHz < 5 ? freqHz : NCDXF_FREQS_HZ.indexOf(freqHz);
  if (fi < 0) return null;
  const slotStartMs = Math.floor(atMs / NCDXF_SLOT_MS) * NCDXF_SLOT_MS;
  const slot = Math.floor((((atMs % NCDXF_CYCLE_MS) + NCDXF_CYCLE_MS) % NCDXF_CYCLE_MS) / NCDXF_SLOT_MS);
  const index = (((slot - fi) % 18) + 18) % 18;
  return { index, call: NCDXF_CALLS[index], slotStartMs };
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

/**
 * CW-demodulated audio of `seconds` listening to one frequency.
 * - freqHz: one of the five; startMs: the decoder's stream time of sample 0 (UTC epoch ms
 *   when `streamOffsetMs` is 0); streamOffsetMs: stream time = UTC + offset (so the slot a
 *   decoder expects at stream time t is on the air at UTC t - offset).
 * - pitchHz, wpm (call sign speed, 22), snr100Db: the 100 W tone over noise in 500 Hz of audio;
 *   dashes are 0, -10, -20, -30 dB under it.
 * - offAir: call signs not transmitting; heardOnly: if given, only these call signs transmit.
 * - dropSlots: slot start times (UTC ms) that are silent (tone absent), e.g. a fade.
 * Returns { samples, rateHz, truth: [{ slotStartMs, call, index, onAir }] } (one entry per slot touched).
 */
export function ncdxfAudio({
  freqHz = 14_100_000, startMs = 0, seconds = 30, streamOffsetMs = 0, pitchHz = 700, wpm = 22, snr100Db = 25, rateHz = 48_000,
  offAir = [], dropSlots = [], amp = 0.3, seed = 1,
} = {}) {
  const n = Math.round(seconds * rateHz);
  const out = new Float32Array(n);
  const u = rng(seed);
  const truth = [];
  const utcStart = startMs - streamOffsetMs;
  const firstSlot = Math.floor(utcStart / NCDXF_SLOT_MS) * NCDXF_SLOT_MS;
  const edge = 0.005;
  let phase = u() * 2 * Math.PI;
  const w = (2 * Math.PI * pitchHz) / rateHz;
  const levels = NCDXF_POWER_W.map((_, i) => amp * 10 ** (-i / 2)); // power -10 dB per step: amplitude / sqrt(10)
  for (let slotMs = firstSlot; slotMs < utcStart + seconds * 1000; slotMs += NCDXF_SLOT_MS) {
    const b = ncdxfBeaconAt(slotMs + 1, freqHz);
    const onAir = !offAir.includes(b.call) && !dropSlots.includes(slotMs);
    truth.push({ slotStartMs: slotMs, call: b.call, index: b.index, onAir });
    if (!onAir) continue;
    const keyed = morseWindows(b.call, wpm, 0).windows.map(([a, c]) => [a, c, 0]);
    NCDXF_DASH_WINDOWS_MS.forEach(([a, c], i) => keyed.push([a / 1000, c / 1000, i]));
    for (const [a, c, level] of keyed) {
      const i0 = Math.max(0, Math.floor(((slotMs + a * 1000 - utcStart) / 1000) * rateHz));
      const i1 = Math.min(n, Math.ceil(((slotMs + c * 1000 - utcStart) / 1000) * rateHz));
      for (let i = i0; i < i1; i++) {
        const t = (utcStart + (i / rateHz) * 1000 - slotMs) / 1000;
        const g = Math.max(0, Math.min(1, (t - a) / edge, (c - t) / edge));
        out[i] += levels[level] * g * Math.sin(w * i + phase);
      }
    }
  }
  if (snr100Db !== null) {
    const sigma = Math.sqrt(((amp * amp) / 2 / 10 ** (snr100Db / 10)) * (rateHz / 2 / 500));
    const g = rng(seed ^ 0x9e3779b9);
    for (let i = 0; i < n; i++) out[i] += sigma * Math.sqrt(-2 * Math.log(1 - g())) * Math.cos(2 * Math.PI * g());
  }
  return { samples: out, rateHz, truth };
}
