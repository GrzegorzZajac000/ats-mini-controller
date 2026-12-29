// App code, written for ATS Mini Controller (2026).
//
// IQ files built in memory for the file driver's tests and, through
// e2e/support/iqFiles.mjs, for the browser specs. Plain Node: no imports
// from src/, so the parsers are checked against bytes written apart from
// them. Layouts from the public specification texts only: the Microsoft
// RIFF/WAVE spec (Multimedia Programming Interface and Data Specifications
// 1.0: chunks, `fmt `, `data`, `LIST`/`INFO`/`ICMT`, even padding), Microsoft's
// WAVE_FORMAT_EXTENSIBLE documentation (cbSize 22, the sub-format GUID),
// EBU Tech 3306 (RF64, `ds64`) and SigMF v1.2.0 (sigmf-spec.md: the Dataset
// Format ABNF, the Global Object, Capture Segment Objects).
//
// Samples are carriers from scanSignal.js, encoded with the exact inverses
// of the app's converters (the bytes a source would have sent).
import { iqSource } from './scanSignal.js';

const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0));

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** One RIFF chunk: id, u32 size, body, a pad byte when the size is odd. */
export function chunk(id, body, { size = body.length } = {}) {
  const head = new Uint8Array(8);
  head.set(ascii(id), 0);
  new DataView(head.buffer).setUint32(4, size >>> 0, true);
  return concat([head, body, body.length % 2 ? new Uint8Array(1) : new Uint8Array(0)]);
}

/** `fmt ` body: PCM/float (16 bytes) or WAVE_FORMAT_EXTENSIBLE (40 bytes). */
export function fmtBody({ tag = 1, channels = 2, rate, bits, extensible = false }) {
  const blockAlign = channels * (bits / 8);
  const body = new Uint8Array(extensible ? 40 : 16);
  const v = new DataView(body.buffer);
  v.setUint16(0, extensible ? 0xfffe : tag, true);
  v.setUint16(2, channels, true);
  v.setUint32(4, rate, true);
  v.setUint32(8, rate * blockAlign, true);
  v.setUint16(12, blockAlign, true);
  v.setUint16(14, bits, true);
  if (extensible) {
    v.setUint16(16, 22, true); // cbSize
    v.setUint16(18, bits, true); // wValidBitsPerSample
    v.setUint32(20, 3, true); // dwChannelMask: front left, front right
    // SubFormat: KSDATAFORMAT_SUBTYPE_PCM (1) or _IEEE_FLOAT (3),
    // {0000000X-0000-0010-8000-00AA00389B71} in memory order.
    v.setUint32(24, tag, true);
    v.setUint16(28, 0x0000, true);
    v.setUint16(30, 0x0010, true);
    body.set([0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71], 32);
  }
  return body;
}

/** A LIST/INFO chunk with one ICMT: ASCII, NUL-terminated (padded by chunk()). */
export function icmtList(text) {
  const icmt = chunk('ICMT', concat([ascii(text), new Uint8Array(1)]));
  return chunk('LIST', concat([ascii('INFO'), icmt]));
}

/** Our comment's grammar (the recording writers' iqComment). */
export const ourComment = ({ centreHz, format, startedAt }) => `ATS Mini Controller IQ; centre_hz=${centreHz}; format=${format}; start=${startedAt}`;

// Native bytes for float I/Q: the exact inverses of src/sdr/dsp/converters.js.
export const ENCODE = Object.freeze({
  cu8: (I, Q) => {
    const out = new Uint8Array(I.length * 2);
    const to = x => Math.max(0, Math.min(255, Math.round(x * 128 + 127.5)));
    for (let i = 0; i < I.length; i++) { out[2 * i] = to(I[i]); out[2 * i + 1] = to(Q[i]); }
    return out;
  },
  cs8: (I, Q) => {
    const s = new Int8Array(I.length * 2);
    const to = x => Math.max(-128, Math.min(127, Math.round(x * 128)));
    for (let i = 0; i < I.length; i++) { s[2 * i] = to(I[i]); s[2 * i + 1] = to(Q[i]); }
    return new Uint8Array(s.buffer);
  },
  cs16: (I, Q) => {
    const out = new Uint8Array(I.length * 4);
    const v = new DataView(out.buffer);
    const to = x => Math.max(-32768, Math.min(32767, Math.round(x * 32768)));
    for (let i = 0; i < I.length; i++) { v.setInt16(4 * i, to(I[i]), true); v.setInt16(4 * i + 2, to(Q[i]), true); }
    return out;
  },
  cf32: (I, Q) => {
    const out = new Uint8Array(I.length * 8);
    const v = new DataView(out.buffer);
    for (let i = 0; i < I.length; i++) { v.setFloat32(8 * i, I[i], true); v.setFloat32(8 * i + 4, Q[i], true); }
    return out;
  },
});

export const BYTES_PER_SAMPLE = Object.freeze({ cu8: 2, cs8: 2, cs16: 4, cf32: 8 });

/** `frames` of IQ: carriers ({ offsetHz, dbfs, keying? }) in noise, as float32. */
export function carriers({ frames, rate, tones = [{ offsetHz: rate / 8, dbfs: -12 }], noiseDbfs = -50, seed = 7 }) {
  return iqSource({ rate, noiseDbfs, tones, seed }).next(frames);
}

/** The payload bytes of `frames` samples in `format`. */
export function payload(format, { frames, rate, tones, noiseDbfs, seed } = {}) {
  const { I, Q } = carriers({ frames, rate, tones, noiseDbfs, seed });
  return ENCODE[format](I, Q);
}

const WAV_FMT = Object.freeze({ cu8: { tag: 1, bits: 8 }, cs16: { tag: 1, bits: 16 }, cf32: { tag: 3, bits: 32 } });

/**
 * A WAV file. `format` cu8 | cs16 | cf32 (or `fmt` to write any header);
 * `before` / `after`: extra chunks before `fmt ` / between `fmt ` and
 * `data`; `comment`: our ICMT in a LIST before `data`.
 */
export function wavBytes({ format = 'cu8', rate = 1_024_000, frames = 1024, data, fmt, extensible = false, before = [], after = [], comment, dataSize, riffSize, tones } = {}) {
  const f = fmt ?? { ...WAV_FMT[format], channels: 2, extensible };
  const samples = data ?? payload(format, { frames, rate, tones });
  const chunks = [
    ...before,
    chunk('fmt ', fmtBody({ rate, ...f })),
    ...after,
    ...(comment ? [icmtList(comment)] : []),
    chunk('data', samples, dataSize === undefined ? {} : { size: dataSize }),
  ];
  const body = concat([ascii('WAVE'), ...chunks]);
  return concat([ascii('RIFF'), u32(riffSize ?? body.length), body]);
}

function u32(value) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, value >>> 0, true);
  return b;
}

function u64(value) {
  const b = new Uint8Array(8);
  const v = new DataView(b.buffer);
  v.setUint32(0, value % 4294967296, true);
  v.setUint32(4, Math.floor(value / 4294967296), true);
  return b;
}

/** An RF64 file (EBU Tech 3306): ds64 first with the 64-bit sizes, data size −1. */
export function rf64Bytes({ rate = 2_048_000, frames = 1024, format = 'cs16', dataBytes, comment, tones } = {}) {
  const samples = payload(format, { frames, rate, tones });
  const size = dataBytes ?? samples.length;
  const ds64 = chunk('ds64', concat([u64(size + 80), u64(size), u64(frames), u32(0)]));
  const chunks = [ds64, chunk('fmt ', fmtBody({ rate, ...WAV_FMT[format] })), ...(comment ? [icmtList(comment)] : []), chunk('data', samples, { size: 0xffffffff })];
  return concat([ascii('RF64'), u32(0xffffffff), ascii('WAVE'), ...chunks]);
}

/** A SigMF meta object (sigmf-spec.md v1.2.0: Global Object, Captures Array). */
export function sigmfMetaJson({ datatype = 'ci16_le', rate = 1_000_000, centreHz = 145_000_000, datetime = '2026-10-24T08:00:00Z', headerBytes, trailingBytes, numChannels, captures, dataset } = {}) {
  return JSON.stringify({
    global: {
      'core:datatype': datatype,
      'core:version': '1.2.0',
      ...(rate === null ? {} : { 'core:sample_rate': rate }),
      ...(numChannels === undefined ? {} : { 'core:num_channels': numChannels }),
      ...(trailingBytes === undefined ? {} : { 'core:trailing_bytes': trailingBytes }),
      ...(dataset === undefined ? {} : { 'core:dataset': dataset }),
    },
    captures: captures ?? [{
      'core:sample_start': 0,
      ...(centreHz === null ? {} : { 'core:frequency': centreHz }),
      ...(datetime === null ? {} : { 'core:datetime': datetime }),
      ...(headerBytes === undefined ? {} : { 'core:header_bytes': headerBytes }),
    }],
    annotations: [],
  });
}

const SIGMF_FORMAT = Object.freeze({ cu8: 'cu8', ci8: 'cs8', ci16_le: 'cs16', cf32_le: 'cf32' });

/** A SigMF pair as Files [meta, data]; the data carries `headerBytes` / `trailingBytes` of 0xEE. */
export function sigmfPair({ base = 'capture', datatype = 'ci16_le', rate = 1_000_000, frames = 1024, headerBytes, trailingBytes, tones, ...meta } = {}) {
  const format = SIGMF_FORMAT[datatype] ?? 'cs16';
  const samples = payload(format, { frames, rate: rate ?? 1_000_000, tones });
  const head = new Uint8Array(headerBytes ?? 0).fill(0xee);
  const tail = new Uint8Array(trailingBytes ?? 0).fill(0xee);
  return [
    new File([sigmfMetaJson({ datatype, rate, headerBytes, trailingBytes, ...meta })], `${base}.sigmf-meta`),
    new File([concat([head, samples, tail])], `${base}.sigmf-data`),
  ];
}

/** A headerless file. */
export function rawFile(name, format = 'cu8', { frames = 1024, rate = 1_000_000, tones } = {}) {
  return new File([payload(format, { frames, rate, tones })], name);
}

export const fileOf = (bytes, name) => new File([bytes], name);
