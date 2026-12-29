// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// Test signal on the
// fsk2 generator (decoderSignals.js); imports nothing from src/sdr/decoders.
// pocsagTap: the `fm` tap at 48 kS/s of an FSK carrier (+-shift/2, 1 on the
// lower frequency unless `inverted`), complex noise at `cnDb` C/N in
// 12.5 kHz, the 12.5 kHz channel filter, a discriminator scaled to +-1 at
// the peak deviation; `ppm` scales the bit rate, `offsetHz` tunes off.
import { createDigitalModulator } from './decoderSignals.js';
import { gaussian } from './aprsTestSignal.js';

function lowPassTaps(cutoffHz, rate, count = 63) {
  const taps = new Float64Array(count);
  const m = (count - 1) / 2;
  const fc = cutoffHz / rate;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const x = i - m;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (count - 1)));
    sum += taps[i];
  }
  for (let i = 0; i < count; i++) taps[i] /= sum;
  return taps;
}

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

/** The `fm` tap of POCSAG bits ('0'/'1', MSB first as sent), with leading and trailing silence (noise only). */
export function pocsagTap({ bits, baud = 1200, seconds, rate = 48_000, cnDb = Infinity, seed = 1, ppm = 0, offsetHz = 0, shiftHz = 9000, inverted = false, leadS = 0.2 }) {
  const n = Math.round(rate * seconds);
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const lead = Math.round(leadS * rate);
  const mod = createDigitalModulator({ fsk2: { bits, baud: baud * (1 + ppm * 1e-6), shiftHz, leadMs: 0, markLow: !inverted, periodMs: 1e9 } });
  const sub = { re: re.subarray(lead), im: im.subarray(lead) };
  mod.render(sub.re, sub.im, n - lead, rate, 0);
  // Off air (zero) outside the burst: a squelch-free tap sees noise there.
  shift(re, im, offsetHz, rate);
  addNoise(re, im, Number.isFinite(cnDb) ? cnDb : 60, rate, seed);
  const taps = lowPassTaps(6250, rate);
  const out = new Float32Array(n);
  const scale = rate / (2 * Math.PI * (shiftHz / 2));
  let pr = 0;
  let pi = 0;
  for (let i = 0; i < n; i++) {
    let fr = 0;
    let fi = 0;
    for (let t = 0; t < taps.length && i - t >= 0; t++) {
      fr += taps[t] * re[i - t];
      fi += taps[t] * im[i - t];
    }
    out[i] = Math.atan2(fi * pr - fr * pi, fr * pr + fi * pi) * scale;
    pr = fr;
    pi = fi;
  }
  return out;
}

