// App code (not a port).
// Follows: ITU-R M.1371-5 Annex 2 (channels A 161.975 / B 162.025 MHz).
// AIS test IQ for the `ais` decoder's tests: the GMSK modulator (decoderSignals.js) per channel, mixed to
// −25 kHz (A) and +25 kHz (B) around 162.000 MHz, plus seeded complex white
// noise at a C/N measured in a 25 kHz channel. Imports nothing from
// src/sdr/decoders.
import { createDigitalModulator } from './decoderSignals.js';

export const AIS_RATE = 96_000;

function gaussian(seed) {
  let s = seed >>> 0;
  const uniform = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform() || 1e-12)) * Math.cos(2 * Math.PI * uniform());
}

/**
 * { I, Q } of `seconds` at `rate`. channels: { A?: { frames, periodMs, offsetMs, baud, carrierOffsetHz }, B?: … };
 * cnDb: carrier to noise in 25 kHz (null = no noise); amp: carrier amplitude.
 */
export function aisIq({ channels, seconds = 1, rate = AIS_RATE, cnDb = null, seed = 1, amp = 0.5 }) {
  const n = Math.round(rate * seconds);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (const [name, spec] of Object.entries(channels)) {
    if (!spec) continue;
    const { carrierOffsetHz = 0, ...gmsk } = spec;
    const mod = createDigitalModulator({ gmsk: { periodMs: 100, ...gmsk } });
    re.fill(0);
    im.fill(0);
    mod.render(re, im, n, rate, 0);
    const w = (2 * Math.PI * ((name === 'A' ? -25_000 : 25_000) + carrierOffsetHz)) / rate;
    for (let k = 0; k < n; k++) {
      const c = Math.cos(w * k);
      const s = Math.sin(w * k);
      I[k] += amp * (re[k] * c - im[k] * s);
      Q[k] += amp * (re[k] * s + im[k] * c);
    }
  }
  if (cnDb !== null) {
    const g = gaussian(seed);
    const sigma = amp * Math.sqrt((10 ** (-cnDb / 10) * (rate / 25_000)) / 2);
    for (let k = 0; k < n; k++) {
      I[k] += sigma * g();
      Q[k] += sigma * g();
    }
  }
  return { I, Q };
}

/** The signal cut into blocks of the given sizes (cycled), as iq-tap blocks. */
export function iqBlocks({ I, Q }, sizes = [655]) {
  const out = [];
  let i = 0;
  for (let at = 0; at < I.length; i++) {
    const len = Math.min(sizes[i % sizes.length], I.length - at);
    out.push({ I: I.slice(at, at + len), Q: Q.slice(at, at + len) });
    at += len;
  }
  return out;
}
