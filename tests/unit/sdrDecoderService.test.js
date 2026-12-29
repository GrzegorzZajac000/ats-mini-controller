// App code (not a port). The decoders in SdrService: startDecoder's refusals, the probe on VFO A's
// audio decoding a keyed tone, a removed VFO, a mode the entry cannot use,
// a hopping sweep, every teardown stopping the runs once, and nothing
// of the host being called while no run exists. The stick is the service
// tests' fake Radio; the file is the fake file driver.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_SDR_DECODER_PROBE = '1'; });
const ctl = vi.hoisted(() => ({}));
// The `tones` entry's module (an fm tap) as a recorder.
const fmSeen = vi.hoisted(() => ({ blocks: [] }));
vi.mock('@/sdr/decoders/tones/load.js', () => ({
  createDecoder: () => ({
    process(block, rateHz, atMs) { fmSeen.blocks.push({ n: block.length, rateHz, atMs, peak: block.reduce((m, v) => Math.max(m, Math.abs(v)), 0) }); },
    snapshot: () => null,
    stats: () => ({ messages: 0 }),
    setSettings() {},
    reset() {},
    dispose() {},
  }),
}));
// The `adsb` entry's module (the capture tap) as a recorder, on
// the main thread (Vitest has no Worker): what feedCapture hands it.
const capSeen = vi.hoisted(() => ({ blocks: [] }));
vi.mock('@/sdr/decoders/adsb/load.js', () => ({
  createWorker: undefined,
  workerTransport: undefined,
  createDecoder: () => ({
    process(block, rateHz, atMs) { capSeen.blocks.push({ block, n: block.length, rateHz, atMs, min: block.reduce((m, v) => Math.min(m, v), Infinity) }); },
    snapshot: () => null,
    stats: () => ({ messages: 0 }),
    setSettings() {},
    reset() {},
    dispose() {},
  }),
}));
// The `dab` entry's module (PENDING, found by id) as a Worker
// double: what the worker gets, and a way for it to post PCM.
const dabCtl = vi.hoisted(() => ({ pair: null, blocks: [] }));
vi.mock('@/sdr/decoders/dab/load.js', async () => {
  const { createFakeWorkerPair } = await import('./helpers/fakeDecoderWorker.js');
  return {
    workerTransport: { ring: 4, minSamples: 16_384 },
    createWorker: () => {
      const pair = createFakeWorkerPair({ auto: true });
      dabCtl.pair = pair;
      pair.self.addEventListener('message', ({ data }) => {
        if (data.type !== 'block') return;
        dabCtl.blocks.push({ n: data.length, rateHz: data.rateHz, ctl: data.ctl ?? null, i0: data.I[0], q0: data.Q[0] });
        pair.self.postMessage({ type: 'return', I: data.I, Q: data.Q }, [data.I.buffer, data.Q.buffer]);
      });
      return pair.worker;
    },
  };
});
vi.mock('@/sdr/sources/file/load.js', async () => {
  const { fakeFileDriverModule } = await import('./helpers/fakeIqSource.js');
  return fakeFileDriverModule(ctl, await vi.importActual('@/sdr/sources/file/load.js'));
});
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: eventBus } = await import('@/class/EventBus');
const { fileDriverControl, fileProbe } = await import('./helpers/fakeIqSource.js');
const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
const { DecoderHost } = await import('@/sdr/decoders/DecoderHost.js');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');
const { DECODERS } = await import('@/sdr/decoders/registry.js');
const { switchDeviceFamily } = await import('@/shell/deviceFamily');
const { default: connectionService } = await import('@/services/ConnectionService');
const { iqSource } = await import('./helpers/scanSignal.js');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'DEC-S1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const BLOCK = 16_384;

function listen(event) {
  const seen = [];
  const h = p => seen.push(p);
  eventBus.on(event, h);
  return { seen, off: () => eventBus.off(event, h) };
}

async function connect() {
  expect(await sdrService.connect({ ...STICK })).toBe(true);
  return radios.at(-1);
}

/** Blocks of capture IQ with a carrier `toneOffsetHz` above VFO A, keyed 0.25 s on / 0.25 s off. */
function feed(radio, seconds, { toneOffsetHz = 1000, keyed = true } = {}) {
  const rate = radio.getSampleRate();
  const vfo = sdrService.vfos[0];
  const src = iqSource({
    rate,
    noiseDbfs: -50,
    tones: [{ offsetHz: vfo.freqHz + toneOffsetHz - sdrService.captureCenterHz, dbfs: -25, keying: keyed ? { onMs: 250, offMs: 250 } : undefined }],
  });
  for (let n = 0; n < rate * seconds; n += BLOCK) {
    const { I, Q } = src.next(BLOCK);
    // The wall clock the host's cadence runs on moves with the stream.
    vi.setSystemTime(Date.now() + (BLOCK * 1000) / rate);
    radio.emit({ type: 'samples', I, Q });
  }
}

beforeEach(() => {
  Object.assign(ctl, fileDriverControl());
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  vi.useFakeTimers({ toFake: ['Date'] });
  // Every decoder's first start waits for the one notice; these
  // tests are about the engine, so the notice is acknowledged (its own
  // test below starts from no acknowledgement).
  sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: NOTICE_VERSION };
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null };
  sdrService.recordingEngine.disarmSchedule();
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a decoder that needs 3 kHz of passband (FT8)', () => {
  async function onUsb() {
    await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'usb');
    expect(vfo.bandwidth).toBe(2700);
    expect(await sdrService.startDecoder('ft8', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: true });
    return vfo;
  }

  it('widens the VFO while it runs, says so, and puts it back', async () => {
    const vfo = await onUsb();
    expect(vfo.bandwidth).toBe(3000);
    expect(sdrService.getDecoderRuns()[0].passbandHz).toBe(3000);
    sdrService.stopDecoder('ft8');
    expect(vfo.bandwidth).toBe(2700);
  });

  it('leaves a width the user chose afterwards, and stops saying so', async () => {
    const vfo = await onUsb();
    sdrService.setVfoBandwidth(vfo.id, 2200);
    expect(vfo.bandwidth).toBe(2200);
    expect(sdrService.getDecoderRuns()[0].passbandHz).toBeUndefined();
    sdrService.stopDecoder('ft8');
    expect(vfo.bandwidth).toBe(2200);
  });

  it('never narrows a wider VFO', async () => {
    await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'usb', 3300);
    await sdrService.startDecoder('ft8', { kind: 'vfo', vfoId: vfo.id });
    expect(vfo.bandwidth).toBe(3300);
    expect(sdrService.getDecoderRuns()[0].passbandHz).toBeUndefined();
  });

  it('widens again after a trip through another mode', async () => {
    const vfo = await onUsb();
    sdrService.setVfoMode(vfo.id, 'am');
    sdrService.setVfoMode(vfo.id, 'usb');
    expect(vfo.bandwidth).toBe(3000);
  });

  it('two such runs on one VFO: back only when the last has gone', async () => {
    const vfo = await onUsb();
    await sdrService.startDecoder('ft4', { kind: 'vfo', vfoId: vfo.id });
    sdrService.stopDecoder('ft8');
    expect(vfo.bandwidth).toBe(3000);
    sdrService.stopDecoder('ft4');
    expect(vfo.bandwidth).toBe(2700);
  });
});

describe('startDecoder refusals', () => {
  it('refuses with nothing changed: notRunning, unknown, noVfo, outside, running', async () => {
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: 'A' })).toEqual({ ok: false, reason: 'notRunning' });
    await connect();
    const vfoId = sdrService.vfos[0].id;
    expect(await sdrService.startDecoder('nope', { kind: 'vfo', vfoId })).toEqual({ ok: false, reason: 'unknown' });
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: 'Z' })).toEqual({ ok: false, reason: 'noVfo' });
    expect(await sdrService.startDecoder('probe', { kind: 'freq', freqHz: 145e6 })).toEqual({ ok: false, reason: 'noVfo' });
    expect(await sdrService.startDecoder('probeWorker', { kind: 'freq', freqHz: sdrService.captureCenterHz + 5e6 })).toEqual({ ok: false, reason: 'outside' });
    expect(sdrService.getDecoderRuns()).toEqual([]);
    expect(sdrService.decoderHost.active).toBe(false);
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: true });
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: false, reason: 'running' });
    expect(sdrService.getDecoderRuns().map(r => r.id)).toEqual(['probe']);
    expect(sdrService.stopDecoder('probe')).toEqual({ ok: true });
    expect(sdrService.stopDecoder('probe')).toEqual({ ok: false, reason: 'notRunning' });
  });

  it('the first start of ANY decoder asks (nothing started); acknowledged once, every decoder starts without asking', async () => {
    await connect();
    const vfoId = sdrService.vfos[0].id;
    for (const ack of [0, 1, undefined]) {
      sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: ack };
      // An ordinary audio decoder (the former L0 class) and an iq one both ask.
      expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: false, reason: 'notice' });
      expect(await sdrService.startDecoder('probeWorker', { kind: 'freq', freqHz: sdrService.captureCenterHz })).toEqual({ ok: false, reason: 'notice' });
      expect(sdrService.getDecoderRuns()).toEqual([]);
      expect(sdrService.decoderHost.active).toBe(false);
    }
    sdrService.acknowledgeDecoderNotice();
    expect(sdrService.decoderPrefs.noticeAck).toBe(NOTICE_VERSION);
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: true });
    expect(await sdrService.startDecoder('probeWorker', { kind: 'freq', freqHz: sdrService.captureCenterHz })).toEqual({ ok: true });
    expect(sdrService.getDecoderRuns().map(r => r.id).sort()).toEqual(['probe', 'probeWorker']);
  });

  it('listDecoders lists both probes with their feedability, the same array while nothing changed', async () => {
    await connect();
    const list = sdrService.listDecoders();
    // The product entries first, in registry order (the former L1 entries included), then the probes.
    expect(list.map(d => d.id)).toEqual([...DECODERS.map(e => e.id), 'probe', 'probeWorker']);
    expect(list.map(d => d.id)).toEqual(expect.arrayContaining(['pocsag', 'dmr', 'tetra', 'dtmf']));
    expect(list.every(d => d.legalClass === 'L0')).toBe(true);
    const probes = list.filter(d => d.id.startsWith('probe'));
    expect(probes.map(d => [d.id, d.tap, d.legalClass, d.feedable.ok])).toEqual([['probe', 'audio', 'L0', true], ['probeWorker', 'iq', 'L0', true]]);
    expect(Object.isFrozen(list) && Object.isFrozen(list[0])).toBe(true);
    expect(sdrService.listDecoders()).toBe(list);
    expect(sdrService.listDecoders({ freqHz: sdrService.captureCenterHz + 5e6 }).find(d => d.id === 'probeWorker').feedable).toEqual({ ok: false, reason: 'outside' });
  });
});

describe('the probe on VFO A\'s audio', () => {
  it('decodes the keyed tone: rows, decoding, then its output goes out on sdrDecoder:probe', async () => {
    const radio = await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'usb');
    const outputs = listen('sdrDecoder:probe');
    const runs = listen('sdrDecoders');
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: true });
    feed(radio, 2.2);
    outputs.off();
    runs.off();
    const out = sdrService.getDecoderOutput('probe');
    expect(out.legalClass).toBe('L0');
    expect(out.view.list.rows.length).toBeGreaterThanOrEqual(3);
    expect(out.view.list.rows.length).toBeLessThanOrEqual(5);
    expect(out.view.list.rows[0].freqHz).toBe(vfo.freqHz);
    expect(outputs.seen.at(-1)).toBe(out);
    expect(runs.seen.map(r => r[0]?.status)).toContain('decoding');
    expect(sdrService.getDecoderRuns()[0]).toMatchObject({ id: 'probe', target: { kind: 'vfo', vfoId: vfo.id }, rateHz: 48_000, runsIn: 'main' });
  });

  it('a removed VFO stops its run (vfoRemoved); a mode the entry cannot use is unsupported', async () => {
    await connect();
    const a = sdrService.vfos[0].id;
    const b = sdrService.addVfo(sdrService.vfos[0].freqHz + 25_000, 'nfm');
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: b })).toEqual({ ok: true });
    const nfmOnly = Object.freeze({
      id: 'nfmOnly', family: 'test', titleKey: 'x', legalClass: 'L0', needs: Object.freeze({ tap: 'audio', rateHz: 48_000, modes: ['nfm'] }),
      runsIn: 'main', views: ['list'], exports: [], load: () => import('@/sdr/decoders/probe/load.js'),
    });
    expect(await sdrService.decoderHost.start(nfmOnly, { kind: 'vfo', vfoId: a })).toEqual({ ok: true });
    sdrService.setVfoMode(a, 'am');
    expect(sdrService.getDecoderRuns().find(r => r.id === 'nfmOnly')).toMatchObject({ status: 'unsupported', reason: 'mode' });
    sdrService.setVfoMode(a, 'nfm');
    expect(sdrService.getDecoderRuns().find(r => r.id === 'nfmOnly').status).not.toBe('unsupported');
    sdrService.removeVfo(b);
    expect(sdrService.getDecoderRuns().map(r => r.id)).toEqual(['nfmOnly']);
  });

  it('a hopping sweep feeds nothing', async () => {
    const radio = await connect();
    const vfo = sdrService.vfos[0];
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: true });
        expect(await sdrService.startDecoder('probeWorker', { kind: 'freq', freqHz: vfo.freqHz + 1000 })).toEqual({ ok: true });
    const copies = [];
    const audio = vi.spyOn(DecoderHost.prototype, 'feedAudio').mockImplementation(function (id, x) { copies.push(x.slice()); return DecoderHost.prototype.feedAudio.getMockImplementation === undefined ? undefined : undefined; });
    const iq = vi.spyOn(DecoderHost.prototype, 'feedIq');
    vi.spyOn(sdrService.scanEngine, 'feed').mockImplementation(() => {});
    sdrService.scanRun = { vfoId: 'none', hops: true, startCentreHz: sdrService.captureCenterHz };
    sdrService.scanEngine.state = 'sweeping';
    try {
      feed(radio, 0.2);
    } finally {
      sdrService.scanRun = null;
      sdrService.scanEngine.state = 'idle';
    }
    expect(audio).not.toHaveBeenCalled();
    expect(iq).not.toHaveBeenCalled();
    feed(radio, 0.05);
    expect(audio).toHaveBeenCalled();
    expect(iq).toHaveBeenCalled();
  });
});

describe('every teardown stops all runs exactly once', () => {
  async function withRuns() {
    const radio = await connect();
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id })).toEqual({ ok: true });
    return radio;
  }
  const emptied = seen => seen.filter(list => list.length === 0).length;

  it('disconnect', async () => {
    await withRuns();
    const runs = listen('sdrDecoders');
    await sdrService.disconnect();
    runs.off();
    expect(emptied(runs.seen)).toBe(1);
    expect(sdrService.decoderHost.active).toBe(false);
  });

  it('lost (and the Reconnect teardown after it stops nothing more)', async () => {
    const radio = await withRuns();
    const runs = listen('sdrDecoders');
    radio.emit({ type: 'error', error: new Error('gone') });
    await sdrService.streamLoss;
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    // Stopped by the loss itself, not by the teardown after it.
    expect(sdrService.decoderHost.active).toBe(false);
    expect(emptied(runs.seen)).toBe(1);
    await sdrService.disconnect();
    runs.off();
    expect(emptied(runs.seen)).toBe(1);
    expect(runs.seen).toHaveLength(1);
  });

  it('stick → file, then the file closing', async () => {
    await withRuns();
    const runs = listen('sdrDecoders');
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    expect(emptied(runs.seen)).toBe(1);
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id })).toEqual({ ok: true });
    await sdrService.disconnect();
    runs.off();
    expect(emptied(runs.seen)).toBe(2);
  });

  it('a family switch', async () => {
    connectionService.setProfile('rtlsdr', { silent: true });
    await withRuns();
    const runs = listen('sdrDecoders');
    expect(await switchDeviceFamily('ats')).toBe(true);
    await vi.waitFor(() => expect(sdrService.status).toBe(SDR_STATUS.IDLE));
    runs.off();
    expect(emptied(runs.seen)).toBe(1);
    await switchDeviceFamily('rtlsdr');
  });
});

describe('handleSamples calls nothing of the host while idle', () => {
  const METHODS = ['wantsVfo', 'wantsFm', 'wantsCapture', 'feedAudio', 'feedComposite', 'feedFm', 'feedIq', 'feedCapture', 'endBlock', 'vfoOutside', 'syncVfos'];

  it('idle: no call; one run (positive control): the calls happen', async () => {
    const radio = await connect();
    const spies = METHODS.map(m => vi.spyOn(DecoderHost.prototype, m));
    sdrService.addVfo(sdrService.captureCenterHz + 10e6, 'nfm');
    feed(radio, 0.2);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id })).toEqual({ ok: true });
    feed(radio, 0.2);
    for (const m of ['wantsVfo', 'feedAudio', 'feedComposite', 'feedIq', 'endBlock', 'wantsCapture']) {
      expect(spies[METHODS.indexOf(m)], m).toHaveBeenCalled();
    }
    // No capture run, no capture call.
    expect(spies[METHODS.indexOf('feedCapture')]).not.toHaveBeenCalled();
  });
});

describe('the capture tap in the service', () => {
  beforeEach(() => { capSeen.blocks.length = 0; });

  it('adsb at 1090 MHz gets magnitude blocks at the effective rate; outside, it says so and is not fed; stopped, nothing is called', async () => {
    const radio = await connect();
    const feedCapture = vi.spyOn(DecoderHost.prototype, 'feedCapture');
    // Too slow a capture first: 'rate' (it is judged before the frequency).
    if (sdrService.effectiveRate() < 2_000_000) expect(await sdrService.startDecoder('adsb', null)).toEqual({ ok: false, reason: 'rate' });
    await sdrService.setSampleRate(2_400_000);
    expect(sdrService.effectiveRate()).toBe(2_400_000);
    // Off 1090 MHz: the start refuses, nothing runs.
    expect(await sdrService.startDecoder('adsb', null)).toEqual({ ok: false, reason: 'outside' });
    await sdrService.recenter(1_090_200_000);
    expect(await sdrService.startDecoder('adsb', null)).toEqual({ ok: true });
    expect(sdrService.getDecoderRuns()[0]).toMatchObject({ id: 'adsb', tap: 'capture', target: { kind: 'freq', freqHz: 1_090_000_000 } });
    feed(radio, 0.1);
    const rate = sdrService.effectiveRate();
    expect(capSeen.blocks.length).toBeGreaterThan(5);
    expect(capSeen.blocks.every(b => b.rateHz === rate && b.n === BLOCK && b.min >= 0)).toBe(true);
    // One buffer for the run, reused block after block (the main transport borrows it).
    expect(new Set(capSeen.blocks.map(b => b.block)).size).toBe(1);
    // Moved away: outside, not fed.
    await sdrService.recenter(1_092_000_000);
    const n = capSeen.blocks.length;
    feed(radio, 0.05);
    expect(capSeen.blocks.length).toBe(n);
    expect(sdrService.getDecoderRuns()[0].status).toBe('outside');
    await sdrService.recenter(1_090_000_000);
    feed(radio, 0.05);
    expect(capSeen.blocks.length).toBeGreaterThan(n);
    expect(sdrService.getDecoderRuns()[0].status).not.toBe('outside');
    sdrService.stopDecoder('adsb');
    feedCapture.mockClear();
    feed(radio, 0.05);
    expect(feedCapture).not.toHaveBeenCalled();
  });

  it('a hopping sweep calls no capture run either', async () => {
    const radio = await connect();
    await sdrService.setSampleRate(2_400_000);
    await sdrService.recenter(1_090_200_000);
    expect(await sdrService.startDecoder('adsb', null)).toEqual({ ok: true });
    const feedCapture = vi.spyOn(DecoderHost.prototype, 'feedCapture');
    vi.spyOn(sdrService.scanEngine, 'feed').mockImplementation(() => {});
    sdrService.scanRun = { vfoId: 'none', hops: true, startCentreHz: sdrService.captureCenterHz };
    sdrService.scanEngine.state = 'sweeping';
    try {
      feed(radio, 0.1);
    } finally {
      sdrService.scanRun = null;
      sdrService.scanEngine.state = 'idle';
    }
    expect(feedCapture).not.toHaveBeenCalled();
    expect(capSeen.blocks.length).toBe(0);
    feed(radio, 0.05);
    expect(capSeen.blocks.length).toBeGreaterThan(0);
    sdrService.stopDecoder('adsb');
  });
});

describe('the fm tap in the service', () => {
  beforeEach(() => { fmSeen.blocks.length = 0; });

  it('an fm run on an NFM VFO gets its discriminator at 48 kHz with the stream time; the channel tap is on only while it runs', async () => {
    const radio = await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'nfm');
    const channel = () => sdrService.channels.get(vfo.id);
    feed(radio, 0.05);
    expect(channel().discWanted).toBe(false);
    const want = vi.spyOn(channel(), 'wantDiscriminator');
    // A closed squelch: the audio tap would be all zeros, the fm tap is not.
    sdrService.setVfoSquelchEnabled(vfo.id, true);
    sdrService.setVfoSquelchDb(vfo.id, 0);
    expect(await sdrService.startDecoder('tones', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: true });
    const t0 = Date.now();
    feed(radio, 0.3, { keyed: false });
    expect(want).toHaveBeenCalledWith(true);
    expect(channel().discWanted).toBe(true);
    expect(fmSeen.blocks.length).toBeGreaterThan(30);
    const perBlock = (BLOCK * 48_000) / radio.getSampleRate();
    expect(fmSeen.blocks.every(b => b.rateHz === 48_000 && Math.abs(b.n - perBlock) <= 1)).toBe(true);
    expect(fmSeen.blocks.some(b => b.peak > 0)).toBe(true);
    expect(fmSeen.blocks[0].atMs).toBeGreaterThanOrEqual(t0);
    expect(fmSeen.blocks.at(-1).atMs).toBeGreaterThan(fmSeen.blocks[0].atMs);
    expect(sdrService.getDecoderRuns()[0]).toMatchObject({ id: 'tones', tap: 'fm', rateHz: 48_000 });
    // Stopped: the next block turns the tap off; nothing more is fed.
    sdrService.stopDecoder('tones');
    const n = fmSeen.blocks.length;
    feed(radio, 0.05);
    expect(want).toHaveBeenLastCalledWith(false);
    expect(channel().discWanted).toBe(false);
    expect(fmSeen.blocks.length).toBe(n);
  });

  it('a non-NFM VFO: not feedable (mode), and a running fm run turns unsupported and is not fed', async () => {
    const radio = await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'usb');
    expect(sdrService.listDecoders().find(d => d.id === 'tones').feedable).toEqual({ ok: false, reason: 'mode' });
    expect(await sdrService.startDecoder('tones', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: false, reason: 'mode' });
    sdrService.setVfoMode(vfo.id, 'nfm');
    expect(await sdrService.startDecoder('tones', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: true });
    sdrService.setVfoMode(vfo.id, 'wfm');
    expect(sdrService.getDecoderRuns()[0]).toMatchObject({ status: 'unsupported', reason: 'mode' });
    fmSeen.blocks.length = 0;
    feed(radio, 0.1);
    expect(fmSeen.blocks).toEqual([]);
  });

  it('start passes the entry\'s default settings under the caller\'s', async () => {
    await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'cw');
    const start = vi.spyOn(DecoderHost.prototype, 'start').mockResolvedValue({ ok: true });
    await sdrService.startDecoder('cw', { kind: 'vfo', vfoId: vfo.id }, { settings: { pitchHz: 650 } });
    expect(start.mock.calls[0][2]).toMatchObject({ pitchHz: 650, freqHz: vfo.freqHz });
    await sdrService.startDecoder('cw', { kind: 'vfo', vfoId: vfo.id });
    expect(start.mock.calls[1][2]).toMatchObject({ pitchHz: 700 });
  });
});

describe('settings in the list and the runs', () => {
  it('listDecoders items carry the entry\'s settings rows ([] without)', async () => {
    await connect();
    const list = sdrService.listDecoders();
    const { decoderById } = await import('@/sdr/decoders/registry.js');
    expect(list.find(d => d.id === 'cw').settings).toBe(decoderById('cw').settings);
    expect(list.find(d => d.id === 'tones').settings).toEqual([]);
  });

  it('a run summary carries its current setting values (entry keys only), a new object only when one changes', async () => {
    await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'cw');
    expect(await sdrService.startDecoder('cw', { kind: 'vfo', vfoId: vfo.id }, { settings: { pitchHz: 650 } })).toEqual({ ok: true });
    const first = sdrService.getDecoderRuns().find(r => r.id === 'cw').settings;
    expect(first).toEqual({ pitchHz: 650 });
    expect(Object.isFrozen(first)).toBe(true);
    const runs = listen('sdrDecoders');
    expect(sdrService.setDecoderSettings('cw', { pitchHz: 650 })).toEqual({ ok: true });
    expect(runs.seen).toHaveLength(0);
    expect(sdrService.getDecoderRuns().find(r => r.id === 'cw').settings).toBe(first);
    expect(sdrService.setDecoderSettings('cw', { pitchHz: 800 })).toEqual({ ok: true });
    runs.off();
    expect(runs.seen).toHaveLength(1);
    expect(runs.seen[0].find(r => r.id === 'cw').settings).toEqual({ pitchHz: 800 });
  });

  it('the host learns the VFO\'s mode as vfoMode (rtty\'s sideband), at start and on a mode change', async () => {
    await connect();
    const vfo = sdrService.vfos[0];
    sdrService.setVfoMode(vfo.id, 'usb');
    expect(await sdrService.startDecoder('rtty', { kind: 'vfo', vfoId: vfo.id })).toEqual({ ok: true });
    const run = sdrService.decoderHost.runMap.get('rtty');
    expect(run.settings.vfoMode).toBe('usb');
    const set = vi.spyOn(run.transport, 'setSettings');
    sdrService.setVfoMode(vfo.id, 'lsb');
    expect(run.settings.vfoMode).toBe('lsb');
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ vfoMode: 'lsb' }));
    expect(sdrService.getDecoderRuns().find(r => r.id === 'rtty').settings).not.toHaveProperty('vfoMode');
  });
});

describe('iq entries during a hopping scan', () => {
  it('listDecoders and startDecoder say hopping (audio taps unaffected); back once the scan ends', async () => {
    await connect();
        const freqHz = sdrService.captureCenterHz + 1000;
    sdrService.scanRun = { vfoId: 'none', hops: true, startCentreHz: sdrService.captureCenterHz };
    try {
      const list = sdrService.listDecoders({ freqHz });
      expect(list.find(d => d.id === 'probeWorker').feedable).toEqual({ ok: false, reason: 'hopping' });
      expect(list.find(d => d.id === 'probe').feedable).toEqual({ ok: true });
      expect(await sdrService.startDecoder('probeWorker', { kind: 'freq', freqHz })).toEqual({ ok: false, reason: 'hopping' });
      // A one-window scan does not hop: offered.
      sdrService.scanRun = { vfoId: 'none', hops: false, startCentreHz: sdrService.captureCenterHz };
      expect(sdrService.listDecoders({ freqHz }).find(d => d.id === 'probeWorker').feedable).toEqual({ ok: true });
    } finally {
      sdrService.scanRun = null;
    }
    expect(sdrService.listDecoders({ freqHz }).find(d => d.id === 'probeWorker').feedable).toEqual({ ok: true });
    expect(await sdrService.startDecoder('probeWorker', { kind: 'freq', freqHz })).toEqual({ ok: true });
  });
});

describe('a paused stream lets a decoding run go back to listening', () => {
  const decoding = () => {
    const host = sdrService.decoderHost;
    const run = host.runMap.get('probe');
    run.lastMessageAt = Date.now();
    host.clock = Date.now();
    host.statusChanged(run);
    expect(sdrService.getDecoderRuns()[0].status).toBe('decoding');
  };

  it('a paused file: listening after the stall threshold, decoding stays while blocks flow', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const radio = await connect();
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id })).toEqual({ ok: true });
    decoding();
    // Blocks keep coming: no change.
    for (let i = 0; i < 6; i++) {
      feed(radio, 0.5, { keyed: false });
      vi.advanceTimersByTime(500);
    }
    expect(sdrService.getDecoderRuns()[0].status).toBe('decoding');
    expect(await sdrService.openIqFile(fileProbe())).toEqual({ ok: true });
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id })).toEqual({ ok: true });
    await sdrService.pausePlayback();
    decoding();
    vi.advanceTimersByTime(1000);
    expect(sdrService.getDecoderRuns()[0].status).toBe('decoding');
    vi.advanceTimersByTime(2000);
    expect(sdrService.getDecoderRuns()[0].status).toBe('listening');
    await sdrService.disconnect();
    // The watchdog goes with the last run.
    expect(sdrService.decoderStallTimer).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// A multi-channel
// run through the service (navtex, PENDING but found by id, stub module).
describe('multi-channel runs in the service', () => {
  it('startDecoder takes { kind: freqs } (and { kind: freq } as one channel), setDecoderChannels adds and removes, refusals change nothing', async () => {
    const radio = await connect();
    const c = sdrService.captureCenterHz;
    const runs = listen('sdrDecoders');
    expect(await sdrService.startDecoder('navtex', { kind: 'freqs', freqsHz: [c - 10_000, c - 10_000] })).toEqual({ ok: false, reason: 'duplicate' });
    expect(await sdrService.startDecoder('navtex', { kind: 'freqs', freqsHz: [c - 40_000, c + 40_000] })).toEqual({ ok: false, reason: 'span' });
    expect(await sdrService.startDecoder('navtex', { kind: 'freqs', freqsHz: [] })).toEqual({ ok: false, reason: 'max' });
    expect(sdrService.getDecoderRuns()).toEqual([]);
    expect(await sdrService.startDecoder('navtex', { kind: 'freq', freqHz: c + 5_000 })).toEqual({ ok: true });
    expect(sdrService.getDecoderRuns()[0].target).toEqual({ kind: 'freqs', freqsHz: [c + 5_000] });
    expect(await sdrService.startDecoder('navtex', { kind: 'freqs', freqsHz: [c] })).toEqual({ ok: false, reason: 'running' });
    expect(sdrService.setDecoderChannels('navtex', [c + 5_000, c - 20_000])).toEqual({ ok: true });
    expect(sdrService.setDecoderChannels('navtex', [c + 5_000, c + 5_000])).toEqual({ ok: false, reason: 'duplicate' });
    expect(sdrService.setDecoderChannels('cw', [c])).toEqual({ ok: false, reason: 'notRunning' });
    const last = runs.seen.at(-1);
    expect(last[0].target.freqsHz).toEqual([c + 5_000, c - 20_000]);
    expect(last[0].channels).toEqual([{ freqHz: c + 5_000, outside: false }, { freqHz: c - 20_000, outside: false }]);
    feed(radio, 0.2, { keyed: false });
    expect(sdrService.getDecoderRuns()[0].status).toBe('listening');
    expect(sdrService.decoderHost.runMap.get('navtex').subs.every(s => s.channel)).toBe(true);
    runs.off();
  });
});

// The captureIq feed and
// the decoder's audio in the mix through the service.
describe('captureIq and decoder audio in the mix', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', function Worker() {});
    dabCtl.blocks.length = 0;
    dabCtl.pair = null;
  });
  afterEach(() => {
    sdrService.workletNode = null;
    vi.unstubAllGlobals();
  });

  it('dab is fed the capture as I/Q only at 2.048 MS/s, with the capture control first; another rate stops the feed', async () => {
    const radio = await connect();
    await sdrService.setSampleRate(2_400_000);
    const c = sdrService.captureCenterHz;
    // Offered: at 2.4 MS/s it says why it cannot run.
    expect(sdrService.listDecoders({ freqHz: c + 100_000 }).find(d => d.id === 'dab')?.feedable).toEqual({ ok: false, reason: 'rate' });
    expect(await sdrService.startDecoder('dab', { kind: 'freq', freqHz: c + 100_000 })).toEqual({ ok: false, reason: 'rate' });
    await sdrService.setSampleRate(2_048_000);
    expect(sdrService.effectiveRate()).toBe(2_048_000);
    expect(await sdrService.startDecoder('dab', { kind: 'freq', freqHz: c + 100_000 })).toEqual({ ok: true });
    expect(sdrService.getDecoderRuns()[0]).toMatchObject({ id: 'dab', tap: 'captureIq', runsIn: 'worker', target: { kind: 'freq', freqHz: c + 100_000 }, listen: false });
    feed(radio, 0.1);
    expect(dabCtl.blocks.length).toBeGreaterThan(5);
    expect(dabCtl.blocks.every(b => b.rateHz === 2_048_000 && b.n === BLOCK)).toBe(true);
    expect(dabCtl.blocks[0].ctl).toEqual([{ type: 'capture', rateHz: 2_048_000, centreHz: c }]);
    expect(dabCtl.blocks.slice(1).every(b => b.ctl === null)).toBe(true);
    await sdrService.setSampleRate(2_400_000);
    const n = dabCtl.blocks.length;
    feed(radio, 0.05);
    expect(dabCtl.blocks.length).toBe(n);
    expect(sdrService.getDecoderRuns()[0]).toMatchObject({ status: 'unsupported', reason: 'rate' });
    sdrService.stopDecoder('dab');
  });

  it('a hopping sweep feeds no captureIq run', async () => {
    const radio = await connect();
    await sdrService.setSampleRate(2_048_000);
    expect(await sdrService.startDecoder('dab', { kind: 'freq', freqHz: sdrService.captureCenterHz })).toEqual({ ok: true });
    const spy = vi.spyOn(DecoderHost.prototype, 'feedCaptureIq');
    vi.spyOn(sdrService.scanEngine, 'feed').mockImplementation(() => {});
    sdrService.scanRun = { vfoId: 'none', hops: true, startCentreHz: sdrService.captureCenterHz };
    sdrService.scanEngine.state = 'sweeping';
    try {
      feed(radio, 0.1);
    } finally {
      sdrService.scanRun = null;
      sdrService.scanEngine.state = 'idle';
    }
    expect(spy).not.toHaveBeenCalled();
    feed(radio, 0.05);
    expect(spy).toHaveBeenCalled();
    sdrService.stopDecoder('dab');
  });

  it('Listen: the speakers and an audio capture get the decoder stem only; off, the VFOs again; setDecoderListen refusals', async () => {
    const radio = await connect();
    await sdrService.setSampleRate(2_048_000);
    expect(sdrService.setDecoderListen('dab', true)).toEqual({ ok: false, reason: 'notRunning' });
    expect(await sdrService.startDecoder('dab', { kind: 'freq', freqHz: sdrService.captureCenterHz })).toEqual({ ok: true });
    const posted = [];
    sdrService.workletNode = { port: { postMessage: msg => posted.push(msg) } };
    vi.spyOn(sdrService, 'tapSpectrum').mockImplementation(() => {});
    // The master chain (the profile's audio filter) applies to any stem; this test reads which stem it gets.
    vi.spyOn(sdrService.master, 'processStereo').mockImplementation(() => {});
    vi.spyOn(sdrService.recordingEngine, 'active', 'get').mockReturnValue(true);
    const recorded = vi.spyOn(sdrService.recordingEngine, 'feedAudio').mockImplementation(() => {});
    const runs = listen('sdrDecoders');
    expect(sdrService.setDecoderListen('dab', true)).toEqual({ ok: true });
    expect(runs.seen.at(-1)[0].listen).toBe(true);
    expect(sdrService.getDecoderRuns()[0].listen).toBe(true);
    // The worker posts 400 ms of a constant 0.25 (L) / −0.25 (R) at 48 kHz (the stream below takes 200 ms).
    for (let i = 0; i < 4; i++) {
      const L = new Float32Array(4800).fill(0.25);
      const R = new Float32Array(4800).fill(-0.25);
      dabCtl.pair.self.postMessage({ type: 'audio', L, R, rateHz: 48_000, atMs: 0 }, [L.buffer, R.buffer]);
    }
    posted.length = 0;
    feed(radio, 0.2);
    // 16 384 samples at 2.048 MS/s = 384 frames a block, every block.
    expect(posted.length).toBeGreaterThan(10);
    for (const msg of posted) {
      expect(msg.samples.length).toBe(384);
      expect(msg.samples.every(v => v === 0.25)).toBe(true);
      expect(msg.right.every(v => v === -0.25)).toBe(true);
    }
    const rec = recorded.mock.calls.at(-1);
    expect(rec[0].every(v => v === 0.25)).toBe(true);
    expect(sdrService.decoderHost.stats()).toMatchObject({ audioUnderruns: 0, audioOverruns: 0 });
    // Off: the VFO's audio again.
    expect(sdrService.setDecoderListen('dab', false)).toEqual({ ok: true });
    posted.length = 0;
    feed(radio, 0.1);
    expect(posted.length).toBeGreaterThan(0);
    expect(posted.every(msg => msg.samples.every(v => v === 0.25))).toBe(false);
    // A refusal for a run with no audio view.
    expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: sdrService.vfos[0].id })).toEqual({ ok: true });
    expect(sdrService.setDecoderListen('probe', true)).toEqual({ ok: false, reason: 'noAudio' });
    runs.off();
  });

  it('a stopped listening run gives the VFOs back at once', async () => {
    const radio = await connect();
    await sdrService.setSampleRate(2_048_000);
    expect(await sdrService.startDecoder('dab', { kind: 'freq', freqHz: sdrService.captureCenterHz })).toEqual({ ok: true });
    const posted = [];
    sdrService.workletNode = { port: { postMessage: msg => posted.push(msg) } };
    vi.spyOn(sdrService, 'tapSpectrum').mockImplementation(() => {});
    vi.spyOn(sdrService.master, 'processStereo').mockImplementation(() => {});
    sdrService.setDecoderListen('dab', true);
    feed(radio, 0.05);
    // Priming: silence from the decoder stem, not the VFO.
    expect(posted.every(msg => msg.samples.every(v => v === 0))).toBe(true);
    sdrService.stopDecoder('dab');
    posted.length = 0;
    feed(radio, 0.05);
    expect(posted.some(msg => msg.samples.some(v => v !== 0))).toBe(true);
  });
});

// Analytics: a decoder's registry id goes on the bus once a start was
// ACCEPTED, never for a refusal (the notice, a busy run, a missing VFO).
describe('the decoder feature word (analytics)', () => {
  it('an accepted start says its registry id; every refusal says nothing', async () => {
    const heard = listen('sdrFeature');
    try {
      expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: 'A' })).toEqual({ ok: false, reason: 'notRunning' });
      await connect();
      const vfoId = sdrService.vfos[0].id;
      expect(await sdrService.startDecoder('nope', { kind: 'vfo', vfoId })).toEqual({ ok: false, reason: 'unknown' });
      expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId: 'Z' })).toEqual({ ok: false, reason: 'noVfo' });
      sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: 0 };
      expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: false, reason: 'notice' });
      expect(heard.seen).toEqual([]);
      sdrService.decoderPrefs = { ...sdrService.decoderPrefs, noticeAck: NOTICE_VERSION };
      // The host's own refusal (the run could not start) is not a use either.
      const hostStart = vi.spyOn(sdrService.decoderHost, 'start').mockResolvedValueOnce({ ok: false, reason: 'failed' });
      expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: false, reason: 'failed' });
      expect(heard.seen).toEqual([]);
      hostStart.mockRestore();
      expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: true });
      expect(heard.seen).toEqual(['probe']);
      expect(await sdrService.startDecoder('probe', { kind: 'vfo', vfoId })).toEqual({ ok: false, reason: 'running' });
      expect(heard.seen).toEqual(['probe']);
    } finally {
      heard.off();
    }
  });
});
