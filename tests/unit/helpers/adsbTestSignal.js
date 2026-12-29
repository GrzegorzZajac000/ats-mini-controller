// App code (not a port). A 1090 MHz test signal written from the clean-room specification's description of the
// signal in space only: a second reading next to the builders and generators. Imports nothing from
// src/sdr/decoders. Frames go in as hex (from the spec's worked examples).

/** A seeded PRNG (mulberry32). */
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

export function hexBits(hex) {
  const out = [];
  for (const ch of hex) {
    const v = parseInt(ch, 16);
    for (let b = 3; b >= 0; b--) out.push((v >> b) & 1);
  }
  return out;
}

export function hexBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** §3: the pulses of one reply as [start, end) µs from the first preamble pulse. */
export function replyPulses(hex) {
  const pulses = [[0, 0.5], [1, 1.5], [3.5, 4], [4.5, 5]];
  hexBits(hex).forEach((bit, i) => {
    const at = 8 + i;
    pulses.push(bit ? [at, at + 0.5] : [at + 0.5, at + 1]);
  });
  return pulses;
}

/**
 * Capture magnitude at `fs` with replies at `frames[i].atUs` (µs from the
 * start), amplitude `amp` on the ±1 scale, complex noise for `snrDb` (pulse
 * power over noise power), a carrier `offsetHz` off 1090 MHz. Each sample
 * holds the pulse envelope averaged over its interval (§3's sample-and-hold
 * reading), so any start phase is exercised.
 */
export function adsbMagnitude({ fs = 2_400_000, seconds, frames = [], amp = 0.5, snrDb = 30, offsetHz = 0, seed = 1, noise = true, point = false }) {
  const n = Math.round(fs * seconds);
  const env = new Float32Array(n);
  const spu = fs / 1e6;
  for (const f of frames) {
    for (const [a, b] of replyPulses(f.hex)) {
      const x0 = (f.atUs + a) * spu;
      const x1 = (f.atUs + b) * spu;
      if (point) {
        // Point samples at the middle of each sample interval.
        for (let k = Math.max(0, Math.ceil(x0 - 0.5)); k < Math.min(n, Math.ceil(x1 - 0.5)); k++) env[k] = 1;
      } else {
        for (let k = Math.max(0, Math.floor(x0)); k < Math.min(n, Math.ceil(x1)); k++) {
          env[k] += Math.min(x1, k + 1) - Math.max(x0, k);
        }
      }
    }
  }
  const out = new Float32Array(n);
  const sigma = noise ? amp / Math.sqrt(2 * 10 ** (snrDb / 10)) : 0;
  const r = rng(seed);
  const w = (2 * Math.PI * offsetHz) / fs;
  for (let k = 0; k < n; k++) {
    let nI = 0;
    let nQ = 0;
    if (sigma > 0) {
      const u = Math.max(r(), 1e-12);
      const rad = sigma * Math.sqrt(-2 * Math.log(u));
      const th = 2 * Math.PI * r();
      nI = rad * Math.cos(th);
      nQ = rad * Math.sin(th);
    }
    const e = amp * Math.min(1, env[k]);
    const I = e * Math.cos(w * k) + nI;
    const Q = e * Math.sin(w * k) + nQ;
    out[k] = Math.sqrt(I * I + Q * Q);
  }
  return out;
}

/** Feed a magnitude stream to a decoder in blocks of `size` with stream times. */
export function feed(decoder, mag, fs, size = 65_536, startMs = 1_800_000_000_000) {
  for (let at = 0; at < mag.length; at += size) decoder.process(mag.subarray(at, Math.min(mag.length, at + size)), fs, startMs + (at * 1000) / fs);
}
