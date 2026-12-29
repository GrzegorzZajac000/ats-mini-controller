// App code (not a port). The IQ file session in SdrService: openIqFile beside
// connect (single flight, STARTING first, never RUNNING over a dead file),
// a stick session ended as Disconnect ends it, the refusals, a Disconnect
// or a family switch during the open, a file that can no longer be read
// (the lost state with no Reconnect), the identity of both drivers, and
// capabilities that keep one reference across snapshots. The file driver's
// heavy half is the fake (tests/unit/helpers/fakeIqSource.js); the catalog
// entry and the light capabilities are the real ones. The stick is the
// service tests' fake Radio (tests/unit/helpers/fakeSdrRadio.js).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import config from '@/const/config';

const ctl = vi.hoisted(() => ({}));
vi.mock('@/sdr/sources/file/load.js', async () => {
  const { fakeFileDriverModule } = await import('./helpers/fakeIqSource.js');
  return fakeFileDriverModule(ctl, await vi.importActual('@/sdr/sources/file/load.js'));
});
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { fileDriverControl, fileProbe } = await import('./helpers/fakeIqSource.js');
const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
const { SourceError } = await import('@/sdr/sources/sourceErrors.js');
const { default: connectionService } = await import('@/services/ConnectionService');
const { switchDeviceFamily } = await import('@/shell/deviceFamily');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'FILE-S1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });

function listen(...events) {
  const seen = Object.fromEntries(events.map(e => [e, []]));
  const handlers = events.map(e => [e, payload => seen[e].push(payload)]);
  for (const [e, h] of handlers) eventBus.on(e, h);
  return { seen, off: () => { for (const [e, h] of handlers) eventBus.off(e, h); } };
}

beforeEach(() => {
  Object.assign(ctl, fileDriverControl());
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  ctl.startGate = null;
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.recordingEngine.disarmSchedule();
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('openIqFile: single flight, STARTING first, RUNNING after', () => {
  it('goes STARTING before any wait and RUNNING once the file streams; a second call gets the same open', async () => {
    const statuses = listen('sdrStatus');
    const first = sdrService.openIqFile(fileProbe());
    expect(sdrService.status).toBe(SDR_STATUS.STARTING);
    const second = sdrService.openIqFile(fileProbe({ name: 'other.wav' }));
    expect(second).toBe(first);
    // A connect() meanwhile is this open, as a boolean.
    const joined = sdrService.connect({ ...STICK });
    expect(await first).toEqual({ ok: true });
    expect(await joined).toBe(true);
    statuses.off();
    expect(statuses.seen.sdrStatus.map(s => s.status)).toEqual([SDR_STATUS.STARTING, SDR_STATUS.RUNNING]);
    expect(ctl.created).toHaveLength(1);
    expect(radios).toHaveLength(0);
    expect(sdrService.radio).toBe(ctl.sources[0]);
    expect(sdrService.captureCenterHz).toBe(145_000_000);
  });

  it('an open while a stick connects is busy; the stick connect goes on', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const stickConnect = sdrService.connect({ ...STICK });
    // The fake Radio starts at once; hold the connect at its audio step.
    sdrService.ensureAudio.mockImplementationOnce(() => gate);
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: false, reason: 'busy' });
    release();
    expect(await stickConnect).toBe(true);
    expect(sdrService.isFileSession()).toBe(false);
  });

  it('the profile is flushed and the stick released before the file opens (stick → file), and back (file → stick)', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const stick = radios.at(-1);
    sdrService.setVolume(37);
    const order = [];
    const original = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function record(key, value) {
      order.push(['setItem', key]);
      return original.call(this, key, value);
    });
    const stop = stick.stop.bind(stick);
    stick.stop = async () => { order.push(['stickStop']); return stop(); };
    ctl.startGate = async () => { order.push(['fileStart']); };
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    setItem.mockRestore();
    expect(order.map(([name]) => name)).toEqual(['stickStop', 'setItem', 'fileStart']);
    expect(order[1][1]).toBe(config.sdr.settingsStorageKey);
    expect(sdrService.profileKey).toBeNull();
    // File → stick: the file closes, the stick's own profile loads.
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(ctl.sources[0].isRunning()).toBe(false);
    expect(sdrService.isFileSession()).toBe(false);
    expect(sdrService.settings.volume).toBe(37);
    expect(sdrService.deviceInfo.driverId).toBe('rtlsdr');
  });
});

describe('openIqFile refusals', () => {
  it('refuses while a capture records, and under the filter measurement, before anything moves', async () => {
    const active = vi.spyOn(sdrService.recordingEngine, 'active', 'get').mockReturnValue(true);
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: false, reason: 'recording' });
    active.mockRestore();
    sdrService.exclusive = { kind: 'filter-measure' };
    try {
      expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: false, reason: 'busy' });
    } finally {
      sdrService.exclusive = null;
    }
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(ctl.created).toHaveLength(0);
  });

  it('refuses a rate outside 48 kS/s … 3.2 MS/s, a missing centre and an unknown datatype as invalid', async () => {
    for (const probe of [
      fileProbe({ sampleRate: 47_999 }),
      fileProbe({ sampleRate: 3_200_001 }),
      fileProbe({ centreHz: null }),
      fileProbe({ container: 'raw', sampleFormat: null }),
    ]) {
      expect(await sdrService.openIqFile(probe)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    // What the dialog typed fills the gaps (and a typed centre is no guess).
    expect(await sdrService.openIqFile(fileProbe({ centreHz: null, centreApprox: true }), { centreHz: 98_800_000 })).toEqual({ ok: true });
    expect(sdrService.deviceInfo.file).toMatchObject({ centreHz: 98_800_000, centreApprox: false });
  });
});

describe('Disconnect, a read failure and the family switch', () => {
  it('Disconnect during the open ends IDLE with nothing left', async () => {
    let release;
    ctl.startGate = () => new Promise(resolve => { release = resolve; });
    const open = sdrService.openIqFile(fileProbe());
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const closing = sdrService.disconnect();
    release();
    await closing;
    expect(await open).toEqual({ ok: false, reason: 'cancelled' });
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(sdrService.radio).toBeNull();
    expect(sdrService.deviceInfo).toBeNull();
    expect(sdrService.isFileSession()).toBe(false);
    expect(sdrService.getPlaybackState()).toBeNull();
    expect(sdrService.driver.id).toBe('rtlsdr');
    expect(ctl.sources[0].isRunning()).toBe(false);
  });

  it('a read error while STARTING fails the open as a transfer error, not a loss', async () => {
    ctl.startGate = async source => {
      source.emitRadio({ type: 'error', error: Object.assign(new SourceError('transfer', 'read failed'), { detail: 'unreadable' }) });
    };
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: false, reason: 'failed' });
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    expect(sdrService.error.code).toBe('transfer');
    expect(sdrService.radio).toBeNull();
  });

  it('a read failure while RUNNING is the lost state with its time, and no Reconnect', async () => {
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    const playback = listen('sdrPlayback');
    ctl.sources[0].failRead();
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    expect(sdrService.error).toMatchObject({ code: 'lost', recordingSaved: false });
    expect(Number.isFinite(Date.parse(sdrService.error.at))).toBe(true);
    await vi.waitFor(() => expect(sdrService.radio).toBeNull());
    expect(sdrService.isFileSession()).toBe(true);
    expect(sdrService.deviceInfo.driverId).toBe('iqfile');
    expect(sdrService.getPlaybackState()).toBeNull();
    expect(playback.seen.sdrPlayback.at(-1)).toBeNull();
    playback.off();
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'unsupported' });
    // Close the file: back to IDLE and the stick's driver.
    await sdrService.disconnect();
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(sdrService.isFileSession()).toBe(false);
    expect(sdrService.driver.id).toBe('rtlsdr');
  });

  it('the switch to the ATS family closes the file', async () => {
    connectionService.setProfile('rtlsdr', { silent: true });
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    expect(await switchDeviceFamily('ats')).toBe(true);
    await vi.waitFor(() => expect(sdrService.status).toBe(SDR_STATUS.IDLE));
    expect(sdrService.isFileSession()).toBe(false);
    expect(ctl.sources[0].isRunning()).toBe(false);
  });
});

describe('identity and capabilities', () => {
  it('a file session names the file and what it plays; a stick names its driver', async () => {
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    expect(sdrService.deviceInfo).toEqual({
      driverId: 'iqfile',
      label: 'capture.wav',
      file: {
        container: 'wav',
        sampleFormat: 'cs16',
        sampleRate: 1_024_000,
        centreHz: 145_000_000,
        centreApprox: false,
        startedAt: '2026-10-24T10:00:00.000Z',
        durationSec: 10,
        sizeBytes: 40_960_100,
      },
    });
    await sdrService.disconnect();
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(sdrService.deviceInfo).toMatchObject({ driverId: 'rtlsdr', label: 'Blog V4' });
    // Memory only: the paired list stores no driver.
    expect(JSON.parse(localStorage.getItem(config.sdr.pairedStorageKey)).sticks[0]).not.toHaveProperty('driverId');
  });

  it('capabilities are the file\'s, frozen, and the same object in every snapshot', async () => {
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    const a = sdrService.snapshotSettings().capabilities;
    sdrService.setVolume(40);
    const b = sdrService.snapshotSettings().capabilities;
    expect(b).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(a).toMatchObject({
      driverId: 'iqfile', transport: 'file', tunable: false, sampleRates: [1_024_000],
      ranges: [{ fromHz: 144_488_000, toHz: 145_512_000 }], playback: { seek: true, loop: true },
    });
    expect(sdrService.capabilities).toBe(a);
  });
});

describe('probeIqFile and openRecordingAsSource', () => {
  it('probes through the catalog\'s file driver, passing the engine\'s known metadata', async () => {
    const files = [new File([new Uint8Array(8)], 'a.wav')];
    ctl.probeResult = { ok: false, reason: 'notIq' };
    expect(await sdrService.probeIqFile(files)).toEqual({ ok: false, reason: 'notIq' });
    expect(ctl.probeCalls.at(-1)).toEqual([files, { known: undefined }]);
  });

  it('opens one of our own rows with no dialog: the probe gets the row\'s known facts', async () => {
    const known = { container: 'wav', sampleFormat: 'cu8', sampleRate: 1_024_000, centreHz: 145_000_000, startedAt: '2026-10-24T09:00:00.000Z' };
    const files = [new File([new Uint8Array(8)], '145500000_NFM_20261024T090000Z.wav')];
    vi.spyOn(sdrService.recordingEngine, 'finishedSource').mockResolvedValue({ files, known });
    ctl.probeResult = { ok: true, probe: fileProbe({ name: files[0].name, sampleFormat: 'cu8', startedAt: known.startedAt }) };
    expect(await sdrService.openRecordingAsSource('rec-1')).toEqual({ ok: true });
    expect(ctl.probeCalls.at(-1)).toEqual([files, { known }]);
    expect(sdrService.deviceInfo.label).toBe(files[0].name);
    await sdrService.disconnect();
    sdrService.recordingEngine.finishedSource.mockResolvedValue(null);
    expect(await sdrService.openRecordingAsSource('gone')).toEqual({ ok: false, reason: 'failed' });
    sdrService.recordingEngine.finishedSource.mockResolvedValue({ files, known });
    ctl.probeResult = { ok: false, reason: 'unreadable' };
    expect(await sdrService.openRecordingAsSource('rec-1')).toEqual({ ok: false, reason: 'failed', probeReason: 'unreadable' });
  });
});

describe('integration: the file driver\'s own parsers and source', () => {
  it('a WAV with our comment opens centred, streams, and closes', async () => {
    const { wavBytes, ourComment, fileOf } = await import('./helpers/iqFileFixtures.js');
    ctl.real = true;
    const startedAt = '2026-10-24T08:00:00.000Z';
    const bytes = wavBytes({
      format: 'cs16', rate: 48_000, frames: 48_000,
      comment: ourComment({ centreHz: 145_000_000, format: 'cs16', startedAt }),
    });
    const probed = await sdrService.probeIqFile([fileOf(bytes, 'ours.wav')]);
    expect(probed.ok).toBe(true);
    expect(probed.probe).toMatchObject({ container: 'wav', sampleFormat: 'cs16', sampleRate: 48_000, centreHz: 145_000_000, centreApprox: false });
    const blocks = [];
    expect(await sdrService.openIqFile(probed.probe)).toEqual({ ok: true });
    sdrService.radio.addEventListener('radio', event => { if (event.detail.type === 'samples') blocks.push(event.detail.I.length); });
    expect(sdrService.deviceInfo).toMatchObject({ driverId: 'iqfile', label: 'ours.wav', file: { centreHz: 145_000_000, sampleRate: 48_000, startedAt } });
    expect(sdrService.capabilities).toMatchObject({ driverId: 'iqfile', tunable: false, ranges: [{ fromHz: 144_976_000, toHz: 145_024_000 }] });
    await vi.waitFor(() => expect(blocks.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(sdrService.getPlaybackState()).toMatchObject({ playing: true, durationSec: 1 });
    await sdrService.disconnect();
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(ctl.sources[0].isRunning()).toBe(false);
  });
});

// Analytics: `iq_file` goes on the bus once a file is open and streaming;
// a refused or failed open says nothing.
describe('the IQ-file feature word (analytics)', () => {
  it('an open that streams says it; a refused open does not', async () => {
    const heard = listen('sdrFeature');
    try {
      const active = vi.spyOn(sdrService.recordingEngine, 'active', 'get').mockReturnValue(true);
      expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: false, reason: 'recording' });
      active.mockRestore();
      expect(heard.seen.sdrFeature).toEqual([]);
      expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
      expect(heard.seen.sdrFeature).toEqual(['iq_file']);
    } finally {
      heard.off();
    }
  });
});
