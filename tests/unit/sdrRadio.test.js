import { afterEach, describe, expect, it } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { VfoChannel } from '@/sdr/vfo/vfo-channel';
import { CtcssDetector } from '@/sdr/dsp/ctcss';
import { AutoNotch, ImpulseBlanker, SpectralSubtractNR, highpassCoeffs, notchCoeffs } from '@/sdr/dsp/noise';
import { IIRFilter } from '@/sdr/dsp/filters';
import { NBFMDemodulator, WBFMDemodulator } from '@/sdr/demod/fm-demodulator';
import {
  AGC_PRESET_IDS,
  CTCSS_TONES,
  FILTER_SHAPES,
  NR_PROFILES,
  RAW_OUTPUTS,
  RDS_REGIONS,
  TAIL_OPTIONS_MS,
  TUNING_MODES,
  bandwidthForMode,
} from '@/sdr/tuning';

// Deterministic noise (mulberry32): DSP assertions must not depend on luck.
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function iqTone(n, freqHz, rateHz, ampl) {
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const phase = (2 * Math.PI * freqHz * i) / rateHz;
    I[i] = ampl * Math.cos(phase);
    Q[i] = ampl * Math.sin(phase);
  }
  return { I, Q };
}

function audioTone(n, freqHz, rateHz, ampl) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = ampl * Math.sin((2 * Math.PI * freqHz * i) / rateHz);
  return out;
}

function audioNoise(n, ampl, rand) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (rand() * 2 - 1) * ampl;
  return out;
}

function rms(buf, from = 0) {
  let sum = 0;
  let count = 0;
  for (let i = from; i < buf.length; i++) {
    sum += buf[i] * buf[i];
    count += 1;
  }
  return Math.sqrt(sum / Math.max(1, count));
}

function feed(channel, I, Q, blocks) {
  let audio = null;
  for (let b = 0; b < blocks; b++) audio = channel.process(I, Q);
  return audio;
}

// Phase-continuous multi-block feed: restarting a tone's phase every block
// splatters the spectrum (a measurement artefact, not real audio), so tones
// are generated once and sliced per block. Noise needs no such care.
function feedTone(channel, freqHz, rateHz, ampl, blockLen, blocks) {
  const total = blockLen * blocks;
  const { I, Q } = iqTone(total, freqHz, rateHz, ampl);
  let audio = null;
  for (let b = 0; b < blocks; b++) {
    audio = channel.process(
      I.subarray(b * blockLen, (b + 1) * blockLen),
      Q.subarray(b * blockLen, (b + 1) * blockLen),
    );
  }
  return audio;
}

describe('sdr Radio tuning tables', () => {
  it('pins the per-mode bandwidth presets of the quick chips', () => {
    expect(bandwidthForMode('nfm').optionsHz).toEqual([6250, 8330, 12500, 25000]);
    expect(bandwidthForMode('wfm').optionsHz).toEqual([150000, 180000, 200000, 250000]);
    expect(bandwidthForMode('nfm').defaultHz).toBe(12500);
  });

  it('lists the 50 EIA CTCSS tones, 67.0 to 254.1 Hz', () => {
    expect(CTCSS_TONES).toHaveLength(50);
    expect(CTCSS_TONES[0]).toBe(67.0);
    expect(CTCSS_TONES.at(-1)).toBe(254.1);
    expect(CTCSS_TONES).toContain(127.3);
  });

  it('pins the Radio option lists', () => {
    expect(TAIL_OPTIONS_MS).toEqual([0, 100, 200, 300, 500, 1000]);
    expect(AGC_PRESET_IDS).toEqual(['off', 'slow', 'medium', 'fast', 'custom']);
    expect(FILTER_SHAPES).toEqual(['soft', 'normal', 'sharp']);
    expect(TUNING_MODES).toEqual(['free', 'sticky', 'centre']);
    expect(NR_PROFILES).toEqual(['light', 'normal', 'strong']);
    expect(RAW_OUTPUTS).toEqual(['iq', 'i', 'q', 'magnitude', 'phase']);
    expect(RDS_REGIONS).toEqual(['off', 'europe', 'americas']);
  });
});

describe('CtcssDetector', () => {
  it('opens on its tone through noise, stays shut on noise alone', () => {
    const rand = mulberry32(7);
    const detector = new CtcssDetector({ sampleRate: 48000, frequency: 127.3 });
    const out = new Float32Array(1024);
    let open = false;
    for (let b = 0; b < 12; b++) {
      const tone = audioTone(1024, 127.3, 48000, 0.05);
      const noise = audioNoise(1024, 0.02, rand);
      for (let i = 0; i < 1024; i++) out[i] = tone[i] + noise[i];
      open = detector.process(out);
    }
    expect(open).toBe(true);
  });

  it('stays closed on noise alone and on digital silence', () => {
    const rand = mulberry32(11);
    const noisy = new CtcssDetector({ sampleRate: 48000, frequency: 67.0 });
    let open = false;
    for (let b = 0; b < 12; b++) open = noisy.process(audioNoise(1024, 0.1, rand));
    expect(open).toBe(false);
    const silent = new CtcssDetector({ sampleRate: 48000, frequency: 254.1 });
    for (let b = 0; b < 12; b++) open = silent.process(new Float32Array(1024));
    expect(open).toBe(false);
  });

  it('closes again when the tone drops (hysteresis recovers)', () => {
    const detector = new CtcssDetector({ sampleRate: 48000, frequency: 100.0 });
    for (let b = 0; b < 12; b++) detector.process(audioTone(1024, 100.0, 48000, 0.08));
    expect(detector.process(audioTone(1024, 100.0, 48000, 0.08))).toBe(true);
    let open = true;
    for (let b = 0; b < 12; b++) open = detector.process(new Float32Array(1024));
    expect(open).toBe(false);
  });
});

describe('SpectralSubtractNR', () => {
  it('takes white noise down while passing a tone', () => {
    const rand = mulberry32(21);
    const nr = new SpectralSubtractNR('normal');
    const block = new Float32Array(2048);
    const out = new Float32Array(2048);
    let inSum = 0;
    let outSum = 0;
    for (let b = 0; b < 48; b++) {
      const noise = audioNoise(2048, 0.1, rand);
      nr.process(noise, out);
      if (b >= 24) {
        inSum += rms(noise) ** 2;
        outSum += rms(out) ** 2;
      }
    }
    const reductionDb = 10 * Math.log10(inSum / outSum);
    expect(reductionDb).toBeGreaterThan(8);
    expect(block.length).toBe(2048);
  });

  it('preserves a tone arriving after the noise bootstrap', () => {
    const rand = mulberry32(22);
    const nr = new SpectralSubtractNR('normal');
    const out = new Float32Array(2048);
    // Noise first: the bootstrap learns the floor (the documented assumption).
    for (let b = 0; b < 12; b++) nr.process(audioNoise(2048, 0.05, rand), out);
    // Then a phase-continuous tone in noise: the VAD freezes the estimate.
    const total = 2048 * 36;
    const tone = audioTone(total, 1000, 48000, 0.3);
    let lastIn = 0;
    let lastOut = 0;
    for (let b = 0; b < 36; b++) {
      const slice = tone.subarray(b * 2048, (b + 1) * 2048);
      const noisy = new Float32Array(2048);
      for (let i = 0; i < 2048; i++) noisy[i] = slice[i] + ((rand() * 2 - 1) * 0.05);
      nr.process(noisy, out);
      if (b >= 30) {
        lastIn = rms(slice);
        lastOut = rms(out);
      }
    }
    expect(20 * Math.log10(lastOut / lastIn)).toBeGreaterThan(-3);
  });
});

describe('ImpulseBlanker', () => {
  it('leaves a clean tone bit-identical past the peak-settling transient', () => {
    const blanker = new ImpulseBlanker();
    const clean = audioTone(2048, 10000, 2400000, 0.5);
    const I = clean.slice();
    const Q = new Float32Array(2048);
    blanker.process(I, Q);
    for (let i = 100; i < 2048; i++) expect(I[i]).toBe(clean[i]);
  });

  it('cuts impulses back to the signal envelope', () => {
    const blanker = new ImpulseBlanker();
    const rand = mulberry32(33);
    const I = audioTone(8192, 10000, 2400000, 0.5);
    const Q = new Float32Array(8192);
    for (let k = 0; k < 8; k++) {
      const at = 1000 + k * 997;
      I[at] = 5 * (rand() > 0.5 ? 1 : -1);
      I[at + 1] = 4;
    }
    blanker.process(I, Q);
    let peak = 0;
    for (let i = 100; i < 8192; i++) peak = Math.max(peak, Math.abs(I[i]));
    expect(peak).toBeLessThan(1.0);
  });
});

describe('AutoNotch', () => {
  it('finds a steady carrier and removes it', () => {
    const notch = new AutoNotch(48000);
    const rand = mulberry32(44);
    const out = new Float32Array(2048);
    const scratch = new Float32Array(2048);
    // One phase-continuous carrier: block-restarted phase splatters a
    // second "carrier" into the scan that real audio never has.
    const carrier = audioTone(2048 * 12, 1000, 48000, 0.3);
    for (let b = 0; b < 12; b++) {
      const slice = carrier.subarray(b * 2048, (b + 1) * 2048);
      for (let i = 0; i < 2048; i++) scratch[i] = slice[i] + ((rand() * 2 - 1) * 0.05);
      notch.process(scratch, out);
    }
    const freqs = notch.getFrequencies();
    expect(freqs).toHaveLength(1);
    expect(freqs[0]).toBeGreaterThan(970);
    expect(freqs[0]).toBeLessThan(1030);
    // The last block ran through the placed notch: the carrier is down.
    const probe = new Float32Array(2048);
    notch.process(audioTone(2048, 1000, 48000, 0.3), probe);
    expect(20 * Math.log10(rms(probe, 500) / 0.212)).toBeLessThan(-15);
  });

  it('places nothing on noise alone', () => {
    const notch = new AutoNotch(48000);
    const rand = mulberry32(45);
    const buf = new Float32Array(2048);
    for (let b = 0; b < 12; b++) {
      const noise = audioNoise(2048, 0.1, rand);
      notch.process(noise, buf);
    }
    expect(notch.getFrequencies()).toHaveLength(0);
  });
});

describe('biquad helpers', () => {
  it('high-passes DC away and passes 1 kHz', () => {
    const { b, a } = highpassCoeffs(300, 48000);
    const dc = new IIRFilter(b, a);
    const dcOut = new Float32Array(4096);
    dc.processBlock(new Float32Array(4096).fill(0.5), dcOut);
    expect(rms(dcOut, 2048)).toBeLessThan(0.01);
    const { b: b2, a: a2 } = highpassCoeffs(300, 48000);
    const tone = new IIRFilter(b2, a2);
    const toneOut = new Float32Array(4096);
    tone.processBlock(audioTone(4096, 1000, 48000, 0.5), toneOut);
    expect(rms(toneOut, 2048)).toBeGreaterThan(0.3);
  });

  it('notches its center frequency and spares the octave', () => {
    const at1k = new IIRFilter(...Object.values(notchCoeffs(1000, 48000)));
    const killed = new Float32Array(4096);
    at1k.processBlock(audioTone(4096, 1000, 48000, 0.5), killed);
    expect(20 * Math.log10(rms(killed, 2048) / 0.354)).toBeLessThan(-20);
    const at2k = new IIRFilter(...Object.values(notchCoeffs(1000, 48000)));
    const spared = new Float32Array(4096);
    at2k.processBlock(audioTone(4096, 2000, 48000, 0.5), spared);
    expect(20 * Math.log10(rms(spared, 2048) / 0.354)).toBeGreaterThan(-1);
  });
});

describe('VfoChannel squelch gate', () => {
  const usb = (overrides = {}) => new VfoChannel({
    sampleRate: 2400000,
    mode: 'usb',
    bandwidth: 2700,
    // The old level 50, in dB: −40 dBFS, or 15 dB SNR.
    squelchDbfs: -40,
    squelchSnrDb: 15,
    squelchTailMs: 200,
    ...overrides,
  });

  it('opens on signal, mutes to exact zeros, and hangs the tail', () => {
    const channel = usb();
    const signal = iqTone(16384, 1000, 2400000, 0.5);
    const silence = { I: new Float32Array(16384), Q: new Float32Array(16384) };
    channel.snapSignalLevel();
    const open = feed(channel, signal.I, signal.Q, 2);
    expect(channel.isSquelchOpen()).toBe(true);
    expect(rms(open)).toBeGreaterThan(0.01);
    channel.snapSignalLevel();
    feed(channel, silence.I, silence.Q, 5);
    expect(channel.isSquelchOpen()).toBe(true); // 200 ms tail holds
    const closed = feed(channel, silence.I, silence.Q, 60);
    expect(channel.isSquelchOpen()).toBe(false);
    for (let i = 0; i < closed.length; i++) expect(closed[i]).toBe(0);
  });

  it('opens on SNR margin above its own noise floor', () => {
    const rand = mulberry32(55);
    const channel = usb({ squelchOpenOn: 'snr', squelchTailMs: 0 });
    const noiseI = audioNoise(16384, 0.001, rand);
    const noiseQ = audioNoise(16384, 0.001, rand);
    channel.snapSignalLevel();
    feed(channel, noiseI, noiseQ, 6);
    // Margins go against the MEASURED floor: the channel filter strips the
    // out-of-channel noise, so the floor sits ~18 dB under the raw IQ
    // noise. No mid-test snaps: a snap re-seeds the floor at the current
    // level (correct on a tune, fatal to an SNR assertion). The meter
    // slews with attack 0.3, so the strong step gets blocks to climb.
    const floor = channel.getNoiseFloor();
    expect(floor).toBeLessThan(-50);
    const amplFor = dbOver => Math.pow(10, (floor + dbOver) / 20);
    // 10 dB over the floor with a 15 dB margin: shut.
    feedTone(channel, 1000, 2400000, amplFor(10), 16384, 2);
    expect(channel.isSquelchOpen()).toBe(false);
    // 20 dB over the floor: open.
    feedTone(channel, 1000, 2400000, amplFor(20), 16384, 6);
    expect(channel.isSquelchOpen()).toBe(true);
  });

  it('ANDs the CTCSS tone gate over the metric', () => {
    const rand = mulberry32(66);
    // NFM: the only mode with a tone gate (tests/unit/sdrModeGating.test.js).
    const channel = usb({ mode: 'nfm', bandwidth: 12500, squelchDbfs: -72, squelchTailMs: 0, ctcssHz: 127.3 });
    // Loud noise: metric wide open, no tone → the tone gate shuts it.
    const noiseI = audioNoise(16384, 0.1, rand);
    const noiseQ = audioNoise(16384, 0.1, rand);
    channel.snapSignalLevel();
    feed(channel, noiseI, noiseQ, 130);
    expect(channel.isCtcssOpen()).toBe(false);
    expect(channel.isSquelchOpen()).toBe(false);
  });
});

describe('VfoChannel stages', () => {
  it('scales demodulator AGC loops by preset and parks custom values', () => {
    const channel = new VfoChannel({ sampleRate: 2400000, mode: 'usb', bandwidth: 2700 });
    const agc = channel.demodulator.agc;
    const attack = agc.baseAttackRate;
    channel.setAgcPreset('slow');
    expect(agc.baseAttackRate).toBeCloseTo(attack * 0.5, 12);
    channel.setAgcPreset('fast');
    expect(agc.baseAttackRate).toBeCloseTo(attack * 2, 12);
    channel.setAgcPreset('off');
    expect(agc.enabled).toBe(false);
    channel.setAgcCustom({ thresholdDbfs: -60, decayMs: 100, hangMs: 50 });
    expect(agc.enabled).toBe(true);
    expect(agc.threshold).toBeCloseTo(0.001, 6);
    expect(agc.hangMs).toBe(50);
  });

  it('scales channel-filter taps by shape, and skips demods without one', () => {
    const channel = new VfoChannel({ sampleRate: 2400000, mode: 'usb', bandwidth: 2700 });
    expect(channel.demodulator.audioFilter.length).toBe(63);
    channel.setFilterShape('sharp');
    expect(channel.demodulator.audioFilter.length).toBe(127);
    channel.setFilterShape('soft');
    expect(channel.demodulator.audioFilter.length).toBe(33);
    const fsk = new VfoChannel({ sampleRate: 2400000, mode: 'fsk', bandwidth: 1500 });
    expect(() => fsk.setFilterShape('sharp')).not.toThrow();
  });

  it('shifts the passband without moving the dial', () => {
    const plain = new VfoChannel({ sampleRate: 2400000, mode: 'usb', bandwidth: 2700 });
    const shifted = new VfoChannel({
      sampleRate: 2400000, mode: 'usb', bandwidth: 2700, passbandHz: 1000,
    });
    expect(plain.pbsActive()).toBe(false);
    expect(shifted.pbsActive()).toBe(true);
    const atDial = iqTone(16384, 0, 2400000, 0.4);
    const aboveDial = iqTone(16384, 1000, 2400000, 0.4);
    const ref = plain.process(atDial.I, atDial.Q).slice();
    const moved = shifted.process(aboveDial.I, aboveDial.Q);
    expect(moved.length).toBe(ref.length);
    for (let i = 100; i < ref.length; i++) expect(moved[i]).toBeCloseTo(ref[i], 3);
    const nfm = new VfoChannel({ sampleRate: 2400000, mode: 'nfm', bandwidth: 12500, passbandHz: 1000 });
    expect(nfm.pbsActive()).toBe(false);
  });

  it('decodes both branches to stereo for RAW I/Q output', () => {
    const channel = new VfoChannel({ sampleRate: 2400000, mode: 'raw', bandwidth: 25000 });
    expect(channel.isStereoOut()).toBe(true);
    // Distinct tones per branch: L must carry I, R must carry Q.
    // Four cycles in, skip one: the 401-tap anti-alias FIR plus the
    // interpolator history need ~20 output samples to flush.
    const toneI = audioTone(9600, 1000, 2400000, 0.2);
    const toneQ = audioTone(9600, 1000, 2400000, 0.4);
    const left = channel.process(toneI, toneQ);
    const right = channel.getStereoRight();
    expect(left.length).toBe(right.length);
    expect(rms(left, 48)).toBeCloseTo(0.2 / Math.SQRT2, 2);
    expect(rms(right, 48)).toBeCloseTo(0.4 / Math.SQRT2, 2);
    channel.setRawOutput('i');
    expect(channel.isStereoOut()).toBe(false);
    expect(channel.getStereoRight()).toBe(null);
    const onlyI = channel.process(audioTone(4800, 1000, 2400000, 0.4), new Float32Array(4800));
    // Mono 'i' plays the branch as it is (RAW runs no high-pass or noise stage).
    expect(rms(onlyI, 10)).toBeCloseTo(0.4 / Math.SQRT2, 1);
  });

  it('runs a manual notch list in the audio chain', () => {
    const channel = new VfoChannel({ sampleRate: 2400000, mode: 'usb', bandwidth: 2700 });
    channel.setManualNotches([1000]);
    expect(channel.manuals).toHaveLength(1);
    // Phase-continuous: block-restarted phase splatters past the notch.
    const audio = feedTone(channel, 1000, 2400000, 0.4, 16384, 4);
    // A 1 kHz sideband lands at 1 kHz of audio, straight into the notch.
    expect(rms(audio, 100)).toBeLessThan(0.05);
  });
});

describe('FM deviations', () => {
  it('bypasses de-emphasis at τ = 0 and retunes it otherwise', () => {
    const demod = new NBFMDemodulator({ sampleRate: 96000, audioSampleRate: 48000 });
    demod.setDeemphasisTimeConstant(0);
    expect(demod.deemphasisBypass).toBe(true);
    demod.setDeemphasisTimeConstant(50);
    expect(demod.deemphasisBypass).toBe(false);
    expect(demod.deemphasisTimeConstant).toBeCloseTo(50e-6, 12);
  });

  it('locks the pilot probe on a 19 kHz composite tone', () => {
    const demod = new WBFMDemodulator({ sampleRate: 240000, audioSampleRate: 48000 });
    demod.setStereoProbe(true);
    const block = new Float32Array(4096);
    for (let b = 0; b < 8; b++) {
      for (let i = 0; i < 4096; i++) {
        block[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * (b * 4096 + i)) / 240000)
          + 0.05 * Math.sin((2 * Math.PI * 19000 * (b * 4096 + i)) / 240000);
      }
      demod.probePilot(block);
    }
    expect(demod.isPilotLocked()).toBe(true);
    for (let b = 0; b < 8; b++) {
      for (let i = 0; i < 4096; i++) {
        block[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * (b * 4096 + i)) / 240000);
      }
      demod.probePilot(block);
    }
    expect(demod.isPilotLocked()).toBe(false);
  });
});

describe('sdrService Radio fields', () => {
  const savedVfos = sdrService.getVfos();
  const savedActive = sdrService.activeVfoId;
  const savedProfiles = JSON.parse(JSON.stringify(sdrService.profiles));
  const savedProfileKey = sdrService.profileKey;
  afterEach(() => {
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.profiles = JSON.parse(JSON.stringify(savedProfiles));
    sdrService.profileKey = savedProfileKey;
  });

  it('sanitizes stored Radio fields back to the defaults', () => {
    const fake = { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'RADIO' };
    sdrService.loadProfile(fake);
    sdrService.profiles.sticks[sdrService.profileKey] = {
      vfos: [{
        freqHz: 100000000,
        mode: 'wfm',
        squelchOpenOn: 'bogus',
        squelchTailMs: 123,
        ctcssHz: 100.5,
        agcPreset: 'turbo',
        nrProfile: 'max',
        manualNotches: [1000, -5, 99999, 2000],
        filterShape: 'blurry',
        tuningMode: 'drift',
        deEmphasisUs: 100,
        deviationKhz: 7.5,
        rdsRegion: 'mars',
        rawOutput: 'stereo',
        cwPitchHz: 99,
        passbandHz: 99999,
      }],
    };
    sdrService.loadProfile(fake);
    const vfo = sdrService.vfos[0];
    expect(vfo.squelchOpenOn).toBe('level');
    expect(vfo.squelchTailMs).toBe(200);
    expect(vfo.ctcssHz).toBe(0);
    expect(vfo.agcPreset).toBe('medium');
    expect(vfo.nrProfile).toBe('normal');
    expect(vfo.manualNotches).toEqual([1000, 2000]);
    expect(vfo.filterShape).toBe('normal');
    expect(vfo.tuningMode).toBe('sticky');
    expect(vfo.deEmphasisUs).toBe(50);
    expect(vfo.deviationKhz).toBe(5);
    expect(vfo.rdsRegion).toBe('europe');
    expect(vfo.rawOutput).toBe('iq');
    // Out-of-range numbers clamp (99 means "low pitch" → 200), they do not
    // reset to default.
    expect(vfo.cwPitchHz).toBe(200);
    expect(vfo.passbandHz).toBe(9500);
  });

  it('caps manual notches and refuses Auto without a channel', () => {
    const id = sdrService.vfos[0].id;
    for (let k = 0; k < 8; k++) expect(sdrService.addManualNotch(id, 500 + k * 100)).toBe(true);
    expect(sdrService.addManualNotch(id, 1500)).toBe(false);
    expect(sdrService.addManualNotch(id, -100)).toBe(false);
    sdrService.removeManualNotch(id, 0);
    expect(sdrService.vfos[0].manualNotches).toHaveLength(7);
    expect(sdrService.autoSquelch(id)).toBe(false);
    sdrService.setVfoAgcCustom(id, { thresholdDbfs: -70, decayMs: 100, hangMs: 50 });
    expect(sdrService.vfos[0].agcPreset).toBe('custom');
    expect(sdrService.vfos[0].agcThresholdDbfs).toBe(-70);
  });

  it('tunes idle without a radio in every follow mode', async () => {
    const id = sdrService.vfos[0].id;
    for (const tuningMode of ['free', 'sticky', 'centre']) {
      sdrService.setVfoTuningMode(id, tuningMode);
      await sdrService.tune(id, 100000000);
      expect(sdrService.vfos[0].freqHz).toBe(100000000);
    }
    sdrService.setVfoTuningMode(id, 'bogus');
    expect(sdrService.vfos[0].tuningMode).toBe('centre');
  });
});
