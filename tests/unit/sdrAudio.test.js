import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { MasterChain } from '@/sdr/dsp/master';
import { highShelfCoeffs, lowShelfCoeffs, lowpassCoeffs } from '@/sdr/dsp/noise';
import { IIRFilter } from '@/sdr/dsp/filters';
import { SDR_AUDIO_WORKLET_SOURCE } from '@/functions/sdrAudioWorklet';
import { AUDIO_FILTERS, vfoColourToken } from '@/sdr/tuning';

function audioTone(n, freqHz, rateHz, ampl, phase0 = 0) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = ampl * Math.sin(phase0 + (2 * Math.PI * freqHz * i) / rateHz);
  }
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

function dbChange(before, after) {
  // Past the transient: a Q-10 notch at 50 Hz needs ~3k samples to settle.
  return 20 * Math.log10(rms(after, after.length >> 1) / rms(before, before.length >> 1));
}

describe('sdr Audio tuning tables', () => {
  it('pins the master filter presets and VFO colours', () => {
    expect(AUDIO_FILTERS).toEqual(['voice', 'narrow', 'broadcast', 'notch50', 'notch60', 'none']);
    expect(vfoColourToken('A')).toBe('--color-fg-accent');
    expect(vfoColourToken('B')).toBe('--color-fg-info');
    expect(vfoColourToken('F')).toBe('--color-fg-default');
    expect(vfoColourToken('?')).toBe('--color-fg-accent');
  });
});

describe('MasterChain', () => {
  it('is bit-identical below −1 dBFS with no filter and flat tone (none + 0/0), and never bypassed: the limiter always runs', () => {
    const master = new MasterChain({ filter: 'none', bassDb: 0, trebleDb: 0 });
    // The soft limiter sits at the end of every chain, so the
    // service runs it on every block: there is no bypass to ask about (the
    // always-false `bypassed` getter and the service's check are gone).
    expect('bypassed' in master).toBe(false);
    const buf = audioTone(4096, 1000, 48000, 0.4);
    const copy = buf.slice();
    master.processMono(buf);
    expect(buf).toEqual(copy);
  });

  it('bands voice 200–3400 Hz', () => {
    const master = new MasterChain({ filter: 'voice', bassDb: 0, trebleDb: 0 });
    const low = audioTone(8192, 100, 48000, 0.4);
    const lowOut = low.slice();
    master.processMono(lowOut);
    expect(dbChange(low, lowOut)).toBeLessThan(-6);
    const mid = audioTone(8192, 1000, 48000, 0.4);
    const midOut = mid.slice();
    master.processMono(midOut);
    expect(dbChange(mid, midOut)).toBeGreaterThan(-1.5);
    const high = audioTone(8192, 10000, 48000, 0.4);
    const highOut = high.slice();
    master.processMono(highOut);
    expect(dbChange(high, highOut)).toBeLessThan(-6);
  });

  it('notches the mains without touching voice', () => {
    const master = new MasterChain({ filter: 'notch50', bassDb: 0, trebleDb: 0 });
    // A Q-10 notch at 50 Hz settles over ~3k samples: 32k in, measure the
    // second half (~5 time constants past the start).
    const hum = audioTone(32768, 50, 48000, 0.4);
    const humOut = hum.slice();
    master.processMono(humOut);
    expect(dbChange(hum, humOut)).toBeLessThan(-20);
    const voice = audioTone(8192, 1000, 48000, 0.4);
    const voiceOut = voice.slice();
    master.processMono(voiceOut);
    expect(dbChange(voice, voiceOut)).toBeGreaterThan(-1);
  });

  it('shelves bass and treble independently', () => {
    const bass = new MasterChain({ filter: 'none', bassDb: 12, trebleDb: 0 });
    const low = audioTone(8192, 100, 48000, 0.2);
    const lowOut = low.slice();
    bass.processMono(lowOut);
    expect(dbChange(low, lowOut)).toBeGreaterThan(9);
    const high = audioTone(8192, 8000, 48000, 0.2);
    const highOut = high.slice();
    bass.processMono(highOut);
    expect(Math.abs(dbChange(high, highOut))).toBeLessThan(1.5);
    const treble = new MasterChain({ filter: 'none', bassDb: 0, trebleDb: -12 });
    const sparkle = audioTone(8192, 10000, 48000, 0.2);
    const sparkleOut = sparkle.slice();
    treble.processMono(sparkleOut);
    expect(dbChange(sparkle, sparkleOut)).toBeLessThan(-9);
  });

  it('processes stereo branches independently', () => {
    const master = new MasterChain({ filter: 'voice', bassDb: 0, trebleDb: 0 });
    const left = audioTone(8192, 1000, 48000, 0.4);
    const right = audioTone(8192, 100, 48000, 0.4);
    master.processStereo(left, right);
    // L passes (voice band), R is cut (below it): no cross-talk.
    expect(rms(left, 2000)).toBeGreaterThan(0.2);
    expect(rms(right, 2000)).toBeLessThan(0.1);
  });
});

describe('tone biquads', () => {
  it('passes everything at 0 dB and low-passes DC', () => {
    for (const coeffs of [
      lowShelfCoeffs(250, 48000, 0),
      highShelfCoeffs(3000, 48000, 0),
    ]) {
      const filter = new IIRFilter(coeffs.b, coeffs.a);
      const tone = audioTone(4096, 1000, 48000, 0.4);
      const out = new Float32Array(4096);
      filter.processBlock(tone, out);
      expect(dbChange(tone, out)).toBeGreaterThan(-0.5);
    }
    const lp = new IIRFilter(...Object.values(lowpassCoeffs(3400, 48000)));
    const dcOut = new Float32Array(4096);
    lp.processBlock(new Float32Array(4096).fill(0.5), dcOut);
    expect(rms(dcOut, 2048)).toBeGreaterThan(0.4);
  });
});

describe('sdrAudioWorklet source', () => {
  it('parses (lint never sees the template string)', () => {
    expect(() => new Function(SDR_AUDIO_WORKLET_SOURCE)).not.toThrow();
    expect(SDR_AUDIO_WORKLET_SOURCE).toContain('ringBufferR');
  });
});

describe('sdrService audio bus', () => {
  const savedVfos = sdrService.getVfos();
  const savedActive = sdrService.activeVfoId;
  const savedProfiles = JSON.parse(JSON.stringify(sdrService.profiles));
  const savedProfileKey = sdrService.profileKey;
  const savedSettings = { ...sdrService.settings };
  afterEach(() => {
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.profiles = JSON.parse(JSON.stringify(savedProfiles));
    sdrService.profileKey = savedProfileKey;
    sdrService.settings = { ...savedSettings };
    sdrService.master.setFilter(savedSettings.audioFilter);
    sdrService.master.setBassDb(savedSettings.bassDb);
    sdrService.master.setTrebleDb(savedSettings.trebleDb);
  });

  it('sanitizes stored audio settings and solo', () => {
    const fake = { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'AUDIO' };
    sdrService.loadProfile(fake);
    sdrService.profiles.sticks[sdrService.profileKey] = {
      audioFilter: 'bogus',
      bassDb: 99,
      trebleDb: Number.NaN,
      outputDeviceId: 42,
      backgroundPlay: 'yes',
      screenAwake: 1,
      vfos: [{ freqHz: 100000000, mode: 'wfm', solo: 'x' }],
    };
    sdrService.loadProfile(fake);
    expect(sdrService.settings.audioFilter).toBe('voice');
    expect(sdrService.settings.bassDb).toBe(12);
    expect(sdrService.settings.trebleDb).toBe(2);
    expect(sdrService.settings.outputDeviceId).toBe('default');
    expect(sdrService.settings.backgroundPlay).toBe(true);
    expect(sdrService.settings.screenAwake).toBe(false);
    expect(sdrService.vfos[0].solo).toBe(false);
  });

  it('drives the master chain from its setters', () => {
    sdrService.setAudioFilter('bogus');
    expect(sdrService.settings.audioFilter).toBe(savedSettings.audioFilter);
    sdrService.setAudioFilter('notch60');
    expect(sdrService.master.filter).toBe('notch60');
    sdrService.setBassDb(-99);
    expect(sdrService.settings.bassDb).toBe(-12);
    expect(sdrService.master.bassDb).toBe(-12);
    sdrService.setTrebleDb(99);
    expect(sdrService.settings.trebleDb).toBe(12);
    const id = sdrService.vfos[0].id;
    sdrService.setVfoSolo(id, true);
    expect(sdrService.vfos[0].solo).toBe(true);
  });

  it('reports media capabilities honestly under jsdom (all missing)', async () => {
    expect(sdrService.isOutputRoutingSupported()).toBe(false);
    expect(sdrService.isBackgroundPlaySupported()).toBe(false);
    expect(sdrService.isWakeLockSupported()).toBe(false);
    expect(await sdrService.listAudioOutputs()).toEqual([]);
    // No-ops without a context, never throws.
    sdrService.setOutputDeviceId('abc');
    expect(sdrService.settings.outputDeviceId).toBe('abc');
    sdrService.setOutputDeviceId('');
    expect(sdrService.settings.outputDeviceId).toBe('abc');
    await sdrService.updateWakeLock();
    expect(sdrService.wakeSentinel).toBe(null);
  });

  it('emits 24 log bars with the peak under a 1 kHz tone', () => {
    let bars = null;
    const onBars = next => { bars = next; };
    eventBus.on('sdrAudioSpectrum', onBars);
    try {
      // Pre-fill the history (the throttle emits at most every 50 ms).
      sdrService.lastSpectrumAt = 0;
      sdrService.tapSpectrum(audioTone(2048, 1000, 48000, 0.4), null);
      expect(bars).not.toBe(null);
      expect(bars).toHaveLength(24);
      let argmax = 0;
      for (let b = 1; b < bars.length; b++) {
        if (bars[b] > bars[argmax]) argmax = b;
      }
      // 1 kHz sits ~50% up the 60 Hz–16 kHz log axis (bars 11–12).
      expect(argmax).toBeGreaterThanOrEqual(10);
      expect(argmax).toBeLessThanOrEqual(13);
      expect(bars[argmax]).toBe(1);
    } finally {
      eventBus.off('sdrAudioSpectrum', onBars);
    }
  });
});
