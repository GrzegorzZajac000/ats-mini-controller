// FT4 test encoder, ported from kgoba/ft8_lib (MIT licence)
// ft8/encode.c (ft4_encode) and ft8/constants.c (kFT4_Costas_pattern,
// kFT4_Gray_map, kFT4_XOR_sequence; tables originally from WSJT-X, shipped
// by ft8_lib under MIT). Copyright (c) 2018 Kārlis Goba.
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in
// JS as a TEST-SIDE encoder, independent of
// src/sdr/decoders/ft4/**: the constants were read from ft8_lib here, not
// taken from the decoder; packing, CRC and LDPC reuse the app's FT8 port in
// src/decoders/ft8/ read-only; the slot assembly (7.5 s UTC slots, noise)
// is app code.
import { addCrc } from '@/decoders/ft8/crc.js';
import { encode174 } from '@/decoders/ft8/ldpc.js';
import { packMessage } from '@/decoders/ft8/message.js';
import { addAudioNoise, synthGfsk } from './decoderSignals.js';

export const FT4_COSTAS = Object.freeze([[0, 1, 3, 2], [1, 0, 2, 3], [2, 3, 1, 0], [3, 2, 0, 1]]);
export const FT4_GRAY = Object.freeze([0, 1, 3, 2]);
export const FT4_XOR = Object.freeze([0x4a, 0x5e, 0x89, 0xb4, 0xb0, 0x8a, 0x79, 0x55, 0xbe, 0x28]);
export const FT4_SYMBOL_S = 0.048;
export const FT4_SLOT_S = 7.5;
export const FT4_BT = 1.0;

/** ft4_encode: a 77-bit payload (10 bytes) → 105 tones (R S1 D29 S2 D29 S3 D29 S4 R). */
export function ft4PayloadTones(payload) {
  const x = Uint8Array.from(payload, (b, i) => b ^ FT4_XOR[i]);
  const codeword = encode174(addCrc(x));
  const tones = new Uint8Array(105);
  let mask = 0x80;
  let byte = 0;
  const next = () => {
    const bit = codeword[byte] & mask ? 1 : 0;
    mask >>= 1;
    if (!mask) { mask = 0x80; byte++; }
    return bit;
  };
  for (let i = 0; i < 105; i++) {
    if (i === 0 || i === 104) tones[i] = 0;
    else if (i >= 1 && i < 5) tones[i] = FT4_COSTAS[0][i - 1];
    else if (i >= 34 && i < 38) tones[i] = FT4_COSTAS[1][i - 34];
    else if (i >= 67 && i < 71) tones[i] = FT4_COSTAS[2][i - 67];
    else if (i >= 100 && i < 104) tones[i] = FT4_COSTAS[3][i - 100];
    else tones[i] = FT4_GRAY[(next() << 1) | next()];
  }
  return tones;
}

/** A message → 105 FT4 tones, or null when it cannot be packed. */
export function ft4Tones(text) {
  const payload = packMessage(text);
  return payload ? ft4PayloadTones(payload) : null;
}

/**
 * `seconds` of 48 kHz audio from a UTC slot boundary: each FT4 message at
 * its audio frequency (tone 0), in slot `slot` (default 0), starting `dt` s
 * into it (0.5 s nominal), summed; with snrDb, white noise for that SNR in
 * 2 500 Hz relative to ONE signal of `amplitude` (the WSJT convention).
 *   ft4Slot([{ text | tones, audioHz, dt = 0.5, slot = 0, amplitude = 0.3 }],
 *           { seconds = 7.5, rateHz = 48000, snrDb = null, seed = 11 })
 */
export function ft4Slot(signals, { seconds = FT4_SLOT_S, rateHz = 48_000, snrDb = null, seed = 11 } = {}) {
  const total = new Float32Array(Math.round(seconds * rateHz));
  let ref = 0;
  for (const { text, tones, audioHz, dt = 0.5, slot = 0, amplitude = 0.3 } of signals) {
    const t = tones ?? ft4Tones(text);
    if (!t) throw new Error(`ft4Slot: cannot pack ${JSON.stringify(text)}`);
    const pcm = synthGfsk(t, { f0Hz: audioHz, symbolS: FT4_SYMBOL_S, bt: FT4_BT, rateHz, amplitude });
    const off = Math.round((slot * FT4_SLOT_S + dt) * rateHz);
    for (let i = 0; i < pcm.length && off + i < total.length; i++) if (off + i >= 0) total[off + i] += pcm[i];
    ref = Math.max(ref, (amplitude * amplitude) / 2);
  }
  if (snrDb !== null) addAudioNoise(total, { snrDb, bandHz: 2500, rateHz, refPower: ref, seed });
  return total;
}

// The API on this file (sdrDecoderFt4.test.js): ft4Audio and prng, on the independent
// waveform and noise (the decoder's tests use them on purpose).
/** A seeded uniform PRNG in [0, 1) (mulberry32). */
export function prng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * ft4Slot with the option names: `rate` (default 48 000), `seconds`
 * (default one slot), `snrDb` in 2 500 Hz against a signal of the default
 * amplitude 0.3 (so an empty list still gets its noise), `seed`.
 */
export function ft4Audio(signals, { rate = 48_000, seconds = FT4_SLOT_S, snrDb = null, seed = 11 } = {}) {
  const pcm = ft4Slot(signals, { seconds, rateHz: rate });
  if (snrDb !== null) addAudioNoise(pcm, { snrDb, bandHz: 2500, rateHz: rate, refPower: (0.3 * 0.3) / 2, seed });
  return pcm;
}
