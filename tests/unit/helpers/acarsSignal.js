// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
// Test signal on the
// amMsk generator (decoderSignals.js); imports nothing from src/sdr/decoders.
// acarsIq: complex baseband of an AM-MSK carrier at `rate`, noise at `cnDb`
// C/N (the carrier's mean power over the noise in 12.5 kHz), `offsetHz` off
// the channel centre.
import { createDigitalModulator } from './decoderSignals.js';
import { gaussian } from './aprsTestSignal.js';

function addNoise(re, im, cnDb, rate, seed, power = 1) {
  if (!Number.isFinite(cnDb)) return;
  const sigma = Math.sqrt((power * (rate / 12_500)) / 10 ** (cnDb / 10) / 2);
  const g = gaussian(seed);
  for (let i = 0; i < re.length; i++) {
    re[i] += sigma * g();
    im[i] += sigma * g();
  }
}

function shift(re, im, offsetHz, rate) {
  if (!offsetHz) return;
  for (let i = 0; i < re.length; i++) {
    const a = (2 * Math.PI * offsetHz * i) / rate;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const r = re[i] * c - im[i] * s;
    im[i] = re[i] * s + im[i] * c;
    re[i] = r;
  }
}

/** Complex baseband of ACARS blocks (hex, taking turns, one a period) at `rate`. */
export function acarsIq({ hex, seconds, rate = 24_000, cnDb = Infinity, seed = 1, offsetHz = 0, periodMs = 1000, offsetMs = 100, depth = 0.8, baud = 2400 }) {
  const n = Math.round(rate * seconds);
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  createDigitalModulator({ amMsk: { hex, baud, depth, periodMs, offsetMs } }).render(re, im, n, rate, 0);
  shift(re, im, offsetHz, rate);
  // The carrier's mean power: (1 + d²/2) / (1 + d)².
  addNoise(re, im, cnDb, rate, seed, (1 + (depth * depth) / 2) / (1 + depth) ** 2);
  return { I: re, Q: im };
}

/** Splits an { I, Q } signal into blocks of `size` (fresh copies), each { I, Q, rate }. */
export function iqBlocks({ I, Q }, rate, size = 2400) {
  const out = [];
  for (let at = 0; at < I.length; at += size) out.push({ I: I.slice(at, at + size), Q: Q.slice(at, at + size), rate });
  return out;
}
