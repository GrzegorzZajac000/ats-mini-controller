import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '@/const/config';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { CaptureCorrector } from '@/sdr/dsp/corrections';
import { Decimator } from '@/sdr/dsp/filters';
import { BLOG_V4_UPCONVERTER_HZ } from '@/sdr/tuner/r820t';
import { defaultBandwidthFor, DEFAULT_VFO_MODE } from '@/sdr/vfo/demod-factory';
import {
  DECIMATION_OPTIONS,
  DIRECT_SAMPLING_MAX_HZ,
  GAIN_MAX_DB,
  MAX_TUNE_HZ,
  TUNER_BW_OPTIONS_HZ,
  clampTuneHz,
} from '@/sdr/tuning';
import { BLOG_V4_UPCONVERTER_HZ as V4_IDENTITY_HZ } from '@/sdr/tuner/blogV4.js';

// The service is a module singleton: snapshot and restore whatever a case
// touches so the suite stays order-independent.
const savedSettings = { ...sdrService.settings };
const savedDeviceInfo = sdrService.deviceInfo;
afterEach(() => {
  sdrService.settings = { ...sdrService.settings, ...savedSettings, stageGain: { ...savedSettings.stageGain } };
  sdrService.deviceInfo = savedDeviceInfo;
});

describe('sdr tuning tables', () => {
  // One rule for every clamp: whole Hz, never negative or NaN, up
  // to the source's top (capabilities.maxTuneHz; the RTL stick's by default).
  it('clampTuneHz: whole Hz from 0 up to the given top, the RTL top by default', () => {
    expect(clampTuneHz(145_500_000.4)).toBe(145_500_000);
    expect(clampTuneHz(-5)).toBe(0);
    expect(clampTuneHz(Number.NaN)).toBe(0);
    expect(clampTuneHz(2_400_000_000)).toBe(MAX_TUNE_HZ);
    expect(clampTuneHz(2_400_000_000, 6_000_000_000)).toBe(2_400_000_000);
    expect(clampTuneHz(7_000_000_000, 6_000_000_000)).toBe(6_000_000_000);
    expect(clampTuneHz(Number.NaN, 6_000_000_000)).toBe(0);
  });

  it('pins the HF constants and Source option lists', () => {
    expect(V4_IDENTITY_HZ).toBe(28800000);
    // One value, not two copies: the tuner driver re-exports the identity
    // file's, and tuning.js holds none (the panels read
    // capabilities.hf.upconverterHz, the tests the identity file).
    expect(BLOG_V4_UPCONVERTER_HZ).toBe(V4_IDENTITY_HZ);
    const tuningSrc = readFileSync(path.join(process.cwd(), 'src/sdr/tuning.js'), 'utf8');
    expect(tuningSrc).not.toMatch(/no GPIO involved/);
    expect(tuningSrc).not.toMatch(/HF_UPCONVERTER_HZ|28_?800_?000/);
    // No I-below-5-MHz split: HF auto is Q.
    expect(readFileSync(path.join(process.cwd(), 'src/sdr/tuning.js'), 'utf8')).not.toMatch(/DIRECT_SAMPLING_I_BELOW_HZ/);
    expect(GAIN_MAX_DB).toBe(49.6);
    expect(DECIMATION_OPTIONS).toEqual([1, 2, 4, 8, 16]);
    expect(TUNER_BW_OPTIONS_HZ[0]).toBe(0);
    expect(TUNER_BW_OPTIONS_HZ.at(-1)).toBe(8000000);
  });
});

const V4 = Object.freeze({ label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D' });

describe('SdrService frequency translation', () => {
  it('detects a Blog V4 by its exact USB strings AND an R828D tuner', () => {
    sdrService.deviceInfo = { ...V4 };
    expect(sdrService.isV4Stick()).toBe(true);
    // The tuner layer's exact strings, not a /v4/ regex.
    sdrService.deviceInfo = { ...V4, tuner: 'R820T' };
    expect(sdrService.isV4Stick()).toBe(false);
    sdrService.deviceInfo = { ...V4, label: 'NESDR SMArt v4' };
    expect(sdrService.isV4Stick()).toBe(false);
    sdrService.deviceInfo = { ...V4, manufacturer: 'Nooelec' };
    expect(sdrService.isV4Stick()).toBe(false);
    sdrService.deviceInfo = { label: 'RTL2832U', manufacturer: '', tuner: 'R820T' };
    expect(sdrService.isV4Stick()).toBe(false);
  });

  it('maps display Hz to the stick with the external converter only: the R828D takes a V4 HF hop itself', () => {
    sdrService.deviceInfo = { ...V4 };
    sdrService.settings.hfMode = 'auto';
    sdrService.settings.converterOffsetMhz = 0;
    expect(sdrService.stickHzFor(7100000)).toBe(7100000);
    expect(sdrService.stickHzFor(145500000)).toBe(145500000);
    sdrService.settings.hfMode = 'off';
    expect(sdrService.stickHzFor(7100000)).toBe(7100000);
  });

  it('applies an external converter shift (Ham It Up −125 MHz)', () => {
    sdrService.deviceInfo = { ...V4 };
    sdrService.settings.hfMode = 'converter';
    sdrService.settings.converterOffsetMhz = -125;
    expect(sdrService.stickHzFor(7100000)).toBe(132100000);
  });

  it('picks the direct-sampling branch: Q in auto at every HF frequency, I only when chosen, never on a V4', () => {
    sdrService.deviceInfo = { label: 'RTL2832U', manufacturer: '', tuner: 'R820T' };
    sdrService.settings.hfMode = 'auto';
    expect(sdrService.directMethodFor(7100000)).toBe('q');
    // A hardware finding: the I branch is dead on the real
    // stick, so Auto no longer uses it below 5 MHz.
    expect(sdrService.directMethodFor(1000000)).toBe('q');
    sdrService.settings.hfMode = 'directI';
    expect(sdrService.directMethodFor(1000000)).toBe('i');
    expect(sdrService.directMethodFor(7100000)).toBe('i');
    sdrService.settings.hfMode = 'converter';
    expect(sdrService.directMethodFor(7100000)).toBe('off');
    sdrService.deviceInfo = { ...V4 };
    sdrService.settings.hfMode = 'auto';
    expect(sdrService.directMethodFor(7100000)).toBe('off');
  });
});

// A stand-in for the engine's Radio with the calls the service makes on a
// running stick, recording what reached it (and in which order).
function fakeRadio({ rate = 2400000, freq = 145500000, hfResult = { retuned: true } } = {}) {
  const log = [];
  let sampleRate = rate;
  let frequency = freq;
  return {
    log,
    calls: name => log.filter(([n]) => n === name).map(([, ...args]) => args),
    getSampleRate: () => sampleRate,
    async setSampleRate(r) { log.push(['setSampleRate', r]); sampleRate = r; return r; },
    getFrequency: () => frequency,
    async setFrequency(f) { log.push(['setFrequency', f]); frequency = f; return f; },
    async setHfUpconverter(enabled) { log.push(['setHfUpconverter', enabled]); return hfResult; },
    async setDirectSamplingMethod(method) { log.push(['setDirectSamplingMethod', method]); },
    setFFTSize(n) { log.push(['setFFTSize', n]); },
    async setTunerBandwidth(hz) { log.push(['setTunerBandwidth', hz]); },
    isBiasTeeEnabled: () => false,
    getDevice: () => null,
    pauseStreaming() {},
    resumeStreaming() {},
  };
}

describe('SdrService on a running stick', () => {
  const saved = {
    radio: sdrService.radio,
    status: sdrService.status,
    captureCenterHz: sdrService.captureCenterHz,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    profileKey: sdrService.profileKey,
    profiles: JSON.parse(JSON.stringify(sdrService.profiles)),
    decimator: sdrService.decimator,
    chainDecimation: sdrService.chainDecimation,
  };
  afterEach(() => {
    sdrService.radio = saved.radio;
    sdrService.status = saved.status;
    sdrService.captureCenterHz = saved.captureCenterHz;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.activeVfoId;
    sdrService.profileKey = saved.profileKey;
    sdrService.profiles = JSON.parse(JSON.stringify(saved.profiles));
    sdrService.decimator = saved.decimator;
    sdrService.chainDecimation = saved.chainDecimation;
    sdrService.channels.clear();
    vi.restoreAllMocks();
  });

  function running({ info = { ...V4 }, centerHz = 145500000, ...radio } = {}) {
    const fake = fakeRadio({ freq: centerHz, ...radio });
    sdrService.radio = fake;
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.deviceInfo = info;
    sdrService.captureCenterHz = centerHz;
    sdrService.settings.decimation = 1;
    sdrService.settings.converterOffsetMhz = 0;
    sdrService.settings.hfMode = 'auto';
    return fake;
  }

  it('a V4 tuned to 7.1 MHz hands the radio 7 100 000, not 35 900 000', async () => {
    const radio = running();
    const vfo = sdrService.getActiveVfo();
    vfo.tuningMode = 'centre';
    await sdrService.tune(vfo.id, 7100000);
    expect(radio.calls('setFrequency').at(-1)).toEqual([7100000]);
    expect(sdrService.captureCenterHz).toBe(7100000);
  });

  it('setHfMode hands the upconverter choice to the radio (on for auto only)', async () => {
    const radio = running({ centerHz: 145500000 });
    await sdrService.setHfMode('converter');
    await sdrService.setHfMode('off');
    await sdrService.setHfMode('auto');
    expect(radio.calls('setHfUpconverter')).toEqual([[false], [false], [true]]);
  });

  it('a V4 turned to HF off below the tuner floor moves the capture to 24 MHz and says so', async () => {
    const radio = running({ centerHz: 7100000, hfResult: { retuned: false, reason: 'outOfRange' } });
    const vfo = sdrService.getActiveVfo();
    vfo.freqHz = 7100000;
    const { default: eventBus } = await import('@/class/EventBus');
    const announced = vi.fn();
    eventBus.on('sdrHfRecentred', announced);
    const result = await sdrService.setHfMode('off');
    eventBus.off('sdrHfRecentred', announced);
    expect(announced).toHaveBeenCalledWith({ centerHz: DIRECT_SAMPLING_MAX_HZ });
    expect(sdrService.settings.hfMode).toBe('off');
    expect(result).toEqual({ recentredHz: DIRECT_SAMPLING_MAX_HZ });
    expect(sdrService.captureCenterHz).toBe(DIRECT_SAMPLING_MAX_HZ);
    expect(radio.calls('setFrequency').at(-1)).toEqual([DIRECT_SAMPLING_MAX_HZ]);
    // The VFO keeps its frequency and is honestly outside the capture now.
    expect(sdrService.getActiveVfo().freqHz).toBe(7100000);
    expect(sdrService.isVfoInCapture(vfo.id)).toBe(false);
    // Back to auto: the upconverter reaches 7.1 MHz again, nothing moves.
    expect(await sdrService.setHfMode('auto')).toEqual({ recentredHz: null });
  });

  it('an external converter whose stick frequency stays in range keeps the centre', async () => {
    running({ centerHz: 7100000, hfResult: { retuned: false, reason: 'outOfRange' } });
    sdrService.settings.converterOffsetMhz = -125;
    expect(await sdrService.setHfMode('converter')).toEqual({ recentredHz: null });
    expect(sdrService.captureCenterHz).toBe(7100000);
    expect(sdrService.radio.calls('setFrequency').at(-1)).toEqual([132100000]);
  });

  it('a sample-rate change leaves the display-domain centre alone (V4 HF, converter)', async () => {
    running({ centerHz: 7100000 });
    sdrService.radio.getFrequency = () => 35900000; // whatever the stick reports
    await sdrService.setSampleRate(1024000);
    expect(sdrService.captureCenterHz).toBe(7100000);
    running({ centerHz: 7100000, info: { label: 'RTL2832U', manufacturer: '', tuner: 'R820T' } });
    sdrService.settings.hfMode = 'converter';
    sdrService.settings.converterOffsetMhz = -125;
    sdrService.radio.getFrequency = () => 132100000;
    await sdrService.setSampleRate(2048000);
    expect(sdrService.captureCenterHz).toBe(7100000);
  });

  it('capture checks use the decimated rate', async () => {
    const radio = running({ centerHz: 100000000, info: { label: 'RTL2832U', manufacturer: '', tuner: 'R820T' } });
    sdrService.settings.decimation = 4; // 2.4 MS/s → 600 kHz seen by the channels
    sdrService.chainDecimation = 4; // …and the chain runs at it (the capture follows the running chain)
    const id = sdrService.addVfo(100400000, 'nfm');
    expect(sdrService.isVfoInCapture(id)).toBe(false);
    const vfo = sdrService.vfos.find(v => v.id === id);
    vfo.tuningMode = 'sticky';
    await sdrService.tune(id, 100250000); // inside 90 % of ±300 kHz: an NCO move
    expect(radio.calls('setFrequency')).toEqual([]);
    await sdrService.tune(id, 100290000); // past it: the capture follows
    // …a quarter of the 600 kHz the channels see off the VFO.
    expect(radio.calls('setFrequency').at(-1)).toEqual([100290000 - 150000]);
  });

  it('only the listed sample rates are accepted, live or stored', async () => {
    const radio = running();
    const before = sdrService.settings.sampleRate;
    expect(await sdrService.setSampleRate(500000)).toBe(false);
    expect(sdrService.settings.sampleRate).toBe(before);
    expect(radio.calls('setSampleRate')).toEqual([]);
    expect(await sdrService.setSampleRate(1024000)).toBe(true);
    expect(sdrService.settings.sampleRate).toBe(1024000);
    sdrService.profiles.sticks['9:9:RATE'] = { sampleRate: 500000 };
    sdrService.loadProfile({ vendorId: 9, productId: 9, serialNumber: 'RATE' });
    expect(sdrService.settings.sampleRate).toBe(config.sdr.defaultSampleRate);
    sdrService.profiles.sticks['9:9:RATE'] = { sampleRate: 1024000 };
    sdrService.loadProfile({ vendorId: 9, productId: 9, serialNumber: 'RATE' });
    expect(sdrService.settings.sampleRate).toBe(1024000);
  });

  it('loadProfile keeps only a listed tuner bandwidth (else auto, 0)', () => {
    sdrService.profiles.sticks['9:9:BW'] = { tunerBandwidth: 1234567 };
    sdrService.loadProfile({ vendorId: 9, productId: 9, serialNumber: 'BW' });
    expect(sdrService.settings.tunerBandwidth).toBe(0);
    sdrService.profiles.sticks['9:9:BW'] = { tunerBandwidth: TUNER_BW_OPTIONS_HZ[2] };
    sdrService.loadProfile({ vendorId: 9, productId: 9, serialNumber: 'BW' });
    expect(sdrService.settings.tunerBandwidth).toBe(TUNER_BW_OPTIONS_HZ[2]);
  });

  it('setDecimation resolves with the decimator built before the channels switch rate', async () => {
    running();
    const seen = [];
    sdrService.channels.set('X', { setSampleRate: rate => seen.push({ rate, decimator: sdrService.decimator }) });
    await sdrService.setDecimation(4);
    expect(sdrService.decimator).toBeInstanceOf(Decimator);
    expect(seen).toHaveLength(1);
    expect(seen[0].rate).toBe(600000);
    expect(seen[0].decimator).toBeInstanceOf(Decimator);
  });

  it('setSampleRate asks the recording engine before the radio changes rate', async () => {
    const radio = running();
    const order = [];
    vi.spyOn(sdrService.recordingEngine, 'handleSampleRateChange').mockImplementation(async rate => {
      order.push(['engine', rate, radio.getSampleRate()]);
      return false;
    });
    const set = radio.setSampleRate;
    radio.setSampleRate = async rate => { order.push(['radio', rate]); return set(rate); };
    await sdrService.setSampleRate(2048000);
    expect(order).toEqual([['engine', 2048000, 2400000], ['radio', 2048000]]);
  });

  it('one setFftSize, validating, and it reaches the radio', () => {
    const radio = running();
    sdrService.setFftSize(1234);
    expect(radio.calls('setFFTSize')).toEqual([]);
    sdrService.setFftSize(4096);
    expect(sdrService.settings.fftSize).toBe(4096);
    expect(radio.calls('setFFTSize')).toEqual([[4096]]);
    const src = readFileSync(path.join(process.cwd(), 'src/sdr/SdrService.js'), 'utf8');
    expect(src.match(/^ {2}setFftSize\(/gm)).toHaveLength(1);
  });
});

describe('the Blog V4 identity loads without the tuner driver', () => {
  const imports = rel => [...readFileSync(path.join(process.cwd(), rel), 'utf8')
    .matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]);
  // The service takes the V4 rule from the RTL driver's pure
  // paths file (sources/rtlsdr/rtlsdrPaths.js), which takes the facts from
  // blogV4.js; tuning.js holds no V4 fact at all. The whole walk
  // is tests/unit/sdrDriverBoundary.test.js.
  it('blogV4.js imports nothing; the RTL paths take the V4 facts from it, never from the driver; tuning.js not at all', () => {
    expect(imports('src/sdr/tuner/blogV4.js')).toEqual([]);
    for (const rel of ['src/sdr/tuning.js', 'src/sdr/SdrService.js', 'src/sdr/sources/rtlsdr/rtlsdrPaths.js']) {
      const specs = imports(rel);
      expect(specs.filter(spec => /tuner\/(r820t|r8xx-base|tuner)|device\/|usb\/rtl-com|radio\//.test(spec)), rel).toEqual([]);
    }
    expect(imports('src/sdr/tuning.js')).not.toContain('./tuner/blogV4.js');
    expect(imports('src/sdr/SdrService.js')).toContain('./sources/rtlsdr/rtlsdrPaths.js');
    expect(imports('src/sdr/sources/rtlsdr/rtlsdrPaths.js')).toContain('../../tuner/blogV4.js');
  });
});

describe('dead code and small fixes', () => {
  it('addVfo derives its bandwidth from the validated mode', () => {
    const src = readFileSync(path.join(process.cwd(), 'src/sdr/SdrService.js'), 'utf8');
    const addVfo = src.slice(src.indexOf('  addVfo('), src.indexOf('  removeVfo('));
    expect(addVfo).not.toMatch(/defaultBandwidthFor\(mode\)/);
    const saved = { vfos: JSON.parse(JSON.stringify(sdrService.vfos)), activeVfoId: sdrService.activeVfoId };
    try {
      sdrService.vfos = sdrService.vfos.slice(0, 1);
      const id = sdrService.addVfo(100000000, 'bogus');
      const vfo = sdrService.vfos.find(v => v.id === id);
      expect(vfo.mode).toBe(DEFAULT_VFO_MODE);
      expect(vfo.bandwidth).toBe(defaultBandwidthFor(DEFAULT_VFO_MODE));
    } finally {
      sdrService.vfos = saved.vfos;
      sdrService.activeVfoId = saved.activeVfoId;
    }
  });

  it('enableBiasT, audio-analyzer.js, the unused bookmarks key and NAME_TEMPLATE_DEFAULT import are gone', () => {
    expect(sdrService.enableBiasT).toBeUndefined();
    expect(existsSync(path.join(process.cwd(), 'src/sdr/dsp/audio-analyzer.js'))).toBe(false);
    expect(config.sdr.bookmarksStorageKey).toBeUndefined();
    const src = readFileSync(path.join(process.cwd(), 'src/sdr/SdrService.js'), 'utf8');
    expect(src).not.toMatch(/NAME_TEMPLATE_DEFAULT/);
    const eslint = readFileSync(path.join(process.cwd(), 'eslint.config.mjs'), 'utf8');
    expect(eslint).toMatch(/'no-dupe-class-members':\s*'error'/);
  });
});

describe('CaptureCorrector', () => {
  function dcBlock(n = 16384, dcI = 0.5, dcQ = -0.25) {
    const I = new Float32Array(n).fill(dcI);
    const Q = new Float32Array(n).fill(dcQ);
    for (let i = 0; i < n; i++) {
      I[i] += Math.sin(i * 0.1) * 0.1;
      Q[i] += Math.cos(i * 0.1) * 0.1;
    }
    return { I, Q };
  }

  it('passes borrowed buffers through untouched when everything is off', () => {
    const corrector = new CaptureCorrector({ sampleRate: 2400000 });
    corrector.setDcRemove(false);
    corrector.setIqCorrect(false);
    const { I, Q } = dcBlock();
    const out = corrector.process(I, Q);
    expect(out.I).toBe(I);
    expect(out.Q).toBe(Q);
  });

  it('removes DC without mutating the borrowed input', () => {
    const corrector = new CaptureCorrector({ sampleRate: 2400000 });
    let meanI = 0;
    let meanQ = 0;
    for (let b = 0; b < 12; b++) {
      const { I, Q } = dcBlock();
      const firstI = I[0];
      const out = corrector.process(I, Q);
      expect(I[0]).toBe(firstI);
      if (b === 11) {
        for (let i = 0; i < out.I.length; i++) {
          meanI += out.I[i];
          meanQ += out.Q[i];
        }
        meanI /= out.I.length;
        meanQ /= out.Q.length;
      }
    }
    expect(Math.abs(meanI)).toBeLessThan(0.02);
    expect(Math.abs(meanQ)).toBeLessThan(0.02);
  });

  it('swaps I and Q into scratch', () => {
    const corrector = new CaptureCorrector({ sampleRate: 2400000 });
    corrector.setDcRemove(false);
    corrector.setIqCorrect(false);
    corrector.setSwapIQ(true);
    const { I, Q } = dcBlock();
    const out = corrector.process(I, Q);
    expect(out.I[7]).toBe(Q[7]);
    expect(out.Q[7]).toBe(I[7]);
  });

  it('equalises a gain-mismatched pair toward unity', () => {
    const corrector = new CaptureCorrector({ sampleRate: 2400000 });
    corrector.setDcRemove(false);
    const n = 16384;
    let ratio = 0;
    for (let b = 0; b < 60; b++) {
      const I = new Float32Array(n);
      const Q = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        I[i] = Math.sin(i * 0.1);
        Q[i] = Math.cos(i * 0.1) * 0.5;
      }
      const out = corrector.process(I, Q);
      if (b === 59) {
        let pI = 0;
        let pQ = 0;
        for (let i = 0; i < n; i++) {
          pI += out.I[i] * out.I[i];
          pQ += out.Q[i] * out.Q[i];
        }
        ratio = Math.sqrt(pI / pQ);
      }
    }
    expect(ratio).toBeGreaterThan(0.9);
    expect(ratio).toBeLessThan(1.1);
  });
});

describe('bias-T confirmation', () => {
  const savedProfiles = JSON.parse(JSON.stringify(sdrService.profiles));
  const savedKey = sdrService.profileKey;
  afterEach(() => {
    sdrService.profiles = JSON.parse(JSON.stringify(savedProfiles));
    sdrService.profileKey = savedKey;
  });

  it('setBiasT with no radio resolves true and still publishes settings', async () => {
    sdrService.radio = null;
    await expect(sdrService.setBiasT(true)).resolves.toBe(true);
    expect(sdrService.snapshotSettings().biasT).toBe(false);
  });

  it('setBiasTConfirmed persists per stick and sanitises garbage on load', () => {
    sdrService.profileKey = '0:0:';
    sdrService.setBiasTConfirmed();
    expect(sdrService.profiles.sticks['0:0:'].biasTConfirmed).toBe(true);
    sdrService.profiles.sticks['0:0:'].biasTConfirmed = 'yes';
    sdrService.loadProfile({ vendorId: 0, productId: 0, serialNumber: null });
    expect(sdrService.settings.biasTConfirmed).toBe(false);
    // And a different stick never inherits the flag: factory default.
    sdrService.loadProfile({ vendorId: 1, productId: 2, serialNumber: 'x' });
    expect(sdrService.settings.biasTConfirmed).toBe(false);
  });
});
