import { describe, expect, it } from 'vitest';
import {
  PCM_FORMATS,
  RF64_HEADER_BYTES,
  SIGMF_DATA_SUFFIX,
  SIGMF_META_SUFFIX,
  WAV_HEADER_BYTES,
  WAV_MAX_DATA_BYTES,
  createIqWriter,
  createPcmWriter,
  iqComment,
  rf64Header,
  sigmfMeta,
  wavHeader,
  wavMaxDataBytes,
} from '@/sdr/recording/writers';

function ascii(bytes, at, len) {
  return String.fromCharCode(...bytes.subarray(at, at + len));
}

function u32le(bytes, at) {
  return bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);
}

function u64le(bytes, at) {
  return (u32le(bytes, at) >>> 0) + (u32le(bytes, at + 4) >>> 0) * 4294967296;
}

describe('wavHeader', () => {
  it('writes a 44-byte PCM header with consistent sizes', () => {
    const header = wavHeader({ frames: 48000, sampleRate: 48000, channels: 2, bits: 16, float: false });
    expect(header).toHaveLength(WAV_HEADER_BYTES);
    expect(ascii(header, 0, 4)).toBe('RIFF');
    expect(ascii(header, 8, 4)).toBe('WAVE');
    expect(ascii(header, 12, 4)).toBe('fmt ');
    expect(ascii(header, 36, 4)).toBe('data');
    // data bytes = frames × channels × bytes-per-sample; RIFF size = 36 + data.
    expect(u32le(header, 40)).toBe(48000 * 2 * 2);
    expect(u32le(header, 4)).toBe(36 + 48000 * 2 * 2);
    // fmt: PCM tag 1, 2 channels, 48 kHz, block align 4.
    expect(header[20]).toBe(1);
    expect(header[22]).toBe(2);
    expect(u32le(header, 24)).toBe(48000);
    expect(header[32]).toBe(4);
  });

  it('marks 32-bit float with tag 3 and 8-bit with one byte per channel', () => {
    const float = wavHeader({ frames: 10, sampleRate: 48000, channels: 2, bits: 32, float: true });
    expect(float[20]).toBe(3);
    expect(u32le(float, 40)).toBe(10 * 2 * 4);
    const u8 = wavHeader({ frames: 10, sampleRate: 2400000, channels: 2, bits: 8, float: false });
    expect(u8[20]).toBe(1);
    expect(u32le(u8, 40)).toBe(10 * 2);
  });
});

describe('createPcmWriter (audio)', () => {
  it('encodes stereo float to 16-bit PCM, clamped', () => {
    const writer = createPcmWriter({ format: 'wav16', sampleRate: 48000 });
    expect(writer.channels).toBe(2);
    const out = writer.encode([0, 1.5, -1.5], [0.5, -0.5, 0]);
    expect(out).toHaveLength(3 * 2 * 2);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(view.getInt16(0, true)).toBe(0);
    expect(view.getInt16(2, true)).toBe(16384);
    expect(view.getInt16(4, true)).toBe(32767);
    expect(view.getInt16(8, true)).toBe(-32768);
  });

  it('duplicates mono to both channels (dual-mono)', () => {
    const writer = createPcmWriter({ format: 'wav16', sampleRate: 48000 });
    const out = writer.encode([0.5, -0.5], null);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(view.getInt16(0, true)).toBe(view.getInt16(2, true));
    expect(view.getInt16(4, true)).toBe(view.getInt16(6, true));
  });

  it('encodes 32-bit float losslessly', () => {
    const writer = createPcmWriter({ format: 'wav32f', sampleRate: 48000 });
    const out = writer.encode([0.123456], [0.5]);
    expect(out).toHaveLength(8);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(view.getFloat32(0, true)).toBeCloseTo(0.123456, 6);
  });

  it('refuses unknown formats', () => {
    expect(() => createPcmWriter({ format: 'mp3', sampleRate: 48000 })).toThrow();
  });
});

describe('createIqWriter', () => {
  it('encodes IQ float to unsigned 8-bit pairs (128 = silence)', () => {
    const writer = createIqWriter({ format: 'wav-u8', sampleRate: 2400000 });
    expect(writer.channels).toBe(2);
    const out = writer.encode([0, 1, -1], [0, -1, 1]);
    expect(out).toEqual(new Uint8Array([128, 128, 255, 0, 0, 255]));
  });

  it('encodes IQ to 16-bit PCM pairs', () => {
    const writer = createIqWriter({ format: 'wav-s16', sampleRate: 2400000 });
    const out = writer.encode([1], [-1]);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    expect(view.getInt16(0, true)).toBe(32767);
    expect(view.getInt16(2, true)).toBe(-32768);
  });

  it('shares the u8 payload between wav-u8, rf64-short and sigmf data', () => {
    const a = createIqWriter({ format: 'wav-u8', sampleRate: 1024000 });
    const b = createIqWriter({ format: 'sigmf', sampleRate: 1024000 });
    expect(a.encode([0.5], [-0.5])).toEqual(b.encode([0.5], [-0.5]));
  });
});

describe('rf64Header', () => {
  it('writes RF64 with a ds64 chunk and 16-bit stereo IQ format', () => {
    const frames = 2400000;
    const header = rf64Header({ frames, sampleRate: 2400000 });
    expect(header.length).toBe(RF64_HEADER_BYTES);
    expect(ascii(header, 0, 4)).toBe('RF64');
    expect(ascii(header, 12, 4)).toBe('ds64');
    // fmt tag 1 (PCM), 2 channels, 16 bits.
    const fmtAt = header.findIndex((_, i) => ascii(header, i, 4) === 'fmt ');
    expect(fmtAt).toBeGreaterThan(0);
    expect(header[fmtAt + 8]).toBe(1);
  });

  it('writes the ds64 body size and the real RIFF size', () => {
    const frames = 1000;
    const header = rf64Header({ frames, sampleRate: 2400000 });
    const dataBytes = frames * 4;
    expect(u32le(header, 16) >>> 0).toBe(28);                 // ds64 chunk size
    expect(u64le(header, 20)).toBe(RF64_HEADER_BYTES - 8 + dataBytes); // riffSize
    expect(u64le(header, 28)).toBe(dataBytes);                 // dataSize
  });

  it('splits sizes above 4 GiB across the u64 low and high words', () => {
    const frames = 2 ** 31;
    const dataBytes = 2 ** 33; // 4 bytes per stereo-16 frame
    const header = rf64Header({ frames, sampleRate: 2400000 });
    // riffSize = 72 + 2^33: low word 72, high word 2.
    expect(u32le(header, 20) >>> 0).toBe(RF64_HEADER_BYTES - 8);
    expect(u32le(header, 24) >>> 0).toBe(2);
    // dataSize = 2^33: low word 0, high word 2.
    expect(u32le(header, 28) >>> 0).toBe(0);
    expect(u32le(header, 32) >>> 0).toBe(2);
    expect(u64le(header, 28)).toBe(dataBytes);
    // sampleCount = 2^31 frames: fits the low word, top bit set.
    expect(u32le(header, 36) >>> 0).toBe(2 ** 31);
    expect(u32le(header, 40) >>> 0).toBe(0);
  });

  it('chains its chunks by their declared sizes (a strict reader lands on fmt, then data)', () => {
    // EBU Tech 3306: a reader skips each chunk by its own size field. The
    // ds64 body is 28 bytes, so the walk must reach fmt at 48 and the data
    // header must end exactly where the samples start.
    const header = rf64Header({ frames: 1000, sampleRate: 2400000 });
    const ids = [];
    let at = 12;
    let dataStart = -1;
    while (at + 8 <= header.length) {
      const id = ascii(header, at, 4);
      ids.push(id);
      if (id === 'data') {
        dataStart = at + 8;
        break;
      }
      at += 8 + (u32le(header, at + 4) >>> 0);
    }
    expect(ids).toEqual(['ds64', 'fmt ', 'data']);
    expect(dataStart).toBe(RF64_HEADER_BYTES);
  });
});

describe('sigmfMeta', () => {
  it('describes the capture (cu8 IQ, rate, centre, time)', () => {
    const meta = JSON.parse(sigmfMeta({
      sampleRate: 2400000,
      centerHz: 98500000,
      startedAt: '2026-10-13T10:00:00.000Z',
    }));
    expect(meta.global['core:datatype']).toBe('cu8');
    expect(meta.global['core:sample_rate']).toBe(2400000);
    expect(meta.captures[0]['core:frequency']).toBe(98500000);
    expect(meta.captures[0]['core:datetime']).toBe('2026-10-13T10:00:00.000Z');
    // SigMF v1 Capture Segment Objects have no sample_count (only
    // annotations do); the length is the .sigmf-data file's own size.
    expect(meta.captures[0]).not.toHaveProperty('core:sample_count');
    expect(Object.keys(meta.captures[0]).sort()).toEqual(['core:datetime', 'core:frequency', 'core:sample_start']);
  });

  it('labels SigMF captures as complex unsigned 8-bit', () => {
    const meta = JSON.parse(sigmfMeta({ sampleRate: 1, centerHz: 1, startedAt: 'x' }));
    expect(meta.global['core:datatype']).toBe('cu8');
  });
});

describe('maxFrames', () => {
  it('knows how many frames each WAV flavour can hold', () => {
    expect(createIqWriter({ format: 'wav-u8', sampleRate: 2400000 }).maxFrames).toBe(Math.floor((0xffffffff - 36) / 2));
    expect(createIqWriter({ format: 'rf64', sampleRate: 2400000 }).maxFrames).toBe(Infinity);
    expect(createPcmWriter({ format: 'wav16', sampleRate: 48000 }).maxFrames).toBe(Math.floor((0xffffffff - 36) / 4));
  });

  it('caps every WAV writer below the 32-bit RIFF size and leaves RF64 and SigMF open', () => {
    expect(WAV_MAX_DATA_BYTES).toBe(0xffffffff - 36);
    expect(createIqWriter({ format: 'wav-s16', sampleRate: 2400000 }).maxFrames).toBe(Math.floor(WAV_MAX_DATA_BYTES / 4));
    expect(createPcmWriter({ format: 'wav32f', sampleRate: 48000 }).maxFrames).toBe(Math.floor(WAV_MAX_DATA_BYTES / 8));
    expect(createIqWriter({ format: 'sigmf', sampleRate: 2400000 }).maxFrames).toBe(Infinity);
    // At the cap, the header's RIFF size (36 + data) still fits in u32.
    const writer = createIqWriter({ format: 'wav-u8', sampleRate: 2400000 });
    const header = writer.header(writer.maxFrames);
    expect((u32le(header, 4) >>> 0)).toBe(36 + writer.maxFrames * writer.bytesPerFrame);
    expect((u32le(header, 40) >>> 0)).toBe(writer.maxFrames * writer.bytesPerFrame);
  });
});

describe('suffixes', () => {
  it('names SigMF siblings the way the ecosystem expects', () => {
    expect(SIGMF_DATA_SUFFIX).toBe('.sigmf-data');
    expect(SIGMF_META_SUFFIX).toBe('.sigmf-meta');
    expect(PCM_FORMATS).toContain('wav16');
  });
});

// An IQ WAV or RF64 names its centre in a RIFF LIST chunk of type
// INFO holding one ICMT (comment) sub-chunk, placed between 'fmt ' and
// 'data'. Layout from the Microsoft RIFF spec (Multimedia Programming
// Interface and Data Specifications 1.0: LIST chunks, the INFO list, ZSTR
// text, every chunk padded to an even size, the pad byte not counted in
// the chunk's size field) and EBU Tech 3306 for RF64.
function walk(header, from = 12) {
  const chunks = [];
  let at = from;
  while (at + 8 <= header.length) {
    const id = ascii(header, at, 4);
    const size = u32le(header, at + 4) >>> 0;
    chunks.push({ id, at, size });
    if (id === 'data') break;
    at += 8 + size + (size % 2);
  }
  return chunks;
}

function listText(header) {
  const list = walk(header).find(c => c.id === 'LIST');
  expect(ascii(header, list.at + 8, 4)).toBe('INFO');
  expect(ascii(header, list.at + 12, 4)).toBe('ICMT');
  const size = u32le(header, list.at + 16) >>> 0;
  const raw = header.subarray(list.at + 20, list.at + 20 + size);
  // ZSTR: NUL-terminated, the size counts the NUL.
  expect(raw.at(-1)).toBe(0);
  return { list, size, text: String.fromCharCode(...raw.subarray(0, raw.length - 1)) };
}

describe('iqComment', () => {
  it('writes the fixed grammar, centre as an integer', () => {
    expect(iqComment({ centreHz: 145_500_000, format: 'cu8', startedAt: '2026-10-24T12:00:00.000Z' }))
      .toBe('ATS Mini Controller IQ; centre_hz=145500000; format=cu8; start=2026-10-24T12:00:00.000Z');
    expect(iqComment({ centreHz: 98_499_999.6, format: 'cs16', startedAt: '2026-10-24T12:00:00.000Z' }))
      .toBe('ATS Mini Controller IQ; centre_hz=98500000; format=cs16; start=2026-10-24T12:00:00.000Z');
  });

  it('refuses what the grammar cannot carry', () => {
    expect(() => iqComment({ centreHz: NaN, format: 'cu8', startedAt: '2026-10-24T12:00:00.000Z' })).toThrow();
    expect(() => iqComment({ centreHz: -1, format: 'cu8', startedAt: '2026-10-24T12:00:00.000Z' })).toThrow();
    expect(() => iqComment({ centreHz: 1e8, format: 'cf32', startedAt: '2026-10-24T12:00:00.000Z' })).toThrow();
    expect(() => iqComment({ centreHz: 1e8, format: 'cu8', startedAt: 'yesterday; centre_hz=1' })).toThrow();
  });
});

describe('wavHeader with a comment', () => {
  const startedAt = '2026-10-24T12:00:00.000Z';

  it('is byte-identical to the 44-byte header without a comment (audio WAVs unchanged)', () => {
    const base = { frames: 480, sampleRate: 48000, channels: 2, bits: 16, float: false };
    expect(wavHeader({ ...base, comment: '' })).toEqual(wavHeader(base));
    expect(wavHeader({ ...base, comment: undefined })).toEqual(wavHeader(base));
    expect(wavHeader(base)).toHaveLength(WAV_HEADER_BYTES);
    // The audio writers never carry one.
    expect(createPcmWriter({ format: 'wav16', sampleRate: 48000 }).header(480)).toEqual(wavHeader(base));
  });

  it.each([
    ['even text (NUL makes it odd, one pad byte)', 'ATS Mini Controller IQ; centre_hz=145500000; format=cu8; start=2026-10-24T12:00:00.000Z'],
    ['odd text (NUL makes it even, no pad)', 'ATS Mini Controller IQ; centre_hz=14550000; format=cu8; start=2026-10-24T12:00:00.000Z'],
  ])('places LIST/INFO/ICMT between fmt and data: %s', (_, comment) => {
    const frames = 1000;
    const header = wavHeader({ frames, sampleRate: 2400000, channels: 2, bits: 8, float: false, comment });
    expect(header.length % 2).toBe(0);
    const chunks = walk(header);
    expect(chunks.map(c => c.id)).toEqual(['fmt ', 'LIST', 'data']);
    const { list, size, text } = listText(header);
    expect(text).toBe(comment);
    expect(size).toBe(comment.length + 1);
    // The LIST size counts 'INFO', the ICMT header, its text and its pad.
    expect(list.size).toBe(4 + 8 + size + (size % 2));
    expect(list.size % 2).toBe(0);
    // The data chunk is the header's last 8 bytes: the samples start at its end.
    const data = chunks.at(-1);
    expect(data.at + 8).toBe(header.length);
    expect(data.size).toBe(frames * 2);
    // RIFF size: the whole file minus 'RIFF' and its size field.
    expect(u32le(header, 4) >>> 0).toBe(header.length - 8 + frames * 2);
    // fmt itself untouched.
    expect(header.subarray(12, 36)).toEqual(wavHeader({ frames, sampleRate: 2400000, channels: 2, bits: 8, float: false }).subarray(12, 36));
  });

  it('carries the comment in the IQ WAV writers and sizes maxFrames by the real header', () => {
    const comment = iqComment({ centreHz: 145_500_000, format: 'cu8', startedAt });
    const writer = createIqWriter({ format: 'wav-u8', sampleRate: 2400000, comment });
    const header = writer.header(0);
    expect(listText(header).text).toBe(comment);
    expect(writer.header(10).length).toBe(header.length);
    expect(writer.maxFrames).toBe(Math.floor(wavMaxDataBytes(header.length) / 2));
    const s16 = createIqWriter({ format: 'wav-s16', sampleRate: 2400000, comment: iqComment({ centreHz: 1e8, format: 'cs16', startedAt }) });
    expect(listText(s16.header(0)).text).toContain('format=cs16');
    expect(s16.maxFrames).toBe(Math.floor(wavMaxDataBytes(s16.header(0).length) / 4));
    // Without one the writers are as before.
    expect(createIqWriter({ format: 'wav-u8', sampleRate: 2400000 }).header(0)).toHaveLength(WAV_HEADER_BYTES);
    // SigMF has no header to carry it (its meta states the frequency).
    expect(createIqWriter({ format: 'sigmf', sampleRate: 2400000, comment }).header(0)).toHaveLength(0);
  });

  it('only ever writes ASCII text', () => {
    const header = wavHeader({ frames: 0, sampleRate: 48000, channels: 2, bits: 16, float: false, comment: 'zażółć' });
    expect(listText(header).text).toBe('za????');
  });
});

describe('wavMaxDataBytes', () => {
  it('keeps the RIFF size inside u32 for any header length', () => {
    expect(wavMaxDataBytes(WAV_HEADER_BYTES)).toBe(WAV_MAX_DATA_BYTES);
    expect(wavMaxDataBytes(WAV_HEADER_BYTES)).toBe(0xffffffff - 36);
    expect(wavMaxDataBytes(150)).toBe(0xffffffff - 142);
  });

  it('at the cap, the commented header still states sizes that fit', () => {
    const comment = iqComment({ centreHz: 145_500_000, format: 'cu8', startedAt: '2026-10-24T12:00:00.000Z' });
    const writer = createIqWriter({ format: 'wav-u8', sampleRate: 2400000, comment });
    const header = writer.header(writer.maxFrames);
    const data = writer.maxFrames * writer.bytesPerFrame;
    expect(u32le(header, 4) >>> 0).toBe(header.length - 8 + data);
    expect(header.length - 8 + data).toBeLessThanOrEqual(0xffffffff);
    // One more frame would not fit.
    expect(header.length - 8 + data + writer.bytesPerFrame).toBeGreaterThan(0xffffffff);
    expect(walk(header).at(-1).size).toBe(data);
  });
});

describe('rf64Header with a comment', () => {
  const comment = 'ATS Mini Controller IQ; centre_hz=145500000; format=cs16; start=2026-10-24T12:00:00.000Z';

  it('is byte-identical without a comment', () => {
    expect(rf64Header({ frames: 10, sampleRate: 2400000, comment: '' })).toEqual(rf64Header({ frames: 10, sampleRate: 2400000 }));
  });

  it('places the LIST chunk between fmt and data and counts it in ds64 riffSize', () => {
    const frames = 1000;
    const header = rf64Header({ frames, sampleRate: 2400000, comment });
    expect(walk(header).map(c => c.id)).toEqual(['ds64', 'fmt ', 'LIST', 'data']);
    expect(listText(header).text).toBe(comment);
    const dataBytes = frames * 4;
    expect(u64le(header, 20)).toBe(header.length - 8 + dataBytes);
    expect(u64le(header, 28)).toBe(dataBytes);
    expect(u32le(header, header.length - 4) >>> 0).toBe(0xffffffff);
    expect(ascii(header, header.length - 8, 4)).toBe('data');
    const writer = createIqWriter({ format: 'rf64', sampleRate: 2400000, comment });
    expect(writer.header(frames)).toEqual(header);
    expect(writer.maxFrames).toBe(Infinity);
  });

  it('splits a commented riffSize above 4 GiB across the u64 words', () => {
    const header = rf64Header({ frames: 2 ** 31, sampleRate: 2400000, comment });
    expect(u64le(header, 20)).toBe(header.length - 8 + 2 ** 33);
    expect(u32le(header, 24) >>> 0).toBe(2);
  });
});
