// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

/**
 * @typedef {Object} IQSamples
 * @property {Float32Array} I
 * @property {Float32Array} Q
 */

// 1 for a byte on a converter rail (cu8 0 or 255), else 0: the clip count
// is a table read per byte, no branch in the conversion loop.
const RAIL = new Uint8Array(256);
RAIL[0] = 1;
RAIL[255] = 1;
// |2·byte − 255|, 1 … 255: twice a byte's distance from mid-scale, so the
// peak of a block is a table read and a compare per byte (App code, not from
// the prototype; the software IF loop's peak).
const SWING = new Uint8Array(256);
for (let b = 0; b < 256; b++) SWING[b] = Math.abs(2 * b - 255);

export class IQConverter {
  constructor() {
    this.bufferI = null;
    this.bufferQ = null;
    // IQ pairs of the last convert() with I or Q on a rail: ADC overload
    // (App code, not from the prototype).
    this.clipped = 0;
    // The largest |I| or |Q| of the last convert(), 0 … 1 (a rail is 1).
    this.peak = 0;
  }

  /**
   * Convert interleaved u8 IQ to float I/Q in [-1, 1).
   *
   * BORROW SEMANTICS: the returned I/Q arrays are internal buffers reused on
   * every call. They are valid only until the next convert() call. Any consumer
   * that retains them beyond the synchronous handler (async processing, posting
   * to a worker without a copy, batching for RDS/recording) must copy first
   * (e.g. I.slice()), or it will read data overwritten by the next block.
   */
  convert(data) {
    const numSamples = data.length / 2;

    if (!this.bufferI || this.bufferI.length !== numSamples) {
      this.bufferI = new Float32Array(numSamples);
      this.bufferQ = new Float32Array(numSamples);
    }

    const I = this.bufferI;
    const Q = this.bufferQ;
    let clipped = 0;
    let swing = 0;

    for (let i = 0; i < numSamples; i++) {
      const a = data[i * 2];
      const b = data[i * 2 + 1];
      I[i] = (a - 127.5) / 128;
      Q[i] = (b - 127.5) / 128;
      clipped += RAIL[a] | RAIL[b];
      // Two plain compares: a ternary over the table reads measured +34 %
      // per pair, these +13 % on the bare loop.
      const sa = SWING[a];
      const sb = SWING[b];
      if (sa > swing) swing = sa;
      if (sb > swing) swing = sb;
    }

    this.clipped = clipped;
    this.peak = swing / 255;
    return { I, Q };
  }

  static convertOnce(data) {
    const numSamples = data.length / 2;
    const I = new Float32Array(numSamples);
    const Q = new Float32Array(numSamples);

    for (let i = 0; i < numSamples; i++) {
      I[i] = (data[i * 2] - 127.5) / 128;
      Q[i] = (data[i * 2 + 1] - 127.5) / 128;
    }

    return { I, Q };
  }

  static interleaveToComplex(I, Q) {
    const result = new Float32Array(I.length * 2);

    for (let i = 0; i < I.length; i++) {
      result[i * 2] = I[i];
      result[i * 2 + 1] = Q[i];
    }

    return result;
  }

  static complexToSeparate(complex) {
    const numSamples = complex.length / 2;
    const I = new Float32Array(numSamples);
    const Q = new Float32Array(numSamples);

    for (let i = 0; i < numSamples; i++) {
      I[i] = complex[i * 2];
      Q[i] = complex[i * 2 + 1];
    }

    return { I, Q };
  }
}

// App code (not a port). The other native sample formats: a driver converts inside its
// stream loop and emits float32, so nothing downstream sees the format. The
// RTL stick's cu8 above stays the engine's path (Radio uses IQConverter);
// cs8 (HackRF), cs16 LE and cf32 LE arrive with drivers that send them.
// Each scale is the one whose exact inverse gives the native value back
// (cs8 / 128, cs16 / 32768), so a SigMF capture of the same format can
// store a source's samples losslessly (writers.js). Only whole samples are
// read: a trailing partial sample is not one.
//
// The fill functions write into I/Q the caller owns (no allocation per
// block); converterFor() holds those buffers for a driver, with the borrow
// semantics of IQConverter#convert. No imports: the byte sizes below are
// pinned equal to sources/formats.js by tests/unit/sdrConverters.test.js.

const FORMAT_BYTES = Object.freeze({ cu8: 2, cs8: 2, cs16: 4, cf32: 8 });

// Every host a browser runs on is little-endian, but a typed-array view of
// the bytes reads host order: checked once, and the DataView path covers
// the rest.
const HOST_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** The bytes of a transfer, whatever view (or none) it arrived in. */
function bytesOf(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data);
}

/** Interleaved unsigned 8-bit I/Q into I/Q: (b - 127.5) / 128, as IQConverter. */
export function convertCu8(data, I, Q) {
  const bytes = bytesOf(data);
  const n = Math.min(bytes.length >> 1, I.length);
  for (let i = 0; i < n; i++) {
    I[i] = (bytes[2 * i] - 127.5) / 128;
    Q[i] = (bytes[2 * i + 1] - 127.5) / 128;
  }
  return n;
}

/** Interleaved signed 8-bit I/Q into I/Q: value / 128. */
export function convertCs8(data, I, Q) {
  const bytes = bytesOf(data);
  const s = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = Math.min(s.length >> 1, I.length);
  for (let i = 0; i < n; i++) {
    I[i] = s[2 * i] / 128;
    Q[i] = s[2 * i + 1] / 128;
  }
  return n;
}

/** Interleaved signed 16-bit little-endian I/Q into I/Q: value / 32768. */
export function convertCs16le(data, I, Q) {
  const bytes = bytesOf(data);
  const n = Math.min(Math.floor(bytes.length / 4), I.length);
  if (HOST_LE && bytes.byteOffset % 2 === 0) {
    const s = new Int16Array(bytes.buffer, bytes.byteOffset, 2 * n);
    for (let i = 0; i < n; i++) {
      I[i] = s[2 * i] / 32768;
      Q[i] = s[2 * i + 1] / 32768;
    }
    return n;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < n; i++) {
    I[i] = view.getInt16(4 * i, true) / 32768;
    Q[i] = view.getInt16(4 * i + 2, true) / 32768;
  }
  return n;
}

/** Interleaved 32-bit float little-endian I/Q into I/Q, as they are. */
export function convertCf32(data, I, Q) {
  const bytes = bytesOf(data);
  const n = Math.min(Math.floor(bytes.length / 8), I.length);
  if (HOST_LE && bytes.byteOffset % 4 === 0) {
    const f = new Float32Array(bytes.buffer, bytes.byteOffset, 2 * n);
    for (let i = 0; i < n; i++) {
      I[i] = f[2 * i];
      Q[i] = f[2 * i + 1];
    }
    return n;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < n; i++) {
    I[i] = view.getFloat32(8 * i, true);
    Q[i] = view.getFloat32(8 * i + 4, true);
  }
  return n;
}

const FILL = Object.freeze({ cu8: convertCu8, cs8: convertCs8, cs16: convertCs16le, cf32: convertCf32 });

/**
 * A converter for one native format: convert(data) → { I, Q }, float32.
 * BORROWED, as IQConverter#convert: the arrays are this converter's own,
 * reused for every block of the same length and valid only until the next
 * convert() call. Each converterFor() call gets buffers of its own.
 * @param {'cu8'|'cs8'|'cs16'|'cf32'} format
 */
export function converterFor(format) {
  const fill = Object.hasOwn(FILL, format) ? FILL[format] : null;
  if (!fill) throw new TypeError(`Unknown sample format: ${String(format)}`);
  const size = FORMAT_BYTES[format];
  let I = new Float32Array(0);
  let Q = new Float32Array(0);
  return {
    format,
    bytesPerSample: size,
    convert(data) {
      const n = Math.floor(bytesOf(data).length / size);
      if (I.length !== n) {
        I = new Float32Array(n);
        Q = new Float32Array(n);
      }
      fill(data, I, Q);
      return { I, Q };
    },
  };
}

// App code (not a port). The clipped share of the last CLIP_WINDOW_MS of
// stream, from IQConverter's per-block counts. Measured on the real stick
// (R820T), 2026-10-16: the ADC clips
// from 20.7 dB of manual gain next to a strong FM station (4.3 %), and the
// manual default 38.6 dB clipped 74 % of the samples with nothing on screen.
// A fixed ring of blocks (no allocation per block); a block size small
// enough that more than CLIP_RING_BLOCKS fit in 2 s shortens the window to
// what the ring holds. A rate change is another stream: it starts over.
export const CLIP_WINDOW_MS = 2000;
const CLIP_RING_BLOCKS = 512;

export class ClipMeter {
  constructor() {
    this.blocks = { samples: new Float64Array(CLIP_RING_BLOCKS), clipped: new Float64Array(CLIP_RING_BLOCKS) };
    this.reset();
  }

  reset() {
    this.head = 0;
    this.count = 0;
    this.samples = 0;
    this.clipped = 0;
    this.rateHz = 0;
  }

  /** One block: `samples` IQ pairs, `clipped` of them on a rail, at rateHz. */
  add(samples, clipped, rateHz) {
    if (!(samples > 0)) return;
    if (rateHz !== this.rateHz) {
      this.reset();
      this.rateHz = rateHz;
    }
    const ring = this.blocks;
    if (this.count === CLIP_RING_BLOCKS) this.dropOldest();
    const at = (this.head + this.count) % CLIP_RING_BLOCKS;
    ring.samples[at] = samples;
    ring.clipped[at] = clipped;
    this.count++;
    this.samples += samples;
    this.clipped += clipped;
    // Keep the newest blocks that hold the window; the oldest goes once the
    // rest still span it.
    const span = (rateHz * CLIP_WINDOW_MS) / 1000;
    while (this.count > 1 && this.samples - ring.samples[this.head] >= span) this.dropOldest();
  }

  dropOldest() {
    const ring = this.blocks;
    this.samples -= ring.samples[this.head];
    this.clipped -= ring.clipped[this.head];
    this.head = (this.head + 1) % CLIP_RING_BLOCKS;
    this.count--;
  }

  /** The clipped share, 0 … 1, or null before any sample. */
  fraction() {
    return this.samples > 0 ? this.clipped / this.samples : null;
  }
}
