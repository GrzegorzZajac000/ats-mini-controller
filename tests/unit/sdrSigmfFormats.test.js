// App code (not a port). SigMF per sample format: a SigMF capture
// states the source's own datatype (`cu8` for an RTL stick, `ci8`,
// `ci16_le`, `cf32_le` for the others) and stores its samples in that
// type, so the recording of a source is lossless: native bytes → the
// driver's converter (dsp/converters.js) → the SigMF writer give the
// native bytes back. An RTL stick's capture is what it was: cu8, the u8
// payload, the same meta.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { converterFor } from '@/sdr/dsp/converters.js';
import { RecordingEngine } from '@/sdr/recording/engine.js';
import { createIqWriter, sigmfMeta } from '@/sdr/recording/writers.js';
import { SAMPLE_FORMATS } from '@/sdr/sources/capabilities.js';
import { bytesPerSample, sigmfDatatype } from '@/sdr/sources/formats.js';

// Native test blocks: every value of the 8-bit formats, a sweep of int16
// with both ends, and floats incl. negative zero and the I/Q extremes.
function nativeBlock(format) {
  if (format === 'cu8' || format === 'cs8') {
    const bytes = new Uint8Array(512);
    for (let v = 0; v < 256; v++) {
      bytes[2 * v] = v;
      bytes[2 * v + 1] = 255 - v;
    }
    return bytes;
  }
  if (format === 'cs16') {
    const ints = new Int16Array(2 * 4096);
    for (let k = 0; k < 4096; k++) {
      ints[2 * k] = -32768 + k * 16;
      ints[2 * k + 1] = 32767 - k * 16;
    }
    return new Uint8Array(ints.buffer);
  }
  const floats = Float32Array.from([0, -0, 1, -1, 0.5, -0.999, 1e-30, -0.123, 0.75, 0.25]);
  return new Uint8Array(floats.buffer);
}

describe('createIqWriter: SigMF stores the source\'s own datatype', () => {
  it.each(SAMPLE_FORMATS)('%s: native bytes → converter → writer give the same bytes back', format => {
    const datatype = sigmfDatatype(format);
    const writer = createIqWriter({ format: 'sigmf', sampleRate: 2_400_000, datatype });
    expect(writer.bytesPerFrame).toBe(bytesPerSample(format));
    expect(writer.maxFrames).toBe(Infinity);
    expect(writer.header(1000)).toHaveLength(0);
    const native = nativeBlock(format);
    const { I, Q } = converterFor(format).convert(native);
    expect(writer.encode(I, Q)).toEqual(native);
  });

  it('defaults to cu8, byte for byte the payload an RTL capture always had', () => {
    const I = Float32Array.from([-1, -0.5, 0, 0.5, 1, 0.999]);
    const Q = Float32Array.from([1, 0.25, -0.25, 0, -1, -0.999]);
    const plain = createIqWriter({ format: 'sigmf', sampleRate: 1 });
    const cu8 = createIqWriter({ format: 'sigmf', sampleRate: 1, datatype: 'cu8' });
    const u8wav = createIqWriter({ format: 'wav-u8', sampleRate: 1 });
    expect(plain.bytesPerFrame).toBe(2);
    expect(plain.encode(I, Q)).toEqual(u8wav.encode(I, Q));
    expect(cu8.encode(I, Q)).toEqual(plain.encode(I, Q));
  });

  it('clamps out-of-range floats like the WAV writers do, and refuses an unknown datatype', () => {
    const s8 = createIqWriter({ format: 'sigmf', sampleRate: 1, datatype: 'ci8' });
    expect(Array.from(new Int8Array(s8.encode(Float32Array.from([2, -2]), Float32Array.from([1, -1])).buffer)))
      .toEqual([127, 127, -128, -128]);
    const s16 = createIqWriter({ format: 'sigmf', sampleRate: 1, datatype: 'ci16_le' });
    expect(Array.from(new Int16Array(s16.encode(Float32Array.from([5]), Float32Array.from([-5])).buffer))).toEqual([32767, -32768]);
    expect(() => createIqWriter({ format: 'sigmf', sampleRate: 1, datatype: 'ri16_le' })).toThrow(/datatype/);
  });

  it('the WAV and RF64 containers keep their own layout whatever datatype is passed', () => {
    const I = Float32Array.from([0.5, -0.5]);
    const Q = Float32Array.from([0.25, -0.25]);
    for (const format of ['wav-u8', 'wav-s16', 'rf64']) {
      const base = createIqWriter({ format, sampleRate: 1 });
      const other = createIqWriter({ format, sampleRate: 1, datatype: 'cf32_le' });
      expect(other.bytesPerFrame).toBe(base.bytesPerFrame);
      expect(other.encode(I, Q)).toEqual(base.encode(I, Q));
    }
  });
});

describe('sigmfMeta: core:datatype', () => {
  it('names the datatype it is given, cu8 when none is', () => {
    const meta = datatype => JSON.parse(sigmfMeta({ sampleRate: 1, centerHz: 1, startedAt: 'x', datatype })).global['core:datatype'];
    expect(meta(undefined)).toBe('cu8');
    for (const format of SAMPLE_FORMATS) expect(meta(sigmfDatatype(format))).toBe(sigmfDatatype(format));
    expect(() => sigmfMeta({ sampleRate: 1, centerHz: 1, startedAt: 'x', datatype: 'u8' })).toThrow(/datatype/);
  });
});

// The engine's folder, as small as this needs: each file keeps its writes.
function fakeFolder() {
  const files = new Map();
  return {
    files,
    removeEntry: vi.fn(async name => { files.delete(name); }),
    getFileHandle: vi.fn(async (name, options = {}) => {
      if (!files.has(name)) {
        if (!options.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
        const file = { writes: [] };
        file.handle = {
          createWritable: async () => ({
            write: async chunk => { file.writes.push(chunk); },
            close: async () => {},
          }),
        };
        files.set(name, file);
      }
      return files.get(name).handle;
    }),
  };
}

function makeDeps(folder) {
  const entries = [];
  return {
    entries,
    now: () => 0,
    addEntry: ({ fileName, format, kind }) => {
      const entry = { id: `rec-${entries.length}`, fileName, format, kind, status: 'active' };
      entries.push(entry);
      return entry;
    },
    progressEntry: () => {},
    finishEntry: () => {},
    setPaused: () => {},
    setPlaying: () => {},
    getFolder: () => folder,
    getSampleRate: () => 2_400_000,
    getAudioRate: () => 48_000,
    getCenterHz: () => 145_500_000,
    isSquelchOpen: () => true,
    downloadBlob: () => {},
    createAudio: () => ({ play: vi.fn(), pause: vi.fn(), paused: true, src: '' }),
    revokeUrl: () => {},
    createUrl: () => 'blob:fake',
    onAutoStop: () => {},
    onScheduleFire: () => {},
    onScheduleExpired: () => {},
    feedSamples: () => {},
    pauseRadio: () => {},
    resumeRadio: () => {},
  };
}

const payload = file => file.writes.filter(c => c && typeof c === 'object' && c.position === undefined).map(c => c.data);
const metaOf = file => JSON.parse(file.writes.filter(c => typeof c === 'string').at(-1));

describe('RecordingEngine: a SigMF capture in the source\'s format', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('start({ sampleFormat }) writes that datatype in the meta and that type in the data file', async () => {
    const folder = fakeFolder();
    const deps = makeDeps(folder);
    const engine = new RecordingEngine(deps);
    expect((await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf', sampleFormat: 'cs16' })).ok).toBe(true);
    expect(metaOf(folder.files.get('cap.sigmf-meta')).global['core:datatype']).toBe('ci16_le');
    const native = nativeBlock('cs16');
    const { I, Q } = converterFor('cs16').convert(native);
    engine.feedIQ(I, Q);
    await engine.stop(deps.entries[0].id);
    const data = payload(folder.files.get('cap.sigmf-data'));
    expect(data).toHaveLength(1);
    expect(data[0]).toEqual(native);
    // Stop rewrote nothing: the meta still says ci16_le.
    expect(metaOf(folder.files.get('cap.sigmf-meta')).global['core:datatype']).toBe('ci16_le');
  });

  it('without a sampleFormat (an RTL stick, every caller today) it is the cu8 capture it always was', async () => {
    const folder = fakeFolder();
    const deps = makeDeps(folder);
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    expect(metaOf(folder.files.get('cap.sigmf-meta')).global['core:datatype']).toBe('cu8');
    const I = Float32Array.from([0.5, -0.5]);
    const Q = Float32Array.from([-0.25, 0.25]);
    engine.feedIQ(I, Q);
    await engine.stop(deps.entries[0].id);
    expect(payload(folder.files.get('cap.sigmf-data'))[0]).toEqual(createIqWriter({ format: 'wav-u8', sampleRate: 1 }).encode(I, Q));
  });

  it('a WAV capture from a cs16 source stays the WAV it names (the datatype is SigMF\'s only)', async () => {
    const folder = fakeFolder();
    const deps = makeDeps(folder);
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-s16', sampleFormat: 'cs16' });
    expect([...folder.files.keys()]).toEqual(['cap.wav']);
    engine.feedIQ(Float32Array.from([0.5]), Float32Array.from([-0.5]));
    await engine.stop(deps.entries[0].id);
    expect(payload(folder.files.get('cap.wav'))[0]).toEqual(createIqWriter({ format: 'wav-s16', sampleRate: 1 }).encode(Float32Array.from([0.5]), Float32Array.from([-0.5])));
  });

  it('refuses an unknown sampleFormat before it opens any file', async () => {
    const folder = fakeFolder();
    const engine = new RecordingEngine(makeDeps(folder));
    const result = await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf', sampleFormat: 'u8' });
    expect(result).toEqual({ ok: false, reason: 'writeError' });
    expect(folder.files.size).toBe(0);
  });
});
