import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { RdsDecoder } from '@/sdr/rds/rdsDecoder.js';
import { VfoChannel } from '@/sdr/vfo/vfo-channel.js';
import { fmModulator, rdsComposite, stationBits } from './helpers/rdsSignal.js';

// The default sample rate is 1.8 MS/s. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// The RDS decoder (src/sdr/rds/) wired into the session. The
// service decodes the active VFO only, only in WFM, only with its RDS region
// on and only while it is inside the capture; a change of VFO, frequency or
// mode clears the station. The engine's Radio is faked as in
// sdrSessionSeams.test.js (tests/unit/helpers/fakeSdrRadio.js).
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'RDS', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const block = n => ({ type: 'samples', I: new Float32Array(n).fill(0.1), Q: new Float32Array(n).fill(-0.1) });
const emit = (n = 4096) => radios.at(-1).emit(block(n));

// What a decoder publishes (the RdsSnapshot), for the onChange path.
const SNAPSHOT = Object.freeze({
  pi: '3201', ps: 'RADIO 98', ptyCode: 10, region: 'europe', tp: false, ta: false, music: true,
  rt: 'Now playing: The Artist', clockUtc: null, af: [97.9], stereo: true, dynamicPty: false,
  ecc: null, eccIso: null, eonLinked: 0, qualityPct: 100, groupsPerSec: 11.4, pllLocked: true,
});

const FIRST_VFOS = JSON.stringify(sdrService.vfos);
const FIRST_ACTIVE = sdrService.activeVfoId;

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.vfos = JSON.parse(FIRST_VFOS);
  sdrService.activeVfoId = FIRST_ACTIVE;
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('RDS in the session', () => {
  it('feeds the active WFM VFO and resets on region off, a retune and a mode change', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true); // 2.4 MS/s, VFO A NFM at 145.5 MHz
    const decoder = sdrService.rdsDecoder;
    expect(decoder).toBeInstanceOf(RdsDecoder);
    const process = vi.spyOn(decoder, 'process');
    const reset = vi.spyOn(decoder, 'reset');

    sdrService.setVfoMode('A', 'wfm');
    emit();
    // The WFM demodulator's rate at 2.4 MS/s with the 200 kHz default width: 2.4 MS/s / 9.
    expect(process).toHaveBeenCalledTimes(1);
    expect(process).toHaveBeenCalledWith(expect.any(Float32Array), 2_400_000 / 9);

    // A station on the air: the decoder's onChange is the service's setRds.
    decoder.onChange({ ...SNAPSHOT });
    expect(sdrService.rds).toMatchObject({ ps: 'RADIO 98', ptyCode: 10 });

    process.mockClear();
    reset.mockClear();
    sdrService.setVfoRdsRegion('A', 'off');
    emit();
    expect(process).not.toHaveBeenCalled();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(sdrService.rds).toBeNull();
    emit();
    expect(reset).toHaveBeenCalledTimes(1); // off stays off: one reset, not one per block

    reset.mockClear();
    sdrService.setVfoRdsRegion('A', 'europe');
    await sdrService.tune('A', 98_900_000); // far away: the capture recentres
    emit();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(process).toHaveBeenCalledTimes(1);

    process.mockClear();
    reset.mockClear();
    sdrService.setVfoMode('A', 'nfm');
    emit();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(process).not.toHaveBeenCalled();
  });

  it('a retune inside the capture (an NCO move, no recentre) is another station: one reset, the tab clears', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoMode('A', 'wfm');
    emit();
    const decoder = sdrService.rdsDecoder;
    decoder.onChange({ ...SNAPSHOT });
    const reset = vi.spyOn(decoder, 'reset');
    const recenter = vi.spyOn(sdrService, 'recenter');
    await sdrService.tune('A', 145_600_000); // sticky, well inside 90 % of the edge
    expect(recenter).not.toHaveBeenCalled();
    emit();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(sdrService.rds).toBeNull();
  });

  it('stamps the VFO a decode belongs to into the published decode', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoMode('A', 'wfm');
    emit();
    const published = vi.fn();
    eventBus.on('sdrRds', published);
    try {
      sdrService.rdsDecoder.onChange({ ...SNAPSHOT });
    } finally {
      eventBus.off('sdrRds', published);
    }
    expect(sdrService.rds.vfoId).toBe('A');
    expect(published).toHaveBeenLastCalledWith({ rds: expect.objectContaining({ vfoId: 'A' }), supported: true });
  });

  it('publishes whether the composite rate can hold the subcarrier (rdsSupported)', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    // Centred on A, so it stays inside the capture at every decimation
    // below (connect starts a quarter of the rate off it).
    await sdrService.recenter(sdrService.getActiveVfo().freqHz);
    sdrService.setVfoMode('A', 'wfm');
    emit();
    expect(sdrService.rdsSupported).toBe(true);
    const published = [];
    const onRds = ({ supported }) => published.push(supported);
    eventBus.on('sdrRds', onRds);
    try {
      await sdrService.setSampleRate(960_000);
      await sdrService.setDecimation(8); // 120 kS/s: WFM runs at the capture rate, below 128 kHz
      emit(1024);
      expect(sdrService.rdsSupported).toBe(false);
      expect(published.at(-1)).toBe(false);
      await sdrService.setDecimation(1);
      emit(4096);
      expect(sdrService.rdsSupported).toBe(true);
      expect(published.at(-1)).toBe(true);
    } finally {
      eventBus.off('sdrRds', onRds);
    }
    await sdrService.disconnect();
    expect(sdrService.rdsSupported).toBe(true);
  });

  it('a region change between Europe and the Americas only renames, it does not reset', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoMode('A', 'wfm');
    emit();
    const decoder = sdrService.rdsDecoder;
    const reset = vi.spyOn(decoder, 'reset');
    const setRegion = vi.spyOn(decoder, 'setRegion');
    sdrService.setVfoRdsRegion('A', 'americas');
    emit();
    expect(setRegion).toHaveBeenCalledWith('americas');
    expect(reset).not.toHaveBeenCalled();
    expect(decoder.region).toBe('americas');
  });

  it('decodes the active VFO only, and a VFO switch clears the station', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoMode('A', 'wfm');
    sdrService.addVfo(145_700_000, 'wfm'); // B, inside the capture, active
    sdrService.setActiveVfo('A');
    const decoder = sdrService.rdsDecoder;
    const process = vi.spyOn(decoder, 'process');
    emit();
    expect(process).toHaveBeenCalledTimes(1);
    expect(process.mock.calls[0][0]).toBe(sdrService.channels.get('A').getComposite().samples);
    decoder.onChange({ ...SNAPSHOT });
    const reset = vi.spyOn(decoder, 'reset');
    process.mockClear();
    expect(sdrService.setActiveVfo('B')).toBe('ok');
    emit();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(sdrService.rds).toBeNull();
    expect(process).toHaveBeenCalledTimes(1);
    expect(process.mock.calls[0][0]).toBe(sdrService.channels.get('B').getComposite().samples);
  });

  it('a VFO outside the capture is not decoded and shows no stale station', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoMode('A', 'wfm');
    sdrService.setVfoTuningMode('A', 'free'); // a tune that leaves the capture where it is
    emit();
    const decoder = sdrService.rdsDecoder;
    decoder.onChange({ ...SNAPSHOT });
    const process = vi.spyOn(decoder, 'process');
    const reset = vi.spyOn(decoder, 'reset');
    await sdrService.tune('A', 150_000_000);
    expect(sdrService.isVfoInCapture('A')).toBe(false);
    emit();
    emit();
    expect(process).not.toHaveBeenCalled();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(sdrService.rds).toBeNull();
    // Back inside: decoded again (the retune is a new station: one more reset).
    await sdrService.tune('A', 145_600_000);
    emit();
    expect(process).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(2);
  });

  it('publishes a decode on its own channel, keeps it through a lost stick, and a disconnect clears it', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoMode('A', 'wfm');
    emit();
    const published = [];
    const onRds = ({ rds }) => published.push(rds);
    eventBus.on('sdrRds', onRds);
    try {
      sdrService.rdsDecoder.onChange({ ...SNAPSHOT });
      expect(published.at(-1)).toMatchObject({ ps: 'RADIO 98', af: [97.9] });
      // Lost: the workspace freezes with what it showed.
      radios.at(-1).emit({ type: 'error', error: new Error('gone') });
      expect(sdrService.status).toBe(SDR_STATUS.ERROR);
      await sdrService.streamLoss;
      expect(sdrService.rds).toMatchObject({ ps: 'RADIO 98' });
      const reset = vi.spyOn(sdrService.rdsDecoder, 'reset');
      await sdrService.disconnect();
      expect(sdrService.rds).toBeNull();
      expect(reset).toHaveBeenCalled();
      expect(published.at(-1)).toBeNull();
    } finally {
      eventBus.off('sdrRds', onRds);
    }
  });
});

describe('VfoChannel#getComposite', () => {
  it('is the WFM discriminator output at the demodulator rate, null in any other mode', () => {
    const channel = new VfoChannel({ sampleRate: 1_024_000, offsetHz: 300_000, mode: 'wfm', bandwidth: 200_000 });
    expect(channel.getComposite()).toBeNull(); // nothing demodulated yet
    channel.process(new Float32Array(8192).fill(0.1), new Float32Array(8192).fill(-0.1));
    const composite = channel.getComposite();
    expect(composite.rate).toBe(1_024_000 / 4);
    expect(composite.samples).toBeInstanceOf(Float32Array);
    expect(composite.samples).toHaveLength(8192 / 4);
    // One object per channel, updated in place (no allocation per block).
    channel.process(new Float32Array(8192).fill(0.1), new Float32Array(8192).fill(-0.1));
    expect(channel.getComposite()).toBe(composite);
    channel.setMode('nfm', 12_500);
    channel.process(new Float32Array(8192).fill(0.1), new Float32Array(8192).fill(-0.1));
    expect(channel.getComposite()).toBeNull();
  });

  it('carries a real station through the WFM chain into the decoder: PS "RADIO 98" within 3 s', () => {
    const rate = 1_024_000;
    const channel = new VfoChannel({ sampleRate: rate, offsetHz: 300_000, mode: 'wfm', bandwidth: 200_000 });
    const fm = fmModulator({ rate, offsetHz: 300_000 });
    const composite = rdsComposite(stationBits(), { rate, pilot: 0.08, tone: 0.5 });
    let t = 0;
    const decoder = new RdsDecoder({ now: () => t * 1000, publishMs: 0 });
    const BLOCK = 65_536;
    let ps = null;
    for (let n = 0; n < rate * 3 && ps !== 'RADIO 98'; n += BLOCK) {
      const { I, Q } = fm.next(composite.next(BLOCK));
      channel.process(I, Q);
      const out = channel.getComposite();
      decoder.process(out.samples, out.rate);
      t = (n + BLOCK) / rate;
      ps = decoder.snapshot()?.ps ?? null;
    }
    expect(ps).toBe('RADIO 98');
    expect(decoder.snapshot()).toMatchObject({ pi: '3201', ptyCode: 10 });
  }, 30_000);
});
