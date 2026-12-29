// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// Test signals for the `wspr` decoder, encoded here from
// the clean-room specification on their own (nothing imported from src/sdr/decoders):
// messages → 162 symbols → continuous-phase 4-FSK at 48 kHz with an optional
// linear drift, plus white noise for an SNR in 2500 Hz.

const SYNC = '110000001000111000100101111000000010010100000010110011010001101000011010101010010010110001101010001000001001001110110011010001110000010100110000000110101100011000';
export const TONE_HZ = 12_000 / 8_192;
export const SYMBOL_S = 8_192 / 12_000;
export const RATE = 48_000;
export const SLOT_MS = 120_000;
/** An even-minute stream time. */
export const STREAM_START = 1_800_000_000_000;

const val = c => (c === ' ' ? 36 : c >= 'A' ? c.charCodeAt(0) - 55 : c.charCodeAt(0) - 48);

/** §3.1–3.3: the 11 packed bytes. */
export function packBytes(call, grid, dBm) {
  let s = call.toUpperCase();
  if (!/\d/.test(s[2])) s = ` ${s}`;
  const c = [...s.padEnd(6)].map(val);
  let n = c[0];
  n = n * 36 + c[1];
  n = n * 10 + c[2];
  for (let k = 3; k < 6; k++) n = 27 * n + (c[k] - 10);
  const L = [...grid].map((ch, i) => (i < 2 ? ch.charCodeAt(0) - 65 : +ch));
  const m = ((179 - 10 * L[0] - L[2]) * 180 + 10 * L[1] + L[3]) * 128 + dBm + 64;
  const bits = [];
  for (let k = 27; k >= 0; k--) bits.push(Math.floor(n / 2 ** k) % 2);
  for (let k = 21; k >= 0; k--) bits.push((m >> k) & 1);
  while (bits.length < 88) bits.push(0);
  return Array.from({ length: 11 }, (_, b) => bits.slice(8 * b, 8 * b + 8).reduce((a, x) => 2 * a + x, 0));
}

const par = x => {
  let p = 0;
  for (let v = x >>> 0; v; v &= v - 1) p ^= 1;
  return p;
};

/** §3.4: the 162 code bits. */
export function codeBits(bytes) {
  const bits = bytes.flatMap(b => [7, 6, 5, 4, 3, 2, 1, 0].map(k => (b >> k) & 1)).slice(0, 81);
  let r0 = 0;
  let r1 = 0;
  const out = [];
  for (const b of bits) {
    r0 = ((r0 << 1) | b) >>> 0;
    r1 = ((r1 << 1) | b) >>> 0;
    out.push(par(r0 & 0xf2d05351), par(r1 & 0xe4613c47));
  }
  return out;
}

/** §3.5: interleaved bits D. */
export function interleave(S) {
  const D = new Array(162);
  let p = 0;
  for (let i = 0; i < 256 && p < 162; i++) {
    const j = parseInt(i.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
    if (j < 162) D[j] = S[p++];
  }
  return D;
}

/** §3.6: the 162 symbols of a message. */
export function wsprSymbols(call, grid, dBm) {
  const D = interleave(codeBits(packBytes(call, grid, dBm)));
  return D.map((d, n) => +SYNC[n] + 2 * d);
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * One slot (from the even minute) of 48 kHz audio.
 * @param {Array<{ call: string, grid: string, dBm: number, audioHz: number, snrDb?: number, dtS?: number, driftHz?: number }>} messages
 *   audioHz = the signal centre (tone 0 + 1.5 spacings) at mid-transmission; driftHz = total linear drift
 * @param {{ seconds?: number, noise?: boolean, seed?: number }} [options] noise is σ = 1 (the SNRs refer to it)
 */
export function wsprSlot(messages, { seconds = 120.4, noise = true, seed = 1 } = {}) {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  const rand = rng(seed);
  if (noise) {
    for (let k = 0; k < n; k += 2) {
      const u = Math.max(rand(), 1e-12);
      const r = Math.sqrt(-2 * Math.log(u));
      const a = 2 * Math.PI * rand();
      out[k] = r * Math.cos(a);
      if (k + 1 < n) out[k + 1] = r * Math.sin(a);
    }
  }
  // Noise power in 2500 Hz of a real signal with σ = 1 at 48 kHz: 2500 / 24000.
  const noise2500 = 2_500 / 24_000;
  for (const m of messages) {
    const snr = m.snrDb ?? 0;
    const amp = noise ? Math.sqrt(2 * noise2500 * 10 ** (snr / 10)) : 0.5;
    const sym = wsprSymbols(m.call, m.grid, m.dBm);
    const start = Math.round((1 + (m.dtS ?? 0)) * RATE);
    const perSym = SYMBOL_S * RATE;
    const total = 162 * perSym;
    let phase = 0;
    for (let k = 0; k < total; k++) {
      const at = start + k;
      const s = Math.floor(k / perSym);
      const f = m.audioHz - 1.5 * TONE_HZ + sym[s] * TONE_HZ + (m.driftHz ?? 0) * (k / total - 0.5);
      phase += (2 * Math.PI * f) / RATE;
      if (at >= 0 && at < n) out[at] += amp * Math.cos(phase);
    }
  }
  return out;
}

/** Audio cut into blocks of `size`. */
export const cut = (audio, size = 16_384) => {
  const out = [];
  for (let k = 0; k < audio.length; k += size) out.push(audio.subarray(k, k + size));
  return out;
};
