// App code, written for ATS Mini Controller (2026).
//
// A source's native sample format, and what it means for the IQ recorder
//. Drivers convert to
// float32 inside their stream loop, so nothing downstream sees the format;
// it matters in two places only: the IQ container offered by default (and
// which containers would lose bits), and the SigMF datatype. An RTL stick
// delivers cu8, which is exactly today's wav-u8 default and 2-byte size hint.
//
// Relative imports only: the pure modules stay reachable from plain Node.

import { SAMPLE_FORMATS } from './capabilities.js';
import { IQ_FORMATS } from '../tuning.js';

// Bytes per complex sample, I and Q together.
const BYTES = Object.freeze({ cu8: 2, cs8: 2, cs16: 4, cf32: 8 });

// SigMF's datatype grammar: c(omplex) + i/u/f + bits + _le for multi-byte.
const SIGMF = Object.freeze({ cu8: 'cu8', cs8: 'ci8', cs16: 'ci16_le', cf32: 'cf32_le' });

function check(format) {
  if (!SAMPLE_FORMATS.includes(format)) throw new TypeError(`Unknown sample format: ${String(format)}`);
}

/** Bytes per complex sample in the native format (the IQ size hint). */
export function bytesPerSample(format) {
  check(format);
  return BYTES[format];
}

/**
 * The IQ container a new profile records in: the u8 WAV for cu8 (the bytes
 * as the stick sent them, what rtl_sdr writes), SigMF for anything else:
 * it stores the source's own datatype, so every bit is
 * kept. The 16-bit WAV would not do for cs16 (its writer scales positive
 * samples by 32767: within one LSB, one pair of codes above 16384 merges) nor
 * for cf32 (quantised to 16 bits). A stored choice is kept by the profile
 * while the format still offers it; this is only the default.
 */
export function defaultIqFormatFor(format) {
  check(format);
  return format === 'cu8' ? 'wav-u8' : 'sigmf';
}

// Bytes per complex sample in each container's payload: the WAV and RF64
// layouts are their own (u8 pairs, s16 pairs), SigMF is the source's.
const CONTAINER_BYTES = Object.freeze({ 'wav-u8': 2, 'wav-s16': 4, rf64: 4 });

/**
 * What one complex sample takes in the container `iqFormat` (IQ_FORMATS)
 * from a source sending `format`: the IQ size hint is this × the rate.
 */
export function bytesPerFrame(iqFormat, format) {
  check(format);
  if (iqFormat === 'sigmf') return BYTES[format];
  if (!Object.hasOwn(CONTAINER_BYTES, iqFormat)) throw new TypeError(`Unknown IQ format: ${String(iqFormat)}`);
  return CONTAINER_BYTES[iqFormat];
}

/**
 * The IQ containers offered for the format: the u8 writer only for cu8
 * sources (another format would lose bits there). SigMF for every format:
 * its writer stores the source's datatype (sigmfDatatype below, passed as
 * RecordingEngine#start's sampleFormat).
 */
export function iqFormatsFor(format) {
  check(format);
  return format === 'cu8' ? IQ_FORMATS : IQ_FORMATS.filter(f => f !== 'wav-u8');
}

/** The SigMF `core:datatype` of the native format. */
export function sigmfDatatype(format) {
  check(format);
  return SIGMF[format];
}
