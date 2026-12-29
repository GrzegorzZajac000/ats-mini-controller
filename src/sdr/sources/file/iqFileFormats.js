// App code, written for ATS Mini Controller (2026).
//
// The IQ file containers, parsed. Pure: bytes and text in, plain objects out, plain Node. Written here
// from the public specification texts only:
//
// - Microsoft, "Multimedia Programming Interface and Data Specifications
//   1.0" (RIFF): a file is 'RIFF', a u32 size and the form type 'WAVE'; then
//   chunks of a four-character id, a u32 little-endian size and the body,
//   each padded to an even length (the pad byte not counted in the size).
//   'fmt ' holds wFormatTag, nChannels, nSamplesPerSec, nAvgBytesPerSec,
//   nBlockAlign, wBitsPerSample; 'data' the samples; a 'LIST' chunk of type
//   'INFO' holds text sub-chunks, among them 'ICMT' (a comment, a
//   NUL-terminated ZSTR). PCM (tag 1) of 8 bits per sample is unsigned, of
//   more bits signed, little-endian. Tag 3 is WAVE_FORMAT_IEEE_FLOAT.
// - Microsoft, WAVE_FORMAT_EXTENSIBLE (tag 0xFFFE): cbSize 22, then
//   wValidBitsPerSample, dwChannelMask and the SubFormat GUID, whose first
//   field is the format tag it stands for and whose rest is
//   0000-0010-8000-00AA00389B71 (KSDATAFORMAT_SUBTYPE_PCM,
//   KSDATAFORMAT_SUBTYPE_IEEE_FLOAT).
// - EBU Tech 3306 (RF64): the id 'RF64' with the RIFF size 0xFFFFFFFF, and a
//   'ds64' chunk first whose body starts riffSize, dataSize, sampleCount
//   (u64 little-endian each); the 'data' chunk's own size is then
//   0xFFFFFFFF and the real one is ds64's.
// - SigMF v1.2.0 (sigmf-spec.md): §"SigMF Dataset Format" (the datatype
//   ABNF: (r|c) then f32/f64/i32/i16/u32/u16 with _le/_be, or i8/u8; complex
//   samples interleaved I then Q); §"Global Object" (core:datatype required,
//   core:sample_rate, core:num_channels (absent = 1), core:dataset and
//   core:trailing_bytes for Non-Conforming Datasets); §"Captures Array" /
//   "Capture Segment Objects" (core:sample_start, core:frequency,
//   core:datetime, core:header_bytes).
//
// No SDR# `auxi` chunk: no public non-code description of
// its layout was found, so it is skipped like any other unknown chunk.

import { IQFILE_MAX_RATE, IQFILE_MIN_RATE } from './iqFileCapabilities.js';

/** How much of a WAV the probe reads to find `data`. */
export const WAV_PROBE_BYTES = 1024 * 1024;

/**
 * The largest .sigmf-meta the probe reads: the whole text is
 * read and parsed on the main thread, so a huge file (a data file named
 * .sigmf-meta by mistake, a meta with millions of annotations) is refused
 * as notIq before any byte of it is read. Real metas are kilobytes; a
 * long capture with many annotations stays far below this.
 */
export const SIGMF_META_MAX_BYTES = 64 * 1024 * 1024;

const RAW_EXTENSIONS = Object.freeze({
  cu8: 'cu8', cs8: 'cs8', cs16: 'cs16', cf32: 'cf32',
  // rtl_sdr writes unsigned bytes; .raw and .iq are most often complex
  // float (gqrx's own raw files). Editable in the open dialog.
  bin: 'cu8', raw: 'cf32', iq: 'cf32',
});

// SigMF's core datatypes this driver plays, as the app's formats.
export const SIGMF_FORMATS = Object.freeze({ cu8: 'cu8', ci8: 'cs8', ci16_le: 'cs16', cf32_le: 'cf32' });

const SUBTYPE_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

const fourcc = (bytes, at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);

/** A refusal. */
const no = (reason, extra = {}) => ({ ok: false, reason, ...extra });

/** null, or the refusal of a rate outside IQFILE_MIN_RATE … IQFILE_MAX_RATE. */
export function rateRefusal(sampleRate) {
  if (sampleRate < IQFILE_MIN_RATE) return no('tooSlow', { sampleRate, limitHz: IQFILE_MIN_RATE });
  if (sampleRate > IQFILE_MAX_RATE) return no('tooFast', { sampleRate, limitHz: IQFILE_MAX_RATE });
  return null;
}

/** 'RIFF' / 'RF64' + 'WAVE' at the start. */
export function looksLikeWav(bytes) {
  return bytes.length >= 12 && (fourcc(bytes, 0) === 'RIFF' || fourcc(bytes, 0) === 'RF64') && fourcc(bytes, 8) === 'WAVE';
}

function formatOf(fmt, view, at, size) {
  let tag = fmt.tag;
  if (tag === 0xfffe) {
    // WAVE_FORMAT_EXTENSIBLE: the SubFormat GUID at body offset 24.
    if (size < 40) return no('notIq');
    tag = view.getUint32(at + 24, true);
    for (let i = 0; i < SUBTYPE_TAIL.length; i++) {
      if (view.getUint8(at + 28 + i) !== SUBTYPE_TAIL[i]) return no('unsupported', { detail: 'format' });
    }
  }
  if (fmt.channels !== 2) return no('unsupported', { detail: 'channels' });
  if (tag === 1) {
    if (fmt.bits === 8) return 'cu8';
    if (fmt.bits === 16) return 'cs16';
    return no('unsupported', { detail: 'bits' });
  }
  if (tag === 3) {
    if (fmt.bits === 32) return 'cf32';
    if (fmt.bits === 64) return no('unsupported', { detail: 'float64' });
    return no('unsupported', { detail: 'bits' });
  }
  return no('unsupported', { detail: 'format' });
}

/** The text of an INFO list's ICMT sub-chunk, or null. */
function icmtOf(bytes, view, from, to) {
  if (to - from < 4 || fourcc(bytes, from) !== 'INFO') return null;
  let at = from + 4;
  while (at + 8 <= to) {
    const id = fourcc(bytes, at);
    const size = view.getUint32(at + 4, true);
    if (id === 'ICMT') {
      let text = '';
      for (let i = at + 8; i < Math.min(at + 8 + size, to) && bytes[i] !== 0; i++) text += String.fromCharCode(bytes[i]);
      return text;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/**
 * The header of a WAV or RF64 file, from its first bytes (at most
 * WAV_PROBE_BYTES): the chunks in any order, padded to even sizes.
 * @param {Uint8Array} bytes   the start of the file
 * @param {number} fileSize    the whole file's size (the data chunk is cut to it)
 * @returns {{ ok: true, container: 'wav'|'rf64', sampleFormat: string, sampleRate: number,
 *   dataOffset: number, dataBytes: number, comment: string|null } | { ok: false, reason: string, detail?: string }}
 */
export function parseWavHeader(bytes, fileSize) {
  if (!looksLikeWav(bytes)) return no('notIq');
  const rf64 = fourcc(bytes, 0) === 'RF64';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fmt = null;
  let fmtAt = 0;
  let fmtSize = 0;
  let ds64Data = null;
  let comment = null;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = fourcc(bytes, at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ' && size < 16) {
      // Shorter than its fixed fields: they would be read from the next chunk.
      return no('notIq');
    } else if (id === 'fmt ' && body + 16 <= bytes.length) {
      fmt = {
        tag: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
      fmtAt = body;
      fmtSize = Math.min(size, bytes.length - body);
    } else if (id === 'ds64' && rf64 && body + 16 <= bytes.length) {
      // dataSize, the second u64: past 2^53 a Number loses units, never at
      // any size a browser file has.
      ds64Data = view.getUint32(body + 8, true) + view.getUint32(body + 12, true) * 4294967296;
    } else if (id === 'LIST' && body + 4 <= bytes.length) {
      comment = icmtOf(bytes, view, body, Math.min(body + size, bytes.length)) ?? comment;
    } else if (id === 'data') {
      if (!fmt) return no('notIq');
      const sampleFormat = formatOf(fmt, view, fmtAt, fmtSize);
      if (typeof sampleFormat !== 'string') return sampleFormat;
      const declared = rf64 && size === 0xffffffff ? ds64Data : size;
      if (declared === null) return no('notIq');
      return {
        ok: true,
        container: rf64 ? 'rf64' : 'wav',
        sampleFormat,
        sampleRate: fmt.rate,
        dataOffset: body,
        // An unfinished capture declares more than it holds.
        dataBytes: Math.max(0, Math.min(declared, fileSize - body)),
        comment,
      };
    }
    at = body + size + (size % 2);
  }
  return no('notIq');
}

/**
 * Our IQ comment (written by src/sdr/recording/writers.js iqComment):
 * "ATS Mini Controller IQ; centre_hz=<int>; format=<cu8|cs16>; start=<ISO UTC>".
 * @returns {{ centreHz: number, format: string|null, startedAt: string|null }|null}
 */
export function parseOurComment(text) {
  if (typeof text !== 'string' || !text.startsWith('ATS Mini Controller IQ')) return null;
  const fields = {};
  for (const part of text.split(';').slice(1)) {
    const eq = part.indexOf('=');
    if (eq > 0) fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  if (!/^\d+$/.test(fields.centre_hz ?? '')) return null;
  return { centreHz: Number(fields.centre_hz), format: fields.format ?? null, startedAt: isoOrNull(fields.start) };
}

/** A parseable ISO-8601 time as ISO UTC, else null. */
export function isoOrNull(value) {
  if (typeof value !== 'string' || value === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const uint = v => (Number.isInteger(v) && v >= 0 ? v : 0);

/**
 * A .sigmf-meta document.
 * @param {string} text
 * @returns {{ ok: true, sampleFormat: string, sampleRate: number|null, centreHz: number|null,
 *   startedAt: string|null, headerBytes: number, trailingBytes: number, centreChanges: boolean, dataset: string|null }
 *   | { ok: false, reason: string, detail?: string, datatype?: string }}
 */
export function parseSigmfMeta(text) {
  let meta;
  try {
    meta = JSON.parse(text);
  } catch {
    return no('notIq');
  }
  const global = meta?.global;
  if (!global || typeof global !== 'object') return no('notIq');
  const datatype = global['core:datatype'];
  if (typeof datatype !== 'string') return no('notIq');
  if (!Object.hasOwn(SIGMF_FORMATS, datatype)) return no('unsupported', { detail: 'datatype', datatype });
  const channels = global['core:num_channels'];
  if (channels !== undefined && channels !== 1) return no('unsupported', { detail: 'channels' });
  const rate = global['core:sample_rate'];
  const captures = Array.isArray(meta.captures) ? meta.captures.filter(c => c && typeof c === 'object') : [];
  const first = captures[0] ?? {};
  const freq = first['core:frequency'];
  const freqs = new Set(captures.map(c => c['core:frequency']).filter(Number.isFinite));
  const dataset = global['core:dataset'];
  return {
    ok: true,
    sampleFormat: SIGMF_FORMATS[datatype],
    sampleRate: Number.isFinite(rate) && rate > 0 ? rate : null,
    centreHz: Number.isFinite(freq) && freq >= 0 ? freq : null,
    startedAt: isoOrNull(first['core:datetime']),
    headerBytes: uint(first['core:header_bytes']),
    trailingBytes: uint(global['core:trailing_bytes']),
    centreChanges: freqs.size > 1,
    dataset: typeof dataset === 'string' && dataset !== '' ? dataset : null,
  };
}

/** A headerless file's datatype by its extension, or null. */
export function rawFormatFor(name) {
  const ext = /\.([A-Za-z0-9]+)$/.exec(String(name ?? ''))?.[1]?.toLowerCase();
  return ext && Object.hasOwn(RAW_EXTENSIONS, ext) ? RAW_EXTENSIONS[ext] : null;
}

/** The default for a headerless file no extension names (a lone .sigmf-data). */
export const RAW_DEFAULT_FORMAT = 'cf32';
