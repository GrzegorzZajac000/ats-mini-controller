// App code (not a port).
// Follows: TAPR AX.25 v2.2 (§3.12 address field, §3.8 FCS, UI frames) and
// the Bell 202 AFSK of tests/unit/helpers/decoderSignals.js.
// Test-only signals for the APRS decoder: an AX.25 UI frame builder with a textbook bitwise FCS, and the
// `fm` tap the decoder sees (the AFSK carrier through a 12.5 kHz NFM
// channel at a chosen C/N and an FM discriminator at 48 kHz). It imports
// nothing from src/sdr/decoders, so the tests never grade the decoder with
// its own code.
import { createDigitalModulator } from './decoderSignals.js';

/** CRC-16 of the X.25 FCS, bit by bit (x^16 + x^12 + x^5 + 1, reflected, preset ones, complemented). */
export function crcBitwise(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return (crc ^ 0xffff) & 0xffff;
}

function address(text, last, hBit) {
  const [call, ssidText] = text.replace('*', '').split('-');
  const out = [];
  for (let i = 0; i < 6; i++) out.push((call.charCodeAt(i) || 0x20) << 1);
  const ssid = Number(ssidText ?? 0) & 0x0f;
  out.push(0x60 | (hBit ? 0x80 : 0) | (ssid << 1) | (last ? 1 : 0));
  return out;
}

/**
 * The octets of an AX.25 UI frame (control 0x03, PID 0xF0) with its FCS,
 * low octet first. `path` entries ending in "*" have the H bit set.
 */
export function ax25UiBytes({ src, dst, path = [], info }) {
  const bytes = [...address(dst, false, false), ...address(src, path.length === 0, false)];
  path.forEach((p, i) => bytes.push(...address(p, i === path.length - 1, p.endsWith('*'))));
  bytes.push(0x03, 0xf0);
  for (const ch of info) bytes.push(ch.charCodeAt(0) & 0xff);
  const f = crcBitwise(bytes);
  bytes.push(f & 0xff, f >>> 8);
  return bytes;
}

export const toHex = bytes => bytes.map(b => b.toString(16).padStart(2, '0')).join('');

/** A seeded normal generator (Box–Muller over an LCG). */
export function gaussian(seed = 1) {
  let s = seed >>> 0 || 1;
  const u = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

function lowPassTaps(cutoffHz, rate, count = 63) {
  const taps = new Float64Array(count);
  const m = (count - 1) / 2;
  const fc = cutoffHz / rate;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (count - 1));
    taps[i] = sinc * w;
    sum += taps[i];
  }
  for (let i = 0; i < count; i++) taps[i] /= sum;
  return taps;
}

/**
 * The `fm` tap at 48 kHz for AFSK frames: the unit carrier plus complex
 * noise at `cnDb` C/N in 12.5 kHz (Infinity = none), the 12.5 kHz channel
 * filter, a discriminator scaled so the peak deviation is 1, optionally a
 * 750 µs de-emphasis (the tilt a receiver's audio has).
 */
export function fmTap({ frames, seconds, rate = 48_000, cnDb = Infinity, seed = 1, baud = 1200, periodMs = 1000, offsetMs = 0, deviationHz = 3000, deemphasis = false }) {
  const n = Math.round(rate * seconds);
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  createDigitalModulator({ afsk: { frames, baud, periodMs, offsetMs, deviationHz } }).render(re, im, n, rate, 0);
  if (Number.isFinite(cnDb)) {
    const sigma = Math.sqrt((rate / 12_500) / 10 ** (cnDb / 10) / 2);
    const g = gaussian(seed);
    for (let i = 0; i < n; i++) {
      re[i] += sigma * g();
      im[i] += sigma * g();
    }
  }
  const taps = lowPassTaps(6250, rate);
  const out = new Float32Array(n);
  const scale = rate / (2 * Math.PI * deviationHz);
  let pr = 0;
  let pi = 0;
  const alpha = 1 - Math.exp(-1 / (rate * 750e-6));
  let de = 0;
  for (let i = 0; i < n; i++) {
    let fr = 0;
    let fi = 0;
    for (let t = 0; t < taps.length; t++) {
      const j = i - t;
      if (j < 0) break;
      fr += taps[t] * re[j];
      fi += taps[t] * im[j];
    }
    let v = Math.atan2(fi * pr - fr * pi, fr * pr + fi * pi) * scale;
    pr = fr;
    pi = fi;
    if (deemphasis) {
      de += alpha * (v - de);
      v = de;
    }
    out[i] = v;
  }
  return out;
}

/** Splits a signal into blocks of `size` (fresh arrays, as the host's borrowed blocks). */
export function inBlocks(signal, size = 960) {
  const out = [];
  for (let at = 0; at < signal.length; at += size) out.push(signal.slice(at, at + size));
  return out;
}
