import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { buildChannels, planWindows } from '@/sdr/scan/scanPlan';
import { levelNoiseBandwidthHz } from '@/sdr/scan/channelPower';
import { VfoChannel } from '@/sdr/vfo/vfo-channel.js';
import { DECIMATION_OPTIONS } from '@/sdr/tuning';
import { ControlPriority, RtlCom } from '@/sdr/usb/rtl-com.js';
import config from '@/const/config';
import { iqSource } from './helpers/scanSignal.js';

// The default sample rate is 1.8 MS/s. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// The scan engine (src/sdr/scan/) inside the session. The
// engine's Radio is faked as in sdrSessionSeams.test.js
// (tests/unit/helpers/fakeSdrRadio.js); blocks go in through the radio's
// own event, as the RDS wiring test drives them. The radio is read as
// `sdrService.radio`, never through the fake module's list.
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

// Several cases stream seconds of IQ through the real DSP: under a parallel
// run the 5 s default cut them off mid-stream, and an aborted case kept
// feeding the singleton under the next one.
vi.setConfig({ testTimeout: 30_000 });

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, MAX_SCAN_LOCKOUTS, SCAN_IDLE, scanHitsCsv } = await import('@/sdr/SdrService');
const { SCAN_IDLE: HOOK_IDLE, useActivity, useScan, useScanHits, useScanStatus } = await import('@/features/sdr/useScan');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'SCAN', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const OTHER = Object.freeze({ ...STICK, serialNumber: 'OTHER' });
const KEY = '3034:10296:SCAN';
const SETTINGS_KEY = 'ats-mini-sdr-settings';
const RATE = 2_400_000;
const BLOCK = 16_384;
// A one-window plan around the connect centre (145.5 MHz): 144 channels, none on DC.
const ONE_WINDOW = Object.freeze({ fromHz: 144_606_250, toHz: 146_393_750, stepHz: 12_500 });

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// Cheap complex noise (uniform, seeded) for the sweeping stretches.
let seed = 1;
function noiseBlock(n = BLOCK, amp = 0.01) {
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    I[i] = ((seed / 4294967296) * 2 - 1) * amp;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    Q[i] = ((seed / 4294967296) * 2 - 1) * amp;
  }
  return { type: 'samples', I, Q };
}

// A carrier `offsetHz` from the capture centre over noise (the helper).
function toneBlock(offsetHz, dbfs, samples = BLOCK, rate = RATE) {
  const { I, Q } = iqSource({ rate, noiseDbfs: -50, tones: [{ offsetHz, dbfs }], seed: 11 }).next(samples);
  return { type: 'samples', I, Q };
}

// Feed `ms` of stream, one block at a time, letting a hop settle between
// blocks. `make(i)` builds block i (noise by default).
async function stream(ms, make = () => noiseBlock(), rate = sdrService.radio.getSampleRate()) {
  const blocks = Math.ceil((rate * ms) / 1000 / BLOCK);
  for (let i = 0; i < blocks; i++) {
    if (!sdrService.radio) return;
    sdrService.radio.emit(make(i));
    await tick();
  }
}

// A carrier at an absolute frequency, present only while the capture holds it
// (outside it would alias into another channel).
const toneAt = (absHz, dbfs = -30) => () => {
  const offset = absHz - sdrService.captureCenterHz;
  return Math.abs(offset) < sdrService.radio.getSampleRate() * 0.42 ? toneBlock(offset, dbfs) : noiseBlock();
};

function listen(...names) {
  const seen = Object.fromEntries(names.map(name => [name, []]));
  const handlers = names.map(name => [name, detail => seen[name].push(detail)]);
  for (const [name, fn] of handlers) eventBus.on(name, fn);
  return { seen, off: () => { for (const [name, fn] of handlers) eventBus.off(name, fn); } };
}

const FIRST = {
  vfos: JSON.stringify(sdrService.vfos),
  activeVfoId: sdrService.activeVfoId,
  bookmarks: JSON.stringify(sdrService.bookmarks),
  recordings: sdrService.recordings,
};

// Connected, the capture on 145.5 MHz (connect itself starts a quarter of
// the rate off the VFO; these cases lay their plans around
// 145.5).
async function connect(stick = STICK) {
  expect(await sdrService.connect({ ...stick })).toBe(true);
  await sdrService.recenter(145_500_000);
  sdrService.radio.log.length = 0;
  return sdrService.radio;
}

function setScanner(patch) {
  for (const [key, value] of Object.entries(patch)) expect(sdrService.setScannerOption(key, value)).toEqual({ ok: true });
}

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  vi.useRealTimers();
  sdrService.stopScan();
  sdrService.exclusive = null;
  sdrService.usbTestRunning = false;
  if (sdrService.streamLoss) await sdrService.streamLoss;
  await sdrService.disconnect();
  // A tail a case left waiting on a stick it never released.
  sdrService.scanTail = null;
  sdrService.scanEnding = null;
  sdrService.pendingScanHop = null;
  sdrService.workletNode = null;
  sdrService.profiles.sticks = {};
  sdrService.recordingEngine.disarmSchedule();
  sdrService.scanEngine.clearHits();
  sdrService.vfos = JSON.parse(FIRST.vfos);
  sdrService.activeVfoId = FIRST.activeVfoId;
  sdrService.bookmarks = JSON.parse(FIRST.bookmarks);
  sdrService.persistBookmarks();
  sdrService.recordings = FIRST.recordings;
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('starting a scan', () => {
  it('1. without a stick it is notRunning and publishes nothing', async () => {
    const events = listen('sdrScan');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'notRunning' });
    } finally {
      events.off();
    }
    expect(events.seen.sdrScan).toHaveLength(0);
    expect(sdrService.scan.state).toBe('idle');
  });

  it('2. a plan inside the capture sweeps from where it is (one window, no retune), the scan VFO silent', async () => {
    const radio = await connect();
    setScanner(ONE_WINDOW);
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.scan).toMatchObject({
      state: 'sweeping', hops: false, recentre: false, vfoId: 'A', channels: 144,
      fromHz: ONE_WINDOW.fromHz, toHz: ONE_WINDOW.toHz, stepHz: 12_500,
    });
    await stream(150);
    expect(radio.log.filter(([name]) => name === 'setFrequency')).toHaveLength(0);
    // VFO A is the only VFO and the scan silences it while it sweeps.
    expect(posted).toHaveLength(0);
    expect(sdrService.getActiveVfo().muted).toBe(false);
    expect(sdrService.scan.state).toBe('sweeping');
  });

  it('2b. a range that holds 145.5 on DC recentres once at Start and never hops', async () => {
    const radio = await connect();
    // 144.75–146.25 MHz fits the measured 0.75 of 2.4 MS/s.
    setScanner({ fromHz: 144_750_000, toHz: 146_250_000, stepHz: 12_500 });
    const settings = listen('sdrSettings');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      await stream(400);
    } finally {
      settings.off();
    }
    expect(sdrService.scan).toMatchObject({ state: 'sweeping', hops: false, recentre: true, windows: 1 });
    expect(radio.log.filter(([name]) => name === 'setFrequency')).toHaveLength(1);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    // The one move is an ordinary recentre: the panels hear it once.
    expect(settings.seen.sdrSettings.filter(s => s.captureCenterHz === sdrService.captureCenterHz)).toHaveLength(1);
  });

  // The default range is 144.700–146.000 MHz,
  // one window with the measured 0.75 share; the whole 144–146 MHz band
  // hops over two.
  it('2c. the default range (144.700–146.000) is one window; the whole 144–146 hops over two', async () => {
    await connect();
    expect(sdrService.settings.scanner).toMatchObject({ source: 'range', fromHz: 144_700_000, toHz: 146_000_000, stepHz: 12_500 });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.scan).toMatchObject({ state: 'sweeping', hops: false, windows: 1, channels: 105 });
    await sdrService.stopScan();
    setScanner({ fromHz: 144_000_000, toHz: 146_000_000 });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.scan).toMatchObject({ state: 'sweeping', hops: true, windows: 2, channels: 161 });
  });

  it('refuses an empty, an invalid and a too-fine plan, and a squelch threshold with no squelch', async () => {
    await connect();
    setScanner({ source: 'list', list: [] });
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'empty' });
    setScanner({ source: 'range', fromHz: 146_000_000, toHz: 144_000_000 });
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'invalid' });
    setScanner({ fromHz: 100_000_000, toHz: 140_000_000, stepHz: 12_500 });
    expect(await sdrService.startScan()).toMatchObject({ ok: false, reason: 'tooMany' });

    // 100 Hz steps at 2.4 MS/s span fewer than two scanner bins: the
    // refusal names the highest rate the stick offers at which they fit.
    setScanner({ fromHz: 145_400_000, toHz: 145_401_000, stepHz: 100 });
    const candidates = [...new Set(config.sdr.sampleRates.flatMap(rate => DECIMATION_OPTIONS.map(d => rate / d)))];
    const { channels } = buildChannels(sdrService.settings.scanner, []);
    const expected = planWindows(channels, { rateHz: RATE, captureCentreHz: sdrService.captureCenterHz, candidateRates: candidates });
    expect(expected.suggestRate).toEqual(expect.any(Number));
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'stepTooFine', suggestRate: expected.suggestRate });

    setScanner({ ...ONE_WINDOW, threshold: 'squelch' });
    // The factory squelch is off (the old level 0).
    expect(sdrService.getActiveVfo().squelchEnabled).toBe(false);
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'noSquelch' });
    expect(sdrService.scan.state).toBe('idle');
  });

  it('refuses before Start a plan whose windows the stick cannot tune (HF off below the tuner floor)', async () => {
    const radio = await connect();
    await sdrService.setHfMode('off');
    setScanner({ fromHz: 7_000_000, toHz: 7_300_000, stepHz: 12_500 });
    const before = radio.log.filter(([name]) => name === 'setFrequency').length;
    const result = await sdrService.startScan();
    expect(result).toMatchObject({ ok: false, reason: 'untunable' });
    expect(result.freqHz).toBeLessThan(24_000_000);
    expect(radio.log.filter(([name]) => name === 'setFrequency')).toHaveLength(before);
    expect(sdrService.scan.state).toBe('idle');
  });

  it('is single flight, and a Start while a scan runs changes nothing', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    const start = vi.spyOn(sdrService.scanEngine, 'start');
    const [a, b] = [sdrService.startScan(), sdrService.startScan()];
    expect(a).toBe(b);
    expect(await a).toEqual({ ok: true });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('hands the engine the meter widths of real channels: the scan VFO, each mode, and each channel with its own mode and width', async () => {
    await connect();
    sdrService.bookmarks = [];
    sdrService.addBookmark({ freqHz: 145_200_000, name: 'Tower', mode: 'am', bandwidthHz: 9_000 });
    sdrService.addBookmark({ freqHz: 145_250_000, name: 'Rep', mode: 'nfm' });
    sdrService.addBookmark({ freqHz: 145_300_000, name: 'Plain' });
    setScanner({ source: 'bookmarks' });
    const start = vi.spyOn(sdrService.scanEngine, 'start');
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const [plan, options] = start.mock.calls[0];
    expect(plan).toMatchObject({ ok: true, hops: false, windows: expect.any(Array), fftSize: expect.any(Number) });
    const rate = sdrService.effectiveRate();
    expect(options.levelBwHz).toBe(levelNoiseBandwidthHz(sdrService.channels.get('A')));
    expect(options.levelBwHzByMode).toEqual({
      am: levelNoiseBandwidthHz(new VfoChannel({ sampleRate: rate, mode: 'am' })),
      nfm: levelNoiseBandwidthHz(new VfoChannel({ sampleRate: rate, mode: 'nfm' })),
    });
    const byFreq = Object.fromEntries(plan.channels.map(ch => [ch.freqHz, ch]));
    expect(byFreq[145_200_000].levelBwHz).toBe(levelNoiseBandwidthHz(new VfoChannel({ sampleRate: rate, mode: 'am', bandwidth: 9_000 })));
    expect(byFreq[145_250_000].levelBwHz).toBe(levelNoiseBandwidthHz(new VfoChannel({ sampleRate: rate, mode: 'nfm' })));
    // A channel with neither: the scan VFO's own meter (the engine's fallback).
    expect(byFreq[145_300_000].levelBwHz).toBeUndefined();
    expect(options).toMatchObject({ dwellMs: 100, resumeMs: 3000, onSignal: 'listen', threshold: { auto: true }, lockouts: [] });

    // The scan VFO's mode changes: its meter width follows (setOptions).
    const setOptions = vi.spyOn(sdrService.scanEngine, 'setOptions');
    sdrService.setVfoMode('A', 'am');
    expect(setOptions).toHaveBeenCalledWith(expect.objectContaining({ levelBwHz: levelNoiseBandwidthHz(sdrService.channels.get('A')) }));
  });
});

describe('holding and letting go', () => {
  it('3. a carrier on a channel holds: VFO A moves there once and is heard', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(60);
    expect(posted).toHaveLength(0);
    const events = listen('sdrVfos', 'sdrSettings');
    try {
      await stream(200, () => toneBlock(145_618_750 - 145_500_000, -30));
    } finally {
      events.off();
    }
    expect(sdrService.scan).toMatchObject({ state: 'holding', hold: { freqHz: 145_618_750 } });
    expect(sdrService.getActiveVfo().freqHz).toBe(145_618_750);
    expect(sdrService.channels.get('A').getOffset()).toBe(118_750);
    expect(events.seen.sdrVfos).toHaveLength(1);
    // A one-window scan keeps the live display: no settings for the hold.
    expect(events.seen.sdrSettings).toHaveLength(0);
    expect(posted.length).toBeGreaterThan(0);
    expect(sdrService.scanHits.at(-1)).toMatchObject({ freqHz: 145_618_750 });
  });

  it('a bookmark channel brings its mode and width; Skip puts the VFO back, keeping what the user changed meanwhile', async () => {
    await connect();
    sdrService.bookmarks = [];
    sdrService.addBookmark({ freqHz: 145_200_000, name: 'Tower', mode: 'am', bandwidthHz: 9_000 });
    setScanner({ source: 'bookmarks' });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(200, () => toneBlock(145_200_000 - 145_500_000, -30));
    expect(sdrService.scan.state).toBe('holding');
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 145_200_000, mode: 'am', bandwidth: 9_000 });
    expect(sdrService.scan.hold).toMatchObject({ freqHz: 145_200_000 });
    expect(sdrService.skipScan()).toBe(true);
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500 });
    expect(sdrService.channels.get('A').getMode()).toBe('nfm');

    // Held again (the carrier closes, then opens): the user picks USB during the hold.
    await stream(4000, i => (i < 40 ? noiseBlock() : toneBlock(145_200_000 - 145_500_000, -30)));
    expect(sdrService.scan.state).toBe('holding');
    sdrService.setVfoMode('A', 'usb');
    expect(sdrService.stopScan()).toBe(true);
    // Stop puts the frequency back; the mode is the user's now and stays.
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 145_500_000, mode: 'usb' });
  });

  it('Stop over a hold puts the scan VFO back where the scan found it, and Pause leaves it audible where it is', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(200, () => toneBlock(118_750, -30));
    expect(sdrService.scan.state).toBe('holding');
    expect(sdrService.pauseScan()).toBe(true);
    expect(sdrService.scan.state).toBe('paused');
    posted.length = 0;
    await stream(60);
    expect(posted.length).toBeGreaterThan(0);
    expect(sdrService.getActiveVfo().freqHz).toBe(145_618_750);
    expect(sdrService.resumeScan()).toBe(true);
    expect(sdrService.scan.state).toBe('holding');
    const stopped = listen('sdrScanStopped');
    try {
      expect(sdrService.stopScan()).toBe(true);
    } finally {
      stopped.off();
    }
    expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'user' });
    expect(sdrService.getActiveVfo().freqHz).toBe(145_500_000);
    // The user's own Stop is no news: no stop event to toast.
    expect(stopped.seen.sdrScanStopped).toHaveLength(0);
    expect(sdrService.stopScan()).toBe(false);
  });
});

describe('what stops a scan', () => {
  const at = { startUtc: () => new Date().toISOString() };
  it.each([
    ['tuned', {}, () => sdrService.tune('A', 145_000_000)],
    ['rate', {}, () => sdrService.setSampleRate(1_024_000)],
    ['rate', { label: 'decimation' }, () => sdrService.setDecimation(2)],
    ['rate', { label: 'HF path' }, () => sdrService.setHfMode('off')],
    ['removed', { second: 145_600_000 }, () => sdrService.removeVfo('A')],
    ['recentred', { second: 150_000_000 }, () => sdrService.activateVfoWithRecenter('B')],
    ['recentred', { second: 150_000_000, label: 'a tune of another VFO that moves the capture' }, () => sdrService.tune('B', 160_000_000)],
    ['scene', { scene: true }, () => sdrService.applyScene(sdrService.bookmarks.at(-1).id)],
    ['schedule', { schedule: true }, () => sdrService.fireScheduleEntry({ id: 'sch', startUtc: at.startUtc(), minutes: 15, freqHz: 145_200_000, mode: 'nfm' })],
    ['busy', { label: 'the USB test' }, () => sdrService.runUsbTest().catch(() => null)],
    ['disconnected', {}, () => sdrService.disconnect()],
  ])('4. %s (%o)', async (reason, setup, act) => {
    await connect();
    if (setup.second) {
      sdrService.addVfo(setup.second, 'nfm');
      sdrService.setActiveVfo('A');
    }
    if (setup.scene) sdrService.addBookmark({ kind: 'scene', name: 'Here' });
    if (setup.schedule) vi.spyOn(sdrService, 'startRecording').mockResolvedValue({ ok: true });
    setScanner(ONE_WINDOW);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(30);
    const stopped = listen('sdrScanStopped');
    try {
      await act();
    } finally {
      stopped.off();
    }
    expect(sdrService.scan).toMatchObject({ state: 'idle', reason });
    expect(stopped.seen.sdrScanStopped).toHaveLength(1);
    expect(stopped.seen.sdrScanStopped[0]).toMatchObject({ reason, vfoId: 'A' });
  });

  it('a tune of another VFO inside the capture, a mode, bandwidth or squelch change do not stop it', async () => {
    await connect();
    sdrService.addVfo(145_600_000, 'nfm');
    sdrService.setActiveVfo('A');
    setScanner(ONE_WINDOW);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await sdrService.tune('B', 145_700_000);
    sdrService.setVfoMode('A', 'am');
    sdrService.setVfoBandwidth('A', 10_000);
    sdrService.setVfoSquelchDb('A', -48);
    sdrService.setVolume(30);
    sdrService.setActiveVfo('B');
    expect(sdrService.scan.state).toBe('sweeping');
    // The scan VFO stays the one it started on.
    expect(sdrService.scan.vfoId).toBe('A');
  });

  it('a refused tune of the scan VFO still stopped the scan (the user acted)', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    vi.spyOn(sdrService.radio, 'setFrequency').mockRejectedValueOnce(new Error('refused'));
    await expect(sdrService.tune('A', 150_000_000)).rejects.toThrow('refused');
    expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'tuned' });
  });
});

describe('a scan that hops', () => {
  const HOPPING = Object.freeze({ fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 });
  const windowsFor = () => {
    const { channels } = buildChannels({ ...sdrService.settings.scanner, ...HOPPING, source: 'range' }, []);
    return planWindows(channels, { rateHz: sdrService.effectiveRate(), captureCentreHz: sdrService.captureCenterHz }).windows;
  };

  it('5. retunes per window in order and pauses the display; a hold brings it back once, the view on the hold', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    const windows = windowsFor();
    expect(windows.length).toBeGreaterThan(1);
    sdrService.setViewWidth(200_000);
    const events = listen('sdrSettings', 'sdrVfos', 'sdrSpectrum');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      expect(sdrService.scan).toMatchObject({ state: 'sweeping', hops: true });
      await stream(3000);
      const hops = radio.log.filter(([name]) => name === 'setFrequency').map(([, hz]) => hz);
      expect(hops.length).toBeGreaterThanOrEqual(windows.length * 2);
      hops.forEach((hz, i) => expect(hz).toBe(windows[i % windows.length].centreHz));
      expect(events.seen.sdrSettings).toHaveLength(0);
      expect(events.seen.sdrVfos).toHaveLength(0);
      expect(events.seen.sdrSpectrum).toHaveLength(0);

      // A carrier in the last window.
      const hit = windows.at(-1).centreHz + 200_000 - ((windows.at(-1).centreHz + 200_000 - HOPPING.fromHz) % 12_500);
      await stream(3000, toneAt(hit));
      expect(sdrService.scan).toMatchObject({ state: 'holding', hold: { freqHz: hit } });
      expect(events.seen.sdrSettings).toHaveLength(1);
      expect(events.seen.sdrSettings[0].view.centerHz).toBe(hit);
      expect(events.seen.sdrVfos).toHaveLength(1);
    } finally {
      events.off();
    }
  });

  it('a pause on a hopping sweep takes the capture back to where the scan found it (the VFO heard, one sdrSettings); Resume goes on from the window it paused in', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    sdrService.setViewWidth(200_000);
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    const events = listen('sdrSettings');
    let pausedIn;
    try {
      expect(sdrService.pauseScan()).toBe(true);
      pausedIn = sdrService.scanEngine.plan.windows[sdrService.scanEngine.windowIndex].centreHz;
      await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
      posted.length = 0;
      await stream(100);
      expect(posted.length).toBeGreaterThan(0);
      expect(events.seen.sdrSettings).toHaveLength(1);
      expect(events.seen.sdrSettings[0]).toMatchObject({ captureCenterHz: 145_500_000, view: { centerHz: 145_500_000 } });
      radio.log.length = 0;
      expect(sdrService.resumeScan()).toBe(true);
      await vi.waitFor(() => expect(sdrService.scan.state).toBe('sweeping'));
      expect(radio.log.find(([name]) => name === 'setFrequency')).toEqual(['setFrequency', pausedIn]);
      await stream(100);
    } finally {
      events.off();
    }
    // Back to sweeping: the display pauses again, no more settings.
    expect(events.seen.sdrSettings).toHaveLength(1);
  });

  it('Pause on a hold keeps the hold (the VFO stays on the station, the capture where it is)', async () => {
    await connect();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const windows = windowsFor();
    const hit = windows.at(-1).centreHz + 200_000 - ((windows.at(-1).centreHz + 200_000 - HOPPING.fromHz) % 12_500);
    await stream(3000, toneAt(hit));
    expect(sdrService.scan.state).toBe('holding');
    const centre = sdrService.captureCenterHz;
    expect(sdrService.pauseScan()).toBe(true);
    await stream(100, toneAt(hit));
    expect(sdrService.scan.state).toBe('paused');
    expect(sdrService.getActiveVfo().freqHz).toBe(hit);
    expect(sdrService.captureCenterHz).toBe(centre);
  });

  it('Stop: the capture goes back where the scan found it, with the view on the scan VFO, in one sdrSettings', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    sdrService.setViewWidth(200_000);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(600);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    const events = listen('sdrSettings', 'sdrScanStopped');
    try {
      expect(sdrService.stopScan()).toBe(true);
      await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
      await stream(60);
    } finally {
      events.off();
    }
    expect(radio.getFrequency()).toBe(145_500_000);
    expect(events.seen.sdrSettings).toHaveLength(1);
    expect(events.seen.sdrSettings[0]).toMatchObject({ captureCenterHz: 145_500_000, view: { centerHz: 145_500_000 } });
    expect(events.seen.sdrScanStopped).toHaveLength(0);
  });

  it('6. a refused hop stops it (tuneFailed, the centre named) and the capture goes back where it was', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    const [first] = windowsFor();
    expect(first.centreHz).not.toBe(145_500_000);
    vi.spyOn(radio, 'setFrequency').mockRejectedValueOnce(new Error('refused'));
    const stopped = listen('sdrScanStopped');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      await vi.waitFor(() => expect(sdrService.scan.state).toBe('idle'));
    } finally {
      stopped.off();
    }
    expect(sdrService.scan.reason).toBe('tuneFailed');
    expect(stopped.seen.sdrScanStopped).toEqual([{ reason: 'tuneFailed', vfoId: 'A', freqHz: first.centreHz }]);
    expect(sdrService.captureCenterHz).toBe(145_500_000);
    expect(radio.getFrequency()).toBe(145_500_000);
  });

  it('a hop refused mid-sweep ends with the capture back where the scan found it', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(250);
    vi.spyOn(radio, 'setFrequency').mockRejectedValueOnce(new Error('refused'));
    await stream(600);
    await vi.waitFor(() => expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'tuneFailed' }));
    await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
  });

  it('a hop the stick never answers gives up after 2 s: the scan stops instead of waiting for good', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(radio, 'setFrequency').mockImplementationOnce(() => new Promise(() => {}));
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.scan.state).toBe('sweeping');
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sdrService.scan.state).toBe('sweeping');
    await vi.advanceTimersByTimeAsync(2);
    expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'tuneFailed' });
  });

  it('7. a hopping or recentring plan and an IQ capture refuse each other; a one-window scan and audio do not', async () => {
    await connect();
    sdrService.recordings = [{ id: 'iq-1', kind: 'iq', status: 'active', fileName: 'x.wav' }];
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'recordingIq' });
    setScanner({ fromHz: 144_000_000, toHz: 146_000_000 }); // recentres once
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'recordingIq' });
    setScanner(ONE_WINDOW);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    sdrService.stopScan();
    sdrService.recordings = [];

    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    for (const mode of ['iq', 'both']) {
      sdrService.setRecordMode(mode);
      expect(await sdrService.startRecording()).toEqual({ ok: false, reason: 'scanning' });
    }
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    await sdrService.stopActiveRecording();
  });

  it('10. health: 50 hops move the control epoch each time and are never called dropping samples', async () => {
    const radio = await connect();
    await sdrService.setSampleRate(960_000);
    setScanner({ ...HOPPING, dwellMs: 50 });
    const stats = { totalTransfers: 0, totalBytes: 0, droppedTransfers: 0, controlEpoch: 0 };
    radio.stats = stats;
    const setFrequency = radio.setFrequency.bind(radio);
    let hops = 0;
    vi.spyOn(radio, 'setFrequency').mockImplementation(async hz => {
      hops += 1;
      stats.controlEpoch += 2;
      return setFrequency(hz);
    });
    sdrService.resetHealth(0);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    let t = 0;
    while (hops < 50) {
      await stream(250);
      // The bus delivers 80 % of the rate (far under the 97 % floor) around the hops.
      t += 250;
      stats.totalBytes += 960_000 * 2 * 0.8 * 0.25;
      stats.totalTransfers += 4;
      if (t % 500 === 0) expect(sdrService.pollHealth(t).streamHealth.dropping, `t=${t}`).toBe(false);
    }
    // The same delivery without hops would be loss: the check itself works.
    sdrService.stopScan();
    for (let i = 0; i < 12; i++) {
      t += 500;
      stats.totalBytes += 960_000 * 2 * 0.8 * 0.5;
      stats.totalTransfers += 8;
      sdrService.pollHealth(t);
    }
    expect(sdrService.pollHealth(t + 500).streamHealth.dropping).toBe(true);
  }, 30_000);
});

describe('a scan and the session around it', () => {
  it('8. a lost stick stops it (lost, no stop event) and a Reconnect does not start it again', async () => {
    const radio = await connect();
    setScanner(ONE_WINDOW);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const stopped = listen('sdrScanStopped');
    try {
      radio.emit({ type: 'error', error: new Error('unplugged') });
      await sdrService.streamLoss;
    } finally {
      stopped.off();
    }
    expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'lost' });
    expect(stopped.seen.sdrScanStopped).toHaveLength(0);
    await connect();
    await stream(60);
    expect(sdrService.scan.state).toBe('idle');
  });

  it('9. a lockout persists in the stick’s profile, comes back with it, and another stick has its own', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(200, () => toneBlock(118_750, -30));
    expect(sdrService.scan.state).toBe('holding');
    expect(sdrService.lockOutScan()).toBe('145618750');
    expect(sdrService.settings.scanner.lockouts).toEqual(['145618750']);
    // Locked out, it lets go: the VFO goes back and the sweep goes on.
    expect(sdrService.scan.state).toBe('sweeping');
    expect(sdrService.getActiveVfo().freqHz).toBe(145_500_000);
    await stream(200, () => toneBlock(118_750, -30));
    expect(sdrService.scan.state).toBe('sweeping');
    sdrService.flushSettings();
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)).sticks[KEY].scanner.lockouts).toEqual(['145618750']);
    expect(sdrService.scanHits).toHaveLength(1);

    // The same stick's profile again: it stops the scan, the lockout reads back, the hits stay.
    sdrService.loadProfile({ ...STICK });
    expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'profile' });
    expect(sdrService.settings.scanner.lockouts).toEqual(['145618750']);
    expect(sdrService.scanHits).toHaveLength(1);

    // Another stick: no lockouts, no hits, the activity starts over.
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const stopped = listen('sdrScanStopped');
    try {
      sdrService.loadProfile({ ...OTHER });
    } finally {
      stopped.off();
    }
    expect(stopped.seen.sdrScanStopped).toEqual([expect.objectContaining({ reason: 'profile', vfoId: 'A' })]);
    expect(sdrService.settings.scanner.lockouts).toEqual([]);
    expect(sdrService.scanHits).toEqual([]);
    expect(sdrService.activity.rows).toEqual([]);
  });

  it('unlocks one channel and clears them all; the list holds at most MAX_SCAN_LOCKOUTS, oldest out', async () => {
    await connect();
    sdrService.settings.scanner = { ...sdrService.settings.scanner, lockouts: ['1', '2', '3'] };
    expect(sdrService.unlockScanChannel('2')).toBe(true);
    expect(sdrService.unlockScanChannel('2')).toBe(false);
    expect(sdrService.settings.scanner.lockouts).toEqual(['1', '3']);
    expect(sdrService.clearScanLockouts()).toBe(true);
    expect(sdrService.settings.scanner.lockouts).toEqual([]);
    expect(MAX_SCAN_LOCKOUTS).toBe(500);
    const many = Array.from({ length: MAX_SCAN_LOCKOUTS + 5 }, (_, i) => String(100_000_000 + i));
    sdrService.profiles.sticks[KEY] = { ...sdrService.profiles.sticks[KEY], scanner: { ...sdrService.settings.scanner, lockouts: many } };
    sdrService.loadProfile({ ...STICK });
    expect(sdrService.settings.scanner.lockouts).toHaveLength(MAX_SCAN_LOCKOUTS);
    expect(sdrService.settings.scanner.lockouts[0]).toBe('100000005');
  });
});

describe('the scanner settings', () => {
  it('validates each option, refuses plan edits while scanning, and applies the rest to a running scan', async () => {
    await connect();
    expect(sdrService.settings.scanner).toMatchObject({
      source: 'range', fromHz: 144_700_000, toHz: 146_000_000, stepHz: 12_500, group: null, list: [],
      dwellMs: 100, resumeMs: 3000, onSignal: 'listen', threshold: 'auto', thresholdDbfs: -62, lockouts: [],
    });
    for (const [key, value] of [
      ['source', 'everything'], ['fromHz', -5], ['toHz', 2e10], ['stepHz', 12_345], ['group', '  '],
      ['list', [{ freqHz: 0 }]], ['dwellMs', 75], ['resumeMs', 4000], ['onSignal', 'shout'],
      ['threshold', 'loud'], ['thresholdDbfs', Number.NaN], ['lockouts', ['1']], ['bogus', 1],
    ]) expect(sdrService.setScannerOption(key, value), key).toEqual({ ok: false, reason: 'invalid' });
    const settings = listen('sdrSettings');
    try {
      setScanner({ ...ONE_WINDOW, group: 'Airband', list: [{ freqHz: 118_300_000, bandwidthHz: 8_330 }, { freqHz: 119_450_000 }] });
    } finally {
      settings.off();
    }
    expect(settings.seen.sdrSettings.at(-1).scanner).toMatchObject({ group: 'Airband', list: [{ freqHz: 118_300_000, bandwidthHz: 8_330 }, { freqHz: 119_450_000, bandwidthHz: null }] });
    expect(sdrService.profiles.sticks[KEY].scanner).toMatchObject({ fromHz: ONE_WINDOW.fromHz, group: 'Airband' });
    expect(sdrService.setScannerOption('thresholdDbfs', -200)).toEqual({ ok: true });
    expect(sdrService.settings.scanner.thresholdDbfs).toBe(-120);

    expect(await sdrService.startScan()).toEqual({ ok: true });
    for (const key of ['source', 'fromHz', 'toHz', 'stepHz', 'group', 'list']) {
      expect(sdrService.setScannerOption(key, sdrService.settings.scanner[key]), key).toEqual({ ok: false, reason: 'scanning' });
    }
    const setOptions = vi.spyOn(sdrService.scanEngine, 'setOptions');
    setScanner({ dwellMs: 200, resumeMs: 5000, onSignal: 'stay' });
    expect(setOptions).toHaveBeenCalledWith({ dwellMs: 200 });
    expect(setOptions).toHaveBeenCalledWith({ resumeMs: 5000 });
    expect(setOptions).toHaveBeenCalledWith({ onSignal: 'stay' });
    setScanner({ threshold: 'manual', thresholdDbfs: -70 });
    expect(setOptions).toHaveBeenLastCalledWith({ threshold: { dbfs: -70 } });
  });

  it('a squelch threshold follows the scan VFO’s squelch while it runs', async () => {
    await connect();
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchDb('A', -40);
    setScanner({ ...ONE_WINDOW, threshold: 'squelch' });
    const start = vi.spyOn(sdrService.scanEngine, 'start');
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(start.mock.calls[0][1].threshold).toEqual({ dbfs: -40 });
    const setOptions = vi.spyOn(sdrService.scanEngine, 'setOptions');
    sdrService.setVfoSquelchDb('A', -32);
    expect(setOptions).toHaveBeenCalledWith({ threshold: { dbfs: -32 } });
  });
});

describe('hits, activity and the CSV', () => {
  it('exports the hits as CSV, a formula-looking name made inert and the level still a number', async () => {
    const csv = scanHitsCsv([
      { at: '2026-10-15T12:10:00.000Z', freqHz: 145_618_750, dbfs: -42.5, label: '=HYPERLINK("http://x","y")' },
      { at: '2026-10-15T12:11:00.000Z', freqHz: 118_300_000, dbfs: -61, label: 'Tower, ATIS' },
      { at: '2026-10-15T12:12:00.000Z', freqHz: 7_074_000, dbfs: -80.1, label: null },
      { at: '2026-10-15T12:13:00.000Z', freqHz: 7_074_000, dbfs: -80.1, label: '+1' },
    ]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('time_utc,frequency_hz,frequency_mhz,level_dbfs,name');
    expect(lines[1]).toBe('2026-10-15T12:10:00.000Z,145618750,145.618750,-42.5,"\'=HYPERLINK(""http://x"",""y"")"');
    expect(lines[2]).toBe('2026-10-15T12:11:00.000Z,118300000,118.300000,-61,"Tower, ATIS"');
    expect(lines[3]).toBe('2026-10-15T12:12:00.000Z,7074000,7.074000,-80.1,');
    expect(lines[4]).toBe("2026-10-15T12:13:00.000Z,7074000,7.074000,-80.1,'+1");

    await connect();
    expect(sdrService.exportScanHits()).toBe(false);
    const download = vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.bookmarks = [];
    sdrService.addBookmark({ freqHz: 145_618_750, name: '=HYPERLINK("x")', mode: 'nfm' });
    setScanner({ source: 'bookmarks' });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(200, () => toneBlock(118_750, -30));
    expect(sdrService.exportScanHits()).toBe(true);
    const [blob, name] = download.mock.calls[0];
    expect(name).toMatch(/^scan-hits-\d{4}-\d{2}-\d{2}\.csv$/);
    const text = await blob.text();
    expect(text.split('\r\n')[1]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z,145618750,145\.618750,-\d+(\.\d)?,"'=HYPERLINK\(""x""\)"$/);
  });

  it('publishes hits and the activity on their own events; Reset statistics starts the activity over', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    const events = listen('sdrScanHits', 'sdrActivity', 'sdrSettings');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      await stream(1500, () => toneBlock(118_750, -30));
    } finally {
      events.off();
    }
    expect(events.seen.sdrScanHits.at(-1)).toBe(sdrService.scanHits);
    expect(sdrService.scanHits.at(-1)).toMatchObject({ freqHz: 145_618_750 });
    expect(sdrService.activity.rows[0]).toMatchObject({ freqHz: 145_618_750, live: true });
    expect(events.seen.sdrActivity.at(-1)).toBe(sdrService.activity);
    expect(events.seen.sdrSettings).toHaveLength(0);
    sdrService.resetActivity();
    expect(sdrService.activity.rows).toEqual([]);
  });
});

describe('the hooks (useScan, useScanStatus, useScanHits, useActivity)', () => {
  it('read the service, follow their own events, and the status changes only on a transition', async () => {
    const scan = renderHook(() => useScan());
    const status = renderHook(() => useScanStatus());
    const hits = renderHook(() => useScanHits());
    const activity = renderHook(() => useActivity());
    // The hooks' own idle snapshot (before the engine loads, and on the
    // server) is the service's.
    expect(HOOK_IDLE).toEqual(SCAN_IDLE);
    expect(scan.result.current).toBe(sdrService.scan);
    expect(scan.result.current.state).toBe('idle');
    expect(status.result.current).toMatchObject({ state: 'idle', holdFreqHz: null });
    expect(hits.result.current).toBe(sdrService.scanHits);
    expect(activity.result.current).toBe(sdrService.activity);

    await act(async () => { await connect(); });
    setScanner(ONE_WINDOW);
    await act(async () => { expect(await sdrService.startScan()).toEqual({ ok: true }); });
    expect(scan.result.current).toMatchObject({ state: 'sweeping', vfoId: 'A' });
    const sweeping = status.result.current;
    expect(sweeping).toMatchObject({
      state: 'sweeping', vfoId: 'A', holdFreqHz: null, fromHz: ONE_WINDOW.fromHz, toHz: ONE_WINDOW.toHz, stepHz: 12_500, thresholdNote: null,
    });
    await act(async () => { await stream(600); });
    // Progress ticks replaced the full snapshot, never the status.
    expect(status.result.current).toBe(sweeping);
    await act(async () => { await stream(200, () => toneBlock(118_750, -30)); });
    expect(status.result.current).toMatchObject({ state: 'holding', holdFreqHz: 145_618_750 });
    expect(hits.result.current.at(-1)).toMatchObject({ freqHz: 145_618_750 });
    expect(scan.result.current.hold).toMatchObject({ freqHz: 145_618_750 });
  });
});

describe('samples from before a retune never reach the scanner', () => {
  // A retune is an IMMEDIATE control sequence (RTL2832U#setCenterFrequency):
  // it abandons the queued reads and waits for them, and a transfer that
  // completes while a control sequence runs is dropped (controlDepth); the
  // tuner's FIFO is reset at the end of the sequence. So the first block a
  // hop's caller sees after the retune was read after it: this pins the
  // drop the service relies on instead of a second one of its own.
  it('a transfer in flight across a control sequence is dropped; the next block was read after it', async () => {
    let counter = 0;
    const pending = [];
    const device = {
      opened: true,
      transferIn(endpoint, length) {
        const n = ++counter;
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        pending.push(() => resolve({ status: 'ok', data: new DataView(new Uint8Array(length).fill(n & 0xff).buffer) }));
        return promise;
      },
    };
    const com = new RtlCom(device);
    com.maxQueuedTransfers = 2;
    const reading = com.getSamplesQueued(512);
    await tick();
    // Transfers 1 and 2 are queued; a retune begins while 1 is in flight.
    const control = com.beginControlTransfer(ControlPriority.IMMEDIATE);
    pending.shift()();
    pending.shift()();
    await control;
    com.endControlTransfer();
    // Fresh transfers (3, 4) go out after the sequence.
    await tick();
    while (pending.length) pending.shift()();
    const block = await reading;
    expect(block[0]).toBeGreaterThanOrEqual(3);
    com.drainTransferQueue();
  });
});

describe('a stop, the way back and a sweep', () => {
  const HOPPING = Object.freeze({ fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 });
  // A stick tune held until `release()`.
  function deferTune(radio) {
    const setFrequency = radio.setFrequency.bind(radio);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    vi.spyOn(radio, 'setFrequency').mockImplementationOnce(async hz => {
      await held;
      return setFrequency(hz);
    });
    return () => release();
  }

  it('a hop still waiting on the stick when the scan stops lands first; then the capture goes back, and the last sdrSettings says so', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    const release = deferTune(radio);
    const settings = listen('sdrSettings');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      expect(sdrService.scan.state).toBe('sweeping');
      expect(sdrService.stopScan()).toBe(true);
      release();
      await vi.waitFor(() => expect(radio.getFrequency()).toBe(145_500_000));
      await tick();
    } finally {
      settings.off();
    }
    expect(sdrService.captureCenterHz).toBe(145_500_000);
    expect(settings.seen.sdrSettings.at(-1).captureCenterHz).toBe(145_500_000);
    // The late hop was not quiet: every centre the stick took was said.
    expect(settings.seen.sdrSettings.some(s => s.captureCenterHz !== 145_500_000)).toBe(true);
    expect(await sdrService.startScan()).toEqual({ ok: true });
  });

  it('the same with a hop that answers only after its 2 s timeout (fake timers)', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const release = deferTune(radio);
    const settings = listen('sdrSettings');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      await vi.advanceTimersByTimeAsync(2_001);
      expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'tuneFailed' });
      await vi.advanceTimersByTimeAsync(1_000);
      release();
      await vi.advanceTimersByTimeAsync(10);
    } finally {
      settings.off();
    }
    expect(sdrService.captureCenterHz).toBe(145_500_000);
    expect(radio.getFrequency()).toBe(145_500_000);
    expect(settings.seen.sdrSettings.at(-1).captureCenterHz).toBe(145_500_000);
  });

  it('a refused hop publishes one sdrSettings', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    vi.spyOn(radio, 'setFrequency').mockRejectedValueOnce(new Error('refused'));
    const settings = listen('sdrSettings');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      await vi.waitFor(() => expect(sdrService.scan.state).toBe('idle'));
      await tick();
    } finally {
      settings.off();
    }
    expect(settings.seen.sdrSettings).toHaveLength(1);
    expect(settings.seen.sdrSettings[0].captureCenterHz).toBe(145_500_000);
  });

  it.each([
    ['rate', () => sdrService.setSampleRate(1_024_000)],
    ['rate (decimation)', () => sdrService.setDecimation(2)],
    ['rate (converter offset)', () => sdrService.setConverterOffset(1)],
    ['removed', () => sdrService.removeVfo('A')],
    ['busy (the USB test)', () => sdrService.runUsbTest().catch(() => null)],
    ['tuned (free tuning)', async () => { sdrService.setVfoTuningMode('A', 'free'); await sdrService.tune('A', 145_600_000); }],
  ])('a hopping scan stopped for %s takes the capture back to where it found it', async (label, act) => {
    const radio = await connect();
    sdrService.addVfo(145_600_000, 'nfm');
    sdrService.setActiveVfo('A');
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    if (label.startsWith('tuned')) sdrService.vfos.find(v => v.id === 'A').tuningMode = 'free';
    await act();
    await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
    expect(sdrService.scan.state).toBe('idle');
    expect(radio.getFrequency()).toBe(145_500_000 - (label.includes('converter') ? 1_000_000 : 0));
  });

  it('a measurement (busy) leaves the return to its own exit: the centre it reapplies is the scan\'s start', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    const device = {
      getTuner: () => ({ programFilterCodes() {}, constructor: { getInfo: () => ({ name: 'R828D' }) } }),
      isDirectSamplingActive: () => false,
      getDetailedTransferStats: () => null,
      readEeprom: async () => new Uint8Array(256),
    };
    vi.spyOn(radio, 'getDevice').mockReturnValue(device);
    radio.whenParked = () => new Promise(() => {});
    sdrService.runTunerFilterMeasurement();
    await tick();
    expect(sdrService.scan).toMatchObject({ state: 'idle', reason: 'busy' });
    expect(sdrService.exclusive).not.toBeNull();
    expect(sdrService.pendingRecenterHz).toBe(145_500_000);
  });

  it('a stop whose trigger moves the capture itself (a sticky tune, a scene) leaves it to the trigger', async () => {
    await connect();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    await sdrService.tune('A', 160_000_000); // sticky: the capture follows the VFO
    await stream(30);
    expect(sdrService.scan.reason).toBe('tuned');
    expect(sdrService.captureCenterHz).toBe(160_000_000 - 600_000);
  });

  it('while a hopping scan sweeps, every VFO\'s level is frozen at its last value before the sweep, flagged sweeping, judged against the start centre; RDS is not reset by the hops', async () => {
    const radio = await connect();
    sdrService.addVfo(145_600_000, 'nfm');
    sdrService.addVfo(150_000_000, 'nfm'); // C: outside the start capture
    sdrService.setActiveVfo('A');
    // A WFM VFO is fed to RDS; a hop that took it out of the capture reset it.
    sdrService.setVfoMode('A', 'wfm');
    // Live levels before the scan.
    sdrService.lastLevelsAt = -Infinity;
    radio.emit(noiseBlock());
    setScanner({ fromHz: 143_000_000, toHz: 149_000_000, stepHz: 12_500 });
    const reset = vi.spyOn(sdrService.rdsDecoder, 'reset');
    const levels = listen('sdrLevels');
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      expect(sdrService.scan.windows).toBeGreaterThanOrEqual(3);
      await stream(2000, () => { sdrService.lastLevelsAt = -Infinity; return noiseBlock(); });
    } finally {
      levels.off();
    }
    const frames = levels.seen.sdrLevels;
    expect(frames.length).toBeGreaterThan(10);
    for (const id of ['A', 'B', 'C']) {
      for (const frame of frames) expect(frame[id]).toEqual(frames[0][id]);
      expect(frames[0][id].sweeping).toBe(true);
    }
    expect(frames[0].A.outside).toBe(false);
    expect(frames[0].B.outside).toBe(false);
    expect(frames[0].C.outside).toBe(true);
    expect(reset).not.toHaveBeenCalled();

    sdrService.stopScan();
    await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
    const after = listen('sdrLevels');
    try {
      await stream(100, () => { sdrService.lastLevelsAt = -Infinity; return noiseBlock(); });
    } finally {
      after.off();
    }
    expect(after.seen.sdrLevels.at(-1).A.sweeping).toBeUndefined();
    expect(after.seen.sdrLevels.at(-1).C).toMatchObject({ outside: true });
  });

  it('a Record still opening its files in an IQ mode counts as an IQ capture for a moving plan', async () => {
    await connect();
    sdrService.setRecordMode('both');
    sdrService.recordingEngine.starting = {}; // a start still opening its files
    try {
      setScanner(HOPPING);
      expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'recordingIq' });
      setScanner(ONE_WINDOW);
      expect(await sdrService.startScan()).toEqual({ ok: true });
    } finally {
      sdrService.recordingEngine.starting = null;
    }
  });

  // A threshold in dB is always one, so the old "zero squelch" is
  // the squelch switched off (the migration reads an old level 0 as off).
  it('a squelch threshold on an SNR or off squelch falls back to Auto and says why; a squelch change re-decides', async () => {
    await connect();
    setScanner({ ...ONE_WINDOW, threshold: 'squelch' });
    sdrService.setVfoSquelchEnabled('A', false);
    sdrService.setVfoSquelchDb('A', -40);
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'noSquelch' });
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchOpenOn('A', 'snr');
    const start = vi.spyOn(sdrService.scanEngine, 'start');
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(start.mock.calls[0][1].threshold).toEqual({ auto: true });
    expect(sdrService.scan.thresholdNote).toBe('squelchSnr');
    expect(sdrService.scanStatus.thresholdNote).toBe('squelchSnr');
    const setOptions = vi.spyOn(sdrService.scanEngine, 'setOptions');
    sdrService.setVfoSquelchOpenOn('A', 'level');
    expect(setOptions).toHaveBeenLastCalledWith({ threshold: { dbfs: -40 } });
    expect(sdrService.scan.thresholdNote).toBe(null);
    sdrService.setVfoSquelchEnabled('A', false);
    expect(setOptions).toHaveBeenLastCalledWith({ threshold: { auto: true } });
    expect(sdrService.scan.thresholdNote).toBe('squelchOff');
    sdrService.setVfoSquelchEnabled('A', true);
    sdrService.setVfoSquelchDb('A', -56);
    expect(setOptions).toHaveBeenLastCalledWith({ threshold: { dbfs: -56 } });
    expect(sdrService.scan.thresholdNote).toBe(null);
    sdrService.setVfoSquelchEnabled('A', false);
    expect(setOptions).toHaveBeenLastCalledWith({ threshold: { auto: true } });
    expect(sdrService.scan.thresholdNote).toBe('squelchOff');
  });

  it('a stored list keeps its good entries (at most 2000), and a width over 500 kHz is not one', async () => {
    await connect();
    const list = [
      { freqHz: 145_500_000, bandwidthHz: 12_500 },
      { freqHz: -1 },
      { freqHz: 146_000_000, bandwidthHz: 600_000 },
      'junk',
      ...Array.from({ length: 2_100 }, (_, i) => ({ freqHz: 100_000_000 + i * 1_000 })),
    ];
    sdrService.profiles.sticks[KEY] = { ...sdrService.profiles.sticks[KEY], scanner: { ...sdrService.settings.scanner, list } };
    sdrService.loadProfile({ ...STICK });
    expect(sdrService.settings.scanner.list).toHaveLength(2_000);
    expect(sdrService.settings.scanner.list[0]).toEqual({ freqHz: 145_500_000, bandwidthHz: 12_500 });
    expect(sdrService.settings.scanner.list[1]).toEqual({ freqHz: 100_000_000, bandwidthHz: null });
    expect(sdrService.setScannerOption('list', [{ freqHz: 145_500_000, bandwidthHz: 600_000 }])).toEqual({ ok: false, reason: 'invalid' });
    expect(sdrService.setScannerOption('list', [{ freqHz: 145_500_000, bandwidthHz: 500_000 }])).toEqual({ ok: true });
  });

  it('a fault in a start resolves unknown, and a throwing listener rejects no scan path', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    vi.spyOn(sdrService, 'scanCandidateRates').mockImplementationOnce(() => { throw new Error('boom'); });
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'unknown' });
    const bad = () => { throw new Error('listener'); };
    eventBus.on('sdrScan', bad);
    eventBus.on('sdrScanStopped', bad);
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      await stream(60);
      expect(sdrService.pauseScan()).toBe(true);
      expect(sdrService.resumeScan()).toBe(true);
      await sdrService.tune('A', 145_510_000);
      expect(sdrService.scan.reason).toBe('tuned');
      sdrService.addBookmark({ kind: 'scene', name: 'S' });
      expect(await sdrService.startScan()).toEqual({ ok: true });
      expect(await sdrService.applyScene(sdrService.bookmarks.at(-1).id)).toEqual({ ok: true });
    } finally {
      eventBus.off('sdrScan', bad);
      eventBus.off('sdrScanStopped', bad);
    }
  });

  it('a malformed plan (the engine refuses its FFT size) is invalid, never a running scan', async () => {
    await connect();
    setScanner(ONE_WINDOW);
    vi.spyOn(sdrService.scanEngine, 'start').mockReturnValueOnce(false);
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'invalid' });
    expect(sdrService.scanRun).toBe(null);
  });
});

describe('a Start and rate changes during the trip home', () => {
  const HOPPING = Object.freeze({ fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 });
  // The radio's next setFrequency waits for `release()` (and never comes, unreleased).
  function deferTune(radio) {
    const setFrequency = radio.setFrequency.bind(radio);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    vi.spyOn(radio, 'setFrequency').mockImplementationOnce(async hz => {
      await held;
      return setFrequency(hz);
    });
    return () => release();
  }
  // A hopping scan that has left 145.5 MHz.
  async function hoppedAway() {
    const radio = await connect();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    return radio;
  }

  it('a Start during a stopped scan\'s trip home waits for it and lays the plan out on the start centre', async () => {
    const radio = await hoppedAway();
    const release = deferTune(radio); // the return trip
    expect(sdrService.stopScan()).toBe(true);
    const starting = sdrService.startScan();
    await tick();
    expect(sdrService.scan.state).toBe('idle');
    release();
    expect(await starting).toEqual({ ok: true });
    expect(sdrService.scanRun.startCentreHz).toBe(145_500_000);
    expect(sdrService.scanEngine.plan.windows[0].centreHz).toBe(windowsAt(145_500_000)[0].centreHz);
  });
  const windowsAt = centre => {
    const { channels } = buildChannels({ ...sdrService.settings.scanner, ...HOPPING, source: 'range' }, []);
    return planWindows(channels, { rateHz: sdrService.effectiveRate(), captureCentreHz: centre }).windows;
  };

  it('m-g: a hop the stick never answers keeps Start refused, as notAnswering (fake timers)', async () => {
    const radio = await connect();
    setScanner(HOPPING);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(radio, 'setFrequency').mockImplementationOnce(() => new Promise(() => {}));
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.stopScan()).toBe(true);
    const starting = sdrService.startScan();
    await vi.advanceTimersByTimeAsync(4_001);
    expect(await starting).toEqual({ ok: false, reason: 'notAnswering' });
  });

  it('rate changes during the trip home land in memory at once and run in call order: the second wins everywhere', async () => {
    const radio = await hoppedAway();
    const release = deferTune(radio);
    const first = sdrService.setSampleRate(1_024_000);
    expect(sdrService.scan.state).toBe('idle');
    expect(sdrService.settings.sampleRate).toBe(1_024_000);
    const second = sdrService.setSampleRate(960_000);
    expect(sdrService.settings.sampleRate).toBe(960_000);
    release();
    await Promise.all([first, second]);
    expect(sdrService.settings.sampleRate).toBe(960_000);
    expect(radio.getSampleRate()).toBe(960_000);
    expect(sdrService.profiles.sticks[KEY].sampleRate).toBe(960_000);
    expect(sdrService.captureCenterHz).toBe(145_500_000);
  });

  it('the same for decimation (the effective rate is the later one\'s)', async () => {
    const radio = await hoppedAway();
    const release = deferTune(radio);
    const first = sdrService.setDecimation(2);
    const second = sdrService.setDecimation(4);
    expect(sdrService.settings.decimation).toBe(4);
    release();
    await Promise.all([first, second]);
    expect(sdrService.settings.decimation).toBe(4);
    expect(sdrService.effectiveRate()).toBe(600_000);
    expect(sdrService.profiles.sticks[KEY].decimation).toBe(4);
    expect(radio.getFrequency()).toBe(145_500_000);
  });

  it('m-a: an audio-only capture with the mode switched to IQ afterwards is no IQ capture; one still opening its files in IQ is', async () => {
    await connect();
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    sdrService.setRecordMode('iq');
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    sdrService.stopScan();
    await sdrService.stopActiveRecording();
    // A start in flight in an IQ mode does count.
    sdrService.recordingEngine.starting = { mode: 'iq' };
    try {
      await sdrService.scanSettled();
      expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'recordingIq' });
    } finally {
      sdrService.recordingEngine.starting = null;
    }
  });

  it('m-b: a USB test holds the stick from the moment it is asked: a measurement during its wait for the scan is refused', async () => {
    const radio = await hoppedAway();
    // A tuner the measurement takes (the fake's has no filter codes, and would be refused for that first).
    vi.spyOn(radio, 'getDevice').mockReturnValue({
      getTuner: () => ({ programFilterCodes() {}, constructor: { getInfo: () => ({ name: 'R828D' }) } }),
      isDirectSamplingActive: () => false,
      getDetailedTransferStats: () => null,
    });
    const release = deferTune(radio);
    const sweep = sdrService.runUsbTest().catch(() => null);
    expect(sdrService.usbTestRunning).toBe(true);
    expect(await sdrService.runTunerFilterMeasurement()).toMatchObject({ status: 'failed', code: 'busy' });
    release();
    await sweep;
    expect(sdrService.usbTestRunning).toBe(false);
  });

  it.each([
    ['a scheduled recording', async () => {
      vi.spyOn(sdrService, 'startRecording').mockResolvedValue({ ok: true });
      await sdrService.fireScheduleEntry({ id: 'sch', startUtc: new Date().toISOString(), minutes: 15, freqHz: 160_000_000, mode: 'nfm' });
    }],
    ['a sticky tune of the scan VFO', () => sdrService.tune('A', 160_000_000)],
  ])('m-c: %s waits for a hop still on its way, so the capture ends where it asked', async (label, act) => {
    const radio = await connect();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    const release = deferTune(radio); // the next hop
    await stream(400);
    expect(radio.setFrequency).toHaveBeenCalled();
    const acting = act();
    await tick();
    release();
    await acting;
    await tick();
    expect(sdrService.getActiveVfo().freqHz).toBe(160_000_000);
    expect(sdrService.captureCenterHz).toBe(160_000_000 - 600_000);
    expect(radio.getFrequency()).toBe(160_000_000 - 600_000);
  });

  it('m-d: the meters freeze once per run, from before the sweep (a hold in between changes nothing), the scan VFO shut', async () => {
    const radio = await connect();
    sdrService.setVfoSquelchEnabled('A', false); // its gate open on the live meter
    sdrService.lastLevelsAt = -Infinity;
    radio.emit(noiseBlock());
    const before = sdrService.lastLevels.A;
    setScanner(HOPPING);
    const windows = windowsAt(145_500_000);
    const hit = windows.at(-1).centreHz + 200_000 - ((windows.at(-1).centreHz + 200_000 - HOPPING.fromHz) % 12_500);
    const levels = listen('sdrLevels');
    let holdCentre;
    try {
      expect(await sdrService.startScan()).toEqual({ ok: true });
      await stream(3000, () => { sdrService.lastLevelsAt = -Infinity; return toneAt(hit)(); });
      expect(sdrService.scan.state).toBe('holding');
      holdCentre = sdrService.captureCenterHz;
      expect(sdrService.skipScan()).toBe(true);
      await stream(400, () => { sdrService.lastLevelsAt = -Infinity; return noiseBlock(); });
    } finally {
      levels.off();
    }
    const swept = levels.seen.sdrLevels.filter(frame => frame.A.sweeping);
    expect(swept.length).toBeGreaterThan(4);
    // The readings never change; `outside` follows the centre shown:
    // the start's before the hold, the hold's after the Skip.
    for (const frame of swept) expect(frame.A).toEqual({ ...before, open: false, outside: frame.A.outside, sweeping: true });
    const half = sdrService.effectiveRate() / 2;
    expect(swept[0].A.outside).toBe(false);
    expect(swept.at(-1).A.outside).toBe(Math.abs(sdrService.vfos.find(v => v.id === 'A').freqHz - holdCentre) > half);
    // A new session starts from its own meters.
    await sdrService.disconnect();
    expect(sdrService.lastLevels).toBe(null);
  });

  it('m-f: Resume and Pause are idempotent while the trip back to the paused window runs', async () => {
    const radio = await hoppedAway();
    expect(sdrService.pauseScan()).toBe(true);
    await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
    const release = deferTune(radio); // the hop back to the paused window
    const calls = () => radio.setFrequency.mock.calls.length;
    expect(sdrService.resumeScan()).toBe(true);
    await tick();
    const hops = calls();
    expect(sdrService.resumeScan()).toBe(true);
    await tick();
    expect(calls()).toBe(hops);
    // Paused again while the hop is on its way: it stays paused, and goes home again.
    expect(sdrService.pauseScan()).toBe(true);
    release();
    await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
    await stream(100);
    expect(sdrService.scan.state).toBe('paused');
    // And a later Resume works.
    expect(sdrService.resumeScan()).toBe(true);
    await vi.waitFor(() => expect(sdrService.scan.state).toBe('sweeping'));
  });
});

describe('a tail that never settles; Resume and decimation during the hop back', () => {
  const HOPPING = Object.freeze({ fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 });
  function deferTune(radio, { forever = false } = {}) {
    const setFrequency = radio.setFrequency.bind(radio);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    vi.spyOn(radio, 'setFrequency').mockImplementationOnce(async hz => {
      await (forever ? new Promise(() => {}) : held);
      return setFrequency(hz);
    });
    return () => release();
  }
  async function hoppedAway() {
    const radio = await connect();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    return radio;
  }

  it('a tail that never settles goes with its stick: after a reconnect a tune does not wait for it', async () => {
    const radio = await hoppedAway();
    deferTune(radio, { forever: true }); // the trip home never answers
    expect(sdrService.stopScan()).toBe(true);
    expect(sdrService.scanTail).not.toBe(null);
    await sdrService.disconnect();
    expect(sdrService.scanTail).toBe(null);
    expect(sdrService.scanEnding).toBe(null);
    await connect();
    const t0 = performance.now();
    await sdrService.tune('A', 145_510_000);
    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(sdrService.getActiveVfo().freqHz).toBe(145_510_000);
  });

  it('a stream loss drops the tail too', async () => {
    const radio = await hoppedAway();
    deferTune(radio, { forever: true });
    expect(sdrService.stopScan()).toBe(true);
    radio.emit({ type: 'error', error: new Error('unplugged') });
    await sdrService.streamLoss;
    expect(sdrService.scanTail).toBe(null);
    expect(sdrService.pendingScanHop).toBe(null);
  });

  it('a tune waiting on a tail whose VFO list was replaced meanwhile changes nothing', async () => {
    const radio = await hoppedAway();
    const release = deferTune(radio);
    expect(sdrService.stopScan()).toBe(true);
    const vfo = sdrService.getActiveVfo();
    const tuning = sdrService.tune('A', 150_000_000);
    sdrService.vfos = sdrService.vfos.map(v => ({ ...v })); // a profile load would do this
    release();
    await tuning;
    expect(vfo.freqHz).toBe(145_500_000);
    expect(sdrService.getActiveVfo().freqHz).toBe(145_500_000);
  });

  it('Resume, Pause, Resume while the hop back is on its way resumes once the hop has landed, on the paused window', async () => {
    const radio = await hoppedAway();
    expect(sdrService.pauseScan()).toBe(true);
    const pausedIn = sdrService.scanEngine.plan.windows[sdrService.scanEngine.windowIndex].centreHz;
    await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
    const release = deferTune(radio);
    expect(sdrService.resumeScan()).toBe(true);
    await tick();
    expect(sdrService.pauseScan()).toBe(true);
    expect(sdrService.resumeScan()).toBe(true);
    await tick();
    // Still on the home capture: the engine waits for the hop.
    expect(sdrService.scan.state).toBe('paused');
    release();
    await vi.waitFor(() => expect(sdrService.scan.state).toBe('sweeping'));
    expect(sdrService.captureCenterHz).toBe(pausedIn);
  });

  it('a decimation waiting on the tail is not used yet: a VFO near the edge stays inside until the new chain runs', async () => {
    const radio = await hoppedAway();
    const release = deferTune(radio);
    const changing = sdrService.setDecimation(2);
    expect(sdrService.settings.decimation).toBe(2);
    // 1 MHz off the capture: inside ±1.2 MHz (the chain still runs undecimated), outside ±600 kHz.
    sdrService.addVfo(sdrService.captureCenterHz + 1_000_000, 'nfm');
    const id = sdrService.activeVfoId;
    expect(sdrService.effectiveRate()).toBe(2_400_000);
    expect(sdrService.isVfoInCapture(id)).toBe(true);
    const levels = listen('sdrLevels');
    try {
      sdrService.lastLevelsAt = -Infinity;
      radio.emit(noiseBlock());
    } finally {
      levels.off();
    }
    expect(levels.seen.sdrLevels.at(-1)[id]).toMatchObject({ outside: false });
    expect(sdrService.captureWidthHz()).toBe(2_400_000);
    release();
    await changing;
    expect(sdrService.effectiveRate()).toBe(1_200_000);
    expect(sdrService.captureWidthHz()).toBe(1_200_000);
  });
});

describe('while a hopping scan sweeps', () => {
  const HOPPING = Object.freeze({ fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 });

  it('while a hopping scan sweeps no VFO is heard (nothing reaches the worklet), and an audio capture keeps its clock', async () => {
    await connect();
    sdrService.addVfo(145_200_000, 'nfm'); // B: unmuted, inside the start capture
    sdrService.setActiveVfo('A');
    sdrService.setVfoSquelchEnabled('B', false);
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    sdrService.setSquelchGate(false);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const sink = sdrService.recordingEngine.sinkFor('audio');
    setScanner(HOPPING);
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    const process = vi.spyOn(sdrService.channels.get('B'), 'process');
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const frames = sink.frames;
    await stream(1500);
    expect(sdrService.scan).toMatchObject({ state: 'sweeping', hops: true });
    expect(posted).toHaveLength(0);
    expect(process).not.toHaveBeenCalled();
    expect(sink.frames).toBeGreaterThan(frames + 48_000);
    sdrService.stopScan();
    await sdrService.scanSettled();
    await stream(60);
    expect(posted.length).toBeGreaterThan(0);
    await sdrService.stopActiveRecording();
  });

  it('a mid-sweep edit publishes the centre and view the scan found, not the hop window\'s', async () => {
    await connect();
    sdrService.setViewWidth(200_000);
    const view = { ...sdrService.view };
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    const settings = listen('sdrSettings');
    try {
      expect(sdrService.setScannerOption('dwellMs', 200)).toEqual({ ok: true });
      sdrService.setViewWidth(300_000);
      sdrService.addBookmark({ freqHz: 145_300_000, name: 'Hit', mode: 'nfm' });
    } finally {
      settings.off();
    }
    expect(settings.seen.sdrSettings).toHaveLength(3);
    expect(settings.seen.sdrSettings[0]).toMatchObject({ captureCenterHz: 145_500_000, view });
    expect(settings.seen.sdrSettings[1]).toMatchObject({ captureCenterHz: 145_500_000, view: { widthHz: 300_000, centerHz: 145_500_000 } });
    expect(settings.seen.sdrSettings[2].captureCenterHz).toBe(145_500_000);
  });

  it('a tab click and a sticky tune of another VFO do the same on every window; a scene saved mid-sweep stores the start centre', async () => {
    await connect();
    sdrService.addVfo(145_600_000, 'nfm'); // B, inside the start capture
    sdrService.setActiveVfo('A');
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const seen = new Set();
    for (let round = 0; round < 20 && seen.size < 2; round++) {
      await stream(60);
      if (sdrService.scanEngine.phase !== 'measure') continue;
      const window = sdrService.scanEngine.windowIndex;
      if (seen.has(window)) continue;
      seen.add(window);
      expect(sdrService.isVfoInCapture('B'), `window ${window}`).toBe(true);
      expect(sdrService.setActiveVfo('B'), `window ${window}`).toBe('ok');
      expect(sdrService.setActiveVfo('A')).toBe('ok');
      await sdrService.tune('B', 145_650_000 + window * 12_500);
      expect(sdrService.scan.state, `window ${window}`).toBe('sweeping');
    }
    expect(seen.size).toBeGreaterThanOrEqual(2);
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'Mid-sweep' });
    expect(scene.scene.centerHz).toBe(145_500_000);
  });
});

describe('what a sweep shows is what was last shown', () => {
  const HOPPING = Object.freeze({ fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 });
  const windowsFor = () => {
    const { channels } = buildChannels({ ...sdrService.settings.scanner, ...HOPPING, source: 'range' }, []);
    return planWindows(channels, { rateHz: sdrService.effectiveRate(), captureCentreHz: sdrService.captureCenterHz }).windows;
  };

  it('hold, then Resume: a mid-sweep edit publishes the hold\'s centre and view; a tab click on another VFO gives the same answer on either window, and its frozen meter agrees', async () => {
    await connect();
    setScanner(HOPPING);
    sdrService.setViewWidth(200_000);
    const windows = windowsFor();
    const hit = windows.at(-1).centreHz + 200_000 - ((windows.at(-1).centreHz + 200_000 - HOPPING.fromHz) % 12_500);
    const otherHz = hit + 300_000;
    sdrService.addVfo(otherHz, 'nfm'); // B, outside the capture the scan starts from
    sdrService.setActiveVfo('A');
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(3000, toneAt(hit));
    expect(sdrService.scan).toMatchObject({ state: 'holding', hold: { freqHz: hit } });
    const holdCentre = sdrService.captureCenterHz;
    const holdView = { ...sdrService.view };
    const half = sdrService.effectiveRate() / 2;
    expect(Math.abs(otherHz - holdCentre)).toBeLessThan(half);
    expect(Math.abs(otherHz - 145_500_000)).toBeGreaterThan(half);

    expect(sdrService.resumeScan()).toBe(true); // on a hold: Skip
    await vi.waitFor(() => expect(sdrService.scan.state).toBe('sweeping'));
    const levels = listen('sdrLevels');
    for (let round = 0; round < 40 && sdrService.captureCenterHz === holdCentre; round++) await stream(60);
    expect(sdrService.captureCenterHz).not.toBe(holdCentre); // it hops on
    // The meters publish on the wall clock (LEVELS_INTERVAL_MS).
    for (let round = 0; round < 40 && levels.seen.sdrLevels.length === 0; round++) {
      await stream(60);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    levels.off();
    expect(levels.seen.sdrLevels.at(-1).B).toMatchObject({ outside: false, sweeping: true });

    const settings = listen('sdrSettings');
    try {
      expect(sdrService.setScannerOption('dwellMs', 200)).toEqual({ ok: true });
    } finally {
      settings.off();
    }
    expect(settings.seen.sdrSettings).toHaveLength(1);
    expect(settings.seen.sdrSettings[0]).toMatchObject({ captureCenterHz: holdCentre, view: holdView });

    // The scan VFO, back on its own frequency, is judged against the same
    // centre: whatever the answer, it is the same on every window.
    const scanVfoHz = sdrService.vfos.find(v => v.id === 'A').freqHz;
    const scanVfoAnswer = Math.abs(scanVfoHz - holdCentre) <= half ? 'ok' : 'outside';
    const seen = new Set();
    for (let round = 0; round < 20 && seen.size < 2; round++) {
      await stream(60);
      if (sdrService.scanEngine.phase !== 'measure') continue;
      const window = sdrService.scanEngine.windowIndex;
      if (seen.has(window)) continue;
      seen.add(window);
      expect(sdrService.isVfoInCapture('B'), `window ${window}`).toBe(true);
      expect(sdrService.setActiveVfo('B'), `window ${window}`).toBe('ok');
      expect(sdrService.setActiveVfo('A'), `window ${window}`).toBe(scanVfoAnswer);
      expect(sdrService.scan.state, `window ${window}`).toBe('sweeping');
    }
    expect(seen.size).toBeGreaterThanOrEqual(2);
  });

  it('Pause, a pan while paused, then Resume: the sweep keeps the view last shown, never an older one', async () => {
    await connect();
    setScanner(HOPPING);
    sdrService.setViewWidth(200_000);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.pauseScan()).toBe(true);
    await vi.waitFor(() => expect(sdrService.captureCenterHz).toBe(145_500_000));
    sdrService.setViewCenter(145_430_000);
    const shownView = { ...sdrService.view };
    expect(shownView.centerHz).toBe(145_430_000);
    expect(sdrService.resumeScan()).toBe(true);
    await vi.waitFor(() => expect(sdrService.scan.state).toBe('sweeping'));
    await stream(200);
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);
    const settings = listen('sdrSettings');
    try {
      expect(sdrService.setScannerOption('dwellMs', 200)).toEqual({ ok: true });
    } finally {
      settings.off();
    }
    expect(settings.seen.sdrSettings).toHaveLength(1);
    expect(settings.seen.sdrSettings[0]).toMatchObject({ captureCenterHz: 145_500_000, view: shownView });
  });

  it('a squelch-gated audio capture pauses while a hopping scan sweeps (the gate reads closed), and records again after Stop', async () => {
    await connect();
    sdrService.setVfoSquelchEnabled('A', false); // the gate is open on its own
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    sdrService.setSquelchGate(true);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const row = () => sdrService.recordings.find(r => r.status === 'active');
    const sink = sdrService.recordingEngine.sinkFor('audio');
    await stream(100);
    expect(row().paused).toBe(false);
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.scan).toMatchObject({ state: 'sweeping', hops: true });
    expect(row().paused).toBe(true);
    const frames = sink.frames;
    await stream(500);
    expect(sink.frames).toBe(frames);
    sdrService.stopScan();
    await sdrService.scanSettled();
    await stream(100);
    expect(row().paused).toBe(false);
    expect(sink.frames).toBeGreaterThan(frames);
    await sdrService.stopActiveRecording();
  });

  it('Auto squelch refuses while a hopping scan sweeps, with the reason; it works again after Stop', async () => {
    await connect();
    sdrService.addVfo(145_600_000, 'nfm'); // B, inside the capture the scan starts from
    sdrService.setActiveVfo('A');
    await stream(100);
    expect(sdrService.autoSquelchRefusal('B')).toBeNull();
    setScanner(HOPPING);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(300);
    expect(sdrService.scan).toMatchObject({ state: 'sweeping', hops: true });
    const before = sdrService.vfos.find(v => v.id === 'B').squelchDbfs;
    const vfos = listen('sdrVfos');
    try {
      expect(sdrService.autoSquelchRefusal('B')).toBe('sweeping');
      expect(sdrService.autoSquelchRefusal('A')).toBe('sweeping');
      expect(sdrService.autoSquelch('B')).toBe(false);
    } finally {
      vfos.off();
    }
    expect(sdrService.vfos.find(v => v.id === 'B').squelchDbfs).toBe(before);
    expect(vfos.seen.sdrVfos).toHaveLength(0);
    sdrService.stopScan();
    await sdrService.scanSettled();
    await stream(100);
    expect(sdrService.autoSquelchRefusal('B')).toBeNull();
    expect(sdrService.autoSquelch('B')).toBe(true);
  });
});

describe('a scene saved while a scan runs stores what Stop returns to', () => {
  const HOPPING = Object.freeze({ fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 });
  const windowsFor = () => {
    const { channels } = buildChannels({ ...sdrService.settings.scanner, ...HOPPING, source: 'range' }, []);
    return planWindows(channels, { rateHz: sdrService.effectiveRate(), captureCentreHz: sdrService.captureCenterHz }).windows;
  };
  const scanVfoOf = scene => scene.vfos[scene.activeIndex];

  it('held on a hop window, then mid-sweep after Skip: the start centre and the scan VFO at its pre-scan frequency', async () => {
    await connect();
    setScanner(HOPPING);
    const before = { ...sdrService.getActiveVfo() };
    const windows = windowsFor();
    const hit = windows.at(-1).centreHz + 200_000 - ((windows.at(-1).centreHz + 200_000 - HOPPING.fromHz) % 12_500);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(3000, toneAt(hit));
    expect(sdrService.scan).toMatchObject({ state: 'holding', hold: { freqHz: hit } });
    expect(sdrService.captureCenterHz).not.toBe(145_500_000);

    const holding = sdrService.captureScene();
    expect(holding.centerHz).toBe(145_500_000);
    expect(scanVfoOf(holding)).toMatchObject({ freqHz: before.freqHz, mode: before.mode, bandwidth: before.bandwidth });

    expect(sdrService.skipScan()).toBe(true);
    await vi.waitFor(() => expect(sdrService.scan.state).toBe('sweeping'));
    await stream(120);
    const sweeping = sdrService.captureScene();
    expect(sweeping.centerHz).toBe(145_500_000);
    expect(scanVfoOf(sweeping)).toMatchObject({ freqHz: before.freqHz, mode: before.mode, bandwidth: before.bandwidth });
    // Applied later, the scan VFO sits inside its own capture.
    expect(Math.abs(scanVfoOf(sweeping).freqHz - sweeping.centerHz)).toBeLessThanOrEqual(sdrService.effectiveRate() / 2);
  });

  it('held on a bookmark that brings its mode and width: the scene keeps the scan VFO\'s own; the other VFOs as they are', async () => {
    await connect();
    sdrService.addVfo(145_700_000, 'am'); // B
    sdrService.setActiveVfo('A');
    sdrService.bookmarks = [];
    sdrService.addBookmark({ freqHz: 145_200_000, name: 'Tower', mode: 'am', bandwidthHz: 9_000 });
    setScanner({ source: 'bookmarks' });
    const before = { ...sdrService.getActiveVfo() };
    expect(await sdrService.startScan()).toEqual({ ok: true });
    await stream(200, () => toneBlock(145_200_000 - 145_500_000, -30));
    expect(sdrService.scan.state).toBe('holding');
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 145_200_000, mode: 'am', bandwidth: 9_000 });
    const scene = sdrService.captureScene();
    expect(scene.centerHz).toBe(145_500_000);
    expect(scanVfoOf(scene)).toMatchObject({ freqHz: before.freqHz, mode: before.mode, bandwidth: before.bandwidth });
    expect(scene.vfos[1]).toMatchObject({ freqHz: 145_700_000, mode: 'am' });
    // Capturing changed nothing on the receiver.
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 145_200_000, mode: 'am', bandwidth: 9_000 });
    expect(sdrService.scan.state).toBe('holding');
  });
});

// Analytics: the one word `scanner` goes on the bus when the engine ACCEPTED a
// start, never for a refusal (src/analytics/sdrTracker.js decides what is sent).
describe('the scanner feature word (analytics)', () => {
  const words = () => {
    const seen = [];
    const handler = name => seen.push(name);
    eventBus.on('sdrFeature', handler);
    return { seen, off: () => eventBus.off('sdrFeature', handler) };
  };

  it('a started scan says "scanner"; refused starts say nothing', async () => {
    const heard = words();
    try {
      expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'notRunning' });
      await connect();
      setScanner({ source: 'list', list: [] });
      expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'empty' });
      setScanner({ source: 'range', fromHz: 146_000_000, toHz: 144_000_000 });
      expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'invalid' });
      expect(heard.seen).toEqual([]);
      setScanner({ source: 'range', ...ONE_WINDOW });
      expect(await sdrService.startScan()).toEqual({ ok: true });
      expect(heard.seen).toEqual(['scanner']);
    } finally {
      heard.off();
    }
  });
});
