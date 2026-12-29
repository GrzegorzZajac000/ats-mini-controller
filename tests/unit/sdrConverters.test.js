// App code (not a port). The sample-format converters of the device
// abstraction:
// a driver turns its native interleaved I/Q (cu8, cs8, cs16 LE, cf32 LE)
// into float32 inside its stream loop, so nothing downstream sees the
// format. Each conversion is pinned by a round trip: every native value
// goes to float and back through the exact inverse written here (not taken
// from the module), and must come back bit for bit. cu8 through
// converterFor() must equal the engine's IQConverter, which Radio uses.
import { describe, expect, it } from 'vitest';
import {
  IQConverter, convertCf32, convertCs16le, convertCs8, convertCu8, converterFor,
} from '@/sdr/dsp/converters.js';
import { SAMPLE_FORMATS } from '@/sdr/sources/capabilities.js';
import { bytesPerSample } from '@/sdr/sources/formats.js';

const pairs = n => ({ I: new Float32Array(n), Q: new Float32Array(n) });

describe('the native formats round-trip through float32', () => {
  it('cs8: every signed byte, value / 128, comes back exactly', () => {
    const bytes = new Uint8Array(512);
    for (let v = 0; v < 256; v++) {
      bytes[2 * v] = v; // I: every byte
      bytes[2 * v + 1] = 255 - v; // Q: the same set, reversed
    }
    const { I, Q } = pairs(256);
    convertCs8(bytes, I, Q);
    expect(I[0]).toBe(0);
    expect(I[0x7f]).toBe(127 / 128);
    expect(I[0x80]).toBe(-1);
    expect(I[0xff]).toBe(-1 / 128);
    const back = new Int8Array(512);
    for (let k = 0; k < 256; k++) {
      back[2 * k] = Math.round(I[k] * 128);
      back[2 * k + 1] = Math.round(Q[k] * 128);
    }
    expect(new Uint8Array(back.buffer)).toEqual(bytes);
  });

  it('cs16 LE: every int16, value / 32768, comes back exactly', () => {
    const n = 65536;
    const ints = new Int16Array(2 * n);
    for (let k = 0; k < n; k++) {
      ints[2 * k] = k - 32768;
      ints[2 * k + 1] = 32767 - k;
    }
    const bytes = new Uint8Array(ints.buffer);
    const { I, Q } = pairs(n);
    convertCs16le(bytes, I, Q);
    expect(I[0]).toBe(-1);
    expect(I[n - 1]).toBe(32767 / 32768);
    const view = new DataView(bytes.buffer);
    for (let k = 0; k < n; k++) {
      if (Math.round(I[k] * 32768) !== view.getInt16(4 * k, true)) throw new Error(`I ${k}`);
      if (Math.round(Q[k] * 32768) !== view.getInt16(4 * k + 2, true)) throw new Error(`Q ${k}`);
    }
  });

  it('cs16 LE read from an odd byte offset (a slice of a larger transfer) gives the same values', () => {
    const ints = Int16Array.from([1, -2, 300, -32768, 32767, 0]);
    const raw = new Uint8Array(ints.byteLength + 1);
    raw.set(new Uint8Array(ints.buffer), 1);
    const odd = raw.subarray(1);
    expect(odd.byteOffset % 2).toBe(1);
    const a = pairs(3);
    const b = pairs(3);
    convertCs16le(new Uint8Array(ints.buffer), a.I, a.Q);
    convertCs16le(odd, b.I, b.Q);
    expect(b).toEqual(a);
    expect(Array.from(a.I, x => x * 32768)).toEqual([1, 300, 32767]);
  });

  it('cf32 LE: the float bits come back exactly (negative zero, denormals and extremes included)', () => {
    const values = Float32Array.from([0, -0, 1, -1, 0.5, -0.25, 1e-40, -3.4028234663852886e38, 0.123456789, 7]);
    const bytes = new Uint8Array(values.buffer.slice(0));
    const { I, Q } = pairs(values.length / 2);
    convertCf32(bytes, I, Q);
    const back = new Float32Array(values.length);
    for (let k = 0; k < I.length; k++) {
      back[2 * k] = I[k];
      back[2 * k + 1] = Q[k];
    }
    expect(new Uint8Array(back.buffer)).toEqual(bytes);
    expect(Object.is(I[0], 0) && Object.is(Q[0], -0)).toBe(true);
  });

  it('cu8 is the engine\'s own arithmetic: converterFor(\'cu8\') equals IQConverter value for value', () => {
    const bytes = new Uint8Array(1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 11) & 0xff;
    const engine = new IQConverter().convert(bytes);
    const mine = converterFor('cu8').convert(bytes);
    expect(mine.I).toEqual(engine.I);
    expect(mine.Q).toEqual(engine.Q);
    const direct = pairs(512);
    convertCu8(bytes, direct.I, direct.Q);
    expect(direct.I).toEqual(engine.I);
  });
});

describe('converterFor()', () => {
  it('knows every SampleFormat, with the byte size formats.js states', () => {
    for (const format of SAMPLE_FORMATS) {
      const converter = converterFor(format);
      expect(converter.format).toBe(format);
      expect(converter.bytesPerSample).toBe(bytesPerSample(format));
    }
    expect(() => converterFor('u8')).toThrow(TypeError);
    expect(() => converterFor(undefined)).toThrow(TypeError);
  });

  it('borrows: the same buffers come back for the same length, new ones for another; converters never share', () => {
    const a = converterFor('cs8');
    const b = converterFor('cs8');
    const first = a.convert(new Uint8Array([1, 2, 3, 4]));
    const firstI = first.I;
    const second = a.convert(new Uint8Array([5, 6, 7, 8]));
    // The earlier result was overwritten: valid only until the next call.
    expect(second.I).toBe(firstI);
    expect(firstI[0]).toBe(5 / 128);
    expect(b.convert(new Uint8Array([1, 2, 3, 4])).I).not.toBe(firstI);
    expect(a.convert(new Uint8Array(8)).I).not.toBe(firstI);
    expect(a.convert(new Uint8Array(8)).I).toHaveLength(4);
  });

  it('takes a DataView or an ArrayBuffer as a transfer gives it, and ignores a trailing partial sample', () => {
    const ints = Int16Array.from([100, -100, 200, -200]);
    const bytes = new Uint8Array(ints.buffer);
    const fromView = converterFor('cs16').convert(new DataView(ints.buffer));
    expect(Array.from(fromView.I, x => x * 32768)).toEqual([100, 200]);
    const fromBuffer = converterFor('cs16').convert(ints.buffer);
    expect(Array.from(fromBuffer.Q, x => x * 32768)).toEqual([-100, -200]);
    // Three bytes past the last whole sample: not a sample.
    const ragged = new Uint8Array(bytes.length + 3);
    ragged.set(bytes);
    expect(converterFor('cs16').convert(ragged).I).toHaveLength(2);
    expect(converterFor('cf32').convert(new Uint8Array(7)).I).toHaveLength(0);
  });
});
