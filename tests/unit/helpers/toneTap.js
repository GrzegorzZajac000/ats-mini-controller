// App code (not a port).
// The `fm` decoder tap as the tones tests see it: the sub-audible modulations
// (decoderSignals.js: `ctcss`, `dcs`) rendered as unit-amplitude NFM
// baseband at 48 kHz, optionally with complex white noise at a stated C/N
// in 12.5 kHz, channel-filtered, FM-discriminated and DC-blocked the way
// the app's FMDemodulator does (a one-pole high-pass, corner 20 Hz:
// y[n] = x[n] − x[n−1] + α y[n−1]). Imports nothing from src/sdr/decoders.
import { createDigitalModulator } from './decoderSignals.js';

export const TAP_RATE = 48_000;
/** Full scale of the tap: 2.5 kHz of deviation reads 1.0 (a 12.5 kHz NFM channel's peak). */
export const TAP_FULL_DEVIATION_HZ = 2500;

function gaussian(seed) {
  let s = seed >>> 0 || 1;
  const uniform = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return (s + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

function lowPassTaps(cutoffHz, rate, n = 63) {
  const taps = new Float64Array(n);
  const mid = (n - 1) / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - mid;
    const sinc = x === 0 ? (2 * cutoffHz) / rate : Math.sin((2 * Math.PI * cutoffHz * x) / rate) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1));
    taps[i] = sinc * w;
    sum += taps[i];
  }
  for (let i = 0; i < n; i++) taps[i] /= sum;
  return taps;
}

/**
 * `seconds` of the tap for `carrier` (e.g. { ctcss: { hz: 88.5, deviationHz: 250 } }).
 * `extraToneHz`/`extraDevHz`: a steady audio tone added to the modulation
 * (a stand-in for voice). `silenceS`: unmodulated carrier first.
 */
export function toneTap(carrier, seconds, { rate = TAP_RATE, cnDb = Infinity, seed = 1, extraToneHz = 0, extraDevHz = 0, silenceS = 0 } = {}) {
  const n = Math.round(rate * seconds);
  const skip = Math.round(rate * silenceS);
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  if (carrier) createDigitalModulator(carrier).render(re.subarray(skip), im.subarray(skip), n - skip, rate, 0);
  for (let i = 0; i < skip; i++) re[i] = 1;
  if (!carrier) re.fill(1);
  if (extraToneHz > 0) {
    // Multiply by the extra tone's own phase (FM adds phases).
    const k = extraDevHz / extraToneHz;
    for (let i = 0; i < n; i++) {
      const p = k * Math.sin((2 * Math.PI * extraToneHz * i) / rate);
      const c = Math.cos(p);
      const s = Math.sin(p);
      const r = re[i];
      re[i] = r * c - im[i] * s;
      im[i] = r * s + im[i] * c;
    }
  }
  let fr = re;
  let fi = im;
  if (Number.isFinite(cnDb)) {
    const sigma = Math.sqrt(rate / 12_500 / 10 ** (cnDb / 10) / 2);
    const g = gaussian(seed);
    for (let i = 0; i < n; i++) {
      re[i] += sigma * g();
      im[i] += sigma * g();
    }
    const taps = lowPassTaps(6250, rate);
    fr = new Float32Array(n);
    fi = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let a = 0;
      let b = 0;
      for (let t = 0; t < taps.length && t <= i; t++) {
        a += taps[t] * re[i - t];
        b += taps[t] * im[i - t];
      }
      fr[i] = a;
      fi[i] = b;
    }
  }
  const out = new Float32Array(n);
  const scale = rate / (2 * Math.PI * TAP_FULL_DEVIATION_HZ);
  const alpha = Math.exp((-2 * Math.PI * 20) / rate);
  let pr = 1;
  let pi = 0;
  let lastIn = 0;
  let lastOut = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.atan2(fi[i] * pr - fr[i] * pi, fr[i] * pr + fi[i] * pi) * scale;
    pr = fr[i];
    pi = fi[i];
    const y = v - lastIn + alpha * lastOut;
    lastIn = v;
    lastOut = y;
    out[i] = y;
  }
  return out;
}

/** The tap in host-sized blocks (the 327/328 of 48 kHz audio, alternating), as fresh arrays. */
export function tapBlocks(tap) {
  const out = [];
  let at = 0;
  let k = 0;
  while (at < tap.length) {
    const size = k++ % 2 ? 328 : 327;
    out.push(tap.slice(at, at + size));
    at += size;
  }
  return out;
}
