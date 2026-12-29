// App code (not a port). VFO audio for the audio decoders (CW, RTTY,
// SSTV, FT8) at the VFO's 48 kHz, from the ATS decoder harness's own
// generators (scripts/decoder-tests/lib/, written with the ATS decoders),
// so nothing here comes from src/sdr/decoders/. Blocks are cut the way
// the VFO loop hands audio over (BLOCK samples of a 2.4 MS/s capture).
import { encodeCw } from '../../../scripts/decoder-tests/lib/cwEncode.mjs';
import { encodeRtty } from '../../../scripts/decoder-tests/lib/rttyEncode.mjs';
import { encodeSstv } from '../../../scripts/decoder-tests/lib/sstvEncode.mjs';
import { synthesizeFt8 } from '../../../scripts/decoder-tests/lib/ft8Encode.mjs';
import { addNoise, pad } from '../../../scripts/decoder-tests/lib/gen.mjs';
import { makeTestPattern } from '../../../scripts/decoder-tests/test-sstv.mjs';
import { messageToTones } from '@/decoders/ft8/encode.js';
import { SSTV_MODES, SSTV_VIS_BY_KEY } from '@/decoders/sstv/modes.js';

export const AUDIO_RATE = 48_000;
/** 16 384 capture samples at 2.4 MS/s → 327.68 audio samples: the VFO loop's blocks alternate 327 / 328. */
export const AUDIO_BLOCK = 328;
/** A UTC slot boundary (1 800 000 000 000 is a multiple of 15 000). */
export const STREAM_START = 1_800_000_000_000;

/** Cuts `samples` into VFO-loop blocks (subarray views: the decoders must not write them). */
export function cut(samples, size = AUDIO_BLOCK) {
  const out = [];
  for (let at = 0; at < samples.length; at += size) out.push(samples.subarray(at, Math.min(at + size, samples.length)));
  return out;
}

/** Feeds `blocks` with their stream time from `startMs`; returns the time after the last. */
export function feed(decoder, blocks, startMs = STREAM_START, rate = AUDIO_RATE) {
  let at = startMs;
  for (const block of blocks) {
    decoder.process(block, rate, at);
    at += (block.length * 1000) / rate;
  }
  return at;
}

export function cwAudio(text, { wpm = 20, pitch = 700, before = 0.5, after = 3, snrDb = null } = {}) {
  let pcm = pad(encodeCw(text, { sampleRate: AUDIO_RATE, wpm, pitch }), AUDIO_RATE, before, after);
  if (snrDb !== null) pcm = addNoise(pcm, snrDb, 42);
  return pcm;
}

export function rttyAudio(text, { baud = 45.45, shift = 170, centerFreq = 1000, reverse = false, before = 0.5, after = 3, snrDb = null } = {}) {
  let pcm = pad(encodeRtty(text, { sampleRate: AUDIO_RATE, baud, shift, centerFreq, reverse }), AUDIO_RATE, before, after);
  if (snrDb !== null) pcm = addNoise(pcm, snrDb, 7);
  return pcm;
}

/** An SSTV picture of the ATS harness's test pattern; returns the audio, the mode and the source RGB. */
export function sstvAudio(modeKey = 'MARTIN_M2', { before = 0.4, after = 0.4 } = {}) {
  const mode = SSTV_MODES[SSTV_VIS_BY_KEY[modeKey]];
  const rgb = makeTestPattern(mode.width, mode.height);
  const pcm = pad(encodeSstv(rgb, { sampleRate: AUDIO_RATE, modeKey }), AUDIO_RATE, before, after);
  return { pcm, mode, rgb };
}

/**
 * `seconds` of 48 kHz audio from a UTC slot boundary: each FT8 message at
 * its audio frequency, starting `dt` s into the slot, summed, plus noise.
 */
export function ft8Audio(signals, { seconds = 16, snrDb = 16, seed = 11 } = {}) {
  const total = new Float32Array(Math.round(seconds * AUDIO_RATE));
  for (const { text, audioHz, dt = 0.5, amplitude = 0.3 } of signals) {
    const pcm = synthesizeFt8(messageToTones(text), { sampleRate: AUDIO_RATE, baseFreq: audioHz, amplitude });
    const off = Math.round(dt * AUDIO_RATE);
    for (let i = 0; i < pcm.length && off + i < total.length; i++) total[off + i] += pcm[i];
  }
  return snrDb === null ? total : addNoise(total, snrDb, seed);
}

export const FT8_FIVE = Object.freeze([
  { text: 'CQ SP5XYZ KO02', audioHz: 600 },
  { text: 'SP5XYZ DL1ABC JO62', audioHz: 1000, dt: 0.7 },
  { text: 'DL1ABC SP5XYZ -08', audioHz: 1400, dt: 0.3 },
  { text: 'CQ DX G4ABC IO91', audioHz: 1800 },
  { text: 'K1ABC W9XYZ RR73', audioHz: 2300, dt: 0.6 },
]);
