// App code, written for ATS Mini Controller (2026).
//
// The IQ file probe: every
// container and datatype the driver opens, every refusal with its reason,
// chunk order and odd padding, RF64 past 4 GiB, and round trips against the
// recording engine's own writers through converterFor.
import { describe, expect, it, vi } from 'vitest';
import { probeIqFile } from '@/sdr/sources/file/load.js';
import { SIGMF_META_MAX_BYTES } from '@/sdr/sources/file/iqFileFormats.js';
import { converterFor } from '@/sdr/dsp/converters.js';
import { createIqWriter, iqComment, sigmfMeta } from '@/sdr/recording/writers.js';
import {
  BYTES_PER_SAMPLE, ENCODE, carriers, chunk, fileOf, ourComment, rawFile, rf64Bytes, sigmfPair, wavBytes,
} from './helpers/iqFileFixtures.js';

const ok = async (files, options) => {
  const result = await probeIqFile(files, options);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  return result.probe;
};
const refused = files => probeIqFile(files);

/** The probe's data region, read and converted as the source will. */
async function samplesOf(probe) {
  const { file, offset, bytes } = probe.data;
  const buf = await file.slice(offset, offset + bytes).arrayBuffer();
  const { I, Q } = converterFor(probe.sampleFormat).convert(buf);
  return { I: I.slice(), Q: Q.slice() };
}

describe('probeIqFile: WAV', () => {
  for (const [format, bits, tag] of [['cu8', 8, 1], ['cs16', 16, 1], ['cf32', 32, 3]]) {
    it(`a ${bits}-bit ${tag === 3 ? 'float' : 'PCM'} stereo WAV is ${format}, plain and extensible`, async () => {
      for (const extensible of [false, true]) {
        const bytes = wavBytes({ format, rate: 1_024_000, frames: 500, extensible });
        const probe = await ok([fileOf(bytes, 'x.wav')]);
        expect(probe).toMatchObject({
          container: 'wav', name: 'x.wav', sampleFormat: format, sampleRate: 1_024_000, rateFrom: 'wav',
          frames: 500, sizeBytes: bytes.length, centreHz: null, complete: false,
        });
        expect(probe.durationSec).toBeCloseTo(500 / 1_024_000, 9);
        expect(probe.data.bytes).toBe(500 * BYTES_PER_SAMPLE[format]);
        expect(probe.data.offset + probe.data.bytes).toBe(bytes.length);
      }
    });
  }

  it('reads our ICMT comment: centre, start, no guess, so it opens without a dialog', async () => {
    const comment = ourComment({ centreHz: 145_000_000, format: 'cu8', startedAt: '2026-10-24T08:00:00Z' });
    const probe = await ok([fileOf(wavBytes({ comment }), '145250000_NFM_20261024T080000Z.wav')]);
    expect(probe).toMatchObject({
      centreHz: 145_000_000, centreFrom: 'comment', centreApprox: false, startedAt: '2026-10-24T08:00:00.000Z',
      complete: true, hint: { vfoHz: 145_250_000, mode: 'nfm' },
    });
  });

  it('walks LIST before and after fmt, an odd-sized chunk (padded) and a fact chunk, in any order', async () => {
    const comment = ourComment({ centreHz: 100_000_000, format: 'cs16', startedAt: '2026-10-24T08:00:00Z' });
    const odd = chunk('JUNK', new Uint8Array(5).fill(7));
    const list = chunk('LIST', Uint8Array.from('INFOISFT\x05\x00\x00\x00abcd\x00\x00', c => c.charCodeAt(0)));
    const fact = chunk('fact', new Uint8Array(4));
    const { I, Q } = carriers({ frames: 64, rate: 250_000 });
    const data = ENCODE.cs16(I, Q);
    for (const [before, after] of [[[odd, list], [fact]], [[], [odd, list, fact]], [[list], [odd]]]) {
      const probe = await ok([fileOf(wavBytes({ format: 'cs16', rate: 250_000, data, before, after, comment }), 'a.wav')]);
      expect(probe).toMatchObject({ sampleFormat: 'cs16', frames: 64, centreHz: 100_000_000 });
      const got = await samplesOf(probe);
      for (let i = 0; i < 64; i++) expect(got.I[i] * 32768).toBe(Math.round(I[i] * 32768));
    }
  });

  it('a data size past the end of the file is cut to what the file holds (an unfinished capture)', async () => {
    const bytes = wavBytes({ format: 'cu8', frames: 100, dataSize: 0xffffffff });
    expect((await ok([fileOf(bytes, 'a.wav')])).frames).toBe(100);
  });

  it('reads at most the first 1 MiB to find data', async () => {
    const big = chunk('JUNK', new Uint8Array(2 * 1024 * 1024));
    const file = fileOf(wavBytes({ before: [big] }), 'big.wav');
    const spy = vi.spyOn(file, 'slice');
    expect(await refused([file])).toMatchObject({ ok: false, reason: 'notIq' });
    for (const [a, b] of spy.mock.calls) expect((b ?? file.size) - (a ?? 0)).toBeLessThanOrEqual(1024 * 1024);
  });

  it('refuses mono, 24-bit, 32-bit int, float64 and an unknown tag by name', async () => {
    const cases = [
      [{ tag: 1, channels: 1, bits: 16 }, 'channels'],
      [{ tag: 1, channels: 3, bits: 16 }, 'channels'],
      [{ tag: 1, channels: 2, bits: 24 }, 'bits'],
      [{ tag: 1, channels: 2, bits: 32 }, 'bits'],
      [{ tag: 3, channels: 2, bits: 64 }, 'float64'],
      [{ tag: 2, channels: 2, bits: 4 }, 'format'],
      [{ tag: 1, channels: 2, bits: 24, extensible: true }, 'bits'],
    ];
    for (const [fmt, detail] of cases) {
      expect(await refused([fileOf(wavBytes({ fmt, data: new Uint8Array(96) }), 'a.wav')]), JSON.stringify(fmt))
        .toMatchObject({ ok: false, reason: 'unsupported', detail });
    }
  });

  it('a fmt chunk shorter than its 16 fixed bytes is notIq, not a read of the next chunk', async () => {
    const good = wavBytes();
    expect(String.fromCharCode(...good.slice(12, 16))).toBe('fmt ');
    // fmt declared 8 bytes long: its "body" would run into the next chunk.
    const bytes = new Uint8Array([...good.slice(0, 16), 8, 0, 0, 0, ...good.slice(20, 28), ...good.slice(36)]);
    expect(await refused([fileOf(bytes, 'short.wav')])).toMatchObject({ ok: false, reason: 'notIq' });
  });

  it('refuses a truncated header, a non-RIFF .wav and an empty data chunk', async () => {
    const whole = wavBytes();
    expect(await refused([fileOf(whole.slice(0, 30), 'a.wav')])).toMatchObject({ reason: 'notIq' });
    expect(await refused([fileOf(new Uint8Array(100).fill(65), 'a.wav')])).toMatchObject({ reason: 'notIq' });
    expect(await refused([fileOf(new Uint8Array(0), 'a.wav')])).toMatchObject({ reason: 'notIq' });
    expect(await refused([fileOf(wavBytes({ data: new Uint8Array(0) }), 'a.wav')])).toMatchObject({ reason: 'empty' });
  });

  it('refuses a rate outside 48 000 … 3 200 000 S/s, naming the bound', async () => {
    expect(await refused([fileOf(wavBytes({ rate: 47_999 }), 'a.wav')])).toMatchObject({ reason: 'tooSlow', sampleRate: 47_999, limitHz: 48_000 });
    expect(await refused([fileOf(wavBytes({ rate: 3_200_001 }), 'a.wav')])).toMatchObject({ reason: 'tooFast', sampleRate: 3_200_001, limitHz: 3_200_000 });
    await ok([fileOf(wavBytes({ rate: 48_000 }), 'a.wav')]);
    await ok([fileOf(wavBytes({ rate: 3_200_000 }), 'a.wav')]);
  });

  it('a file whose bytes cannot be read is unreadable, not a throw', async () => {
    const file = fileOf(wavBytes(), 'a.wav');
    vi.spyOn(file, 'slice').mockImplementation(() => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }));
    expect(await refused([file])).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('nothing chosen, or a file that is no IQ, is notIq', async () => {
    expect(await refused([])).toMatchObject({ reason: 'notIq' });
    expect(await refused([fileOf(new Uint8Array(10), 'notes.txt')])).toMatchObject({ reason: 'notIq' });
    // A RIFF by its bytes is a WAV whatever its name says.
    expect((await ok([fileOf(wavBytes(), 'capture.dat')])).container).toBe('wav');
  });
});

describe('probeIqFile: RF64', () => {
  it('takes the data size from ds64, and the centre from our comment', async () => {
    const comment = ourComment({ centreHz: 7_100_000, format: 'cs16', startedAt: '2026-10-24T08:00:00Z' });
    const probe = await ok([fileOf(rf64Bytes({ frames: 300, comment }), 'long.wav')]);
    expect(probe).toMatchObject({ container: 'rf64', sampleFormat: 'cs16', frames: 300, sampleRate: 2_048_000, centreHz: 7_100_000, complete: true });
  });

  it('a capture over 4 GiB (a Blob whose size is faked) keeps its 64-bit length', async () => {
    const dataBytes = 6 * 1024 ** 3;
    const head = rf64Bytes({ frames: 16, dataBytes });
    const file = fileOf(head, 'huge.wav');
    const headerLength = head.length - 16 * 4;
    Object.defineProperty(file, 'size', { value: headerLength + dataBytes });
    const probe = await ok([file]);
    expect(probe.data.bytes).toBe(dataBytes);
    expect(probe.frames).toBe(dataBytes / 4);
    expect(probe.sizeBytes).toBe(headerLength + dataBytes);
    expect(probe.durationSec).toBeCloseTo(dataBytes / 4 / 2_048_000, 6);
  });
});

describe('probeIqFile: SigMF', () => {
  for (const [datatype, format] of [['cu8', 'cu8'], ['ci8', 'cs8'], ['ci16_le', 'cs16'], ['cf32_le', 'cf32']]) {
    it(`a ${datatype} pair, header and trailing bytes skipped`, async () => {
      const files = sigmfPair({ datatype, rate: 2_000_000, frames: 200, headerBytes: 6, trailingBytes: 10 });
      const probe = await ok(files.reverse());
      expect(probe).toMatchObject({
        container: 'sigmf', name: 'capture.sigmf-data', sampleFormat: format, sampleRate: 2_000_000, rateFrom: 'sigmf',
        centreHz: 145_000_000, centreFrom: 'sigmf', centreApprox: false, centreChanges: false,
        startedAt: '2026-10-24T08:00:00.000Z', frames: 200, complete: true,
      });
      expect(probe.data).toMatchObject({ offset: 6, bytes: 200 * BYTES_PER_SAMPLE[format] });
    });
  }

  it('pairs by base name among several files, or by core:dataset', async () => {
    const [metaA, dataA] = sigmfPair({ base: 'a', centreHz: 1e8 });
    const [, dataB] = sigmfPair({ base: 'b', centreHz: 2e8 });
    expect((await ok([dataB, metaA, dataA])).name).toBe('a.sigmf-data');
    const [meta] = sigmfPair({ base: 'x', dataset: 'samples.dat' });
    const [, data] = sigmfPair({ base: 'x' });
    expect((await ok([meta, new File([data], 'samples.dat')])).name).toBe('samples.dat');
  });

  it('several captures at different frequencies: the first, flagged', async () => {
    const captures = [
      { 'core:sample_start': 0, 'core:frequency': 1e8 },
      { 'core:sample_start': 100, 'core:frequency': 1.01e8 },
    ];
    const probe = await ok(sigmfPair({ captures }));
    expect(probe).toMatchObject({ centreHz: 1e8, centreChanges: true, startedAt: null });
  });

  it('a meta without a rate or a frequency asks for them; the name may hint', async () => {
    const probe = await ok(sigmfPair({ base: 'pass_137.1MHz_', rate: null, centreHz: null }));
    expect(probe).toMatchObject({ sampleRate: null, durationSec: null, frames: 1024, centreHz: 137_100_000, centreFrom: 'name', complete: false });
  });

  it('refuses real, big-endian and other datatypes by name, 3 channels, a meta alone, bad JSON, empty data', async () => {
    for (const datatype of ['ri16_le', 'cu16_le', 'ci16_be', 'cf64_le', 'ci32_le', 'nope']) {
      expect(await refused(sigmfPair({ datatype })), datatype).toMatchObject({ reason: 'unsupported', detail: 'datatype', datatype });
    }
    expect(await refused(sigmfPair({ numChannels: 3 }))).toMatchObject({ reason: 'unsupported', detail: 'channels' });
    expect((await ok(sigmfPair({ numChannels: 1 }))).frames).toBe(1024);
    expect(await refused([sigmfPair()[0]])).toMatchObject({ reason: 'needsData' });
    expect(await refused([fileOf(new TextEncoder().encode('{nope'), 'a.sigmf-meta'), sigmfPair({ base: 'a' })[1]])).toMatchObject({ reason: 'notIq' });
    expect(await refused(sigmfPair({ frames: 0 }))).toMatchObject({ reason: 'empty' });
    expect(await refused(sigmfPair({ rate: 4e6 }))).toMatchObject({ reason: 'tooFast' });
  });

  it('a .sigmf-meta past SIGMF_META_MAX_BYTES is not read into memory: notIq, no slice', async () => {
    const [meta, data] = sigmfPair();
    Object.defineProperty(meta, 'size', { value: SIGMF_META_MAX_BYTES + 1 });
    const spy = vi.spyOn(meta, 'slice');
    expect(await refused([meta, data])).toMatchObject({ ok: false, reason: 'notIq' });
    expect(spy).not.toHaveBeenCalled();
    // At the cap it is still read.
    const [atCap, data2] = sigmfPair();
    const text = await atCap.text();
    const padded = new File([text + ' '.repeat(SIGMF_META_MAX_BYTES - text.length)], atCap.name);
    expect((await ok([padded, data2])).container).toBe('sigmf');
  });

  it('a data file alone is raw', async () => {
    const probe = await ok([sigmfPair()[1]]);
    expect(probe).toMatchObject({ container: 'raw', sampleRate: null, complete: false });
  });
});

describe('probeIqFile: raw', () => {
  it('the extension names the datatype; .bin is rtl_sdr\'s cu8, .raw and .iq cf32', async () => {
    for (const [name, format] of [['a.cu8', 'cu8'], ['a.cs8', 'cs8'], ['a.cs16', 'cs16'], ['a.cf32', 'cf32'], ['a.bin', 'cu8'], ['a.raw', 'cf32'], ['a.IQ', 'cf32']]) {
      const probe = await ok([rawFile(name, format, { frames: 100 })]);
      expect(probe, name).toMatchObject({ container: 'raw', sampleFormat: format, frames: 100, sampleRate: null, data: { offset: 0, bytes: 100 * BYTES_PER_SAMPLE[format] } });
    }
  });

  it('a gqrx name gives the centre and the rate (a guess: the dialog still asks)', async () => {
    const probe = await ok([rawFile('gqrx_20261024_080000_144800000_1800000_fc.raw', 'cf32', { frames: 90 })]);
    expect(probe).toMatchObject({ sampleRate: 1_800_000, rateFrom: 'gqrx', centreHz: 144_800_000, centreFrom: 'gqrx', complete: false });
    expect(probe.durationSec).toBeCloseTo(90 / 1_800_000, 9);
  });

  it('an empty raw file is empty; a trailing partial sample is not a sample', async () => {
    expect(await refused([fileOf(new Uint8Array(0), 'a.cu8')])).toMatchObject({ reason: 'empty' });
    expect(await refused([fileOf(new Uint8Array(7), 'a.cf32')])).toMatchObject({ reason: 'empty' });
    expect((await ok([fileOf(new Uint8Array(9), 'a.cf32')])).frames).toBe(1);
  });
});

describe('probeIqFile: known metadata (our own rows)', () => {
  it('fills format, rate, centre and start without reading names', async () => {
    const known = { container: 'wav', sampleFormat: 'cu8', sampleRate: 1_024_000, centreHz: 99_000_000, startedAt: '2026-10-24T09:00:00Z' };
    const probe = await ok([fileOf(wavBytes(), '145250000_NFM_20261024T080000Z.wav')], { known });
    expect(probe).toMatchObject({ centreHz: 99_000_000, centreFrom: 'comment', centreApprox: false, startedAt: '2026-10-24T09:00:00.000Z', complete: true });
  });
});

describe('round trips against the engine\'s own writers', () => {
  const frames = 777;
  const rate = 1_024_000;
  const signal = () => carriers({ frames, rate, tones: [{ offsetHz: 100_000, dbfs: -6 }, { offsetHz: -30_000, dbfs: -20 }], noiseDbfs: -30 });

  async function viaWriter(format, datatype) {
    const { I, Q } = signal();
    const writer = createIqWriter({ format, sampleRate: rate, datatype });
    const body = writer.encode(I, Q);
    const head = writer.header(frames);
    if (format === 'sigmf') {
      const meta = sigmfMeta({ sampleRate: rate, centerHz: 145e6, startedAt: '2026-10-24T08:00:00Z', datatype });
      return { body, probe: await ok([new File([body], 'r.sigmf-data'), new File([meta], 'r.sigmf-meta')]) };
    }
    const bytes = new Uint8Array(head.length + body.length);
    bytes.set(head, 0);
    bytes.set(body, head.length);
    return { body, probe: await ok([fileOf(bytes, 'r.wav')]) };
  }

  // The WAV writers scale +1 to 32767 / 255 (writers.js toS16 / toU8), the
  // converters divide by 32768 / 128: bit for bit means the payload bytes
  // come back as the converter's exact value of each stored code.
  it('wav-u8, wav-s16 and rf64: every stored code, through converterFor', async () => {
    for (const [format, expected] of [['wav-u8', 'cu8'], ['wav-s16', 'cs16'], ['rf64', 'cs16']]) {
      const { body, probe } = await viaWriter(format);
      expect(probe.sampleFormat, format).toBe(expected);
      expect(probe.frames).toBe(frames);
      const { I, Q } = await samplesOf(probe);
      const back = ENCODE[expected](I, Q);
      expect(Array.from(back), format).toEqual(Array.from(body));
    }
  });

  it('SigMF in every datatype: the encoder\'s input back, bit-exact for cu8/ci8/ci16 and exact for cf32', async () => {
    for (const [datatype, format] of [['cu8', 'cu8'], ['ci8', 'cs8'], ['ci16_le', 'cs16'], ['cf32_le', 'cf32']]) {
      const { body, probe } = await viaWriter('sigmf', datatype);
      expect(probe).toMatchObject({ sampleFormat: format, centreHz: 145e6, sampleRate: rate, frames });
      const { I, Q } = await samplesOf(probe);
      expect(Array.from(ENCODE[format](I, Q)), datatype).toEqual(Array.from(body));
      if (format !== 'cu8') {
        // Values on the converter's grid survive the writer unchanged.
        const scale = { cs8: 128, cs16: 32768, cf32: 1 }[format];
        const grid = Float32Array.from({ length: 64 }, (_, i) => (format === 'cf32' ? Math.fround(Math.sin(i) * 0.9) : Math.round((i - 32) * (scale / 64)) / scale));
        const w = createIqWriter({ format: 'sigmf', sampleRate: rate, datatype });
        const { I: gi } = converterFor(format).convert(w.encode(grid, grid));
        expect(Array.from(gi)).toEqual(Array.from(grid));
      }
    }
  });

  // The engine's IQ WAV and RF64 headers name their centre; a
  // reopened capture needs no dialog and its centre is exact.
  it('our IQ WAV and RF64 with the engine\'s ICMT reopen with the exact centre and start', async () => {
    const { I, Q } = signal();
    for (const [format, sampleFormat] of [['wav-u8', 'cu8'], ['wav-s16', 'cs16'], ['rf64', 'cs16']]) {
      const comment = iqComment({ centreHz: 144_987_654, format: sampleFormat, startedAt: '2026-10-24T08:00:00.000Z' });
      const writer = createIqWriter({ format, sampleRate: rate, comment });
      const head = writer.header(frames);
      const body = writer.encode(I, Q);
      const bytes = new Uint8Array(head.length + body.length);
      bytes.set(head, 0);
      bytes.set(body, head.length);
      const probe = await ok([fileOf(bytes, '145000000_NFM_20261024T080000Z.wav')]);
      expect(probe, format).toMatchObject({
        sampleFormat, frames, centreHz: 144_987_654, centreFrom: 'comment', centreApprox: false,
        startedAt: '2026-10-24T08:00:00.000Z', complete: true,
      });
      expect(Array.from(ENCODE[sampleFormat](...Object.values(await samplesOf(probe)))), format).toEqual(Array.from(body));
    }
  });
});
