import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

// The default sample rate is 1.8 MS/s. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// A scene is a bookmark of the whole receiver (capture
// centre, sample rate, decimation, every VFO, the active one). The engine's
// Radio is faked as in sdrSessionSeams.test.js
// (tests/unit/helpers/fakeSdrRadio.js); the stored-scene cases, which need a
// fresh module, live in sdrScenesStorage.test.js (a vi.resetModules() here
// handed the service a second fake module, and every later case read the
// wrong radio list). Cases read the radio as `sdrService.radio`.
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios: radioList } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, MAX_SCENES } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'SCENE', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const KEY = '3034:10296:SCENE';
const SETTINGS_KEY = 'ats-mini-sdr-settings';
const block = n => ({ type: 'samples', I: new Float32Array(n).fill(0.1), Q: new Float32Array(n).fill(-0.1) });

// The service is a singleton: each case starts from the receiver the module
// started with, and leaves no bookmark, rate or centre behind.
const FIRST = {
  vfos: JSON.stringify(sdrService.vfos),
  activeVfoId: sdrService.activeVfoId,
  bookmarks: JSON.stringify(sdrService.bookmarks),
  captureCenterHz: sdrService.captureCenterHz,
  sampleRate: sdrService.settings.sampleRate,
  decimation: sdrService.settings.decimation,
};

beforeEach(() => {
  radioList.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  // Before the disconnect: a teardown waits for an exclusive run's `done`.
  sdrService.exclusive = null;
  sdrService.usbTestRunning = false;
  if (sdrService.streamLoss) await sdrService.streamLoss;
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.recordingFolder = null;
  sdrService.recordingEngine.disarmSchedule();
  sdrService.vfos = JSON.parse(FIRST.vfos);
  sdrService.activeVfoId = FIRST.activeVfoId;
  sdrService.bookmarks = JSON.parse(FIRST.bookmarks);
  sdrService.persistBookmarks();
  sdrService.captureCenterHz = FIRST.captureCenterHz;
  sdrService.settings.sampleRate = FIRST.sampleRate;
  sdrService.settings.decimation = FIRST.decimation;
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Connected, the capture centred on VFO A at 145.5 MHz (connect itself
// starts a quarter of the rate off it; these cases are about scenes).
async function connect() {
  expect(await sdrService.connect({ ...STICK })).toBe(true);
  await sdrService.recenter(145_500_000);
}

function listen(name) {
  const seen = [];
  const on = detail => seen.push(detail);
  eventBus.on(name, on);
  return { seen, off: () => eventBus.off(name, on) };
}

// A stick tune held until the test lets it go (resolve), or refused then (reject).
function holdTune() {
  const radio = sdrService.radio;
  const setFrequency = radio.setFrequency.bind(radio);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  vi.spyOn(radio, 'setFrequency').mockImplementationOnce(async hz => {
    const refuse = await held;
    if (refuse) throw new Error('refused');
    return setFrequency(hz);
  });
  return { resolve: () => release(false), reject: () => release(true) };
}

// Connected, with a scene at 1.024 MS/s (decimation `decimation`, VFOs A
// 145.5 MHz and B 145.4 MHz, B active), then back to 2.4 MS/s, decimation 1,
// VFO A alone at 98.8 MHz.
async function narrowSceneThenElsewhere({ decimation = 1 } = {}) {
  await connect();
  await sdrService.setSampleRate(1_024_000);
  if (decimation !== 1) await sdrService.setDecimation(decimation);
  sdrService.addVfo(145_400_000, 'nfm');
  const scene = sdrService.addBookmark({ kind: 'scene', name: 'Narrow' });
  expect(scene.scene).toMatchObject({ sampleRate: 1_024_000, decimation, activeIndex: 1 });
  if (decimation !== 1) await sdrService.setDecimation(1);
  await sdrService.setSampleRate(2_400_000);
  sdrService.removeVfo('B');
  await sdrService.tune('A', 98_800_000);
  return scene;
}

describe('scenes', () => {
  it('saves the whole receiver, and never names a VFO or shows on the spectrum', async () => {
    await connect();
    sdrService.addVfo(118_300_000, 'am');
    sdrService.addVfo(119_450_000, 'am');
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Airport' });
    expect(scene).toMatchObject({
      kind: 'scene', mode: null, showOnSpectrum: false, includeInScan: false,
      scene: { centerHz: sdrService.captureCenterHz, sampleRate: 2_400_000, activeIndex: 2 },
    });
    expect(scene.scene.vfos.map(v => v.freqHz)).toEqual([145_500_000, 118_300_000, 119_450_000]);
    expect(sdrService.matchingBookmark(scene.freqHz, 12_500)).toBeNull();
  });

  it('a scene is its centre, with no mode, no width and no squelch of its own, whatever the caller passes', async () => {
    await connect();
    sdrService.setVfoSolo('A', true);
    sdrService.addManualNotch('A', 1000);
    const scene = sdrService.addBookmark({
      kind: 'scene', name: '  Two m  ', freqHz: 1, mode: 'am', bandwidthHz: 9000, squelchDb: -50,
      showOnSpectrum: true, includeInScan: true, group: 'Scenes', colour: 'info', tags: ['local'], notes: 'n',
      scene: { centerHz: 1, sampleRate: 250_000, decimation: 16, activeIndex: 0, vfos: [] },
    });
    expect(scene).toMatchObject({
      kind: 'scene', name: 'Two m', freqHz: 145_500_000, mode: null, bandwidthHz: null, squelchDb: null,
      showOnSpectrum: false, includeInScan: false, group: 'Scenes', colour: 'info', tags: ['local'], notes: 'n',
      scene: { centerHz: 145_500_000, sampleRate: 2_400_000, decimation: 1, activeIndex: 0 },
    });
    // Every tuning field of the VFO, no id (apply numbers them A…).
    const [vfo] = scene.scene.vfos;
    expect(vfo).toMatchObject({ freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500, solo: true, manualNotches: [1000], squelchEnabled: false, squelchDbfs: -60 });
    expect(vfo.id).toBeUndefined();
    // A copy: editing the receiver later does not edit the scene.
    sdrService.addManualNotch('A', 2000);
    expect(scene.scene.vfos[0].manualNotches).toEqual([1000]);
    // Persisted with the bookmarks.
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)).bookmarks.at(-1)).toMatchObject({ kind: 'scene', scene: { centerHz: 145_500_000 } });
    // Frequency bookmarks say what they are.
    expect(sdrService.addBookmark({ freqHz: 7_074_000, name: 'FT8', mode: 'usb' })).toMatchObject({ kind: 'frequency' });
  });

  it('matchingBookmark skips a scene but still finds a frequency bookmark on the same Hz', async () => {
    await connect();
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Centre' });
    expect(sdrService.matchingBookmark(145_500_000, 12_500)).toBeNull();
    const freq = sdrService.addBookmark({ freqHz: 145_500_000, name: 'S20', mode: 'nfm' });
    expect(sdrService.matchingBookmark(145_500_000, 12_500)?.id).toBe(freq.id);
    expect(scene.freqHz).toBe(145_500_000);
  });

  it(`refuses a scene past ${MAX_SCENES}, and says so before the press`, () => {
    expect(MAX_SCENES).toBe(100);
    expect(sdrService.scenesFull()).toBe(false);
    for (let i = 0; i < MAX_SCENES; i++) expect(sdrService.addBookmark({ kind: 'scene', name: `S${i}` })).not.toBeNull();
    expect(sdrService.scenesFull()).toBe(true);
    const count = sdrService.bookmarks.length;
    expect(sdrService.addBookmark({ kind: 'scene', name: 'One more' })).toBeNull();
    expect(sdrService.bookmarks).toHaveLength(count);
    // Frequency bookmarks are not capped by it, and a Recapture is no new scene.
    expect(sdrService.addBookmark({ freqHz: 7_074_000, name: 'FT8', mode: 'usb' })).not.toBeNull();
    expect(sdrService.updateBookmark(sdrService.bookmarks[0].id, { recapture: true })).not.toBeNull();
  });

  it('applies rate, centre, every VFO and the active one', async () => {
    await connect();
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Here' });
    while (sdrService.vfos.length > 1) sdrService.removeVfo(sdrService.vfos.at(-1).id);
    await sdrService.tune('A', 98_800_000);
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: true });
    expect(sdrService.vfos.map(v => [v.id, v.freqHz])).toEqual(scene.scene.vfos.map((v, i) => ['ABCDEF'[i], v.freqHz]));
    expect(sdrService.captureCenterHz).toBe(scene.scene.centerHz);
  });

  it('a scene with a different rate, decimation and three VFOs comes back whole, with channels and one VFO publish', async () => {
    await connect();
    await sdrService.setSampleRate(1_024_000);
    await sdrService.setDecimation(2);
    sdrService.addVfo(145_400_000, 'nfm');
    sdrService.addVfo(145_450_000, 'am');
    sdrService.setVfoMuted('C', true);
    sdrService.setActiveVfo('B');
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Narrow' });
    expect(scene.scene).toMatchObject({ sampleRate: 1_024_000, decimation: 2, activeIndex: 1 });

    await sdrService.setDecimation(1);
    await sdrService.setSampleRate(2_400_000);
    while (sdrService.vfos.length > 1) sdrService.removeVfo(sdrService.vfos.at(-1).id);
    await sdrService.tune('A', 433_500_000);

    const vfos = listen('sdrVfos');
    const settings = listen('sdrSettings');
    try {
      expect(await sdrService.applyScene(scene.id)).toEqual({ ok: true });
    } finally {
      vfos.off();
      settings.off();
    }
    expect(sdrService.settings).toMatchObject({ sampleRate: 1_024_000, decimation: 2 });
    expect(sdrService.radio.getSampleRate()).toBe(1_024_000);
    expect(sdrService.captureCenterHz).toBe(145_500_000);
    expect(sdrService.vfos.map(v => [v.id, v.freqHz, v.mode, v.muted])).toEqual([
      ['A', 145_500_000, 'nfm', false], ['B', 145_400_000, 'nfm', false], ['C', 145_450_000, 'am', true],
    ]);
    expect(sdrService.activeVfoId).toBe('B');
    expect([...sdrService.channels.keys()]).toEqual(['A', 'B', 'C']);
    expect(sdrService.effectiveRate()).toBe(512_000);
    // The list changes once, at the end; the panels hear the last settings.
    expect(vfos.seen).toHaveLength(1);
    expect(vfos.seen[0]).toMatchObject({ activeVfoId: 'B' });
    expect(settings.seen.at(-1)).toMatchObject({ sampleRate: 1_024_000, decimation: 2, captureCenterHz: 145_500_000 });
    // Persisted for this stick; the scene itself was not touched.
    expect(sdrService.profiles.sticks[KEY]).toMatchObject({ sampleRate: 1_024_000, decimation: 2, activeVfoId: 'B' });
    expect(sdrService.profiles.sticks[KEY].vfos.map(v => v.id)).toEqual(['A', 'B', 'C']);
    // The receiver's VFOs are copies: editing one leaves the stored scene alone.
    sdrService.setVfoMuted('A', true);
    expect(sdrService.bookmarks.find(b => b.id === scene.id).scene.vfos[0].muted).toBe(false);
    // Blocks run through the new chain without error.
    sdrService.radio.emit(block(4096));
  });

  it('rolls back everything when the stick refuses the centre', async () => {
    await connect();
    sdrService.addVfo(144_800_000, 'nfm');
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Two' });
    sdrService.removeVfo('B');
    await sdrService.tune('A', 98_800_000);
    const before = { centre: sdrService.captureCenterHz, vfos: sdrService.getVfos() };
    vi.spyOn(sdrService.radio, 'setFrequency').mockRejectedValueOnce(new Error('refused'));
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'tuneFailed' });
    expect(sdrService.getVfos()).toEqual(before.vfos);
    expect(sdrService.captureCenterHz).toBe(before.centre);
  });

  it('a refused centre also puts back the rate and decimation it changed first, and the view, and publishes no VFO change', async () => {
    const scene = await narrowSceneThenElsewhere({ decimation: 4 });
    sdrService.setViewWidth(600_000);
    sdrService.setViewCenter(99_000_000);
    const before = { vfos: sdrService.getVfos(), active: sdrService.activeVfoId, centre: sdrService.captureCenterHz, view: { ...sdrService.view } };
    const radio = sdrService.radio;
    vi.spyOn(radio, 'setFrequency').mockRejectedValueOnce(new Error('refused'));
    const vfos = listen('sdrVfos');
    try {
      expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'tuneFailed' });
    } finally {
      vfos.off();
    }
    expect(sdrService.settings).toMatchObject({ sampleRate: 2_400_000, decimation: 1 });
    expect(radio.getSampleRate()).toBe(2_400_000);
    expect(sdrService.effectiveRate()).toBe(2_400_000);
    expect(sdrService.captureCenterHz).toBe(before.centre);
    expect(radio.getFrequency()).toBe(before.centre);
    expect(sdrService.view).toEqual(before.view);
    expect(sdrService.getVfos()).toEqual(before.vfos);
    expect(sdrService.activeVfoId).toBe(before.active);
    expect(vfos.seen).toHaveLength(0);
    expect(sdrService.profiles.sticks[KEY]).toMatchObject({ sampleRate: 2_400_000, decimation: 1 });
  });

  it('a rollback keeps what the user changed while the apply waited: only a value the scene set goes back', async () => {
    const scene = await narrowSceneThenElsewhere({ decimation: 2 });
    const tune = holdTune();
    const applying = sdrService.applyScene(scene.id);
    await vi.waitFor(() => expect(sdrService.radio.setFrequency).toHaveBeenCalled());
    expect(sdrService.settings).toMatchObject({ sampleRate: 1_024_000, decimation: 2 });
    // The user picks decimation 4 while the stick still tunes.
    await sdrService.setDecimation(4);
    tune.reject();
    expect(await applying).toEqual({ ok: false, reason: 'tuneFailed' });
    expect(sdrService.settings.decimation).toBe(4);
    expect(sdrService.settings.sampleRate).toBe(2_400_000);
    expect(sdrService.radio.getSampleRate()).toBe(2_400_000);
    expect(sdrService.effectiveRate()).toBe(600_000);
  });

  it('a refused rate changes nothing else and says rateFailed', async () => {
    const scene = await narrowSceneThenElsewhere();
    const before = { vfos: sdrService.getVfos(), centre: sdrService.captureCenterHz };
    const radio = sdrService.radio;
    vi.spyOn(radio, 'setSampleRate').mockRejectedValueOnce(new Error('refused'));
    const tune = vi.spyOn(radio, 'setFrequency');
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'rateFailed' });
    expect(sdrService.settings.sampleRate).toBe(2_400_000);
    expect(tune).not.toHaveBeenCalled();
    expect(sdrService.captureCenterHz).toBe(before.centre);
    expect(sdrService.getVfos()).toEqual(before.vfos);
  });

  it('a refused decimation puts the rate back and says rateFailed', async () => {
    const scene = await narrowSceneThenElsewhere({ decimation: 2 });
    const before = sdrService.getVfos();
    // The chain cannot be built for the scene's factor (by value, not by call order).
    const rebuild = sdrService.rebuildDecimator.bind(sdrService);
    vi.spyOn(sdrService, 'rebuildDecimator').mockImplementation(async () => {
      if (sdrService.settings.decimation === 2) throw new Error('no chunk');
      return rebuild();
    });
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'rateFailed' });
    expect(sdrService.settings).toMatchObject({ sampleRate: 2_400_000, decimation: 1 });
    expect(sdrService.radio.getSampleRate()).toBe(2_400_000);
    expect(sdrService.getVfos()).toEqual(before);
  });

  it('a fault after the stick took the centre (a channel that cannot be built) rolls back and leaves the VFOs and channels as they were', async () => {
    const scene = await narrowSceneThenElsewhere();
    const before = { vfos: sdrService.getVfos(), centre: sdrService.captureCenterHz, channels: [...sdrService.channels.entries()] };
    // Only the VFO list's replacement builds channels during an apply.
    vi.spyOn(sdrService, 'createChannel').mockImplementationOnce(() => { throw new Error('no channel'); });
    const vfos = listen('sdrVfos');
    try {
      expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'tuneFailed' });
    } finally {
      vfos.off();
    }
    expect(sdrService.getVfos()).toEqual(before.vfos);
    expect([...sdrService.channels.entries()]).toEqual(before.channels);
    expect(sdrService.captureCenterHz).toBe(before.centre);
    expect(sdrService.radio.getFrequency()).toBe(before.centre);
    expect(sdrService.settings.sampleRate).toBe(2_400_000);
    expect(vfos.seen).toHaveLength(0);
  });

  it('a centre the HF path cannot reach is refused before anything moves', async () => {
    await connect();
    await sdrService.setHfMode('off');
    // A scene saved where HF was reachable (stored by hand: this stick cannot centre on 7 MHz now).
    sdrService.bookmarks = [{
      id: 'bm-hf', kind: 'scene', freqHz: 7_100_000, mode: null, name: 'HF', bandwidthHz: null, squelchDb: null,
      group: 'Favourites', tags: [], colour: 'accent', notes: '', showOnSpectrum: false, includeInScan: false,
      scene: { centerHz: 7_100_000, sampleRate: 2_400_000, decimation: 1, activeIndex: 0, vfos: [{ ...sdrService.getVfos()[0], freqHz: 7_100_000, mode: 'lsb' }] },
    }];
    const tune = vi.spyOn(sdrService.radio, 'setFrequency');
    const before = sdrService.getVfos();
    expect(await sdrService.applyScene('bm-hf')).toEqual({ ok: false, reason: 'tuneFailed' });
    expect(tune).not.toHaveBeenCalled();
    expect(sdrService.getVfos()).toEqual(before);
  });

  it('is busy while the filter measurement or the USB test owns the stick, and while another scene applies', async () => {
    await connect();
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Here' });
    sdrService.exclusive = { kind: 'filter-measure' };
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'busy' });
    sdrService.exclusive = null;
    sdrService.usbTestRunning = true;
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'busy' });
    sdrService.usbTestRunning = false;

    await sdrService.tune('A', 98_800_000);
    const tune = holdTune();
    const first = sdrService.applyScene(scene.id);
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'busy' });
    tune.resolve();
    expect(await first).toEqual({ ok: true });
    expect(sdrService.captureCenterHz).toBe(145_500_000);
  });

  it('is busy while a connect (STARTING) or a disconnect (STOPPING) is under way', async () => {
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Idle' });
    const connecting = sdrService.connect({ ...STICK });
    expect(sdrService.status).toBe('starting');
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'busy' });
    expect(await connecting).toBe(true);
    const stopping = sdrService.disconnect();
    expect(sdrService.status).toBe('stopping');
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'busy' });
    await stopping;
  });

  it('is unknown for a missing id and for a frequency bookmark; never rejects', async () => {
    const freq = sdrService.addBookmark({ freqHz: 145_500_000, name: 'S20', mode: 'nfm' });
    expect(await sdrService.applyScene('missing')).toEqual({ ok: false, reason: 'unknown' });
    expect(await sdrService.applyScene(freq.id)).toEqual({ ok: false, reason: 'unknown' });
    expect(await sdrService.applyScene(undefined)).toEqual({ ok: false, reason: 'unknown' });
  });

  it('applies only to a running stick: idle or lost it is notRunning and changes nothing', async () => {
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Idle' });
    sdrService.addVfo(145_400_000, 'nfm');
    sdrService.settings.sampleRate = 1_024_000;
    const idle = { vfos: sdrService.getVfos(), active: sdrService.activeVfoId };
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'notRunning' });
    expect(sdrService.getVfos()).toEqual(idle.vfos);
    expect(sdrService.activeVfoId).toBe(idle.active);
    expect(sdrService.settings.sampleRate).toBe(1_024_000);
    sdrService.settings.sampleRate = 2_400_000;
    sdrService.removeVfo('B');

    await connect();
    sdrService.addVfo(145_400_000, 'nfm');
    sdrService.radio.emit({ type: 'error', error: new Error('unplugged') });
    expect(sdrService.error?.code).toBe('lost');
    await sdrService.streamLoss;
    const lost = sdrService.getVfos();
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'notRunning' });
    expect(sdrService.getVfos()).toEqual(lost);
  });

  it('a stick lost mid-apply: notRunning, the centre never lands, the rate the scene set is put back in memory and the profile', async () => {
    const scene = await narrowSceneThenElsewhere();
    const before = { vfos: sdrService.getVfos(), centre: sdrService.captureCenterHz };
    const radio = sdrService.radio;
    const tune = holdTune();
    const applying = sdrService.applyScene(scene.id);
    await vi.waitFor(() => expect(radio.setFrequency).toHaveBeenCalled());
    expect(sdrService.settings.sampleRate).toBe(1_024_000);
    radio.emit({ type: 'error', error: new Error('unplugged') });
    tune.resolve();
    expect(await applying).toEqual({ ok: false, reason: 'notRunning' });
    expect(sdrService.error?.code).toBe('lost');
    expect(sdrService.captureCenterHz).toBe(before.centre);
    expect(sdrService.getVfos()).toEqual(before.vfos);
    expect(sdrService.settings.sampleRate).toBe(2_400_000);
    expect(sdrService.profiles.sticks[KEY]).toMatchObject({ sampleRate: 2_400_000 });
    expect(sdrService.profiles.sticks[KEY].vfos.map(v => v.freqHz)).toEqual([98_800_000]);
  });

  it('a Disconnect mid-apply: notRunning, and the stick\'s stored profile is the one from before the apply', async () => {
    const scene = await narrowSceneThenElsewhere();
    const before = sdrService.getVfos();
    const radio = sdrService.radio;
    const tune = holdTune();
    const applying = sdrService.applyScene(scene.id);
    await vi.waitFor(() => expect(radio.setFrequency).toHaveBeenCalled());
    const stopping = sdrService.disconnect();
    tune.resolve();
    expect(await applying).toEqual({ ok: false, reason: 'notRunning' });
    await stopping;
    expect(sdrService.status).toBe('idle');
    expect(sdrService.getVfos()).toEqual(before);
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY)).sticks[KEY];
    expect(stored).toMatchObject({ sampleRate: 2_400_000, decimation: 1, activeVfoId: 'A' });
    expect(stored.vfos.map(v => v.freqHz)).toEqual([98_800_000]);
  });

  it('a scene captured with no stick takes the centre the next connect would (m-e: the VFO a quarter of the rate off DC)', () => {
    sdrService.vfos[0].freqHz = 118_300_000;
    sdrService.vfos[0].mode = 'am';
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Tower' });
    expect(scene).toMatchObject({ freqHz: 118_300_000 - 600_000, scene: { centerHz: 118_300_000 - 600_000, activeIndex: 0 } });
  });

  it('Recapture takes the receiver again; the frequency and mode of a scene are not editable', async () => {
    await connect();
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'One', notes: 'first' });
    sdrService.addVfo(145_400_000, 'am');
    expect(sdrService.updateBookmark(scene.id, { name: 'Renamed', freqHz: 1, mode: 'am', showOnSpectrum: true, includeInScan: true, bandwidthHz: 9000 }))
      .toMatchObject({ id: scene.id, kind: 'scene', name: 'Renamed', freqHz: 145_500_000, mode: null, showOnSpectrum: false, includeInScan: false, bandwidthHz: null });
    expect(sdrService.bookmarks.find(b => b.id === scene.id).scene.vfos).toHaveLength(1);
    // A name the strict rule refuses still refuses the whole patch.
    expect(sdrService.updateBookmark(scene.id, { name: '  ', recapture: true })).toBeNull();
    expect(sdrService.bookmarks.find(b => b.id === scene.id).scene.vfos).toHaveLength(1);

    await sdrService.tune('B', 146_000_000);
    const at = sdrService.bookmarks.findIndex(b => b.id === scene.id);
    const again = sdrService.updateBookmark(scene.id, { recapture: true, notes: 'second' });
    expect(again).toMatchObject({ id: scene.id, name: 'Renamed', notes: 'second', freqHz: sdrService.captureCenterHz });
    expect(again.scene.vfos.map(v => [v.freqHz, v.mode])).toEqual([[145_500_000, 'nfm'], [146_000_000, 'am']]);
    expect(again.scene.activeIndex).toBe(1);
    expect(sdrService.bookmarks.findIndex(b => b.id === scene.id)).toBe(at);

    // `recapture` means nothing to a frequency bookmark.
    const freq = sdrService.addBookmark({ freqHz: 7_074_000, name: 'FT8', mode: 'usb' });
    expect(sdrService.updateBookmark(freq.id, { recapture: true, notes: 'x' })).toMatchObject({ kind: 'frequency', freqHz: 7_074_000, notes: 'x' });
    expect(sdrService.bookmarks.find(b => b.id === freq.id).scene).toBeUndefined();
  });

  it('"Tune to" on a scene applies the scene; it never tunes a VFO to the centre', async () => {
    await connect();
    sdrService.addVfo(145_400_000, 'am');
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Two' });
    sdrService.removeVfo('B');
    await sdrService.tune('A', 98_800_000);
    expect(await sdrService.applyBookmark(scene.id)).toBe(true);
    expect(sdrService.vfos.map(v => v.freqHz)).toEqual([145_500_000, 145_400_000]);
  });
});
