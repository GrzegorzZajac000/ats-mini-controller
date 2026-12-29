// App code (not a port). The Mode A/C reply test signals: a second reading of
// the Mode A/C clean-room specification. It imports
// NOTHING from src/sdr/decoders/**. Replies are laid out on the 1.45 us
// grid of the standard (framing F1/F2 20.3 us apart, 13 code positions with X,
// SPI 4.35 us after F2), summed with Mode S frames if wanted, sampled by the
// overlap weights of the specification and turned into a magnitude buffer with
// complex noise at a stated PULSE SNR (A^2 / sigma^2, sigma^2 the complex
// noise power per sample).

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

export const MODEAC_RATE_HZ = 2_400_000;
export const POSITION_US = 1.45;
export const PULSE_US = 0.45;
/** Position i = 0..17 at 1.45 i us: F1, C1, A1, C2, A2, C4, A4, X, B1, D1, B2, D2, B4, D4, F2, (empty), (empty), SPI. */
export const POSITION_NAMES = Object.freeze(['F1', 'C1', 'A1', 'C2', 'A2', 'C4', 'A4', 'X', 'B1', 'D1', 'B2', 'D2', 'B4', 'D4', 'F2', '-', '-', 'SPI']);
export const REPLY_SPAN_US = 17 * POSITION_US; // F1 .. SPI starts at 24.65
/** A reply's last pulse ends 24.65 + 0.45 us after F1 (with SPI); the detector keeps 25.1 us. */
export const REPLY_LENGTH_US = 25.1;

// Bit k (11..0) of the integer code A4 A2 A1 B4 B2 B1 C4 C2 C1 D4 D2 D1 -> its position index.
const BIT_POSITION = Object.freeze({
  11: 6, 10: 4, 9: 2,
  8: 12, 7: 10, 6: 8,
  5: 5, 4: 3, 3: 1, // C4 C2 C1
  2: 13, 1: 11, 0: 9,
});

/** "1234" or 668 -> 668. */
export function codeOf(value) { return typeof value === 'string' ? parseInt(value, 8) : value; }
/** 668 -> "1234". */
export const octalOf = code => code.toString(8).padStart(4, '0');
export const ALL_CODES = Object.freeze(Array.from({ length: 4096 }, (_, i) => i));

/** The position indices that carry a pulse in a reply. */
export function replyPositions({ code, spi = false, x = false }) {
  const c = codeOf(code);
  const out = [0, 14];
  for (let k = 11; k >= 0; k--) if ((c >> k) & 1) out.push(BIT_POSITION[k]);
  if (x) out.push(7);
  if (spi) out.push(17);
  return out.sort((a, b) => a - b);
}
/** The pulse start times (us after F1) of a reply. */
export const replyTimesUs = reply => replyPositions(reply).map(i => i * POSITION_US);

// --- Gillham altitude ----------------------------------------
const C_ORDER = ['001', '011', '010', '110', '100']; // (C1 C2 C4) for k = 1..5
/** Feet of a code, or null when it is not an Appendix row (bad C, below -1000). */
export function gillhamFeet(code) {
  const c = codeOf(code);
  if (c & 1) return null;
  const bit = k => (c >> k) & 1;
  const g = [bit(1), bit(2), bit(9), bit(10), bit(11), bit(6), bit(7), bit(8)];
  const cs = `${bit(3)}${bit(4)}${bit(5)}`; // C1 C2 C4
  const idx = C_ORDER.indexOf(cs);
  if (idx < 0) return null;
  const k = idx + 1;
  let b = g[0];
  let n = b;
  for (let i = 1; i < 8; i++) { b ^= g[i]; n = n * 2 + b; }
  const n100 = n % 2 === 1 ? 6 - k : k;
  const feet = 500 * n + 100 * n100 - 1300;
  return feet < -1000 ? null : feet;
}
/** The code whose altitude is `feet` (a valid Appendix row), or null. */
export function gillhamCode(feet) {
  for (let c = 0; c < 4096; c++) if (gillhamFeet(c) === feet) return c;
  return null;
}
export const VALID_ALTITUDE_CODES = Object.freeze(ALL_CODES.filter(c => gillhamFeet(c) !== null));
export const EMERGENCY_CODES = Object.freeze({ '7500': codeOf('7500'), '7600': codeOf('7600'), '7700': codeOf('7700') });

// --- sampling weights --------------------------------------
/**
 * [sample, weight] pairs of the interval [startUs, endUs) at `rateHz`, relative to a reply start t0Us:
 * weight = overlap / T. Samples before 0 are dropped.
 */
export function intervalWeights(startUs, endUs, { rateHz = MODEAC_RATE_HZ, t0Us = 0 } = {}) {
  const tUs = 1e6 / rateHz;
  const a = t0Us + startUs;
  const b = t0Us + endUs;
  const out = [];
  for (let k = Math.max(0, Math.floor(a / tUs)); k * tUs < b; k++) {
    const ov = Math.min(b, (k + 1) * tUs) - Math.max(a, k * tUs);
    if (ov > 1e-12) out.push([k, ov / tUs]);
  }
  return out;
}

// --- Mode S frames (CRC-24, DF 17 / 11 / 5) --------------------------------
const bitsOfInt = (v, w) => Array.from({ length: w }, (_, i) => Math.floor(v / 2 ** (w - 1 - i)) % 2);
export function crc24(bits) {
  let reg = 0;
  for (const bit of bits) {
    const feed = ((reg >> 23) & 1) ^ bit;
    reg = (reg << 1) & 0xffffff;
    if (feed) reg ^= 0xfff409;
  }
  return reg;
}
/** The ID field of DF 5/21 and of TC 28: C1 A1 C2 A2 C4 A4 (X = 0) B1 D1 B2 D2 B4 D4. */
export function idField(code) {
  const c = codeOf(code);
  const order = [3, 9, 4, 10, 5, 11, 99, 6, 0, 7, 1, 8, 2]; // bit numbers of the code, 99 = X
  return order.map(k => (k === 99 ? 0 : (c >> k) & 1));
}
/** DF17 (extended squitter): 112 bits; `me` is 56 bits (array). */
export function df17({ icao, me, ca = 5 }) {
  const head = [...bitsOfInt(17, 5), ...bitsOfInt(ca, 3), ...bitsOfInt(icao, 24), ...me];
  return [...head, ...bitsOfInt(crc24(head), 24)];
}
/** DF11 (all-call reply): 56 bits, PI = CRC with interrogator code 0. */
export function df11({ icao, ca = 5 }) {
  const head = [...bitsOfInt(11, 5), ...bitsOfInt(ca, 3), ...bitsOfInt(icao, 24)];
  return [...head, ...bitsOfInt(crc24(head), 24)];
}
/** DF5 (identity reply, 56 bits): AP = CRC xor the aircraft address. */
export function df5({ icao, squawk, fs = 0, dr = 0, um = 0 }) {
  const head = [...bitsOfInt(5, 5), ...bitsOfInt(fs, 3), ...bitsOfInt(dr, 5), ...bitsOfInt(um, 6), ...idField(squawk)];
  return [...head, ...bitsOfInt((crc24(head) ^ icao) >>> 0, 24)];
}
/** ME of TC 28 subtype 1 (aircraft status, emergency state + squawk). */
export function adsbSquawkMe({ squawk, emergencyState = 0 }) {
  return [...bitsOfInt(28, 5), ...bitsOfInt(1, 3), ...bitsOfInt(emergencyState, 3), ...idField(squawk), ...new Array(32).fill(0)];
}
/** An ME that is not a squawk: TC 11 (airborne position) with seeded content. */
export function randomMe(seed = 1) { const r = rng(seed); return [...bitsOfInt(11, 5), ...Array.from({ length: 51 }, () => (r() < 0.5 ? 0 : 1))]; }
/** Pulses of a Mode S frame as [startUs, endUs) from its first preamble pulse (modeS PPM, 1 us bits). */
export function modeSPulses(bits) {
  const out = [[0, 0.5], [1, 1.5], [3.5, 4], [4.5, 5]];
  bits.forEach((bit, i) => { const at = 8 + i; out.push(bit ? [at, at + 0.5] : [at + 0.5, at + 1]); });
  return out;
}
export const modeSLengthUs = bits => 8 + bits.length;

// --- the scene --------------------------------------------------------------
/**
 * A magnitude buffer at `rateHz` (default 2.4 MS/s) of `seconds`.
 * `replies`: [{ atUs, code, spi, x, levelDb = 0, phase }]; `modeS`: [{ atUs, bits, levelDb }];
 * `pulseSnrDb`: A^2/sigma^2 for a 0 dB pulse (A = `amplitude`); null = no noise.
 * `jitterUs`: each pulse moves by a uniform amount within +-jitterUs (the standard allows +-0.10);
 * `ampSpreadDb`: pulse amplitudes within +-ampSpreadDb/2 of the reply's level (standard: 1 dB).
 * Returns { mag: Float32Array, truth: [{ type, atUs, atSample, ... }], rateHz, noiseSigma }.
 */
export function modeAcScene({
  seconds = 0.01, rateHz = MODEAC_RATE_HZ, replies = [], modeS = [], pulseSnrDb = null, amplitude = 0.3,
  jitterUs = 0, ampSpreadDb = 0, seed = 1,
} = {}) {
  const n = Math.round(seconds * rateHz);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const r = rng(seed);
  const addPulse = (startUs, endUs, amp, cos, sin) => {
    for (const [k, w] of intervalWeights(startUs, endUs, { rateHz })) {
      if (k >= n) break;
      re[k] += amp * w * cos;
      im[k] += amp * w * sin;
    }
  };
  const truth = [];
  const tUs = 1e6 / rateHz;
  for (const rep of replies) {
    const ph = rep.phase ?? r() * 2 * Math.PI;
    const base = amplitude * 10 ** ((rep.levelDb ?? 0) / 20);
    for (const i of replyPositions(rep)) {
      const j = jitterUs ? (r() - 0.5) * 2 * jitterUs : 0;
      const a = base * 10 ** (((r() - 0.5) * ampSpreadDb) / 20);
      const s = rep.atUs + i * POSITION_US + j;
      addPulse(s, s + PULSE_US, a, Math.cos(ph), Math.sin(ph));
    }
    truth.push({ type: 'modeAC', atUs: rep.atUs, atSample: Math.round(rep.atUs / tUs), code: codeOf(rep.code), octal: octalOf(codeOf(rep.code)), spi: !!rep.spi, x: !!rep.x, levelDb: rep.levelDb ?? 0 });
  }
  for (const fr of modeS) {
    const ph = fr.phase ?? r() * 2 * Math.PI;
    const a = amplitude * 10 ** ((fr.levelDb ?? 0) / 20);
    for (const [s, e] of modeSPulses(fr.bits)) addPulse(fr.atUs + s, fr.atUs + e, a, Math.cos(ph), Math.sin(ph));
    truth.push({ type: 'modeS', atUs: fr.atUs, atSample: Math.round(fr.atUs / tUs), bits: fr.bits.length, lengthUs: modeSLengthUs(fr.bits) });
  }
  let sigma = 0;
  if (pulseSnrDb !== null) {
    sigma = Math.sqrt(amplitude ** 2 / 10 ** (pulseSnrDb / 10) / 2); // per component
    for (let k = 0; k < n; k++) {
      const u = Math.max(1e-12, r());
      const m = sigma * Math.sqrt(-2 * Math.log(u));
      const v = 2 * Math.PI * r();
      re[k] += m * Math.cos(v);
      im[k] += m * Math.sin(v);
    }
  }
  const mag = new Float32Array(n);
  for (let k = 0; k < n; k++) mag[k] = Math.hypot(re[k], im[k]);
  truth.sort((p, q) => p.atUs - q.atUs);
  return { mag, truth, rateHz, noiseSigma: sigma, amplitude };
}

/** Cuts a magnitude buffer into blocks of `size` samples (copies). */
export function magBlocks(mag, size = 16_384) {
  const out = [];
  for (let at = 0; at < mag.length; at += size) out.push(mag.slice(at, at + size));
  return out;
}

/**
 * A train of Mode A/C replies, `gapUs` apart (default 60 us, clear of each other's 25.1 us span),
 * one per entry of `codes`, from `startUs`; `perReply` adds fields (spi, x, levelDb) by index.
 */
export function replyTrain({ codes, gapUs = 60, startUs = 10, perReply = () => ({}), ...scene }) {
  const replies = codes.map((code, i) => ({ atUs: startUs + i * gapUs, code, ...perReply(i, code) }));
  const seconds = scene.seconds ?? (startUs + codes.length * gapUs + 40) * 1e-6;
  return modeAcScene({ ...scene, seconds, replies });
}

/** Two overlapping replies: the second starts `offsetUs` after the first (0 < offset < 25.1 us). */
export function garbledPair({ a, b, offsetUs = 7.3, startUs = 10, ...scene }) {
  return modeAcScene({ seconds: (startUs + 80) * 1e-6, ...scene, replies: [{ atUs: startUs, ...a }, { atUs: startUs + offsetUs, ...b }] });
}

/**
 * A Mode S only stream (DF17 with seeded content and DF11), `count` frames spaced about `spacingUs` apart
 * (seeded), for the phantom check: it must contain 0 Mode A/C replies. Returns the scene and the frames' ICAOs.
 */
export function modeSStream({ count = 200, spacingUs = 400, seed = 3, pulseSnrDb = 25, df11Share = 0.3, rateHz = MODEAC_RATE_HZ, amplitude = 0.3 } = {}) {
  const r = rng(seed);
  const frames = [];
  let at = 20;
  for (let i = 0; i < count; i++) {
    const icao = 0x400000 + Math.floor(r() * 0xbfffff);
    const bits = r() < df11Share ? df11({ icao }) : df17({ icao, me: randomMe(seed * 1000 + i) });
    frames.push({ atUs: at, bits, levelDb: -6 * r() });
    at += modeSLengthUs(bits) + 5 + r() * spacingUs;
  }
  const scene = modeAcScene({ seconds: (at + 40) * 1e-6, rateHz, modeS: frames, pulseSnrDb, amplitude, seed });
  return { ...scene, frames };
}
