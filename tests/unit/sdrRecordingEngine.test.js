import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingEngine } from '@/sdr/recording/engine';
import { planFileNames } from '@/sdr/recording/fileNames';
import { createIqWriter, wavHeader, wavMaxDataBytes } from '@/sdr/recording/writers';
import { IQ_FORMATS, RECORD_MODES } from '@/sdr/tuning';

function makeDeps(overrides = {}) {
  const entries = [];
  let clock = 1000000;
  const deps = {
    now: () => clock,
    advance: ms => { clock += ms; },
    entries,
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
    createAudio: () => ({ play: vi.fn(), pause: vi.fn(), paused: true, src: '' }),
    revokeUrl: vi.fn(),
    createUrl: () => 'blob:fake',
    onAutoStop: vi.fn(),
    onScheduleFire: vi.fn(),
    onScheduleExpired: vi.fn(),
    ...overrides,
  };
  return deps;
}

/**
 * A folder whose files keep what was written to them: each name gets
 * its own handle and stream, writes land in order (a positioned write
 * is the header rewrite), and a string write is the SigMF meta text.
 * Like the File System Access API, getFileHandle(name) without
 * { create: true } throws NotFoundError for a name that is not there.
 * `gate` (a promise) holds every getFileHandle until it resolves, so a
 * test can act while start() waits on the folder. `existing` names
 * hold the user's data (writes: ['user data']); `failWritable` makes
 * createWritable throw (true for every file, or a predicate
 * (name, attempt) with attempt counting from 1 per file);
 * `everythingExists` answers every probe.
 */
function fakeFolder({ gate = null, existing = [], failWritable = false, everythingExists = false } = {}) {
  const files = new Map();
  const makeFile = (writes, name = '') => {
    const file = { writes, closed: false, attempts: 0 };
    file.stream = {
      write: vi.fn(async chunk => { file.writes.push(chunk); }),
      close: vi.fn(async () => { file.closed = true; }),
    };
    file.handle = {
      createWritable: vi.fn(async () => {
        file.attempts += 1;
        const fail = typeof failWritable === 'function' ? failWritable(name, file.attempts) : failWritable;
        if (fail) throw Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
        return file.stream;
      }),
      getFile: vi.fn(),
    };
    return file;
  };
  for (const name of existing) files.set(name, makeFile(['user data'], name));
  const folder = {
    files,
    removeEntry: vi.fn(async name => { files.delete(name); }),
    getFileHandle: vi.fn(async (name, options = {}) => {
      if (gate) await gate;
      if (!files.has(name)) {
        if (everythingExists) return makeFile(['user data']).handle;
        if (!options.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
        files.set(name, makeFile([], name));
      }
      return files.get(name).handle;
    }),
  };
  return folder;
}

function payloadBytes(file) {
  return file.writes
    .filter(chunk => chunk && typeof chunk === 'object' && chunk.position === undefined)
    .reduce((sum, chunk) => sum + chunk.data.length, 0);
}

function lastHeader(file) {
  return file.writes.filter(chunk => chunk?.position === 0).at(-1).data;
}

function u32(bytes, at) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, true);
}

/** Walk a RIFF/RF64 header's chunks (sizes padded even) up to 'data'. */
function chunksOf(header) {
  const out = [];
  let at = 12;
  while (at + 8 <= header.length) {
    const id = String.fromCharCode(...header.subarray(at, at + 4));
    const size = u32(header, at + 4);
    out.push({ id, at, size });
    if (id === 'data') break;
    at += 8 + size + (size % 2);
  }
  return out;
}

/** The ICMT text of a header (no NUL), or null without a LIST chunk. */
function icmtOf(header) {
  const list = chunksOf(header).find(c => c.id === 'LIST');
  if (!list) return null;
  const size = u32(header, list.at + 16);
  return String.fromCharCode(...header.subarray(list.at + 20, list.at + 20 + size - 1));
}

function dataSizeOf(header) {
  return chunksOf(header).at(-1).size;
}

function sine(n, freq = 440, rate = 48000) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / rate) * 0.5;
  return out;
}

describe('RecordingEngine', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('records audio to memory and finalizes a valid WAV on stop', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    const started = await engine.start({
      fileBase: 'vfo1-98500-fm', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8',
    });
    expect(started.ok).toBe(true);
    expect(deps.addEntry).toHaveBeenCalledTimes(1);
    const left = sine(4800);
    engine.feedAudio(left, null);
    deps.advance(1100);
    engine.feedAudio(left, null);
    expect(deps.progressEntry).toHaveBeenCalled();
    const last = deps.progressEntry.mock.calls.at(-1)[1];
    expect(last.bytes).toBeGreaterThan(4800 * 2 * 4);
    expect(await engine.stop(deps.entries[0].id)).toBe(true);
    expect(deps.finishEntry).toHaveBeenCalledTimes(1);
    const finished = deps.finishEntry.mock.calls[0][1];
    expect(finished.durationSec).toBe(0); // 9600 frames at 48 kHz < 1 s
    // The Downloads fallback auto-saves the file on stop.
    expect(deps.downloadBlob).toHaveBeenCalledTimes(1);
    const [blob, name] = deps.downloadBlob.mock.calls[0];
    expect(name).toBe('vfo1-98500-fm.wav');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.subarray(36, 40))).toBe('data');
    expect(bytes.length).toBe(44 + 9600 * 4);
  });

  it('refuses a second start while a session runs', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    const second = await engine.start({ fileBase: 'b', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    expect(second).toEqual({ ok: false, reason: 'busy' });
  });

  it('refuses IQ without a folder (288 MB/min cannot sit in memory)', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    expect(await engine.start({ fileBase: 'a', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' }))
      .toEqual({ ok: false, reason: 'iqNeedsFolder' });
    expect(await engine.start({ fileBase: 'a', mode: 'both', audioFormat: 'wav16', iqFormat: 'wav-u8' }))
      .toEqual({ ok: false, reason: 'iqNeedsFolder' });
    expect(deps.addEntry).not.toHaveBeenCalled();
  });

  it('pauses audio on a closed squelch when the gate is on', async () => {
    let open = true;
    const deps = makeDeps({ isSquelchOpen: () => open });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8', gate: true });
    engine.feedAudio(sine(480), null);
    open = false;
    engine.feedAudio(sine(480), null);
    expect(deps.setPaused).toHaveBeenCalledWith(deps.entries[0].id, true);
    open = true;
    engine.feedAudio(sine(480), null);
    expect(deps.setPaused).toHaveBeenCalledWith(deps.entries[0].id, false);
    engine.stop(deps.entries[0].id);
    const blob = engine.getFinishedBlob(deps.entries[0].id);
    // Only the two open-gate blocks landed (480 frames each).
    expect(blob.size).toBe(44 + 960 * 4);
  });

  it('ignores the gate when it is off', async () => {
    const deps = makeDeps({ isSquelchOpen: () => false });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8', gate: false });
    engine.feedAudio(sine(480), null);
    expect(deps.setPaused).not.toHaveBeenCalled();
    engine.stop(deps.entries[0].id);
    expect(engine.getFinishedBlob(deps.entries[0].id).size).toBe(44 + 480 * 4);
  });

  it('auto-stops after the stop-after timer with a reason', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({
      fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8', stopAfterMin: 1,
    });
    engine.feedAudio(sine(480), null);
    await vi.advanceTimersByTimeAsync(61000);
    expect(deps.finishEntry).toHaveBeenCalledTimes(1);
    expect(deps.onAutoStop).toHaveBeenCalledWith('time');
  });

  it('auto-stops audio at the memory cap', async () => {
    const deps = makeDeps({ memoryCapBytes: 1000 });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(4800), null);
    expect(deps.finishEntry).toHaveBeenCalledTimes(1);
    // The cap path awaits finalize inside stop(), so the .then that
    // reports the reason lands two microtasks out, not one.
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.onAutoStop).toHaveBeenCalledWith('size');
  });

  it('streams IQ to a folder handle and rewrites the header on stop', async () => {
    const written = [];
    const stream = {
      write: vi.fn(async chunk => { written.push(chunk); }),
      seek: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const fileHandle = { createWritable: vi.fn(async () => stream), getFile: vi.fn() };
    // A folder without that file yet: the name probe (no create) misses.
    const folder = {
      getFileHandle: vi.fn(async (name, options = {}) => {
        if (!options.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
        return fileHandle;
      }),
    };
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    const started = await engine.start({
      fileBase: 'cap-98500', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8',
    });
    expect(started.ok).toBe(true);
    expect(folder.getFileHandle).toHaveBeenCalledWith('cap-98500.wav', expect.anything());
    // Prelude header first, then payload blocks.
    expect(stream.write).toHaveBeenCalled();
    engine.feedIQ(new Float32Array([0, 0.5]), new Float32Array([0, -0.5]));
    await engine.stop(deps.entries[0].id);
    // The final header is rewritten at position 0 (write-with-position
    // is the seek; the fake's seek spy stays untouched): two position-0
    // writes, the prelude (empty, written when the capture went live,
    // with the ICMT comment) and the final one, of the same length, whose
    // data size names the 2 captured frames (2 ch × 1 B).
    const atZero = stream.write.mock.calls.filter(([arg]) => arg?.position === 0);
    expect(atZero).toHaveLength(2);
    expect(atZero[1][0].data.length).toBe(atZero[0][0].data.length);
    const rewrite = atZero[1][0].data;
    expect(String.fromCharCode(...rewrite.subarray(0, 4))).toBe('RIFF');
    expect(dataSizeOf(rewrite)).toBe(4);
    expect(u32(rewrite, 4)).toBe(rewrite.length - 8 + 4);
    expect(stream.close).toHaveBeenCalled();
    expect(deps.finishEntry).toHaveBeenCalledTimes(1);
    // No auto-download in folder mode: the file is already on disk.
    expect(deps.downloadBlob).not.toHaveBeenCalled();
  });

  it('records both streams as one session with two entries', async () => {
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'both', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    expect(deps.addEntry).toHaveBeenCalledTimes(2);
    // Audio and a WAV IQ capture share the template's name and
    // extension; they must not share the file (the second commit would
    // overwrite the first).
    expect(deps.entries.map(e => e.fileName)).toEqual(['cap.wav', 'cap (2).wav']);
    engine.feedAudio(sine(48), null);
    engine.feedIQ(new Float32Array(48), new Float32Array(48));
    // Stopping either entry ends the shared session.
    await engine.stop(deps.entries[0].id);
    expect(deps.finishEntry).toHaveBeenCalledTimes(2);
  });

  it('returns false stopping an unknown id', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    expect(await engine.stop('rec-nope')).toBe(false);
  });

  it('plays a finished audio file and toggles on a second press', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(480), null);
    engine.stop(deps.entries[0].id);
    const id = deps.entries[0].id;
    expect(await engine.play(id)).toBe(true);
    expect(deps.setPlaying).toHaveBeenCalledWith(id, true);
    expect(await engine.play(id)).toBe(true);
    expect(deps.setPlaying).toHaveBeenCalledWith(id, false);
    expect(await engine.play('rec-nope')).toBe(false);
  });

  it('discards finished bytes and revokes the playback URL', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(480), null);
    engine.stop(deps.entries[0].id);
    const id = deps.entries[0].id;
    engine.play(id);
    engine.discard(id);
    expect(deps.revokeUrl).toHaveBeenCalledWith('blob:fake');
    expect(engine.getFinishedBlob(id)).toBeNull();
    expect(await engine.play(id)).toBe(false);
  });

  it('re-downloads a finished file on demand', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(480), null);
    engine.stop(deps.entries[0].id);
    deps.downloadBlob.mockClear();
    expect(await engine.download(deps.entries[0].id)).toBe(true);
    expect(deps.downloadBlob).toHaveBeenCalledTimes(1);
    expect(await engine.download('rec-nope')).toBe(false);
  });

  it('fires an armed schedule entry and expires a past one', async () => {
    // Schedule times are wall-clock UTC, so the test builds them from
    // Date.now() (faked), never from the progress clock deps.now().
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    const future = new Date(Date.now() + 5000).toISOString();
    engine.armSchedule({ id: 'sched-1', startUtc: future, minutes: 15 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(deps.onScheduleFire).toHaveBeenCalledWith(expect.objectContaining({ id: 'sched-1' }));
    const past = new Date(Date.now() - 20 * 60000).toISOString();
    engine.armSchedule({ id: 'sched-2', startUtc: past, minutes: 5 });
    expect(deps.onScheduleExpired).toHaveBeenCalledWith(expect.objectContaining({ id: 'sched-2' }));
  });

  it('stops at the writer\'s maxFrames, writing only the part of a block that fits', async () => {
    const folder = fakeFolder();
    const deps = makeDeps({
      getFolder: () => folder,
      createIqWriter: options => ({ ...createIqWriter(options), maxFrames: 100 }),
    });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedIQ(new Float32Array(60), new Float32Array(60));
    expect(deps.onAutoStop).not.toHaveBeenCalled();
    // 60 + 60 crosses the cap: 40 of the second block land, then stop.
    engine.feedIQ(new Float32Array(60), new Float32Array(60));
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.onAutoStop).toHaveBeenCalledWith('sizeLimit');
    expect(deps.onAutoStop).toHaveBeenCalledTimes(1);
    const file = folder.files.get('cap.wav');
    expect(payloadBytes(file)).toBe(100 * 2);
    // The final header names exactly maxFrames (data = 100 × 2 B).
    const header = lastHeader(file);
    expect(dataSizeOf(header)).toBe(100 * 2);
    expect(file.closed).toBe(true);
    // Finalised first, reported second.
    expect(deps.finishEntry).toHaveBeenCalledWith(deps.entries[0].id, expect.objectContaining({ bytes: header.length + 200 }));
    expect(deps.finishEntry.mock.invocationCallOrder[0]).toBeLessThan(deps.onAutoStop.mock.invocationCallOrder[0]);
    expect(engine.active).toBe(false);
    // Nothing more reaches the file once the session ended.
    engine.feedIQ(new Float32Array(10), new Float32Array(10));
    expect(payloadBytes(file)).toBe(100 * 2);
  });

  it('stops an IQ capture when the sample rate changes, finalised at the rate it was recorded at', async () => {
    let rate = 2400000;
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder, getSampleRate: () => rate });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedIQ(new Float32Array(2400000), new Float32Array(2400000));
    // The same rate again is no change.
    await engine.handleSampleRateChange(2400000);
    expect(engine.active).toBe(true);
    rate = 1024000;
    await engine.handleSampleRateChange(1_024_000);
    expect(deps.onAutoStop).toHaveBeenCalledWith('rateChanged');
    expect(engine.active).toBe(false);
    const header = lastHeader(folder.files.get('cap.wav'));
    expect(u32(header, 24)).toBe(2400000);
    // One second at 2.4 MS/s, not 2.3 s at the new rate.
    expect(deps.finishEntry).toHaveBeenCalledWith(deps.entries[0].id, expect.objectContaining({ durationSec: 1 }));
  });

  it('never writes over a file that is already in the folder: a new capture lands at "(2)"', async () => {
    const folder = fakeFolder({ existing: ['cap.wav'] });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    expect((await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' })).ok).toBe(true);
    expect(deps.entries[0].fileName).toBe('cap (2).wav');
    // The user's file was never opened for writing (createWritable on
    // an existing file truncates it at commit).
    expect(folder.files.get('cap.wav').handle.createWritable).not.toHaveBeenCalled();
    engine.feedIQ(new Float32Array(4), new Float32Array(4));
    await engine.stop(deps.entries[0].id);
    expect(folder.files.get('cap.wav').writes).toEqual(['user data']);
    expect(payloadBytes(folder.files.get('cap (2).wav'))).toBe(8);
  });

  it('keeps an existing same-name file through a refused start (createWritable throws)', async () => {
    const folder = fakeFolder({ existing: ['cap.wav'], failWritable: true });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    expect(await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' }))
      .toEqual({ ok: false, reason: 'writeError' });
    expect(folder.removeEntry).not.toHaveBeenCalledWith('cap.wav');
    expect(folder.files.get('cap.wav').writes).toEqual(['user data']);
    // Only the file this start created is cleaned up.
    expect(folder.removeEntry).toHaveBeenCalledWith('cap (2).wav');
    expect(folder.files.has('cap (2).wav')).toBe(false);
  });

  it('keeps an existing same-name file through a cancel', async () => {
    const folder = fakeFolder({ existing: ['cap.wav'] });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    await engine.cancel(deps.entries[0].id);
    expect(folder.removeEntry).toHaveBeenCalledTimes(1);
    expect(folder.removeEntry).toHaveBeenCalledWith('cap (2).wav');
    expect(folder.files.get('cap.wav').writes).toEqual(['user data']);
  });

  it.each(RECORD_MODES.flatMap(mode => IQ_FORMATS.map(iqFormat => [mode, iqFormat])))(
    'creates exactly the files the preview names (%s, %s)',
    async (recordMode, iqFormat) => {
      const folder = fakeFolder();
      const deps = makeDeps({ getFolder: () => folder });
      const engine = new RecordingEngine(deps);
      expect((await engine.start({ fileBase: 'cap', mode: recordMode, audioFormat: 'wav16', iqFormat })).ok).toBe(true);
      // Created at start, in order: the preview's list, nothing more.
      expect([...folder.files.keys()]).toEqual(planFileNames('cap', { recordMode, iqFormat }));
      await engine.stop(deps.entries[0].id);
      expect([...folder.files.keys()]).toEqual(planFileNames('cap', { recordMode, iqFormat }));
    },
  );

  it('writes the complete SigMF meta at start, so a capture that dies mid-way leaves a valid pair', async () => {
    vi.setSystemTime(new Date('2026-10-14T10:00:00Z'));
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    // Before any stop: the meta is already on disk, whole and parseable.
    const meta = folder.files.get('cap.sigmf-meta');
    expect(meta.writes).toHaveLength(1);
    expect(meta.closed).toBe(true);
    const atStart = JSON.parse(meta.writes[0]);
    expect(atStart.global['core:datatype']).toBe('cu8');
    expect(atStart.global['core:sample_rate']).toBe(2400000);
    expect(atStart.global['core:description']).toContain('cap.sigmf-data');
    expect(atStart.captures[0]['core:frequency']).toBe(98500000);
    expect(atStart.captures[0]['core:datetime']).toBe('2026-10-14T10:00:00.000Z');
    const calls = folder.getFileHandle.mock.calls.length;
    engine.feedIQ(new Float32Array(4), new Float32Array(4));
    await vi.advanceTimersByTimeAsync(30000);
    await engine.stop(deps.entries[0].id);
    // Stop opens no handle, and with nothing changed it writes nothing:
    // what start wrote is exactly what stop would have written.
    expect(folder.getFileHandle.mock.calls.length).toBe(calls);
    expect(meta.writes).toHaveLength(1);
    expect(meta.handle.createWritable).toHaveBeenCalledTimes(1);
  });

  it('writes the SigMF meta at stop when the start-time write failed', async () => {
    const folder = fakeFolder({ failWritable: (name, attempt) => name === 'cap.sigmf-meta' && attempt === 1 });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    // A meta that could not be written does not refuse the capture.
    expect((await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' })).ok).toBe(true);
    const meta = folder.files.get('cap.sigmf-meta');
    expect(meta.writes).toEqual([]);
    await engine.stop(deps.entries[0].id);
    expect(meta.writes).toHaveLength(1);
    expect(JSON.parse(meta.writes[0]).global['core:datatype']).toBe('cu8');
  });

  it('removes both SigMF halves on cancel and on a refused start', async () => {
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    await engine.cancel(deps.entries[0].id);
    expect(folder.removeEntry.mock.calls.map(([name]) => name).sort()).toEqual(['cap.sigmf-data', 'cap.sigmf-meta']);
    expect(folder.files.size).toBe(0);
    // A start refused after its files opened (the rate moved) cleans up both too.
    let rate = 2400000;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const gated = fakeFolder({ gate });
    const refused = new RecordingEngine(makeDeps({ getFolder: () => gated, getSampleRate: () => rate }));
    const starting = refused.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    rate = 1024000;
    release();
    expect(await starting).toEqual({ ok: false, reason: 'rateChanged' });
    expect(gated.removeEntry.mock.calls.map(([name]) => name).sort()).toEqual(['cap.sigmf-data', 'cap.sigmf-meta']);
    expect(gated.files.size).toBe(0);
  });

  it('keeps a user\'s same-name meta while removing its own halves', async () => {
    const folder = fakeFolder({ existing: ['cap.sigmf-meta'] });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    await engine.cancel(deps.entries[0].id);
    expect(folder.removeEntry.mock.calls.map(([name]) => name).sort()).toEqual(['cap (2).sigmf-data', 'cap (2).sigmf-meta']);
    expect(folder.files.get('cap.sigmf-meta').writes).toEqual(['user data']);
  });

  it('moves a SigMF pair to the same free suffix when either half is taken', async () => {
    const folder = fakeFolder({ existing: ['cap.sigmf-meta'] });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    expect(deps.entries[0].fileName).toBe('cap (2).sigmf-data');
    await engine.stop(deps.entries[0].id);
    expect(folder.files.has('cap (2).sigmf-meta')).toBe(true);
    expect(folder.files.get('cap.sigmf-meta').writes).toEqual(['user data']);
    expect(folder.files.has('cap.sigmf-data')).toBe(false);
  });

  it('gives up with writeError after 99 taken names, creating nothing', async () => {
    const folder = fakeFolder({ everythingExists: true });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    expect(await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' }))
      .toEqual({ ok: false, reason: 'writeError' });
    const created = folder.getFileHandle.mock.calls.filter(([, options]) => options?.create);
    expect(created).toHaveLength(0);
    // "cap.wav", then "cap (2).wav" … "cap (99).wav".
    expect(folder.getFileHandle).toHaveBeenCalledTimes(99);
    expect(folder.getFileHandle).toHaveBeenLastCalledWith('cap (99).wav');
    expect(engine.active).toBe(false);
  });

  it('closes and removes what it opened when the start tail throws (no row left active)', async () => {
    let calls = 0;
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder });
    const addEntry = deps.addEntry;
    deps.addEntry = vi.fn(args => {
      calls += 1;
      if (calls === 2) throw new Error('list full');
      return addEntry(args);
    });
    const engine = new RecordingEngine(deps);
    expect(await engine.start({ fileBase: 'cap', mode: 'both', audioFormat: 'wav16', iqFormat: 'wav-u8' }))
      .toEqual({ ok: false, reason: 'writeError' });
    expect(engine.active).toBe(false);
    expect(folder.files.size).toBe(0);
    // The row added before the throw is finished, not left 'active'.
    expect(deps.finishEntry).toHaveBeenCalledWith(deps.entries[0].id, { durationSec: 0, bytes: 0 });
    // And the engine is free for the next start.
    expect((await engine.start({ fileBase: 'cap', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' })).ok).toBe(true);
  });

  it('compares rates numerically, with sub-hertz tolerance', async () => {
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    // The device reports real rates a fraction off the requested one.
    expect(await engine.handleSampleRateChange(2400000.5)).toBe(false);
    expect(await engine.handleSampleRateChange(Number.NaN)).toBe(false);
    expect(engine.active).toBe(true);
    // A rate from a <select> arrives as a string.
    expect(await engine.handleSampleRateChange('1024000')).toBe(true);
    expect(deps.onAutoStop).toHaveBeenCalledWith('rateChanged');
  });

  it('refuses a start whose rate changed while its files were opening (hook announced)', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const folder = fakeFolder({ gate });
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    const starting = engine.start({ fileBase: 'cap', mode: 'both', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    // The service announces the change before the device switches, so
    // getSampleRate() still says 2.4 MS/s when the files are open.
    expect(await engine.handleSampleRateChange(1_024_000)).toBe(false);
    // A second start while the first is still opening is busy, not a race.
    expect(await engine.start({ fileBase: 'b', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' }))
      .toEqual({ ok: false, reason: 'busy' });
    release();
    expect(await starting).toEqual({ ok: false, reason: 'rateChanged' });
    expect(engine.active).toBe(false);
    // No list row was left 'active', and the empty files are gone.
    expect(deps.addEntry).not.toHaveBeenCalled();
    expect(folder.removeEntry).toHaveBeenCalledWith('cap.wav');
    expect(deps.onAutoStop).not.toHaveBeenCalled();
    // The engine takes the next start.
    expect((await engine.start({ fileBase: 'c', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' })).ok).toBe(true);
  });

  it('refuses a start whose rate changed while its files were opening (no hook)', async () => {
    let rate = 2400000;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const folder = fakeFolder({ gate });
    const deps = makeDeps({ getFolder: () => folder, getSampleRate: () => rate });
    const engine = new RecordingEngine(deps);
    const starting = engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    rate = 1024000;
    release();
    expect(await starting).toEqual({ ok: false, reason: 'rateChanged' });
    expect(engine.active).toBe(false);
    expect(deps.addEntry).not.toHaveBeenCalled();
  });

  it('leaves an audio-only session alone on a sample-rate change', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    await engine.handleSampleRateChange(1_024_000);
    expect(engine.active).toBe(true);
    expect(deps.onAutoStop).not.toHaveBeenCalled();
  });

  it('writes the session START time, rate and centre into the SigMF meta', async () => {
    vi.setSystemTime(new Date('2026-10-14T10:00:00Z'));
    let center = 98500000;
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder, getCenterHz: () => center, now: () => 1234 });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    engine.feedIQ(new Float32Array(16), new Float32Array(16));
    await vi.advanceTimersByTimeAsync(30000);
    center = 101000000;
    await engine.stop(deps.entries[0].id);
    const metaWrites = folder.files.get('cap.sigmf-meta').writes;
    const meta = JSON.parse(metaWrites.at(-1));
    expect(meta.captures[0]['core:datetime']).toBe('2026-10-14T10:00:00.000Z');
    expect(meta.global['core:sample_rate']).toBe(2400000);
    // captures[0] describes sample 0: the centre the capture began on.
    expect(meta.captures[0]['core:frequency']).toBe(98500000);
  });

  it('keeps only the Blob of a finished memory capture (no second copy of the chunks)', async () => {
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(480), null);
    await engine.stop(deps.entries[0].id);
    const finished = engine.finished.get(deps.entries[0].id);
    expect(finished.blob.size).toBe(44 + 480 * 4);
    expect(finished).not.toHaveProperty('chunks');
  });
});

describe('RecordingEngine schedule (wall clock)', () => {
  afterEach(() => vi.useRealTimers());

  it('schedules on the wall clock even when the progress clock is performance.now', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T10:00:00Z'));
    const fired = [];
    const engine = new RecordingEngine({ ...makeDeps({ onScheduleFire: e => fired.push(e.id) }), now: () => 1234 });
    engine.armSchedule({ id: 's1', startUtc: '2026-10-14T10:05:00Z', minutes: 10 });
    vi.advanceTimersByTime(4 * 60_000);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(61_000);
    expect(fired).toEqual(['s1']);
    vi.useRealTimers();
  });

  it('arms a schedule further away than the 32-bit timer limit without firing early', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T10:00:00Z'));
    const fired = [];
    const engine = new RecordingEngine({ ...makeDeps({ onScheduleFire: e => fired.push(e.id) }) });
    engine.armSchedule({ id: 'far', startUtc: '2026-11-14T10:00:00Z', minutes: 5 });
    vi.advanceTimersByTime(2 ** 31);
    expect(fired).toEqual([]);
    vi.useRealTimers();
  });

  it('re-arms the remainder and fires a far schedule at its start, once', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T10:00:00Z'));
    const fired = [];
    const engine = new RecordingEngine(makeDeps({ onScheduleFire: e => fired.push(new Date().toISOString()) }));
    engine.armSchedule({ id: 'far', startUtc: '2026-11-14T10:00:00Z', minutes: 5 });
    // No single timer may exceed the 32-bit limit (browsers fire those at once).
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(Date.parse('2026-11-14T10:00:00Z') - Date.now() - 1);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual(['2026-11-14T10:00:00.000Z']);
    vi.advanceTimersByTime(60 * 60_000);
    expect(fired).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fires once, on the next tick, when the window is already open', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T10:07:00Z'));
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    engine.armSchedule({ id: 'open', startUtc: '2026-10-14T10:05:00Z', minutes: 10 });
    expect(deps.onScheduleFire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(deps.onScheduleFire).toHaveBeenCalledTimes(1);
    expect(deps.onScheduleExpired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60 * 60_000);
    expect(deps.onScheduleFire).toHaveBeenCalledTimes(1);
  });

  it('expires at once when the window has ended, and when a sleeping machine wakes past it', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T10:15:00Z'));
    const deps = makeDeps();
    const engine = new RecordingEngine(deps);
    // end = 10:15 exactly: end <= now is expired.
    engine.armSchedule({ id: 'ended', startUtc: '2026-10-14T10:05:00Z', minutes: 10 });
    expect(deps.onScheduleExpired).toHaveBeenCalledWith(expect.objectContaining({ id: 'ended' }));
    // Armed for 10:20-10:25; the clock jumps to 10:40 with no timer
    // running (a laptop lid), then the late timer runs: past its end,
    // it expires instead of starting a capture outside the window.
    engine.armSchedule({ id: 'slept', startUtc: '2026-10-14T10:20:00Z', minutes: 5 });
    vi.setSystemTime(new Date('2026-10-14T10:40:00Z'));
    vi.advanceTimersByTime(5 * 60_000);
    expect(deps.onScheduleFire).not.toHaveBeenCalled();
    expect(deps.onScheduleExpired).toHaveBeenCalledWith(expect.objectContaining({ id: 'slept' }));
  });
});

// Stop ends the session at once and finishes the
// files after (seconds for a big IQ file): the rows are marked saving first,
// a finalize that throws still finishes every row (failed, one writeError),
// and a playback whose media promise rejects says so instead of rejecting.
describe('RecordingEngine stop, finalize and audio playback', () => {
  async function bothSession() {
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder, setSaving: vi.fn() });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'both', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(48), null);
    engine.feedIQ(new Float32Array(48), new Float32Array(48));
    return { deps, engine };
  }

  it('marks every row of the session as saving before the first file is finished', async () => {
    const { deps, engine } = await bothSession();
    const order = [];
    deps.setSaving.mockImplementation(id => order.push(['saving', id]));
    deps.finishEntry.mockImplementation(id => order.push(['finish', id]));
    await engine.stop(deps.entries[1].id);
    const [a, b] = deps.entries.map(e => e.id);
    expect(order).toEqual([['saving', a], ['saving', b], ['finish', a], ['finish', b]]);
  });

  it('a finalize that throws still finishes every row, the failed one as failed, with one writeError', async () => {
    const { deps, engine } = await bothSession();
    const finalize = engine.finalizeSink.bind(engine);
    vi.spyOn(engine, 'finalizeSink').mockImplementation(async sink => {
      if (sink.kind === 'audio') throw new Error('header write blew up');
      return finalize(sink);
    });
    expect(await engine.stop(deps.entries[0].id)).toBe(true);
    const [audio, iq] = deps.entries.map(e => e.id);
    expect(deps.finishEntry).toHaveBeenCalledTimes(2);
    expect(deps.finishEntry).toHaveBeenCalledWith(audio, expect.objectContaining({ failed: true }));
    expect(deps.finishEntry).toHaveBeenCalledWith(iq, expect.not.objectContaining({ failed: true }));
    expect(deps.onAutoStop.mock.calls).toEqual([['writeError']]);
    // Failed and reported before the next file finishes: the strip's
    // "saved" must not speak for a session that lost a file.
    const failedAt = deps.finishEntry.mock.invocationCallOrder[0];
    expect(deps.onAutoStop.mock.invocationCallOrder[0]).toBeLessThan(deps.finishEntry.mock.invocationCallOrder[1]);
    expect(failedAt).toBeLessThan(deps.onAutoStop.mock.invocationCallOrder[0]);
    // Nothing of it is left playable, and the engine is free for the next one.
    expect(await engine.play(audio)).toBe(false);
    expect(engine.activeEntryIds()).toEqual([]);
    expect((await engine.start({ fileBase: 'next', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' })).ok).toBe(true);
  });

  it('two finalizes that throw still say writeError once', async () => {
    const { deps, engine } = await bothSession();
    vi.spyOn(engine, 'finalizeSink').mockRejectedValue(new Error('disk gone'));
    expect(await engine.stop(deps.entries[0].id)).toBe(true);
    expect(deps.finishEntry.mock.calls.map(([, final]) => final.failed)).toEqual([true, true]);
    expect(deps.onAutoStop).toHaveBeenCalledTimes(1);
  });

  it('a download that fails after the row finished keeps the row finished and its file playable', async () => {
    const deps = makeDeps({ downloadBlob: vi.fn(() => { throw new Error('no object URLs'); }) });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'mem', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(480), null);
    expect(await engine.stop(deps.entries[0].id)).toBe(true);
    expect(deps.finishEntry).toHaveBeenCalledTimes(1);
    expect(deps.finishEntry.mock.calls[0][1]).not.toHaveProperty('failed');
    expect(deps.onAutoStop.mock.calls).toEqual([['writeError']]);
    expect(engine.getFinishedBlob(deps.entries[0].id)).toBeInstanceOf(Blob);
  });

  it('an audio playback the browser refuses (play() rejects) stops and says so, never rejecting', async () => {
    let refuse;
    const player = { play: vi.fn(() => new Promise((_, reject) => { refuse = reject; })), pause: vi.fn() };
    const deps = makeDeps({ createAudio: () => player, onPlayError: vi.fn() });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(480), null);
    await engine.stop(deps.entries[0].id);
    const id = deps.entries[0].id;
    expect(await engine.play(id)).toBe(true);
    refuse(new DOMException('no decoder', 'NotSupportedError'));
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.setPlaying).toHaveBeenLastCalledWith(id, false);
    expect(deps.onPlayError).toHaveBeenCalledWith('audio');
    expect(deps.revokeUrl).toHaveBeenCalledWith('blob:fake');
  });

  it('a play() cut short by its own Stop (AbortError) is no error', async () => {
    let refuse;
    const player = { play: vi.fn(() => new Promise((_, reject) => { refuse = reject; })), pause: vi.fn() };
    const deps = makeDeps({ createAudio: () => player, onPlayError: vi.fn() });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'a', mode: 'audio', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    engine.feedAudio(sine(480), null);
    await engine.stop(deps.entries[0].id);
    const id = deps.entries[0].id;
    await engine.play(id);
    await engine.play(id); // the second press stops it, before play() settled
    refuse(new DOMException('interrupted by pause()', 'AbortError'));
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.onPlayError).not.toHaveBeenCalled();
  });
});

describe('RecordingEngine: IQ WAV and RF64 name their centre', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-24T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['wav-u8', 'cu8', 2],
    ['wav-s16', 'cs16', 4],
    ['rf64', 'cs16', 4],
  ])('%s: the header carries ICMT with the start centre and time, sizes at its real offsets', async (iqFormat, format, bpf) => {
    let centre = 145_500_000;
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder, getCenterHz: () => centre });
    const engine = new RecordingEngine(deps);
    expect((await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat })).ok).toBe(true);
    const file = folder.files.get('cap.wav');
    // The prelude went out before any sample, with the comment.
    const prelude = file.writes[0];
    expect(prelude.position).toBe(0);
    expect(icmtOf(prelude.data)).toBe(`ATS Mini Controller IQ; centre_hz=145500000; format=${format}; start=2026-10-24T12:00:00.000Z`);
    engine.feedIQ(new Float32Array(10), new Float32Array(10));
    // A recentre during the capture does not change what sample 0 was.
    centre = 146_000_000;
    vi.setSystemTime(new Date('2026-10-24T12:05:00Z'));
    engine.feedIQ(new Float32Array(6), new Float32Array(6));
    await engine.stop(deps.entries[0].id);
    const header = lastHeader(file);
    expect(header.length).toBe(prelude.data.length);
    expect(icmtOf(header)).toBe(icmtOf(prelude.data));
    expect(chunksOf(header).map(c => c.id)).toEqual(iqFormat === 'rf64' ? ['ds64', 'fmt ', 'LIST', 'data'] : ['fmt ', 'LIST', 'data']);
    // The samples sit right after the header: payload = 16 frames.
    expect(payloadBytes(file)).toBe(16 * bpf);
    if (iqFormat !== 'rf64') expect(dataSizeOf(header)).toBe(16 * bpf);
    expect(deps.finishEntry).toHaveBeenCalledWith(deps.entries[0].id, expect.objectContaining({ bytes: header.length + 16 * bpf }));
  });

  it('a centre the comment cannot state records on with the plain header', async () => {
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder, getCenterHz: () => Number.NaN });
    const engine = new RecordingEngine(deps);
    expect((await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' })).ok).toBe(true);
    engine.feedIQ(new Float32Array(4), new Float32Array(4));
    await engine.stop(deps.entries[0].id);
    const header = lastHeader(folder.files.get('cap.wav'));
    expect(header).toHaveLength(44);
    expect(icmtOf(header)).toBeNull();
    expect(deps.onAutoStop).not.toHaveBeenCalled();
  });

  it('progress counts the commented header', async () => {
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    const headerLen = folder.files.get('cap.wav').writes[0].data.length;
    expect(headerLen).toBeGreaterThan(44);
    deps.advance(1500);
    engine.feedIQ(new Float32Array(100), new Float32Array(100));
    expect(deps.progressEntry).toHaveBeenLastCalledWith(deps.entries[0].id, expect.objectContaining({ bytes: headerLen + 200 }));
  });

  it('stops exactly at the commented header\'s data limit (sizeLimit, the last block cut to fit)', async () => {
    const folder = fakeFolder();
    const seen = [];
    const deps = makeDeps({
      getFolder: () => folder,
      // A writer whose limit is the real wavMaxDataBytes of its header,
      // shrunk by a fixed offset so a test can reach it.
      createIqWriter: options => {
        const real = createIqWriter(options);
        seen.push(options);
        return { ...real, maxFrames: real.maxFrames - (Math.floor(wavMaxDataBytes(real.header(0).length) / 2) - 50) };
      },
    });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'wav-u8' });
    // The writer the capture writes with was built with the comment.
    expect(seen.at(-1).comment).toMatch(/^ATS Mini Controller IQ; centre_hz=98500000; format=cu8; start=/);
    engine.feedIQ(new Float32Array(30), new Float32Array(30));
    engine.feedIQ(new Float32Array(30), new Float32Array(30));
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.onAutoStop.mock.calls).toEqual([['sizeLimit']]);
    const file = folder.files.get('cap.wav');
    expect(payloadBytes(file)).toBe(100);
    expect(dataSizeOf(lastHeader(file))).toBe(100);
  });

  it('leaves audio WAVs and SigMF exactly as before (no comment)', async () => {
    const folder = fakeFolder();
    const deps = makeDeps({ getFolder: () => folder });
    const engine = new RecordingEngine(deps);
    await engine.start({ fileBase: 'cap', mode: 'both', audioFormat: 'wav16', iqFormat: 'sigmf' });
    engine.feedAudio(sine(48), null);
    engine.feedIQ(new Float32Array(4), new Float32Array(4));
    await engine.stop(deps.entries[0].id);
    const audio = lastHeader(folder.files.get('cap.wav'));
    expect(audio).toEqual(wavHeader({ frames: 48, sampleRate: 48000, channels: 2, bits: 16, float: false }));
    expect(audio).toHaveLength(44);
    expect(lastHeader(folder.files.get('cap.sigmf-data'))).toHaveLength(0);
  });
});
