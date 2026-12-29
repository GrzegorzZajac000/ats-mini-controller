import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import {
  extensionFor,
  formatUtcCompact,
  renderFileName,
  sanitizeTemplate,
} from '@/sdr/recording/fileNames';
import {
  AUDIO_FORMAT_DEFAULT,
  AUDIO_FORMATS,
  IQ_FORMAT_DEFAULT,
  IQ_FORMATS,
  NAME_TEMPLATE_DEFAULT,
  RECORD_MODE_DEFAULT,
  RECORD_MODES,
  STOP_AFTER_DEFAULT_MIN,
  STOP_AFTER_OPTIONS_MIN,
} from '@/sdr/tuning';

describe('sdr Recording tuning tables', () => {
  it('pins modes, formats and stop options', () => {
    expect(RECORD_MODES).toEqual(['audio', 'iq', 'both']);
    expect(RECORD_MODE_DEFAULT).toBe('audio');
    expect(AUDIO_FORMATS).toEqual(['wav16', 'wav32f']);
    expect(AUDIO_FORMAT_DEFAULT).toBe('wav16');
    expect(IQ_FORMATS).toEqual(['wav-u8', 'wav-s16', 'rf64', 'sigmf']);
    expect(IQ_FORMAT_DEFAULT).toBe('wav-u8');
    expect(STOP_AFTER_OPTIONS_MIN).toEqual([0, 1, 5, 15, 30, 60, 120]);
    expect(STOP_AFTER_DEFAULT_MIN).toBe(0);
  });
});

describe('recording file names', () => {
  // The design's example, pinned: 145500000_NFM_20260928T124307Z.wav.
  const at = new Date(Date.UTC(2026, 8, 28, 12, 43, 7));

  it('renders the example from the default template', () => {
    expect(formatUtcCompact(at)).toBe('20260928T124307Z');
    expect(renderFileName(NAME_TEMPLATE_DEFAULT, { freqHz: 145500000, mode: 'nfm', at }))
      .toBe('145500000_NFM_20260928T124307Z');
  });

  it('supports {date} and degrades honestly without a VFO', () => {
    expect(renderFileName('{date}_{mode}', { freqHz: 100000000, mode: 'wfm', at }))
      .toBe('20260928_WFM');
    expect(renderFileName('{freq}_{mode}_{utc}', {})).toMatch(/^unknown_UNKNOWN_\d{8}T\d{6}Z$/);
  });

  it('scrubs paths, controls and empties from templates', () => {
    expect(sanitizeTemplate('../x/\\y:z')).toBe('xyz');
    expect(sanitizeTemplate('a\tb')).toBe('ab');
    expect(sanitizeTemplate('   ')).toBe(NAME_TEMPLATE_DEFAULT);
    expect(sanitizeTemplate(42)).toBe(NAME_TEMPLATE_DEFAULT);
    expect(sanitizeTemplate('x'.repeat(200))).toHaveLength(120);
  });

  it('picks the container extension per mode and format', () => {
    expect(extensionFor('audio', 'wav16', 'wav-u8')).toBe('wav');
    expect(extensionFor('both', 'wav32f', 'rf64')).toBe('wav');
    expect(extensionFor('iq', 'wav16', 'wav-u8')).toBe('wav');
    expect(extensionFor('iq', 'wav16', 'wav-s16')).toBe('wav');
    expect(extensionFor('iq', 'wav16', 'rf64')).toBe('wav'); // what the engine writes
    expect(extensionFor('iq', 'wav16', 'sigmf')).toBe('sigmf-data');
  });
});

describe('sdrService recording settings', () => {
  const savedSettings = { ...sdrService.settings };
  const savedProfiles = JSON.parse(JSON.stringify(sdrService.profiles));
  const savedProfileKey = sdrService.profileKey;
  const restore = () => {
    sdrService.settings = { ...savedSettings };
    sdrService.profiles = JSON.parse(JSON.stringify(savedProfiles));
    sdrService.profileKey = savedProfileKey;
  };

  it('sanitizes stored recording settings and prunes the schedule', () => {
    try {
      const fake = { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'RECORD' };
      sdrService.loadProfile(fake);
      const future = new Date(Date.now() + 3600000).toISOString();
      sdrService.profiles.sticks[sdrService.profileKey] = {
        recordMode: 'bogus',
        audioFormat: 'mp3',
        iqFormat: 'cu8',
        nameTemplate: '../evil',
        squelchGate: 'yes',
        stopAfterMin: 999,
        schedule: [
          { id: 'keep', startUtc: future, minutes: 15, freqHz: 100000000, mode: 'wfm' },
          { id: 'past', startUtc: '2020-01-01T00:00:00Z', minutes: 15, freqHz: 100000000, mode: 'wfm' },
          { id: 'shapeless', startUtc: future, minutes: 15 },
          'garbage',
        ],
      };
      sdrService.loadProfile(fake);
      const s = sdrService.settings;
      expect(s.recordMode).toBe('audio');
      expect(s.audioFormat).toBe('wav16');
      expect(s.iqFormat).toBe('wav-u8');
      expect(s.nameTemplate).toBe('evil');
      expect(s.squelchGate).toBe(true);
      expect(s.stopAfterMin).toBe(0);
      expect(s.schedule).toEqual([
        { id: 'keep', startUtc: future, minutes: 15, freqHz: 100000000, mode: 'wfm' },
      ]);
    } finally {
      restore();
    }
  });

  it('drives the recording setters and rejects garbage', () => {
    try {
      sdrService.setRecordMode('bogus');
      expect(sdrService.settings.recordMode).toBe(savedSettings.recordMode);
      sdrService.setRecordMode('both');
      expect(sdrService.settings.recordMode).toBe('both');
      sdrService.setAudioFormat('wav32f');
      sdrService.setIqFormat('sigmf');
      sdrService.setStopAfterMin(30);
      sdrService.setSquelchGate(false);
      sdrService.setNameTemplate('  ');
      const s = sdrService.settings;
      expect(s.audioFormat).toBe('wav32f');
      expect(s.iqFormat).toBe('sigmf');
      expect(s.stopAfterMin).toBe(30);
      expect(s.squelchGate).toBe(false);
      expect(s.nameTemplate).toBe(NAME_TEMPLATE_DEFAULT);
    } finally {
      restore();
    }
  });

  it('plans entries against the active VFO and reports honestly without a folder', async () => {
    try {
      expect(sdrService.nextScheduleEntry()).toBe(null);
      expect(sdrService.isFolderPickSupported()).toBe(false);
      expect(await sdrService.chooseFolder()).toBe(false);
      const past = new Date(Date.now() - 60000).toISOString();
      expect(sdrService.addScheduleEntry({ startUtc: past, minutes: 15 })).toBe(null);
      expect(sdrService.addScheduleEntry({ startUtc: 'not-a-date', minutes: 15 })).toBe(null);
      const vfo = sdrService.getActiveVfo();
      const soon = new Date(Date.now() + 600000).toISOString();
      const later = new Date(Date.now() + 1200000).toISOString();
      const second = sdrService.addScheduleEntry({ startUtc: later, minutes: 30 });
      const first = sdrService.addScheduleEntry({ startUtc: soon, minutes: 15 });
      expect(first.freqHz).toBe(vfo.freqHz);
      expect(first.mode).toBe(vfo.mode);
      expect(sdrService.nextScheduleEntry().id).toBe(first.id);
      sdrService.removeScheduleEntry(first.id);
      expect(sdrService.nextScheduleEntry().id).toBe(second.id);
      sdrService.removeScheduleEntry(second.id);
      expect(sdrService.nextScheduleEntry()).toBe(null);
    } finally {
      restore();
    }
  });
});

describe('ids that cannot collide', () => {
  const saved = {
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
    recordings: sdrService.recordings.map(r => ({ ...r })),
    markers: sdrService.markers.map(m => ({ ...m })),
    settings: { ...sdrService.settings },
    profileKey: sdrService.profileKey,
  };
  afterEach(() => {
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
    sdrService.recordings = saved.recordings.map(r => ({ ...r }));
    sdrService.markers = saved.markers.map(m => ({ ...m }));
    sdrService.settings = { ...saved.settings };
    sdrService.profileKey = saved.profileKey;
    vi.restoreAllMocks();
  });

  it('2000 bookmarks imported in the same millisecond get 2000 distinct ids', () => {
    // The old `bm-${Date.now()}-${random}` collides exactly here.
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    sdrService.profileKey = null;
    const entries = Array.from({ length: 2000 }, (_, i) => ({ freqHz: 100_000_000 + i * 1000, name: `S${i}` }));
    sdrService.bookmarks = [];
    expect(sdrService.importBookmarks(entries)).toEqual({ added: 2000, replaced: 0, skipped: 0, folded: 0, scenesFull: 0 });
    expect(new Set(sdrService.bookmarks.map(b => b.id)).size).toBe(2000);
  });

  it('bookmarks, recordings, markers and schedule entries all take random UUIDs', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const twice = make => [make(), make()].map(entry => entry.id);
    const ids = [
      ...twice(() => sdrService.addBookmark({ freqHz: 7100000, name: 'x' })),
      ...twice(() => sdrService.addRecording({ fileName: 'a.wav', format: 'WAV' })),
      ...twice(() => sdrService.addMarker({ type: 'marker', freqHz: 7100000 })),
      ...twice(() => sdrService.addScheduleEntry({ startUtc: new Date(Date.now() + 600000).toISOString(), minutes: 15 })),
    ];
    for (const id of ids) expect(id).toMatch(uuid);
    expect(new Set(ids).size).toBe(ids.length);
    sdrService.recordingEngine.disarmSchedule();
  });
});

describe('scheduled recordings', () => {
  const saved = {
    settings: { ...sdrService.settings },
    profiles: JSON.parse(JSON.stringify(sdrService.profiles)),
    profileKey: sdrService.profileKey,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    status: sdrService.status,
    radio: sdrService.radio,
    captureCenterHz: sdrService.captureCenterHz,
  };
  afterEach(() => {
    sdrService.recordingEngine.disarmSchedule();
    sdrService.captureCenterHz = saved.captureCenterHz;
    sdrService.settings = { ...saved.settings };
    sdrService.profiles = JSON.parse(JSON.stringify(saved.profiles));
    sdrService.profileKey = saved.profileKey;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.activeVfoId;
    sdrService.status = saved.status;
    sdrService.radio = saved.radio;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const STICK = { vendorId: 7, productId: 7, serialNumber: 'SCHED' };
  const KEY = '7:7:SCHED';
  const entry = (startMs, minutes = 15, extra = {}) => ({
    id: `e-${startMs}`, startUtc: new Date(startMs).toISOString(), minutes, freqHz: 100000000, mode: 'wfm', ...extra,
  });

  // A stick that streams, as far as the scheduler can tell.
  function live() {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = {
      getSampleRate: () => 2400000,
      getFrequency: () => 145500000,
      setFrequency: async f => f,
      setDirectSamplingMethod: async () => {},
      isBiasTeeEnabled: () => false,
      getDevice: () => null,
    };
  }

  it('the next entry is one whose END is still ahead, so a window already open counts', () => {
    const now = Date.now();
    sdrService.settings = { ...sdrService.settings, schedule: [entry(now + 3600000), entry(now - 5 * 60000, 15)] };
    expect(sdrService.nextScheduleEntry().id).toBe(`e-${now - 5 * 60000}`);
  });

  it('loadProfile arms the stored schedule (a reload or reconnect no longer forgets it)', () => {
    const arm = vi.spyOn(sdrService.recordingEngine, 'armSchedule');
    const start = Date.now() + 3600000;
    sdrService.profiles.sticks[KEY] = { schedule: [entry(start)] };
    sdrService.loadProfile(STICK);
    expect(arm).toHaveBeenCalledTimes(1);
    expect(arm.mock.calls[0][0].id).toBe(`e-${start}`);
  });

  it('a stored entry inside its window fires at once and records the minutes LEFT', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    live();
    const startRecording = vi.spyOn(sdrService, 'startRecording').mockResolvedValue({ ok: true });
    const start = Date.now() - 5 * 60000;
    sdrService.profiles.sticks[KEY] = { schedule: [entry(start, 15)] };
    sdrService.loadProfile(STICK);
    live(); // loadProfile reset nothing of the stream; keep the stub
    await vi.advanceTimersByTimeAsync(0);
    // The fire tunes first (a recenter awaits the USB constants module).
    await vi.waitFor(() => expect(startRecording).toHaveBeenCalledTimes(1));
    expect(startRecording.mock.calls[0][0].stopAfterMin).toBeCloseTo(10, 5);
    expect(sdrService.settings.schedule).toEqual([]);
  });

  it('a fired entry tunes the active VFO to ITS frequency and mode before recording', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    live();
    const vfo = sdrService.getActiveVfo();
    vfo.freqHz = 145500000;
    vfo.mode = 'nfm';
    let seen = null;
    vi.spyOn(sdrService, 'startRecording').mockImplementation(async () => {
      const active = sdrService.getActiveVfo();
      seen = { freqHz: active.freqHz, mode: active.mode };
      return { ok: true };
    });
    sdrService.settings = { ...sdrService.settings, schedule: [] };
    const planned = sdrService.addScheduleEntry({ startUtc: new Date(Date.now() + 60000).toISOString(), minutes: 5 });
    // A retune after planning must not rewrite what the entry records.
    await sdrService.tune(vfo.id, 433920000);
    sdrService.settings.schedule = sdrService.settings.schedule.map(e => (e.id === planned.id ? { ...e, freqHz: 100000000, mode: 'wfm' } : e));
    sdrService.rearmSchedule();
    await vi.advanceTimersByTimeAsync(60000);
    expect(seen).toEqual({ freqHz: 100000000, mode: 'wfm' });
  });

  it('a fire whose frequency the stick refuses records nothing and says why', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    live();
    sdrService.radio.setFrequency = async () => { throw new Error('out of range'); };
    const vfo = sdrService.getActiveVfo();
    vfo.tuningMode = 'centre';
    vfo.freqHz = 145500000;
    vfo.mode = 'nfm';
    vfo.bandwidth = 12500;
    const startRecording = vi.spyOn(sdrService, 'startRecording').mockResolvedValue({ ok: true });
    const missed = vi.fn();
    // The bus SdrService emits on: imported with the file, not here (a case
    // that resets the module registry would hand a dynamic import a fresh
    // bus nobody emits on).
    eventBus.on('sdrRecordingAutoStopped', missed);
    try {
      sdrService.settings = { ...sdrService.settings, schedule: [entry(Date.now() + 1000, 5, { freqHz: 7100000 })] };
      sdrService.rearmSchedule();
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => expect(missed).toHaveBeenCalledWith('tuneFailed'));
    } finally {
      eventBus.off('sdrRecordingAutoStopped', missed);
    }
    expect(startRecording).not.toHaveBeenCalled();
    // The VFO goes back to where the user had it.
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 145500000, mode: 'nfm', bandwidth: 12500 });
  });

  it('a stored entry whose window has passed expires at load and never records', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    live();
    const startRecording = vi.spyOn(sdrService, 'startRecording').mockResolvedValue({ ok: true });
    const start = Date.now() - 20 * 60000;
    sdrService.profiles.sticks[KEY] = { schedule: [entry(start, 15)] };
    sdrService.loadProfile(STICK);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sdrService.settings.schedule).toEqual([]);
    expect(startRecording).not.toHaveBeenCalled();
  });

  // Analytics: `recording` is the person using Record, not a schedule firing,
  // and never a refused start. The real startRecording runs; only the file
  // engine under it is stubbed.
  describe('the recording feature word (analytics)', () => {
    const heard = () => {
      const seen = [];
      const handler = name => seen.push(name);
      eventBus.on('sdrFeature', handler);
      return { seen, off: () => eventBus.off('sdrFeature', handler) };
    };
    const quietEngine = result => vi.spyOn(sdrService, 'startEngineRecording').mockResolvedValue(result);

    it('a manual start says "recording"; a refused one says nothing', async () => {
      live();
      const words = heard();
      try {
        quietEngine({ ok: false, reason: 'writeError' });
        expect(await sdrService.startRecording()).toEqual({ ok: false, reason: 'writeError' });
        sdrService.status = SDR_STATUS.IDLE;
        expect(await sdrService.startRecording()).toEqual({ ok: false, reason: 'notRunning' });
        expect(words.seen).toEqual([]);
        live();
        sdrService.startEngineRecording.mockResolvedValue({ ok: true });
        expect(await sdrService.startRecording()).toEqual({ ok: true });
        expect(words.seen).toEqual(['recording']);
      } finally {
        words.off();
      }
    });

    it('a scheduled start that really records is not the person using it', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      live();
      const words = heard();
      const engine = quietEngine({ ok: true });
      try {
        const start = Date.now() + 1000;
        sdrService.settings = { ...sdrService.settings, schedule: [entry(start, 5)] };
        sdrService.rearmSchedule();
        await vi.advanceTimersByTimeAsync(1000);
        await vi.waitFor(() => expect(engine).toHaveBeenCalledTimes(1));
        expect(engine.mock.calls[0][0].stopAfterMin).toBeGreaterThan(0);
        expect(words.seen).toEqual([]);
      } finally {
        words.off();
      }
    });
  });

  it('a fire that lands while the stick is still starting waits for it instead of missing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    sdrService.status = SDR_STATUS.STARTING;
    const startRecording = vi.spyOn(sdrService, 'startRecording').mockResolvedValue({ ok: true });
    const start = Date.now() - 60000;
    sdrService.profiles.sticks[KEY] = { schedule: [entry(start, 15)] };
    sdrService.loadProfile(STICK);
    await vi.advanceTimersByTimeAsync(0);
    expect(startRecording).not.toHaveBeenCalled();
    expect(sdrService.settings.schedule).toHaveLength(1);
  });
});

describe('stored bookmarks with repeated ids (from older versions)', () => {
  it('keep the first id and give every repeat a new one', async () => {
    vi.resetModules();
    const dup = { id: 'bm-1-1', freqHz: 7100000, name: 'A' };
    localStorage.setItem('ats-mini-sdr-settings', JSON.stringify({
      sticks: {},
      bookmarks: [dup, { ...dup, freqHz: 7200000, name: 'B' }, { ...dup, freqHz: 7300000, name: 'C' }],
    }));
    const { default: fresh } = await import('@/sdr/SdrService');
    const ids = fresh.bookmarks.map(b => b.id);
    expect(ids[0]).toBe('bm-1-1');
    expect(new Set(ids).size).toBe(3);
    expect(fresh.bookmarks.map(b => b.name)).toEqual(['A', 'B', 'C']);
  });
});
