import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

// The engine's Radio, faked at the module SdrService imports on connect
// (tests/unit/helpers/fakeSdrRadio.js): what the service hands it, in order,
// and a way to fire its events.
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios: radioList, Radio: FakeRadio } = await import('./helpers/fakeSdrRadio.js');
const radios = { list: radioList };
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'LOSS', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const KEY = '3034:10296:LOSS';

// A folder whose files keep every write (a positioned write is the header
// rewrite), like the File System Access API's writable streams.
function fakeFolder({ headerGate = null } = {}) {
  const files = new Map();
  return {
    files,
    name: 'captures',
    removeEntry: async name => { files.delete(name); },
    getFileHandle: async (name, options = {}) => {
      if (!files.has(name)) {
        if (!options.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
        const file = { writes: [], closed: false };
        file.handle = {
          createWritable: async () => ({
            write: async chunk => {
              // The final header (a position-0 write) can be held open.
              if (headerGate && chunk?.position === 0 && file.writes.length > 0) await headerGate;
              file.writes.push(chunk);
            },
            close: async () => { file.closed = true; },
          }),
        };
        files.set(name, file);
      }
      return files.get(name).handle;
    },
  };
}
const payloadBytes = file => file.writes
  .filter(chunk => chunk && typeof chunk === 'object' && chunk.position === undefined)
  .reduce((sum, chunk) => sum + chunk.data.length, 0);
const lastHeader = file => file.writes.filter(chunk => chunk?.position === 0).at(-1).data;
const u32 = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, true);
// The offset of the 'data' chunk's size field: the RIFF chunks walked from 12, each padded to even.
function dataSizeAt(header) {
  const id = at => String.fromCharCode(...header.subarray(at, at + 4));
  let at = 12;
  while (at + 8 <= header.length && id(at) !== 'data') at += 8 + u32(header, at + 4) + (u32(header, at + 4) % 2);
  return at + 4;
}
const block = n => ({ type: 'samples', I: new Float32Array(n).fill(0.1), Q: new Float32Array(n).fill(-0.1) });

beforeEach(() => {
  radioList.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  // Each case starts from a stick never seen (the profile carries names,
  // modes and plans from case to case otherwise).
  sdrService.profiles.sticks = {};
  sdrService.recordingFolder = null;
  sdrService.recordingEngine.disarmSchedule();
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('connect hands the HF upconverter choice to the radio', () => {
  it('before start, on for hfMode auto and off otherwise', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const first = radios.list.at(-1).log;
    expect(first.findIndex(([n]) => n === 'setHfUpconverter')).toBeLessThan(first.findIndex(([n]) => n === 'start'));
    expect(first.find(([n]) => n === 'setHfUpconverter')).toEqual(['setHfUpconverter', true, false]);
    await sdrService.disconnect();
    sdrService.profiles.sticks[KEY] = { ...sdrService.profiles.sticks[KEY], hfMode: 'converter', converterOffsetMhz: -125 };
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(radios.list.at(-1).log.find(([n]) => n === 'setHfUpconverter')).toEqual(['setHfUpconverter', false, false]);
  });
});

describe('the USB stream lost during an IQ recording', () => {
  it('finalises the file (header = frames written), drops the radio, and a reconnect starts clean', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const dead = radios.list.at(-1);
    const folder = fakeFolder();
    sdrService.recordingFolder = folder;
    sdrService.setRecordMode('iq');
    sdrService.setIqFormat('wav-u8');
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    dead.emit(block(4096));
    dead.emit(block(4096));
    dead.emit({ type: 'error', error: Object.assign(new Error('transfer failed'), { type: 'UsbTransferError' }) });
    await vi.waitFor(() => expect(sdrService.recordings.at(-1).status).toBe('done'));
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    expect(sdrService.error.code).toBe('lost');
    expect(sdrService.radio).toBeNull();
    expect(sdrService.recordingEngine.active).toBeFalsy();
    const [file] = folder.files.values();
    expect(file.closed).toBe(true);
    // wav-u8: 2 bytes per frame, 8192 frames. The header names its centre
    // (LIST/INFO/ICMT before 'data'), so the data chunk is found by
    // walking the chunks; RIFF size = everything after its own 8 bytes.
    expect(payloadBytes(file)).toBe(8192 * 2);
    const header = lastHeader(file);
    expect(u32(header, dataSizeAt(header))).toBe(8192 * 2);
    expect(u32(header, 4)).toBe(header.length - 8 + 8192 * 2);
    // The dead radio's 'stopped' (and any late block) changes nothing.
    dead.emit({ type: 'stopped' });
    dead.emit(block(4096));
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);

    // Reconnect from the lost state: a NEW radio, a clean start.
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(radios.list).toHaveLength(2);
    expect(sdrService.radio).toBe(radios.list[1]);
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const bytesBefore = [...folder.files.values()].map(payloadBytes);
    // The old radio's late samples reach nothing of the new session.
    dead.emit(block(4096));
    expect([...folder.files.values()].map(payloadBytes)).toEqual(bytesBefore);
    radios.list[1].emit(block(1024));
    expect([...folder.files.values()].map(payloadBytes).at(-1)).toBe(bytesBefore.at(-1) + 1024 * 2);
  });
});

describe('a reconnect while the lost stream is still finalising', () => {
  it('waits for the clean-up, then the new session has its channels and processes samples', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const dead = radios.list.at(-1);
    let release;
    const folder = fakeFolder({ headerGate: new Promise(resolve => { release = resolve; }) });
    sdrService.recordingFolder = folder;
    sdrService.setRecordMode('iq');
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    dead.emit(block(1024));
    dead.emit({ type: 'error', error: new Error('gone') });
    // The finalise is held open; the user reconnects meanwhile.
    const reconnect = sdrService.connect({ ...STICK });
    await new Promise(resolve => { setTimeout(resolve, 20); });
    expect(radios.list).toHaveLength(1); // still waiting for the clean-up
    release();
    expect(await reconnect).toBe(true);
    await vi.waitFor(() => expect(sdrService.recordings.at(-1).status).toBe('done'));
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
    expect(sdrService.radio).toBe(radios.list[1]);
    expect(sdrService.channels.size).toBe(sdrService.vfos.length);
    const channel = sdrService.channels.get(sdrService.getActiveVfo().id);
    const process = vi.spyOn(channel, 'process');
    radios.list[1].emit(block(1024));
    expect(process).toHaveBeenCalledTimes(1);
  });
});

describe('a stream that dies while connect still awaits', () => {
  it('ends the connect as an error, never RUNNING over a dead radio', async () => {
    sdrService.ensureAudio.mockImplementation(async () => {
      radios.list.at(-1).emit({ type: 'error', error: Object.assign(new Error('pipe'), { type: 'UsbTransferError' }) });
    });
    expect(await sdrService.connect({ ...STICK })).toBe(false);
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    expect(sdrService.radio).toBeNull();
  });

  it('a stop reported while connecting ends it the same way', async () => {
    sdrService.ensureAudio.mockImplementation(async () => {
      const radio = radios.list.at(-1);
      radio.running = false;
      radio.emit({ type: 'stopped' });
    });
    expect(await sdrService.connect({ ...STICK })).toBe(false);
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
  });
});

describe('a connect the stored HF path cannot centre', () => {
  it('starts at the lowest centre it reaches and announces it for the toast', async () => {
    const { default: eventBus } = await import('@/class/EventBus');
    const announced = vi.fn();
    eventBus.on('sdrHfRecentred', announced);
    sdrService.profiles.sticks[KEY] = {
      hfMode: 'off',
      converterOffsetMhz: 0,
      vfos: [{ id: 'A', freqHz: 7100000, mode: 'usb' }],
      activeVfoId: 'A',
    };
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    eventBus.off('sdrHfRecentred', announced);
    expect(radios.list.at(-1).options.frequency).toBe(24000000);
    expect(sdrService.captureCenterHz).toBe(24000000);
    expect(sdrService.getActiveVfo().freqHz).toBe(7100000);
    expect(announced).toHaveBeenCalledWith({ centerHz: 24000000 });
  });
});

describe('the recordings list shows the name the engine really wrote', () => {
  it('a name already taken in the folder gets " (2)", and the row says so', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const folder = fakeFolder();
    sdrService.recordingFolder = folder;
    sdrService.setRecordMode('iq');
    sdrService.setIqFormat('wav-u8');
    sdrService.setNameTemplate('cap');
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    await sdrService.stopRecording(sdrService.recordings.at(-1).id);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    expect([...folder.files.keys()]).toEqual(['cap.wav', 'cap (2).wav']);
    expect(sdrService.recordings.slice(-2).map(r => r.fileName)).toEqual(['cap.wav', 'cap (2).wav']);
  });
});

describe('a schedule saved, the page reloaded before its start', () => {
  it('fires at the stored wall-clock time on the reconnected stick and records the stored frequency and mode', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const start = Date.now() + 120000;
    // What the page before the reload persisted for this stick.
    sdrService.profiles.sticks[KEY] = {
      ...sdrService.profiles.sticks[KEY],
      hfMode: 'auto',
      converterOffsetMhz: 0,
      recordMode: 'audio',
      schedule: [{ id: 'planned', startUtc: new Date(start).toISOString(), minutes: 5, freqHz: 100000000, mode: 'wfm' }],
    };
    const begin = vi.spyOn(sdrService.recordingEngine, 'start');
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    await vi.advanceTimersByTimeAsync(119000);
    expect(begin).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    expect(begin.mock.calls[0][0].fileBase).toMatch(/^100000000_WFM_/);
    expect(begin.mock.calls[0][0].stopAfterMin).toBeCloseTo(5, 5);
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 100000000, mode: 'wfm' });
    expect(sdrService.settings.schedule).toEqual([]);
  });

  it('an entry already inside its window when the stick connects fires once the stick runs, for the minutes left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    sdrService.profiles.sticks[KEY] = {
      ...sdrService.profiles.sticks[KEY],
      recordMode: 'audio',
      schedule: [{ id: 'open', startUtc: new Date(Date.now() - 60000).toISOString(), minutes: 5, freqHz: 99000000, mode: 'wfm' }],
    };
    const begin = vi.spyOn(sdrService.recordingEngine, 'start');
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    expect(begin.mock.calls[0][0].stopAfterMin).toBeCloseTo(4, 5);
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 99000000, mode: 'wfm' });
  });
});

describe('the lost state says when, and whether a capture was saved', () => {
  it('stamps the loss time and the recording flag, keeps the stick identity and blanks the meters', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-14T12:44:10Z'));
    const levels = [];
    const onLevels = next => levels.push(next);
    eventBus.on('sdrLevels', onLevels);
    try {
      expect(await sdrService.connect({ ...STICK })).toBe(true);
      radios.list.at(-1).emit({ type: 'error', error: Object.assign(new Error('gone'), { type: 'UsbTransferError' }) });
      expect(sdrService.error).toMatchObject({ code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: false });
      await vi.waitFor(() => expect(sdrService.streamLoss).toBeNull());
      expect(levels.at(-1)).toEqual({});
      expect(sdrService.deviceInfo).toMatchObject({ serialNumber: 'LOSS', vendorId: 0x0bda });
    } finally {
      eventBus.off('sdrLevels', onLevels);
    }
  });

  it('says a capture was saved when one was running', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.recordingFolder = fakeFolder();
    sdrService.setRecordMode('iq');
    sdrService.setIqFormat('wav-u8');
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    expect(sdrService.error).toMatchObject({ code: 'lost', recordingSaved: true });
  });

  it('the meters go idle in the synchronous part, before the finalise awaits anything', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    let release;
    sdrService.recordingFolder = fakeFolder({ headerGate: new Promise(resolve => { release = resolve; }) });
    sdrService.setRecordMode('iq');
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    radios.list.at(-1).emit(block(1024));
    const levels = [];
    const onLevels = next => levels.push(next);
    eventBus.on('sdrLevels', onLevels);
    try {
      radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
      expect(levels).toEqual([{}]); // the header write is still held open
      expect(sdrService.streamLoss).not.toBeNull();
    } finally {
      eventBus.off('sdrLevels', onLevels);
      release();
    }
    await vi.waitFor(() => expect(sdrService.streamLoss).toBeNull());
  });

  it('reconnectLost opens the same stick without the picker, or says it is not plugged in', async () => {
    const plugged = [];
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => plugged }, configurable: true });
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'notPlugged' });
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    plugged.push({ ...STICK });
    const [a, b] = [sdrService.reconnectLost(), sdrService.reconnectLost()];
    expect(await a).toEqual({ ok: true });
    expect(await b).toEqual({ ok: true });
    expect(radios.list).toHaveLength(2);
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'notLost' });
  });

  it('reconnectLost picks the lost stick among others, never a different one', async () => {
    const other = { ...STICK, serialNumber: 'OTHER' };
    const plugged = [other];
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => plugged }, configurable: true });
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'notPlugged' });
    const same = { ...STICK };
    plugged.push(same);
    expect(await sdrService.reconnectLost()).toEqual({ ok: true });
    expect(radios.list.at(-1).device).toBe(same);
  });

  it('a stick without a serial number: the one granted stick of that type, and not when there are two', async () => {
    const bare = { ...STICK, serialNumber: undefined };
    const plugged = [];
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => plugged }, configurable: true });
    expect(await sdrService.connect({ ...bare })).toBe(true);
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    plugged.push({ ...bare }, { ...bare });
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'notPlugged' });
    plugged.pop();
    expect(await sdrService.reconnectLost()).toEqual({ ok: true });
    expect(radios.list.at(-1).device).toBe(plugged[0]);
  });

  it('a stick that fails to open again is "failed", and the error says why', async () => {
    const plugged = [{ ...STICK }];
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => plugged }, configurable: true });
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    sdrService.ensureAudio.mockRejectedValueOnce(Object.assign(new Error('claim failed'), { type: 'DeviceBusy' }));
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'failed' });
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    expect(sdrService.error.code).not.toBe('lost');
  });

  it('refuses outside the lost state, and does not open the stick when Disconnect came first', async () => {
    const plugged = [{ ...STICK }];
    let lookups = 0;
    Object.defineProperty(navigator, 'usb', {
      value: { getDevices: async () => { lookups++; return plugged; } },
      configurable: true,
    });
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'notLost' }); // idle
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'notLost' }); // running
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    const pending = sdrService.reconnectLost();
    await sdrService.disconnect();
    expect(await pending).toEqual({ ok: false, reason: 'notLost' });
    expect(radios.list).toHaveLength(1);
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(lookups).toBeLessThanOrEqual(1);
  });
});

describe('Reconnect in the mode the stick ran in, its outcomes, and a start the loss overtook', () => {
  const deferred = () => {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    return { promise, release };
  };
  const plug = devices => {
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => devices }, configurable: true });
  };

  it('a basic-mode stick (unknown tuner) reopens in basic mode', async () => {
    // What the real engine does with a tuner it does not know: refuse a full
    // open, stream in basic mode.
    vi.spyOn(FakeRadio.prototype, 'getDevice').mockReturnValue({ getTuner: () => null, getDetailedTransferStats: () => null });
    const start = vi.spyOn(FakeRadio.prototype, 'start').mockImplementation(async function start(device, options) {
      if (!options?.basicMode) throw Object.assign(new Error('Unknown tuner'), { type: 'UnsupportedDevice' });
      this.device = device;
      this.running = true;
    });
    plug([{ ...STICK }]);
    expect(await sdrService.connect({ ...STICK }, { basicMode: true })).toBe(true);
    expect(sdrService.deviceInfo.basicMode).toBe(true);
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    expect(await sdrService.reconnectLost()).toEqual({ ok: true });
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
    expect(sdrService.basicMode).toBe(true);
    expect(start.mock.calls.map(([, options]) => options)).toEqual([{ basicMode: true }, { basicMode: true }]);
  });

  it('a recognised stick reopens in full mode', async () => {
    const start = vi.spyOn(FakeRadio.prototype, 'start');
    plug([{ ...STICK }]);
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    expect(await sdrService.reconnectLost()).toEqual({ ok: true });
    expect(start.mock.calls.at(-1)[1]).toEqual({ basicMode: false });
    expect(sdrService.basicMode).toBe(false);
  });

  it('Disconnect during the reopen is "cancelled", not "failed" (idle, no error)', async () => {
    plug([{ ...STICK }]);
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
    const hold = deferred();
    sdrService.ensureAudio.mockImplementationOnce(() => hold.promise);
    const pending = sdrService.reconnectLost();
    await vi.waitFor(() => expect(sdrService.ensureAudio).toHaveBeenCalledTimes(2));
    const stopping = sdrService.disconnect();
    hold.release();
    await stopping;
    expect(await pending).toEqual({ ok: false, reason: 'cancelled' });
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(sdrService.error).toBeNull();
  });

  describe('a connect that starts while Reconnect looks for the stick is joined, not doubled', () => {
    // The device list is held open, so the other connect starts inside
    // reconnectLost's wait and is still pending when it resumes.
    const holdDeviceList = devices => {
      const gate = deferred();
      Object.defineProperty(navigator, 'usb', {
        value: { getDevices: async () => { await gate.promise; return devices; } },
        configurable: true,
      });
      return gate;
    };

    it('its success is the reconnect\'s, with one new radio', async () => {
      expect(await sdrService.connect({ ...STICK })).toBe(true);
      radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
      const list = holdDeviceList([{ ...STICK }]);
      const pending = sdrService.reconnectLost();
      const audio = deferred();
      sdrService.ensureAudio.mockImplementationOnce(() => audio.promise);
      const other = sdrService.connect({ ...STICK });
      list.release();
      await vi.waitFor(() => expect(sdrService.ensureAudio).toHaveBeenCalledTimes(2));
      audio.release();
      expect(await other).toBe(true);
      expect(await pending).toEqual({ ok: true });
      expect(radios.list).toHaveLength(2);
    });

    it('a picker it joined and that was dismissed is "cancelled"', async () => {
      expect(await sdrService.connect({ ...STICK })).toBe(true);
      radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
      const list = holdDeviceList([{ ...STICK }]);
      const pending = sdrService.reconnectLost();
      // The picker path, held at its teardown of the dead chain until the
      // reconnect has resumed and joined it.
      const teardown = deferred();
      const realTeardown = sdrService.teardownRadio.bind(sdrService);
      vi.spyOn(sdrService, 'teardownRadio').mockImplementationOnce(async () => { await teardown.promise; return realTeardown(); });
      const picker = sdrService.connect(null);
      expect(sdrService.connecting).not.toBeNull();
      list.release();
      await new Promise(resolve => { setTimeout(resolve, 10); });
      teardown.release();
      expect(await picker).toBe(false);
      expect(await pending).toEqual({ ok: false, reason: 'cancelled' });
      expect(sdrService.status).toBe(SDR_STATUS.IDLE);
      expect(radios.list).toHaveLength(1);
    });
  });

  describe('a recording start still opening its files when the stream ends', () => {
    // A folder whose every call waits for the gate: the start is held in
    // the engine's "starting" phase.
    const heldFolder = () => {
      const folder = fakeFolder();
      const gate = deferred();
      const open = folder.getFileHandle;
      folder.getFileHandle = async (...args) => { await gate.promise; return open(...args); };
      return { folder, gate };
    };

    it('is abandoned on a loss: no row, no file, nothing "saved", and the start says the stream ended', async () => {
      expect(await sdrService.connect({ ...STICK })).toBe(true);
      const { folder, gate } = heldFolder();
      sdrService.recordingFolder = folder;
      sdrService.setRecordMode('audio');
      const rowsBefore = sdrService.recordings.length;
      const starting = sdrService.startRecording();
      await vi.waitFor(() => expect(sdrService.recordingEngine.starting).not.toBeNull());
      radios.list.at(-1).emit({ type: 'error', error: new Error('gone') });
      expect(sdrService.error).toMatchObject({ code: 'lost', recordingSaved: false });
      gate.release();
      expect(await starting).toEqual({ ok: false, reason: 'notRunning' });
      expect(sdrService.recordings).toHaveLength(rowsBefore);
      expect(sdrService.recordingEngine.active).toBe(false);
      expect(folder.files.size).toBe(0);
    });

    it('is abandoned on a Disconnect too, and a start in the next session records', async () => {
      expect(await sdrService.connect({ ...STICK })).toBe(true);
      const { folder, gate } = heldFolder();
      sdrService.recordingFolder = folder;
      sdrService.setRecordMode('audio');
      const starting = sdrService.startRecording();
      await vi.waitFor(() => expect(sdrService.recordingEngine.starting).not.toBeNull());
      await sdrService.disconnect();
      gate.release();
      expect(await starting).toEqual({ ok: false, reason: 'notRunning' });
      expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(0);
      expect(await sdrService.connect({ ...STICK })).toBe(true);
      expect(await sdrService.startRecording()).toEqual({ ok: true });
      expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(1);
    });
  });
});
