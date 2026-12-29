// App code (not a port).
// 9600 baud packet (G3RUH) IQ for the tests. Independent of the decoder: its own AX.25 frame builder
// (TAPR AX.25 v2.2: address field with shifted call signs, UI control 0x03,
// FCS = CRC-16/X.25), its own HDLC bit stuffing and flags, its own NRZI and
// its own scrambler. From public sources: the G3RUH modem
// scrambles with the polynomial 1 + X^12 + X^17 (a 17-stage register, the
// descrambler uses the same taps), +-3 kHz peak deviation for a 20-25 kHz
// channel, transmit shaping band-limited to about 6.3 kHz (here a raised
// cosine of roll-off 0.5 at 9 600 bit/s). The order NRZI -> scrambler on
// transmit (the TNC's NRZI line enters the modem, which scrambles it) is the
// record's "unverified" point; `order` can swap it. Imports nothing.

export const G3RUH_BITRATE = 9600;
export const G3RUH_RATE_HZ = 48_000;
const TWO_PI = 2 * Math.PI;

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
const gaussOf = u => () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(TWO_PI * u());

/* ---- AX.25 ---- */

export function crc16x25(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return crc ^ 0xffff;
}

function address(call, ssid, last) {
  const c = String(call).toUpperCase().padEnd(6, ' ');
  const out = [];
  for (let i = 0; i < 6; i++) out.push(c.charCodeAt(i) << 1);
  out.push(0x60 | ((ssid & 15) << 1) | (last ? 1 : 0));
  return out;
}

/**
 * An AX.25 UI frame without its FCS: { dest, src, digis: [{call, ssid}], pid, info (string or bytes) }.
 * Calls are "N0CALL-7" or { call, ssid }.
 */
export function ax25UiFrame({ dest = 'APRS', src = 'N0CALL-1', digis = [], pid = 0xf0, info = '' }) {
  const parse = x => (typeof x === 'string' ? { call: x.split('-')[0], ssid: Number(x.split('-')[1] ?? 0) } : x);
  const d = parse(dest);
  const s = parse(src);
  const via = digis.map(parse);
  const bytes = [...address(d.call, d.ssid, false), ...address(s.call, s.ssid, via.length === 0)];
  via.forEach((v, i) => bytes.push(...address(v.call, v.ssid, i === via.length - 1)));
  bytes.push(0x03, pid);
  const payload = typeof info === 'string' ? [...info].map(ch => ch.charCodeAt(0) & 0xff) : [...info];
  bytes.push(...payload);
  return Uint8Array.from(bytes);
}

/** frame + FCS (low byte first). */
export function withFcs(frame) {
  const fcs = crc16x25(frame);
  return Uint8Array.from([...frame, fcs & 0xff, fcs >>> 8]);
}

/* ---- HDLC, NRZI, scrambler ---- */

const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];

/** Flags, then each frame (LSB first, zero stuffed after five ones) closed by a flag; `gapFlags` extra flags between frames. */
export function hdlcBits(frames, { preambleFlags = 32, gapFlags = 2, tailFlags = 4 } = {}) {
  const bits = [];
  for (let i = 0; i < preambleFlags; i++) bits.push(...FLAG);
  frames.forEach((f, k) => {
    let ones = 0;
    for (const byte of f) {
      for (let b = 0; b < 8; b++) {
        const bit = (byte >> b) & 1;
        bits.push(bit);
        ones = bit ? ones + 1 : 0;
        if (ones === 5) { bits.push(0); ones = 0; }
      }
    }
    bits.push(...FLAG);
    for (let i = 0; i < (k === frames.length - 1 ? tailFlags : gapFlags); i++) bits.push(...FLAG);
  });
  return bits;
}

/** NRZI: a 0 toggles the line, a 1 keeps it. */
export function nrziEncode(bits, level = 0) {
  return bits.map(b => { if (b === 0) level ^= 1; return level; });
}
/** Inverse of nrziEncode. */
export function nrziDecode(levels, level = 0) {
  return levels.map(l => { const bit = l === level ? 1 : 0; level = l; return bit; });
}

/** G3RUH scrambler, 1 + X^12 + X^17: out[n] = in[n] ^ out[n-12] ^ out[n-17] (self-synchronising). */
export function scramble(bits, state = 0) {
  const out = new Array(bits.length);
  const hist = new Array(17).fill(0);
  for (let i = 0; i < 17; i++) hist[i] = (state >> i) & 1; // hist[0] is the newest
  for (let n = 0; n < bits.length; n++) {
    const o = bits[n] ^ hist[11] ^ hist[16];
    out[n] = o;
    hist.pop();
    hist.unshift(o);
  }
  return out;
}
/** Inverse: out[n] = in[n] ^ in[n-12] ^ in[n-17]. The first 17 outputs depend on the history assumed (zero). */
export function descramble(bits) {
  const out = new Array(bits.length);
  for (let n = 0; n < bits.length; n++) out[n] = bits[n] ^ (bits[n - 12] ?? 0) ^ (bits[n - 17] ?? 0);
  return out;
}

/* ---- RF ---- */

function rcPulse(x, beta) {
  if (x === 0) return 1;
  const sinc = Math.sin(Math.PI * x) / (Math.PI * x);
  const den = 1 - (2 * beta * x) ** 2;
  if (Math.abs(den) < 1e-9) return (Math.PI / 4) * sinc;
  return (sinc * Math.cos(Math.PI * beta * x)) / den;
}

/**
 * IQ of back-to-back frames.
 * - frames: [{ dest, src, digis, pid, info }] (ax25UiFrame arguments) or Uint8Array AX.25 bytes without FCS.
 * - deviationHz: peak deviation at the bit centres; offsetHz and dopplerHzPerS move the carrier.
 * - snrDb: carrier power over noise power in 25 kHz; null for none.
 * - invert: the receiver sees the opposite polarity.
 * - order: 'nrzi-scramble' (HDLC -> NRZI -> scrambler) or 'scramble-nrzi'.
 * - leadMs / tailMs: carrier with no data around the frames (noise only when noCarrierOutside).
 * Returns { I, Q, rateHz, frames: Uint8Array[] (with FCS), payloads (without), bits (what is on the air), startSample, endSample }.
 */
export function g3ruhSignal({
  frames = [{ info: 'hello' }], rateHz = G3RUH_RATE_HZ, deviationHz = 3000, offsetHz = 0, dopplerHzPerS = 0, snrDb = 25, invert = false,
  order = 'nrzi-scramble', scramblerState = 0x1a5b3, preambleFlags = 32, gapFlags = 2, tailFlags = 4, leadMs = 50, tailMs = 50, rolloff = 0.5, seed = 1,
} = {}) {
  const payloads = frames.map(f => (f instanceof Uint8Array ? f : ax25UiFrame(f)));
  const withCrc = payloads.map(withFcs);
  const hdlc = hdlcBits(withCrc, { preambleFlags, gapFlags, tailFlags });
  const air = order === 'nrzi-scramble' ? scramble(nrziEncode(hdlc), scramblerState) : nrziEncode(scramble(hdlc, scramblerState));
  const sps = rateHz / G3RUH_BITRATE;
  const lead = Math.round((leadMs / 1000) * rateHz);
  const tail = Math.round((tailMs / 1000) * rateHz);
  const dataN = Math.round(air.length * sps);
  const n = lead + dataN + tail;
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const u = rng(seed);
  const g = gaussOf(rng(seed ^ 0x51ed27));
  const sigma = Math.sqrt(((rateHz / 25_000) * (snrDb === null ? 0 : 10 ** (-snrDb / 10))) / 2);
  const span = 4;
  const sign = invert ? -1 : 1;
  let phase = u() * TWO_PI;
  for (let k = 0; k < n; k++) {
    const pos = (k - lead) / sps; // bit index (bit j centred at j + 0.5)
    let level = 0;
    if (k >= lead && k < lead + dataN) {
      const j0 = Math.floor(pos);
      for (let j = Math.max(0, j0 - span); j <= Math.min(air.length - 1, j0 + span); j++) level += (air[j] ? 1 : -1) * rcPulse(pos - j - 0.5, rolloff);
    }
    const f = offsetHz + dopplerHzPerS * (k / rateHz) + sign * deviationHz * level;
    phase += (TWO_PI * f) / rateHz;
    I[k] = Math.cos(phase) + sigma * g();
    Q[k] = Math.sin(phase) + sigma * g();
  }
  return { I, Q, rateHz, frames: withCrc, payloads, bits: air, startSample: lead, endSample: lead + dataN };
}

/** 1200 baud AFSK (Bell 202, 1 200 / 2 200 Hz) as FM at `deviationHz`, for the "no 9600 frames" control. */
export function afsk1200Signal({ frames = [{ info: 'hello' }], rateHz = G3RUH_RATE_HZ, deviationHz = 3000, snrDb = 25, seed = 1 } = {}) {
  const withCrc = frames.map(f => withFcs(f instanceof Uint8Array ? f : ax25UiFrame(f)));
  const bits = nrziEncode(hdlcBits(withCrc, { preambleFlags: 20, gapFlags: 2, tailFlags: 4 }));
  const sps = rateHz / 1200;
  const n = Math.round(bits.length * sps) + 2000;
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const g = gaussOf(rng(seed));
  const sigma = Math.sqrt(((rateHz / 25_000) * 10 ** (-snrDb / 10)) / 2);
  let aphase = 0;
  let phase = 0;
  for (let k = 0; k < n; k++) {
    const j = Math.min(bits.length - 1, Math.floor((k - 1000) / sps));
    const tone = k < 1000 || k - 1000 >= bits.length * sps ? 0 : bits[Math.max(0, j)] ? 1200 : 2200;
    aphase += (TWO_PI * tone) / rateHz;
    phase += (TWO_PI * deviationHz * Math.sin(aphase) * (tone ? 1 : 0)) / rateHz;
    I[k] = Math.cos(phase) + sigma * g();
    Q[k] = Math.sin(phase) + sigma * g();
  }
  return { I, Q, rateHz, frames: withCrc };
}

/** Noise only: a channel with no signal, same noise density as a signal at `snrDb` would see. */
export function noiseOnlyIq({ seconds = 5, rateHz = G3RUH_RATE_HZ, snrDb = 25, seed = 1 } = {}) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const g = gaussOf(rng(seed));
  const sigma = Math.sqrt(((rateHz / 25_000) * 10 ** (-snrDb / 10)) / 2);
  for (let k = 0; k < n; k++) { I[k] = sigma * g(); Q[k] = sigma * g(); }
  return { I, Q, rateHz };
}
