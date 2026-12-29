// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The dPMR test signals: a second
// reading of the dPMR clean-room specification (sync words, the Hamming(12,8) rows, interleavers, the
// x^9 + x^5 + 1 scrambler, the MI/CCH/END field orders and the worked
// examples). It imports NOTHING from src/sdr/decoders/** (every code
// below has its own encoder, written from the generator rows and worked
// examples of the specification). Layers: bits -> CRC-7/CRC-8 -> Hamming(12,8) ->
// interleavers -> scrambler -> PDUs (MI, CCH, END) -> frames (message,
// payload, end, packet header, beacon) -> dibit timelines -> 4FSK IQ with an
// offset and noise in 6.25 kHz. IDs in examples are made up.

// --- small tools -----------------------------------------------------------
/** mulberry32. */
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

/** `width` bits of a non-negative integer, MSB first. */
export function bitsOf(value, width) {
  const out = new Array(width);
  let v = value;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = v % 2;
    v = Math.floor(v / 2);
  }
  return out;
}
export function bitsToInt(bits) {
  let v = 0;
  for (const b of bits) v = v * 2 + (b & 1);
  return v;
}
/** First bit = MSB of the first digit; the end is zero padded to a whole digit. */
export function bitsToHex(bits) {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) {
    let d = 0;
    for (let j = 0; j < 4; j++) d = d * 2 + (bits[i + j] ?? 0);
    s += d.toString(16).toUpperCase();
  }
  return s;
}
export function hexToBits(hex) {
  const out = [];
  for (const ch of hex.replace(/\s+/g, '')) {
    const v = parseInt(ch, 16);
    for (let b = 3; b >= 0; b--) out.push((v >> b) & 1);
  }
  return out;
}

// --- sync words ------------------------------------------------
export const FS1 = hexToBits('57FF5F75D577');
export const FS2 = hexToBits('5FF77D');
export const FS3 = hexToBits('7DDFF5');
export const FS4 = hexToBits('FD55F5DF7FDD');
export const PREAMBLE = Array.from({ length: 10 }, () => hexToBits('5F')).flat();

// --- CRCs (own division, init 0, no inversion) -----------------
function crcRemainder(bits, width, poly) {
  const mask = (2 ** width) - 1;
  let reg = 0;
  const top = 2 ** (width - 1);
  for (const b of bits) {
    const fb = ((reg >= top ? 1 : 0) ^ (b & 1)) === 1;
    reg = (reg * 2) % (mask + 1);
    if (fb) reg ^= poly;
  }
  return reg >>> 0;
}
export const crc7 = bits => crcRemainder(bits, 7, 0x09);
export const crc8 = bits => crcRemainder(bits, 8, 0x07);

// --- Hamming(12,8) (own tables again, shared with no decoder) --
export const HAMMING_ROWS = Object.freeze([0x80e, 0x407, 0x20a, 0x105, 0x08b, 0x04c, 0x026, 0x013]);
export function hammingEncodeByte(byte) {
  let word = 0;
  for (let i = 0; i < 8; i++) {
    if ((byte >> (7 - i)) & 1) word ^= HAMMING_ROWS[i];
  }
  return word >>> 0;
}
export const codewordToBits = word => Array.from({ length: 12 }, (_, i) => (word >> (11 - i)) & 1);

// --- scrambler (x^9 + x^5 + 1, all-ones preset; own LFSR) ------
export function scramblerBits(length) {
  let state = 0x1ff;
  const out = new Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = state & 1;
    let fb = state & 0x21;
    fb ^= fb >>> 16; fb ^= fb >>> 8; fb ^= fb >>> 4; fb ^= fb >>> 2; fb ^= fb >>> 1;
    state = (state >>> 1) | ((fb & 1) << 8);
  }
  return out;
}

// --- interleavers (write column-wise, read row-wise) -----------
export const interleaveMap = (cols, rows = 12) => {
  const map = new Array(cols * rows);
  for (let p = 0; p < map.length; p++) map[p] = (p % cols) * rows + Math.floor(p / cols);
  return map;
};
export const TCH_MAP = interleaveMap(6);
export const MI_MAP = interleaveMap(10);

// --- field encoders ----------------------------------------------------------
function encodeField(infoBits, crc, crcWidth, map) {
  const check = crc(infoBits);
  const full = [...infoBits];
  for (let i = crcWidth - 1; i >= 0; i--) full.push((check >> i) & 1);
  const words = [];
  for (let i = 0; i < full.length; i += 8) {
    const byte = bitsToInt(full.slice(i, i + 8));
    words.push(...codewordToBits(hammingEncodeByte(byte)));
  }
  const interleaved = map.map(j => words[j]);
  const seq = scramblerBits(interleaved.length);
  return interleaved.map((b, i) => b ^ seq[i]);
}

/** 72 info bits + CRC-8 → 120 on-air bits (MI/HI/appended data). */
export const encodeMiField = info72 => encodeField(info72, crc8, 8, MI_MAP);
/** 41 info bits + CRC-7 → 72 on-air bits (CCH). */
export const encodeCchField = info41 => encodeField(info41, crc7, 7, TCH_MAP);
/** 17 info bits + CRC-7 → 36 bits, repeated to 72, then scrambled. */
export function encodeEndHalf(info17) {
  const check = crc7(info17);
  const full = [...info17];
  for (let i = 6; i >= 0; i--) full.push((check >> i) & 1);
  const words = [];
  for (let i = 0; i < full.length; i += 8) {
    words.push(...codewordToBits(hammingEncodeByte(bitsToInt(full.slice(i, i + 8)))));
  }
  const repeated = [...words, ...words];
  const seq = scramblerBits(72);
  const scrambled = repeated.map((b, i) => b ^ seq[i]);
  return { half0: scrambled.slice(0, 36), half1: scrambled.slice(36, 72) };
}

// --- PDU builders -------------------------------------------------------------
/** Traffic MI: MT(4) Called(24) Calling(24) M(3) V(2) F(2) EP(1) PM(1) MI(11). */
export function buildMi({ mt = 0, called = 1234567, calling = 7654321, m = 0, v = 0, f = 1, ep = 0, pm = 0, miType = 0, miDet = 0 } = {}) {
  return [
    ...bitsOf(mt, 4), ...bitsOf(called, 24), ...bitsOf(calling, 24),
    ...bitsOf(m, 3), ...bitsOf(v, 2), ...bitsOf(f, 2), ep & 1, pm & 1,
    ...bitsOf(miType, 3), ...bitsOf(miDet, 8),
  ];
}
/** CCH: FN(2) ID-half(12) M(3) V(2) F(2) EP(1) RSVD(1) SLD(18). */
export function buildCch({ fn = 0, idHalf = 0xabc, m = 0, v = 0, f = 1, ep = 0, sld = null } = {}) {
  const s = sld ?? new Array(18).fill(0);
  return [...bitsOf(fn, 2), ...bitsOf(idHalf, 12), ...bitsOf(m, 3), ...bitsOf(v, 2), ...bitsOf(f, 2), ep & 1, 0, ...s];
}
/** Voice slow-data SLD: 2× (CONT + 8 user bits). */
export const voiceSld = (cont = 1, user = null) => {
  const u = user ?? new Array(16).fill(0);
  return [cont & 1, ...u.slice(0, 8), cont & 1, ...u.slice(8, 16)];
};
/** Data slow-data SLD: RSVD(5) DP(2) Format(4) CONT Length(6). */
export const dataSld = ({ dp = 3, format = 2, cont = 1, length = 10 } = {}) => [
  0, 0, 0, 0, 0, ...bitsOf(dp, 2), ...bitsOf(format, 4), cont & 1, ...bitsOf(length, 6),
];
/** END: ET(2) ARQ(2) Tx_Wait(4) STAT(5) RSVD(4). */
export const buildEnd = ({ et = 0, arq = 0, txWait = 0, stat = 0 } = {}) => [
  ...bitsOf(et, 2), ...bitsOf(arq, 2), ...bitsOf(txWait, 4), ...bitsOf(stat, 5), 0, 0, 0, 0,
];

// --- frames -------------------------------------------------------------------
const CC0 = bitsOf(0x575f77, 24); // channel-code number 0

/** Message frame: preamble + FS1 + MI0 + CC + MI1 = 384 bits. */
export function messageFrame(mi = buildMi(), { cc = CC0 } = {}) {
  const mi0 = encodeMiField(mi);
  return [...PREAMBLE, ...FS1, ...mi0, ...cc, ...mi0];
}
/** Packet-data header: preamble + FS4 + HI0 + CC + HI1. */
export function packetHeaderFrame(hi = buildMi({ mt: 0, m: 4 }), { cc = CC0 } = {}) {
  const hi0 = encodeMiField(hi);
  return [...PREAMBLE, ...FS4, ...hi0, ...cc, ...hi0];
}
/** Payload frame: opener + CCH + 4×TCH. */
export function payloadFrame(cch = buildCch(), { opener = 'FS2', tch = null } = {}) {
  const t = tch ?? Array.from({ length: 288 }, (_, i) => i % 2);
  return [...(opener === 'FS2' ? FS2 : CC0), ...encodeCchField(cch), ...t];
}
/** Four payload frames: frames 1,3 open with FS2, frames 2,4 with CC. */
export function superframe(cchs = [0, 1, 2, 3].map(fn => buildCch({ fn })), opts = {}) {
  return cchs.flatMap((cch, i) => payloadFrame(cch, { opener: i % 2 === 0 ? 'FS2' : 'CC', ...opts }));
}
/** End frame: FS3 + END0 (+ END1 duplicate). */
export function endFrame(end = buildEnd()) {
  const { half0, half1 } = encodeEndHalf(end);
  return [...FS3, ...half0, ...half1];
}
/** Beacon message: like a message frame, no preamble. */
export function beaconFrame(mi = buildMi(), { cc = CC0 } = {}) {
  const mi0 = encodeMiField(mi);
  return [...FS1, ...mi0, ...cc, ...mi0];
}
/** SYScast frameset: SYC1 SYC2 SYC3 (72 each, unparsed) + FS1. */
export function syscastFrame(syc = null) {
  const fill = syc ?? Array.from({ length: 216 }, (_, i) => (i * 7 + 3) % 2);
  return [...fill, ...FS1];
}
/** A voice/data item: header + N×superframe + end. */
export function transmissionItem({ mi = buildMi(), cchs = null, end = buildEnd() } = {}) {
  return [...messageFrame(mi), ...superframe(cchs ?? [0, 1, 2, 3].map(fn => buildCch({ fn }))), ...endFrame(end)];
}

// --- modulation (4FSK, 2 400 symbols/s, ±1 050/±350 Hz) ------------
const DIBIT_DEV = { '01': 1050, '00': 350, '10': -350, '11': -1050 };
/** Bits (transmit order) → symbol deviations in Hz. */
export function toDeviations(bits) {
  const out = [];
  for (let i = 0; i + 1 < bits.length; i += 2) out.push(DIBIT_DEV[`${bits[i]}${bits[i + 1]}`]);
  return out;
}
/** Symbol deviations → complex baseband at `rateHz` with offset/noise. */
export function dpmrIq(bits, { rateHz = 24_000, offsetHz = 0, noiseStd = 0, seed = 7 } = {}) {
  const sps = Math.round(rateHz / 2400);
  const devs = toDeviations(bits);
  const n = devs.length * sps;
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const r = rng(seed);
  const gauss = () => (r() + r() + r() - 1.5) * 2;
  let phase = 0;
  for (let k = 0; k < devs.length; k++) {
    for (let s = 0; s < sps; s++) {
      phase += (2 * Math.PI * (devs[k] + offsetHz)) / rateHz;
      const i = k * sps + s;
      I[i] = Math.cos(phase) + gauss() * noiseStd;
      Q[i] = Math.sin(phase) + gauss() * noiseStd;
    }
  }
  return { I, Q, rateHz };
}
