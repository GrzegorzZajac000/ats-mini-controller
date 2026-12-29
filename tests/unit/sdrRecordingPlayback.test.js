import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingEngine } from '@/sdr/recording/engine';

function makeDeps(overrides = {}) {
  const entries = [];
  const deps = {
    now: () => 1000000,
    addEntry: vi.fn(({ fileName, format, kind }) => {
      const entry = { id: `rec-${entries.length}`, fileName, format, kind, status: 'active' };
      entries.push(entry);
      return entry;
    }),
    progressEntry: vi.fn(),
    finishEntry: vi.fn(),
    setPaused: vi.fn(),
    setPlaying: vi.fn(),
    getFolder: () => null,
    getSampleRate: () => 2400000,
    getAudioRate: () => 48000,
    getCenterHz: () => 98500000,
    isSquelchOpen: () => true,
    downloadBlob: vi.fn(),
    createAudio: () => ({ play: vi.fn(), pause: vi.fn() }),
    revokeUrl: vi.fn(),
    createUrl: () => 'blob:fake',
    onAutoStop: vi.fn(),
    onScheduleFire: vi.fn(),
    onScheduleExpired: vi.fn(),
    onPlayError: vi.fn(),
    ...overrides,
  };
  return { deps, entries };
}

/**
 * A folder that keeps what the engine wrote (positioned writes replace
 * bytes, others append at the cursor, a string is the SigMF meta text)
 * and hands it back through getFile() as a Blob, as the File System
 * Access API does. Names start absent, as in a fresh folder: the engine's
 * free-name probe (no create) gets NotFoundError until it creates the
 * file. `unreadable` names reject getFile() (a moved or changed file).
 */
function folderWith({ unreadable = [] } = {}) {
  const files = new Map();
  const handleFor = name => ({
    getFile: vi.fn(async () => {
      if (unreadable.includes(name)) throw new DOMException('changed on disk', 'NotReadableError');
      return new Blob([files.get(name).bytes]);
    }),
    createWritable: vi.fn(async () => {
      const file = files.get(name);
      let cursor = 0;
      const put = data => {
        const end = cursor + data.length;
        if (end > file.bytes.length) {
          const grown = new Uint8Array(end);
          grown.set(file.bytes);
          file.bytes = grown;
        }
        file.bytes.set(data, cursor);
        cursor = end;
      };
      return {
        write: async chunk => {
          if (typeof chunk === 'string') {
            file.bytes = new TextEncoder().encode(chunk);
            return;
          }
          if (chunk.position !== undefined) cursor = chunk.position;
          put(chunk.data);
        },
        close: async () => {},
      };
    }),
  });
  return {
    files,
    getFileHandle: vi.fn(async (name, options = {}) => {
      if (!files.has(name)) {
        if (!options.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
        files.set(name, { bytes: new Uint8Array(0) });
      }
      return handleFor(name);
    }),
    removeEntry: vi.fn(async name => { files.delete(name); }),
  };
}

describe('RecordingEngine cancel', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('aborts a memory session with no file, no finish, no download', async () => {
    const { deps, entries } = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(new Float32Array([0.1, 0.2]), null);
    await engine.cancel(entries[0].id);
    expect(engine.active).toBe(false);
    expect(deps.finishEntry).not.toHaveBeenCalled();
    expect(deps.downloadBlob).not.toHaveBeenCalled();
    expect(deps.onAutoStop).not.toHaveBeenCalled();
    // And the engine takes a new session right after.
    expect((await engine.start({
      fileBase: 'b', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8',
    })).ok).toBe(true);
  });

  it('cancelling an unknown id is a no-op false', async () => {
    const { deps } = makeDeps();
    const engine = new RecordingEngine(deps);
    expect(await engine.cancel('rec-nope')).toBe(false);
  });
});

describe('RecordingEngine: no IQ playback through the live chain', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('neither keeps nor calls the old playback deps', async () => {
    const legacy = { pauseRadio: vi.fn(), resumeRadio: vi.fn(), feedSamples: vi.fn(), onExternalPlayback: vi.fn() };
    const folder = folderWith();
    const { deps, entries } = makeDeps({ getFolder: () => folder, ...legacy });
    const engine = new RecordingEngine(deps);
    for (const key of Object.keys(legacy)) expect(engine.deps).not.toHaveProperty(key);
    expect(engine).not.toHaveProperty('playExternal');
    expect(engine).not.toHaveProperty('externalPlaying');
    expect(engine).not.toHaveProperty('iqPlayer');
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedIQ(new Float32Array(8), new Float32Array(8));
    await engine.stop(entries[0].id);
    expect(await engine.play(entries[0].id)).toBe(false);
    engine.stopPlayback();
    await vi.advanceTimersByTimeAsync(5000);
    for (const fn of Object.values(legacy)) expect(fn).not.toHaveBeenCalled();
  });

  it('an IQ row does not play: play(id) is false, with no error and no state', async () => {
    const folder = folderWith();
    const { deps, entries } = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    await engine.stop(entries[0].id);
    expect(await engine.play(entries[0].id)).toBe(false);
    expect(deps.setPlaying).not.toHaveBeenCalled();
    expect(deps.onPlayError).not.toHaveBeenCalled();
  });

  it('audio rows still play through an element', async () => {
    const player = { play: vi.fn(async () => {}), pause: vi.fn() };
    const { deps, entries } = makeDeps({ createAudio: vi.fn(() => player) });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(new Float32Array(480), null);
    await engine.stop(entries[0].id);
    expect(await engine.play(entries[0].id)).toBe(true);
    expect(deps.createAudio).toHaveBeenCalledWith('blob:fake');
    expect(player.play).toHaveBeenCalled();
    expect(deps.setPlaying).toHaveBeenCalledWith(entries[0].id, true);
    expect(await engine.play(entries[0].id)).toBe(true);
    expect(player.pause).toHaveBeenCalled();
    expect(deps.setPlaying).toHaveBeenLastCalledWith(entries[0].id, false);
  });
});

describe('RecordingEngine#finishedSource', () => {
  const startedAt = '2026-10-24T12:00:00.000Z';
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(startedAt));
  });
  afterEach(() => vi.useRealTimers());

  async function capture({ iqFormat, sampleFormat = 'cu8', unreadable = [], centre = 145_500_000, rate = 2_400_000 } = {}) {
    const folder = folderWith({ unreadable });
    let centreNow = centre;
    const { deps, entries } = makeDeps({ getFolder: () => folder, getCenterHz: () => centreNow, getSampleRate: () => rate });
    const engine = new RecordingEngine(deps);
    expect((await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat, sampleFormat })).ok).toBe(true);
    engine.feedIQ(new Float32Array([0.25, -0.5]), new Float32Array([0.5, 0]));
    // Moving on after the start changes nothing about the capture.
    centreNow = centre + 1_000_000;
    vi.setSystemTime(new Date('2026-10-24T12:30:00Z'));
    await engine.stop(entries[0].id);
    return { engine, folder, id: entries[0].id };
  }

  it.each([
    ['wav-u8', 'cu8', 'wav', 'cu8', 'cap.wav'],
    ['wav-s16', 'cu8', 'wav', 'cs16', 'cap.wav'],
    ['rf64', 'cu8', 'rf64', 'cs16', 'cap.wav'],
  ])('%s: the data File read back from its handle, known = what the capture started with', async (iqFormat, sampleFormat, container, format, name) => {
    const { engine, folder, id } = await capture({ iqFormat, sampleFormat });
    const source = await engine.finishedSource(id);
    expect(source.known).toEqual({ container, sampleFormat: format, sampleRate: 2_400_000, centreHz: 145_500_000, startedAt });
    expect(source.files).toHaveLength(1);
    const [file] = source.files;
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe(name);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(folder.files.get(name).bytes);
  });

  it.each([
    ['cu8', 'cu8'],
    ['cs8', 'cs8'],
    ['cs16', 'cs16'],
    ['cf32', 'cf32'],
  ])('sigmf of a %s source: the data File then the meta File, the native format known', async (sampleFormat, format) => {
    const { engine, folder, id } = await capture({ iqFormat: 'sigmf', sampleFormat });
    const source = await engine.finishedSource(id);
    expect(source.known).toEqual({ container: 'sigmf', sampleFormat: format, sampleRate: 2_400_000, centreHz: 145_500_000, startedAt });
    expect(source.files.map(f => f.name)).toEqual(['cap.sigmf-data', 'cap.sigmf-meta']);
    const meta = JSON.parse(await source.files[1].text());
    expect(meta.captures[0]['core:frequency']).toBe(145_500_000);
    expect(new Uint8Array(await source.files[0].arrayBuffer())).toEqual(folder.files.get('cap.sigmf-data').bytes);
  });

  it('works from a Downloads blob (an in-memory file) too', async () => {
    const { deps } = makeDeps();
    const engine = new RecordingEngine(deps);
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' });
    const known = { container: 'wav', sampleFormat: 'cu8', sampleRate: 1_024_000, centreHz: 100_000_000, startedAt };
    engine.finished.set('rec-mem', { kind: 'iq', fileName: 'mem.wav', blob, known });
    const source = await engine.finishedSource('rec-mem');
    expect(source.known).toEqual(known);
    expect(source.files[0]).toBeInstanceOf(File);
    expect(source.files[0].name).toBe('mem.wav');
    expect(new Uint8Array(await source.files[0].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('returns a copy of known: the caller cannot change the engine\'s record', async () => {
    const { engine, id } = await capture({ iqFormat: 'wav-u8' });
    const first = await engine.finishedSource(id);
    first.known.centreHz = 1;
    expect((await engine.finishedSource(id)).known.centreHz).toBe(145_500_000);
  });

  it('is null for an unreadable handle, a missing meta, an unknown id, an audio row and a discarded row', async () => {
    const gone = await capture({ iqFormat: 'wav-u8', unreadable: ['cap.wav'] });
    expect(await gone.engine.finishedSource(gone.id)).toBeNull();
    const noMeta = await capture({ iqFormat: 'sigmf', unreadable: ['cap.sigmf-meta'] });
    expect(await noMeta.engine.finishedSource(noMeta.id)).toBeNull();
    const ok = await capture({ iqFormat: 'wav-u8' });
    expect(await ok.engine.finishedSource('rec-nope')).toBeNull();
    ok.engine.discard(ok.id);
    expect(await ok.engine.finishedSource(ok.id)).toBeNull();
    const { deps, entries } = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(new Float32Array(48), null);
    await engine.stop(entries[0].id);
    expect(await engine.finishedSource(entries[0].id)).toBeNull();
  });

  it('is null for a row still recording', async () => {
    const folder = folderWith();
    const { deps, entries } = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    expect(await engine.finishedSource(entries[0].id)).toBeNull();
  });

  it('a WAV capture states its centre in ICMT: the bytes on disk carry the same facts as known', async () => {
    const { engine, id } = await capture({ iqFormat: 'wav-u8' });
    const { files: [file] } = await engine.finishedSource(id);
    const text = new TextDecoder('ascii').decode(new Uint8Array(await file.arrayBuffer()));
    expect(text).toContain(`ATS Mini Controller IQ; centre_hz=145500000; format=cu8; start=${startedAt}\0`);
  });
});
