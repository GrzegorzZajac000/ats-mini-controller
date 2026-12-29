// Hand-written PCM container writers for the recording engine: WAV
// (16-bit int / 32-bit float / 8-bit unsigned), RF64 (the same stereo
// 16-bit IQ past WAV's 4 GiB ceiling) and SigMF (raw IQ in the source's
// own datatype, cu8 for an RTL stick, + JSON meta).
// No dependency: the formats are fixed headers plus interleaved
// samples, and a writer is a few pure pieces — header(frames),
// encode(left, right), bytesPerFrame and maxFrames (the most a
// container can describe; the engine stops there) — shared by the
// streaming (FileSystem) and in-memory (Downloads fallback) sinks. App code,
// not a port; the byte layouts follow the public specs (Microsoft
// WAVE and RIFF, EBU Tech 3306 RF64, SigMF v1). IQ WAV and RF64 headers
// may carry a LIST/INFO/ICMT comment naming the capture's centre,
// so their header length is per capture: wavMaxDataBytes(headerLength).

export const WAV_HEADER_BYTES = 44;
export const RF64_HEADER_BYTES = 80;

/**
 * The most data bytes a WAV whose header is `headerLength` bytes long can
 * describe. Its sizes are u32 and the RIFF size counts everything after
 * the RIFF id and its own size field (headerLength − 8 + data), so data
 * tops out headerLength − 8 bytes short of 4 GiB. Past it the fields wrap
 * (>>> 0) and the header describes only what follows the last 4 GiB
 * boundary. With the 44-byte header that is ~15 min of wav-u8 at 2.4 MS/s,
 * ~7.5 min of wav-s16; an IQ capture's ICMT comment makes the header
 * per capture, so the writer asks with its real length.
 */
export function wavMaxDataBytes(headerLength) {
  return 0xffffffff - (headerLength - 8);
}

// The 44-byte header's limit (the audio writers, and any WAV with no comment).
export const WAV_MAX_DATA_BYTES = wavMaxDataBytes(WAV_HEADER_BYTES);
export const SIGMF_DATA_SUFFIX = '.sigmf-data';
export const SIGMF_META_SUFFIX = '.sigmf-meta';

export const PCM_FORMATS = ['wav16', 'wav32f', 'wav-u8', 'wav-s16'];

function writeU16(view, at, value) {
  view.setUint16(at, value, true);
}

function writeU32(view, at, value) {
  view.setUint32(at, value >>> 0, true);
}

function writeU64(view, at, value) {
  const lo = Math.floor(value) % 4294967296;
  const hi = Math.floor(Math.floor(value) / 4294967296);
  view.setUint32(at, lo, true);
  view.setUint32(at + 4, hi, true);
}

function writeAscii(bytes, at, text) {
  // ASCII only: anything else is written as '?', never a cut code unit.
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes[at + i] = code < 0x80 ? code : 0x3f;
  }
}

// The IQ comment's container formats: the payload layout of the WAV
// flavours, not the source's native format (SigMF states that itself).
const COMMENT_FORMATS = Object.freeze(['cu8', 'cs16']);
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * The ICMT text an IQ WAV or RF64 capture carries, so a reader
 * knows the capture's centre without guessing from the file name:
 * `ATS Mini Controller IQ; centre_hz=<int>; format=<cu8|cs16>; start=<ISO UTC>`.
 * A machine format: never translated, never localised. The centre is the
 * capture centre at sample 0 (the SigMF core:frequency of the same
 * capture), rounded to whole hertz; `start` is the time of sample 0.
 * Throws on what the grammar cannot carry (a bad centre, format or time),
 * so a header never states a value a reader would misparse.
 */
export function iqComment({ centreHz, format, startedAt }) {
  const hz = Math.round(Number(centreHz));
  if (!Number.isFinite(hz) || hz < 0) throw new RangeError(`Bad IQ comment centre: ${String(centreHz)}`);
  if (!COMMENT_FORMATS.includes(format)) throw new TypeError(`Bad IQ comment format: ${String(format)}`);
  if (typeof startedAt !== 'string' || !ISO_UTC.test(startedAt)) throw new TypeError(`Bad IQ comment start: ${String(startedAt)}`);
  return `ATS Mini Controller IQ; centre_hz=${hz}; format=${format}; start=${startedAt}`;
}

/**
 * A RIFF `LIST` chunk of list type `INFO` holding one `ICMT` (comment)
 * sub-chunk, or an empty array when there is no comment. Microsoft RIFF
 * (Multimedia Programming Interface and Data Specifications 1.0): the
 * INFO list's text is a ZSTR (NUL-terminated), a chunk's size field counts
 * its data but not the pad byte that makes the chunk even, and a LIST's
 * size counts its list type and every sub-chunk with its pad.
 */
function infoComment(comment) {
  if (typeof comment !== 'string' || comment.length === 0) return new Uint8Array(0);
  const icmtSize = comment.length + 1;
  const icmtPadded = icmtSize + (icmtSize % 2);
  const listSize = 4 + 8 + icmtPadded;
  const bytes = new Uint8Array(8 + listSize);
  const view = new DataView(bytes.buffer);
  writeAscii(bytes, 0, 'LIST');
  writeU32(view, 4, listSize);
  writeAscii(bytes, 8, 'INFO');
  writeAscii(bytes, 12, 'ICMT');
  writeU32(view, 16, icmtSize);
  writeAscii(bytes, 20, comment);
  // The NUL and the pad byte are the array's zeros.
  return bytes;
}

/**
 * A canonical WAV header: 44 bytes, or, with a `comment` (IQ captures),
 * the same with a LIST/INFO/ICMT chunk between `fmt ` and `data`.
 * Without one the bytes are exactly the 44-byte header (audio WAVs). The
 * data chunk is always the header's last 8 bytes, so the samples start at
 * `header.length`. `bits` is per channel; `float` picks format tag 3 (IEEE
 * float), anything else tag 1 (PCM int, 8-bit unsigned by convention —
 * silence is 128, not 0).
 */
export function wavHeader({ frames, sampleRate, channels, bits, float, comment }) {
  const bytesPerSample = bits / 8;
  const dataBytes = Math.max(0, Math.floor(frames)) * channels * bytesPerSample;
  const list = infoComment(comment);
  const bytes = new Uint8Array(WAV_HEADER_BYTES + list.length);
  const view = new DataView(bytes.buffer);
  writeAscii(bytes, 0, 'RIFF');
  // Everything after the RIFF id and this field: WAVE, fmt, LIST, data.
  writeU32(view, 4, bytes.length - 8 + dataBytes);
  writeAscii(bytes, 8, 'WAVE');
  writeAscii(bytes, 12, 'fmt ');
  writeU32(view, 16, 16);
  writeU16(view, 20, float ? 3 : 1);
  writeU16(view, 22, channels);
  writeU32(view, 24, sampleRate);
  writeU32(view, 28, sampleRate * channels * bytesPerSample);
  writeU16(view, 32, channels * bytesPerSample);
  writeU16(view, 34, bits);
  bytes.set(list, 36);
  const data = 36 + list.length;
  writeAscii(bytes, data, 'data');
  writeU32(view, data + 4, dataBytes);
  return bytes;
}

/**
 * An RF64 header for long stereo-16-bit IQ captures: the RF64 chunk
 * (sizes -1), a ds64 chunk with the true 64-bit sizes, then fmt, the
 * optional LIST/INFO/ICMT comment and a data header with size -1.
 * Readers that understand RF64 take the ds64 sizes; plain WAV readers
 * see a >4 GiB file they cannot play. The ds64 body is EBU Tech 3306's 28
 * bytes (riffSize, dataSize, sampleCount: u64 each; tableLength: u32) and
 * its size field says so, because readers skip chunks by that field: a
 * short one drops them inside the body. riffSize counts the comment.
 */
export function rf64Header({ frames, sampleRate, comment }) {
  const channels = 2;
  const bits = 16;
  const dataBytes = Math.max(0, Math.floor(frames)) * channels * (bits / 8);
  const list = infoComment(comment);
  // RF64(12) + ds64(36: 8 header + 28 body) + fmt(24) + LIST + data header(8).
  const bytes = new Uint8Array(RF64_HEADER_BYTES + list.length);
  const view = new DataView(bytes.buffer);
  writeAscii(bytes, 0, 'RF64');
  writeU32(view, 4, 0xffffffff);
  writeAscii(bytes, 8, 'WAVE');
  writeAscii(bytes, 12, 'ds64');
  writeU32(view, 16, 28);
  // riffSize: the whole file minus the RF64 id and its size field.
  writeU64(view, 20, bytes.length - 8 + dataBytes);
  writeU64(view, 28, dataBytes);
  // sampleCount (int samples; informational) + tableLength 0.
  writeU64(view, 36, Math.max(0, Math.floor(frames)));
  writeU32(view, 44, 0);
  const fmt = 48;
  writeAscii(bytes, fmt, 'fmt ');
  writeU32(view, fmt + 4, 16);
  writeU16(view, fmt + 8, 1);
  writeU16(view, fmt + 10, channels);
  writeU32(view, fmt + 12, sampleRate);
  writeU32(view, fmt + 16, sampleRate * channels * 2);
  writeU16(view, fmt + 20, channels * 2);
  writeU16(view, fmt + 22, bits);
  bytes.set(list, fmt + 24);
  const data = fmt + 24 + list.length;
  writeAscii(bytes, data, 'data');
  writeU32(view, data + 4, 0xffffffff);
  return bytes;
}

/** Clamp a float sample to int16 range (symmetric: +1 → 32767). */
function toS16(sample) {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

/** Clamp a float sample to unsigned 8-bit (0 → 128, +1 → 255, −1 → 0). */
function toU8(sample) {
  const clamped = Math.max(-1, Math.min(1, sample));
  return Math.round(clamped * 127.5 + 127.5);
}

// SigMF's raw payload in the source's own datatype. Each encoder is the exact
// inverse of the driver's converter (dsp/converters.js: cs8 / 128, cs16 /
// 32768, cf32 as is), so a source's samples come back bit for bit; the u8
// one is the wav-u8 encoding an RTL capture always had. Out-of-range floats
// clamp as the WAV writers clamp; floats are stored as they are.
const SIGMF_ENCODERS = Object.freeze({
  cu8: { bytes: 2, encode: (I, Q, out) => {
    for (let i = 0; i < I.length; i++) {
      out[i * 2] = toU8(I[i]);
      out[i * 2 + 1] = toU8(Q[i]);
    }
  } },
  ci8: { bytes: 2, encode: (I, Q, out) => {
    const s = new Int8Array(out.buffer, out.byteOffset, out.length);
    const to = x => Math.max(-128, Math.min(127, Math.round(Math.max(-1, Math.min(1, x)) * 128)));
    for (let i = 0; i < I.length; i++) {
      s[i * 2] = to(I[i]);
      s[i * 2 + 1] = to(Q[i]);
    }
  } },
  ci16_le: { bytes: 4, encode: (I, Q, out) => {
    const view = new DataView(out.buffer, out.byteOffset, out.length);
    const to = x => Math.max(-32768, Math.min(32767, Math.round(Math.max(-1, Math.min(1, x)) * 32768)));
    for (let i = 0; i < I.length; i++) {
      view.setInt16(i * 4, to(I[i]), true);
      view.setInt16(i * 4 + 2, to(Q[i]), true);
    }
  } },
  cf32_le: { bytes: 8, encode: (I, Q, out) => {
    const view = new DataView(out.buffer, out.byteOffset, out.length);
    for (let i = 0; i < I.length; i++) {
      view.setFloat32(i * 8, I[i], true);
      view.setFloat32(i * 8 + 4, Q[i], true);
    }
  } },
});

/** The SigMF datatypes the writer stores (core:datatype). */
export const SIGMF_DATATYPES = Object.freeze(Object.keys(SIGMF_ENCODERS));

function sigmfEncoder(datatype) {
  if (!Object.hasOwn(SIGMF_ENCODERS, datatype)) throw new Error(`Unknown SigMF datatype: ${String(datatype)}`);
  return SIGMF_ENCODERS[datatype];
}

/**
 * An audio writer (post-master stereo mix in, WAV out). Mono input
 * plays dual-mono so the header's channel count never changes
 * mid-file when the last stereo VFO mutes.
 */
export function createPcmWriter({ format, sampleRate }) {
  const channels = 2;
  if (format === 'wav16') {
    return {
      channels,
      bytesPerFrame: 4,
      maxFrames: Math.floor(WAV_MAX_DATA_BYTES / 4),
      header: frames => wavHeader({ frames, sampleRate, channels, bits: 16, float: false }),
      encode(left, right) {
        const out = new Uint8Array(left.length * 4);
        const view = new DataView(out.buffer);
        for (let i = 0; i < left.length; i++) {
          view.setInt16(i * 4, toS16(left[i]), true);
          view.setInt16(i * 4 + 2, toS16(right ? right[i] : left[i]), true);
        }
        return out;
      },
    };
  }
  if (format === 'wav32f') {
    return {
      channels,
      bytesPerFrame: 8,
      maxFrames: Math.floor(WAV_MAX_DATA_BYTES / 8),
      header: frames => wavHeader({ frames, sampleRate, channels, bits: 32, float: true }),
      encode(left, right) {
        const out = new Uint8Array(left.length * 8);
        const view = new DataView(out.buffer);
        for (let i = 0; i < left.length; i++) {
          view.setFloat32(i * 8, left[i], true);
          view.setFloat32(i * 8 + 4, right ? right[i] : left[i], true);
        }
        return out;
      },
    };
  }
  throw new Error(`Unknown audio recording format: ${format}`);
}

/**
 * An IQ writer (corrected device-rate I/Q in). wav-u8 matches what
 * rtl_sdr writes (interleaved unsigned bytes); sigmf stores the source's
 * own `datatype` (cu8, the same payload as wav-u8, unless told otherwise)
 * with a .sigmf-meta sibling; rf64 is the >4 GiB escape hatch (stereo
 * 16-bit, since long captures deserve the headroom). The WAV and RF64
 * layouts are their own whatever the source sends. RF64's ds64 sizes are
 * u64 and a .sigmf-data file has no header at all, so only the WAV
 * flavours carry a finite maxFrames, sized by their real header (a
 * `comment`, iqComment's text, makes it longer). SigMF ignores the
 * comment: its meta states the frequency.
 */
export function createIqWriter({ format, sampleRate, datatype = 'cu8', comment = '' }) {
  const channels = 2;
  if (format === 'sigmf') {
    const { bytes, encode } = sigmfEncoder(datatype);
    return {
      channels,
      bytesPerFrame: bytes,
      maxFrames: Infinity,
      header: () => new Uint8Array(0),
      encode(I, Q) {
        const out = new Uint8Array(I.length * bytes);
        encode(I, Q, out);
        return out;
      },
    };
  }
  if (format === 'wav-u8') {
    const header = frames => wavHeader({ frames, sampleRate, channels, bits: 8, float: false, comment });
    return {
      channels,
      bytesPerFrame: 2,
      maxFrames: Math.floor(wavMaxDataBytes(header(0).length) / 2),
      header,
      encode(I, Q) {
        const out = new Uint8Array(I.length * 2);
        for (let i = 0; i < I.length; i++) {
          out[i * 2] = toU8(I[i]);
          out[i * 2 + 1] = toU8(Q[i]);
        }
        return out;
      },
    };
  }
  if (format === 'wav-s16' || format === 'rf64') {
    const header = frames => (format === 'rf64'
      ? rf64Header({ frames, sampleRate, comment })
      : wavHeader({ frames, sampleRate, channels, bits: 16, float: false, comment }));
    return {
      channels,
      bytesPerFrame: 4,
      maxFrames: format === 'rf64' ? Infinity : Math.floor(wavMaxDataBytes(header(0).length) / 4),
      header,
      encode(I, Q) {
        const out = new Uint8Array(I.length * 4);
        const view = new DataView(out.buffer);
        for (let i = 0; i < I.length; i++) {
          view.setInt16(i * 4, toS16(I[i]), true);
          view.setInt16(i * 4 + 2, toS16(Q[i]), true);
        }
        return out;
      },
    };
  }
  throw new Error(`Unknown IQ recording format: ${format}`);
}

/**
 * The SigMF v1 meta sibling of a capture (JSON text). The datatype is
 * the payload's: `cu8` for an RTL stick (SigMF's grammar requires a real
 * (`r`) or complex (`c`) prefix, so a bare `u8` is no datatype at all,
 * and the payload is interleaved I/Q pairs, i.e. complex), `ci8`,
 * `ci16_le` or `cf32_le` for a source that sends those. `startedAt` is the
 * capture's START (ISO wall clock); `core:datetime` is the time of
 * sample 0, so the caller must not pass the stop time. No sample
 * count: SigMF v1 capture segments have none (only annotations do),
 * and a reader takes the length from the .sigmf-data file's size.
 */
export function sigmfMeta({ sampleRate, centerHz, startedAt, description = '', datatype = 'cu8' }) {
  sigmfEncoder(datatype);
  return JSON.stringify({
    global: {
      'core:datatype': datatype,
      'core:sample_rate': sampleRate,
      'core:version': '1.0.0',
      ...(description ? { 'core:description': description } : {}),
    },
    captures: [{
      'core:sample_start': 0,
      'core:frequency': centerHz,
      'core:datetime': startedAt,
    }],
    annotations: [],
  });
}
