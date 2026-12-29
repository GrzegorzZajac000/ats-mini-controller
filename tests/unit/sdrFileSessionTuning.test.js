// App code (not a port). Tuning inside a recording: the settings a file session
// copies (the last stick's, without its hardware keys, nothing stored), where
// its VFOs land, the refusals that leave everything as it was, the capture
// that never moves (recenter, the scanner's one window, scenes, schedules,
// presets), a corrected centre that keeps every VFO on its signal, and the
// chain at the rates a file may have. The file driver's heavy half is the
// fake (tests/unit/helpers/fakeIqSource.js), held still (its clock never
// advances): the samples are handed in block by block.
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
const { iqSource } = await import('./helpers/scanSignal.js');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
const { VFO_AUDIO_RATE } = await import('@/sdr/vfo/vfo-channel.js');

const CENTRE = 145_000_000;
const RATE = 1_024_000;
const BAND = { fromHz: CENTRE - RATE / 2, toHz: CENTRE + RATE / 2 };
const STICK_KEY = '3034:10296:LAST';

/** The paired list and a stored profile for the stick used last (and an older one). */
function storeSticks(profile) {
  localStorage.setItem(config.sdr.pairedStorageKey, JSON.stringify({
    sticks: [
      { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'OLD', label: 'Old', tuner: 'R820T', lastUsed: '2026-09-01' },
      { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'LAST', label: 'Blog V4', tuner: 'R828D', lastUsed: '2026-10-20' },
    ],
  }));
  sdrService.profiles.sticks = {
    '3034:10296:OLD': { volume: 11, vfos: [{ freqHz: 145_300_000, mode: 'am' }] },
    [STICK_KEY]: profile,
  };
}

async function open(probe = fileProbe()) {
  expect(await sdrService.openIqFile(probe)).toEqual({ ok: true });
  return ctl.sources.at(-1);
}

function listen(...events) {
  const seen = Object.fromEntries(events.map(e => [e, []]));
  const handlers = events.map(e => [e, payload => seen[e].push(payload)]);
  for (const [e, h] of handlers) eventBus.on(e, h);
  return { seen, off: () => { for (const [e, h] of handlers) eventBus.off(e, h); } };
}

beforeEach(() => {
  Object.assign(ctl, fileDriverControl());
  // The fake file's clock stands still: nothing flows unless a test feeds it.
  ctl.now = () => 0;
  sdrService.profiles.sticks = {};
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.workletNode = null;
  sdrService.bookmarks = [];
  sdrService.recordingEngine.disarmSchedule();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the settings of a file session', () => {
  it('copy the last-used stick\'s profile without its hardware keys, and keep the VFOs inside the file', async () => {
    storeSticks({
      volume: 37, gainMode: 'manual', gain: 30, ppm: 5, hfMode: 'off', converterOffsetMhz: -125, decimation: 4,
      activeVfoId: 'C',
      vfos: [{ freqHz: 100_000_000, mode: 'wfm' }, { freqHz: 145_100_000, mode: 'nfm' }, { freqHz: 145_400_000, mode: 'am' }],
    });
    await open();
    expect(sdrService.profileKey).toBeNull();
    expect(sdrService.settings).toMatchObject({ volume: 37, gainMode: 'auto', ppm: 0, hfMode: 'auto', converterOffsetMhz: 0, decimation: 1, sampleRate: RATE });
    expect(sdrService.vfos.map(v => [v.id, v.freqHz, v.mode])).toEqual([['B', 145_100_000, 'nfm'], ['C', 145_400_000, 'am']]);
    expect(sdrService.activeVfoId).toBe('C');
  });

  it('with no VFO inside: VFO A at the name hint\'s frequency and mode, else a quarter of the rate above the centre', async () => {
    storeSticks({ activeVfoId: 'A', vfos: [{ freqHz: 100_000_000, mode: 'wfm', bandwidth: 180_000 }] });
    await open(fileProbe({ hint: { vfoHz: 145_250_000, mode: 'nfm' } }));
    expect(sdrService.vfos).toHaveLength(1);
    expect(sdrService.vfos[0]).toMatchObject({ id: 'A', freqHz: 145_250_000, mode: 'nfm', bandwidth: 12_500 });
    await sdrService.disconnect();
    // A hint outside the band is ignored; the copied active VFO's mode stays.
    await open(fileProbe({ hint: { vfoHz: 150_000_000 } }));
    expect(sdrService.vfos[0]).toMatchObject({ id: 'A', freqHz: CENTRE + RATE / 4, mode: 'wfm', bandwidth: 180_000 });
    await sdrService.disconnect();
    // No stick ever used: the factory VFO (145.5 MHz) where the file has
    // it, else the same placement.
    localStorage.clear();
    sdrService.profiles.sticks = {};
    await open();
    expect(sdrService.vfos[0].freqHz).toBe(145_500_000);
    await sdrService.disconnect();
    await open(fileProbe({ centreHz: 100_000_000 }));
    expect(sdrService.vfos[0].freqHz).toBe(100_000_000 + RATE / 4);
  });

  it('stickHzFor is the identity, whatever converter offset the copied profile had', async () => {
    storeSticks({ converterOffsetMhz: -125, hfMode: 'converter' });
    await open();
    expect(sdrService.stickHzFor(CENTRE)).toBe(CENTRE);
    sdrService.settings.converterOffsetMhz = 5;
    expect(sdrService.stickHzFor(CENTRE)).toBe(CENTRE);
    // The HF and converter setters have nothing to move.
    expect(await sdrService.setHfMode('off')).toEqual({ recentredHz: null });
    await sdrService.setConverterOffset(10);
    expect(sdrService.captureCenterHz).toBe(CENTRE);
  });
});

describe('nothing tunes the capture', () => {
  it('a tune outside the recording refuses before anything changes, naming the band', async () => {
    await open();
    const before = JSON.stringify(sdrService.vfos);
    const persist = vi.spyOn(sdrService, 'persistSettings');
    const seen = listen('sdrVfos', 'sdrSettings');
    await expect(sdrService.tune('A', 150_000_000)).rejects.toMatchObject({ code: 'outsideRecording', ...BAND });
    await expect(sdrService.tune('A', BAND.fromHz - 1)).rejects.toMatchObject({ code: 'outsideRecording' });
    seen.off();
    expect(JSON.stringify(sdrService.vfos)).toBe(before);
    expect(persist).not.toHaveBeenCalled();
    expect(seen.seen.sdrVfos).toHaveLength(0);
    expect(seen.seen.sdrSettings).toHaveLength(0);
    // Positive control: a tune inside moves the VFO and says so.
    const inside = listen('sdrVfos');
    await sdrService.tune('A', BAND.toHz);
    inside.off();
    expect(sdrService.vfos[0].freqHz).toBe(BAND.toHz);
    expect(inside.seen.sdrVfos).toHaveLength(1);
  });

  it('inside the band every tuning mode is an NCO move: the centre stays, the source is never retuned', async () => {
    const source = await open();
    for (const mode of ['centre', 'sticky', 'free']) {
      sdrService.setVfoTuningMode('A', mode);
      await sdrService.tune('A', 145_490_000);
      expect(sdrService.captureCenterHz).toBe(CENTRE);
    }
    await sdrService.recenter(146_000_000);
    expect(sdrService.captureCenterHz).toBe(CENTRE);
    expect(sdrService.followCentreFor(146_000_000)).toBe(CENTRE);
    expect(source.log.filter(([name]) => name === 'setFrequency')).toEqual([]);
    expect(sdrService.isVfoInCapture('A')).toBe(true);
  });

  it('the scanner plans one window at the file\'s centre, and refuses a range wider than the usable band', async () => {
    const source = await open();
    expect(sdrService.setScannerOption('source', 'range')).toEqual({ ok: true });
    expect(sdrService.setScannerOption('stepHz', 12_500)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('fromHz', 144_800_000)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('toHz', 145_200_000)).toEqual({ ok: true });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.scanRun).toMatchObject({ hops: false, recentre: false, startCentreHz: CENTRE });
    sdrService.stopScan();
    await sdrService.scanSettled();
    expect(sdrService.setScannerOption('fromHz', 144_500_000)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('toHz', 145_500_000)).toEqual({ ok: true });
    expect(await sdrService.startScan()).toMatchObject({ ok: false, reason: 'outsideRecording' });
    expect(sdrService.scanRun).toBeNull();
    expect(source.log.filter(([name]) => name === 'setFrequency')).toEqual([]);
  });

  it('a scene applies only to the recording it fits; presets apply without a hardware field to refuse', async () => {
    await open();
    expect(sdrService.addBookmark({ kind: 'scene', name: 'Here' })).toBeTruthy();
    const scene = sdrService.bookmarks.at(-1);
    sdrService.addVfo(145_200_000, 'am');
    expect(sdrService.vfos).toHaveLength(2);
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: true });
    expect(sdrService.vfos).toHaveLength(1);
    sdrService.setFileCentre(146_000_000);
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: false, reason: 'sceneNeedsReceiver' });
    expect(sdrService.captureCenterHz).toBe(146_000_000);
    expect(await sdrService.applyPreset('builtin:air', 'A')).toMatchObject({ ok: true });
    expect(sdrService.vfos[0].mode).toBe('am');
  });

  it('a schedule entry due during a file session is missed, as with no receiver: nothing tunes, nothing records', async () => {
    await open();
    const before = JSON.stringify(sdrService.vfos);
    const start = vi.spyOn(sdrService, 'startRecording');
    const seen = listen('sdrRecordingAutoStopped');
    await sdrService.fireScheduleEntry({ id: 's1', startUtc: new Date().toISOString(), minutes: 5, freqHz: 145_300_000, mode: 'nfm' });
    seen.off();
    expect(seen.seen.sdrRecordingAutoStopped).toEqual(['notRunning']);
    expect(start).not.toHaveBeenCalled();
    expect(JSON.stringify(sdrService.vfos)).toBe(before);
  });
});

describe('a corrected centre keeps every VFO on its signal', () => {
  it('relabels the capture: the VFOs move by the same delta, the band and the identity follow', async () => {
    await open(fileProbe({ centreApprox: true, centreFrom: 'name' }));
    sdrService.addVfo(145_100_000, 'nfm');
    const offsets = sdrService.vfos.map(v => v.freqHz - sdrService.captureCenterHz);
    const status = listen('sdrStatus', 'sdrVfos');
    expect(sdrService.setFileCentre(146_000_000)).toEqual({ ok: true });
    status.off();
    expect(sdrService.vfos.map(v => v.freqHz - sdrService.captureCenterHz)).toEqual(offsets);
    expect(sdrService.vfos.map(v => v.freqHz)).toEqual([146_500_000, 146_100_000]);
    expect(sdrService.deviceInfo.file).toMatchObject({ centreHz: 146_000_000, centreApprox: false });
    expect(sdrService.capabilities.ranges).toEqual([{ fromHz: 146_000_000 - RATE / 2, toHz: 146_000_000 + RATE / 2 }]);
    expect(status.seen.sdrStatus.at(-1).deviceInfo.file.centreHz).toBe(146_000_000);
    expect(status.seen.sdrVfos).toHaveLength(1);
    expect(sdrService.setFileCentre(Number.NaN)).toEqual({ ok: false, reason: 'invalid' });
    // 0 Hz and centres past the frequency field's ceiling are
    // refused like the open dialog's (0 < Hz <= 2 GHz).
    expect(sdrService.setFileCentre(0)).toEqual({ ok: false, reason: 'invalid' });
    expect(sdrService.setFileCentre(2e9 + 1)).toEqual({ ok: false, reason: 'invalid' });
    await sdrService.disconnect();
    expect(sdrService.setFileCentre(146_000_000)).toEqual({ ok: false, reason: 'notFile' });
  });
});

describe('a file session: refusals and edge cases', () => {
  it('setDecimation is refused in a file session (fileSession), never rejects, changes and stores nothing', async () => {
    await open();
    const stored = localStorage.getItem(config.sdr.settingsStorageKey);
    const seen = listen('sdrSettings', 'sdrScanStopped');
    expect(sdrService.setScannerOption('source', 'range')).toEqual({ ok: true });
    expect(sdrService.setScannerOption('stepHz', 12_500)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('fromHz', 144_900_000)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('toHz', 145_100_000)).toEqual({ ok: true });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const settingsBefore = seen.seen.sdrSettings.length;
    await expect(sdrService.setDecimation(4)).resolves.toEqual({ ok: false, reason: 'fileSession' });
    seen.off();
    expect(sdrService.settings.decimation).toBe(1);
    expect(sdrService.effectiveRate()).toBe(RATE);
    // The scan is not stopped for a change that did not happen.
    expect(sdrService.scanRun).not.toBeNull();
    expect(seen.seen.sdrScanStopped).toEqual([]);
    // A controlled select hears the value it must show again.
    expect(seen.seen.sdrSettings.length).toBeGreaterThan(settingsBefore);
    expect(seen.seen.sdrSettings.at(-1).decimation).toBe(1);
    expect(localStorage.getItem(config.sdr.settingsStorageKey)).toBe(stored);
    sdrService.stopScan();
    await sdrService.scanSettled();
  });

  it('setFileCentre stops a running scan (recentred): its channels were the old labels', async () => {
    await open();
    expect(sdrService.setScannerOption('source', 'range')).toEqual({ ok: true });
    expect(sdrService.setScannerOption('stepHz', 12_500)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('fromHz', 144_900_000)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('toHz', 145_100_000)).toEqual({ ok: true });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const seen = listen('sdrScanStopped');
    expect(sdrService.setFileCentre(145_010_000)).toEqual({ ok: true });
    seen.off();
    expect(sdrService.scanRun).toBeNull();
    expect(seen.seen.sdrScanStopped.map(e => e.reason)).toEqual(['recentred']);
  });

  it('a file opens playing from 0: what played while the chain was built is played again', async () => {
    const { wavBytes, fileOf } = await import('./helpers/iqFileFixtures.js');
    ctl.real = true;
    ctl.now = null;
    sdrService.ensureAudio.mockImplementation(() => new Promise(resolve => setTimeout(resolve, 400)));
    const probed = await sdrService.probeIqFile([fileOf(wavBytes({ format: 'cs16', rate: 48_000, frames: 96_000 }), 'gqrx_20261024_080000_145000000_48000_fc.wav')]);
    expect(await sdrService.openIqFile(probed.probe, { centreHz: CENTRE })).toEqual({ ok: true });
    // One 4096-frame block (85 ms at 48 kS/s) at most, not the 400 ms the open took.
    expect(sdrService.getPlaybackState().positionSec).toBeLessThan(0.1);
  });
});

describe('the chain runs at the file\'s own rate, down to the VFO audio rate', () => {
  it.each([48_000, 192_000, 2_400_000])('at %i S/s a carrier gives audio, a meter and a spectrum', async rate => {
    expect(VFO_AUDIO_RATE).toBe(48_000);
    storeSticks({ vfos: [{ freqHz: CENTRE + rate / 8, mode: 'am', bandwidth: 6_000 }], frameRate: 30 });
    const source = await open(fileProbe({ sampleRate: rate, frames: rate * 10 }));
    expect(sdrService.effectiveRate()).toBe(rate);
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    const seen = listen('sdrSpectrum', 'sdrLevels');
    const signal = iqSource({ rate, noiseDbfs: -70, tones: [{ offsetHz: rate / 8, dbfs: -20 }], seed: 3 });
    const block = Math.min(16_384, rate / 10);
    for (let i = 0; i < 20; i++) {
      const { I, Q } = signal.next(block);
      source.emitRadio({ type: 'samples', I, Q });
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    seen.off();
    const audio = posted.filter(m => m.type === 'samples');
    expect(audio.length).toBeGreaterThan(0);
    expect(audio.reduce((n, m) => n + m.samples.length, 0)).toBeGreaterThan(0);
    expect(seen.seen.sdrSpectrum.length).toBeGreaterThan(0);
    expect(seen.seen.sdrSpectrum.at(-1)).toMatchObject({ sampleRate: rate, centerHz: CENTRE });
    const level = seen.seen.sdrLevels.at(-1)?.A;
    expect(level.outside).toBe(false);
    expect(level.dbfs).toBeGreaterThan(-40);
  });
});

describe('status', () => {
  it('a file session is RUNNING with the file driver', async () => {
    await open();
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
    expect(sdrService.driver.id).toBe('iqfile');
  });
});

describe('integration: the file driver\'s own source', () => {
  it('a real 48 kS/s WAV is demodulated inside its band; a tune outside it is refused', async () => {
    const { wavBytes, ourComment, fileOf } = await import('./helpers/iqFileFixtures.js');
    ctl.real = true;
    ctl.now = null;
    const bytes = wavBytes({
      format: 'cs16', rate: 48_000, frames: 96_000, tones: [{ offsetHz: 6_000, dbfs: -20 }],
      comment: ourComment({ centreHz: CENTRE, format: 'cs16', startedAt: '2026-10-24T08:00:00.000Z' }),
    });
    storeSticks({ vfos: [{ freqHz: CENTRE + 6_000, mode: 'am', bandwidth: 6_000 }] });
    const probed = await sdrService.probeIqFile([fileOf(bytes, 'tone.wav')]);
    expect(probed.ok).toBe(true);
    const seen = listen('sdrLevels');
    expect(await sdrService.openIqFile(probed.probe)).toEqual({ ok: true });
    await vi.waitFor(() => expect(seen.seen.sdrLevels.at(-1)?.A?.dbfs).toBeGreaterThan(-40), { timeout: 4000 });
    seen.off();
    await expect(sdrService.tune('A', CENTRE + 30_000)).rejects.toMatchObject({ code: 'outsideRecording', fromHz: CENTRE - 24_000, toHz: CENTRE + 24_000 });
  });
});
