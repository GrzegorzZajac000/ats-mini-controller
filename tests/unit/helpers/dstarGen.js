// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The D-STAR test signals: a second
// reading of the D-STAR clean-room specification (sync words, flags, callsigns, the P_FCS rule, the
// rate-1/2 convolutional code, the depth-24 interleave, the x^7 + x^4 + 1
// scrambler and the 21-frame sync cycle). It imports NOTHING from src/sdr/decoders/**
// (every code below has its own encoder, written from
// the clean-room spec's tables and worked examples). Layers: header bytes ->
// P_FCS -> convolutional code -> interleave -> scrambler -> voice packets
// (bit sync, frame sync, header, voice/data frames, terminator) -> GMSK IQ
// with an offset and noise. Callsigns in examples are made up.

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

/** Box-Muller gauss from a uniform source. */
export function gauss(rand) {
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const bitsOfString = str => [...str].map(ch => (ch === '1' ? 1 : 0));

// --- the clean-room spec's words -----------------------------------

/** Bit sync: 64 bits of `10`. */
export const BIT_SYNC = Object.freeze(Array.from({ length: 32 }, () => [1, 0]).flat());
/** Frame sync: `111011001010000`. */
export const FRAME_SYNC = Object.freeze(bitsOfString('111011001010000'));
/** Terminator: a 32-bit modulation-type word (not valued in the spec; the generator uses `10` repeated) + `000100110101111` + `0`. */
export const TERMINATOR = Object.freeze([...Array.from({ length: 16 }, () => [1, 0]).flat(), ...bitsOfString('0001001101011110')]);
/** M-sequence `1101000`. */
export const MSEQ = Object.freeze(bitsOfString('1101000'));
/** Sync frame: 10 signal bits (the generator sends zeros) + two M-sequences. */
export const SYNC_SIGNAL = Object.freeze(new Array(10).fill(0));
export const SYNC_FRAME = Object.freeze([...SYNC_SIGNAL, ...MSEQ, ...MSEQ]);

// --- header bytes ------------------------------------------

const pad = (text, width) => {
  const s = String(text ?? '');
  if (s.length > width) return s.slice(0, width);
  return s + ' '.repeat(width - s.length);
};

const asciiBytes = str => [...str].map(ch => ch.charCodeAt(0) & 0x7f);

/** The 41 header bytes: flags + four callsign groups + P_FCS (own CRC below). */
export function buildHeader({
  flag1 = 0x00, flag2 = 0x00, flag3 = 0x00,
  dstRpt = 'DIRECT  ', depRpt = 'DIRECT  ', companion = 'CQCQCQ  ',
  own1 = 'SQ1ABC  ', own2 = '    ',
} = {}) {
  const body = [
    flag1 & 0xff, flag2 & 0xff, flag3 & 0xff,
    ...asciiBytes(pad(dstRpt, 8)), ...asciiBytes(pad(depRpt, 8)),
    ...asciiBytes(pad(companion, 8)), ...asciiBytes(pad(own1, 8)),
    ...asciiBytes(pad(own2, 4)),
  ];
  const crc = crc16(body);
  return [...body, crc & 0xff, (crc >>> 8) & 0xff];
}

/**
 * P_FCS, the ISO 3309 FCS-16 (own code):
 * preset all ones, reflected (poly 0x1021 reversed = 0x8408, LSB-first),
 * ones-complement out. The header carries it low-order byte first.
 */
export function crc16(bytes) {
  let reg = 0xffff;
  for (const byte of bytes) {
    reg ^= byte & 0xff;
    for (let i = 0; i < 8; i++) reg = reg & 1 ? (reg >>> 1) ^ 0x8408 : reg >>> 1;
  }
  return ~reg & 0xffff;
}

// --- the FEC chain (own code) --------------------------------

/** Header bytes to the 330-bit FEC input (each byte LSB-first + two zero tails). */
export function headerToInput(header41) {
  const out = [];
  for (let i = 0; i < 41; i++) {
    for (let k = 0; k < 8; k++) out.push((header41[i] >>> k) & 1);
  }
  return [...out, 0, 0];
}

/** Rate-1/2 convolutional encode (own code: G1 = 111, G2 = 101, X1 then X2). */
export function convEncode(input) {
  const out = [];
  let s1 = 0;
  let s2 = 0;
  for (const raw of input) {
    const a = raw & 1;
    out.push(a ^ s1 ^ s2, a ^ s2);
    s2 = s1;
    s1 = a;
  }
  return out;
}

/** Depth-24 interleave (own code: write columns of 24, read rows). */
export function interleave(coded) {
  const out = [];
  for (let r = 0; r < 24; r++) {
    for (let i = r; i < coded.length; i += 24) out.push(coded[i] & 1);
  }
  return out;
}

/** The x^7 + x^4 + 1 scrambler sequence (own LFSR, all-ones init). */
export function scramblerSeq(length) {
  let reg = 0x7f;
  const out = new Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = reg & 1;
    const fb = ((reg >>> 4) & 1) ^ (reg & 1);
    reg = (reg >>> 1) | (fb << 6);
  }
  return out;
}

const xorWith = (bits, offset) => {
  const seq = scramblerSeq(offset + bits.length).slice(offset);
  return bits.map((b, i) => (b & 1) ^ seq[i]);
};

// --- voice packets ------------------------------------------

/** A user frame: 72 voice bits (zeros unless given) + 24 slow-data bits (first bit = MSB). */
export function userFrame({ voice = null, data = [0x00, 0x00, 0x00] } = {}) {
  const v = voice ?? new Array(72).fill(0);
  const d = [];
  for (const byte of data) {
    for (let i = 7; i >= 0; i--) d.push((byte >>> i) & 1);
  }
  return [...v, ...d];
}

/**
 * A full voice packet on the air: bit sync + frame sync + the scrambled
 * header + frames (voice and user data scrambled continuously, the
 * sync-substituted words raw) + the raw terminator. `frames` mixes
 * `{ sync: true }` placeholders and `{ data: [b0, b1, b2] }`; entries at
 * sync positions (first, every 21st) send the sync word.
 */
export function voicePacket(header41, frames) {
  const coded = convEncode(headerToInput(header41));
  const air = [...BIT_SYNC, ...FRAME_SYNC, ...xorWith(interleave(coded), 0)];
  let offset = coded.length;
  let index = 0;
  for (const f of frames) {
    // The 72 voice bits always ride the scrambler; at sync positions the
    // 24-bit sync word replaces the user data and stays raw.
    const voice = (f.voice ?? new Array(72).fill(0));
    air.push(...xorWith(voice, offset));
    offset += 72;
    if (index % 21 === 0) {
      air.push(...SYNC_FRAME);
    } else {
      const d = [];
      for (const byte of (f.data ?? [0x00, 0x00, 0x00])) {
        for (let i = 7; i >= 0; i--) d.push((byte >>> i) & 1);
      }
      air.push(...xorWith(d, offset));
      offset += 24;
    }
    index++;
  }
  air.push(...TERMINATOR);
  return air;
}

/** A minimal packet: header + two frames (sync + one user frame) + terminator. */
export function shortPacket(header41, data = [0x01, 0x02, 0x03]) {
  return voicePacket(header41, [{ sync: true }, { data }]);
}

// --- GMSK IQ (GMSK at 4 800 bit/s) --------------------------------

/**
 * CPFSK IQ at `rateHz` (deviation ±`devHz`, continuous phase): the
 * generator's stand-in for the GMSK waveform. Nothing here is decoded
 * from: the receiver slices the discriminator sign only.
 */
export function dstarIq(bits, { rateHz = 24_000, devHz = 1200, offsetHz = 0, noiseStd = 0, seed = 7 } = {}) {
  const sps = Math.round(rateHz / 4800);
  const rand = rng(seed);
  const I = new Float32Array(bits.length * sps);
  const Q = new Float32Array(bits.length * sps);
  let phase = 0;
  for (let k = 0; k < bits.length; k++) {
    const f = (bits[k] === 1 ? devHz : -devHz) + offsetHz;
    for (let s = 0; s < sps; s++) {
      phase += (2 * Math.PI * f) / rateHz;
      const i = k * sps + s;
      I[i] = Math.cos(phase) + gauss(rand) * noiseStd;
      Q[i] = Math.sin(phase) + gauss(rand) * noiseStd;
    }
  }
  return { I, Q };
}
