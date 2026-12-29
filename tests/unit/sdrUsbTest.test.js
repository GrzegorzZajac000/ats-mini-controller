import { afterEach, describe, expect, it, vi } from 'vitest';
import { Radio } from '@/sdr/radio/radio.js';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS, detectBiasTForced } from '@/sdr/SdrService';
import { USB_TEST_RATES_HZ, USB_TEST_SECONDS_PER_RATE } from '@/sdr/tuning';

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

describe('USB test constants', () => {
  it('pins the six rates at five seconds each', () => {
    expect(USB_TEST_RATES_HZ).toEqual([3200000, 2880000, 2560000, 2400000, 2048000, 1024000]);
    expect(USB_TEST_SECONDS_PER_RATE).toBe(5);
  });
});

describe('detectBiasTForced', () => {
  it('locks the switch only for a wired-on SMArTee', () => {
    expect(detectBiasTForced('Nooelec', 'SMArTee v2')).toBe('hardwired');
    expect(detectBiasTForced('RTLSDRBlog', 'Blog V4')).toBe(null);
    expect(detectBiasTForced('Nooelec', 'NESDR SMArt v5')).toBe(null);
    expect(detectBiasTForced(null, null)).toBe(null);
  });
});

function stubbedDevice(overrides = {}) {
  const device = new RTL2832U({
    adjustForSampleRate: () => {},
    resetTransferStats: () => {},
    getDetailedTransferStats: () => ({
      successfulTransfers: 100,
      totalBytes: 1638400,
      avgTransferTimeMs: 5,
    }),
    openI2C: async () => {},
    closeI2C: async () => {},
    getI2CRegBuffer: async () => new ArrayBuffer(0),
  });
  device.setSampleRate = async () => {};
  device.resetBuffer = async () => {};
  device.readSamples = async () => ({ dropped: 0, data: new ArrayBuffer(16384) });
  return Object.assign(device, overrides);
}

describe('RTL2832U USB test sweep', () => {
  it('honours the window: instant for 0 ms, achievable for a real one', async () => {
    const instant = await stubbedDevice().testSampleRateStability(1024000, { durationMs: 0 });
    expect(instant).toMatchObject({ sampleRate: 1024000, successRate: 0, recommendation: 'not_recommended' });
    const real = await stubbedDevice().testSampleRateStability(1024000, { durationMs: 25 });
    expect(real.successRate).toBe(1);
    expect(real.achievable).toBe(true);
    expect(real.avgTransferTimeMs).toBe(5);
  });

  it('aborts a rate when cancelled', async () => {
    const result = await stubbedDevice().testSampleRateStability(1024000, {
      durationMs: 5000,
      cancelled: () => true,
    });
    expect(result.recommendation).toBe('not_recommended');
  });

  it('sweeps the rates with progress and stops early on cancel', async () => {
    const seen = [];
    const device = stubbedDevice();
    const stability = vi.spyOn(device, 'testSampleRateStability');
    const results = await device.testAllSampleRates({
      durationMs: 1,
      onRate: (result, index, total) => seen.push([result.sampleRate, index, total]),
    });
    expect(stability.mock.calls.map(([rate]) => rate)).toEqual(USB_TEST_RATES_HZ);
    expect(results).toHaveLength(6);
    expect(seen).toHaveLength(6);
    expect(seen[0]).toEqual([3200000, 0, 6]);

    let stop = false;
    const partial = await stubbedDevice().testAllSampleRates({
      durationMs: 1,
      onRate: () => { stop = true; },
      cancelled: () => stop,
    });
    expect(partial).toHaveLength(1);
  });
});

// RTL2832U.readEeprom (address 0xA0 under the control lock) is pinned in
// sdrV4FrontEnd.test.js.

describe('Radio streaming pause', () => {
  // The fake yields to the event loop per read: an instantly-resolving
  // fake spins the loop on microtasks alone and starves every timer.
  const gelSample = () => new Promise(resolve => setTimeout(resolve, 0));

  it('holds the loop at the gate and resumes it', async () => {
    const radio = new Radio();
    let reads = 0;
    radio.device = {
      readSamples: async () => {
        reads += 1;
        await gelSample();
        return { data: new Uint8Array(64), frequency: 100000000, sampleRate: 2048000 };
      },
      close: async () => {},
    };
    const loop = radio.runStreamingLoop();
    await tick(20);
    expect(reads).toBeGreaterThan(0);
    const token = radio.pauseStreaming();
    const held = reads;
    await tick(30);
    expect(reads).toBe(held);
    radio.resumeStreaming(token);
    await tick(20);
    expect(reads).toBeGreaterThan(held);
    radio.stopRequested = true;
    radio.releaseAllPauses();
    await loop;
  });

  it('lets stop() release a paused loop', async () => {
    const radio = new Radio();
    radio.device = {
      readSamples: async () => {
        await gelSample();
        return { data: new Uint8Array(64), frequency: 100000000, sampleRate: 2048000 };
      },
      close: async () => {},
    };
    radio.state = 2; // RadioState.Running (module-private; breaks loudly on renumber)
    const loop = radio.runStreamingLoop();
    await tick(10);
    radio.pauseStreaming();
    await tick(10);
    await radio.stop();
    await loop;
    expect(radio.streamPaused).toBe(false);
    expect(radio.device).toBe(null);
  });
});

describe('sdrService.runUsbTest', () => {
  const saved = {
    status: sdrService.status,
    radio: sdrService.radio,
    running: sdrService.usbTestRunning,
    cancel: sdrService.usbTestCancel,
  };
  afterEach(() => {
    sdrService.status = saved.status;
    sdrService.radio = saved.radio;
    sdrService.usbTestRunning = saved.running;
    sdrService.usbTestCancel = saved.cancel;
  });

  function fakeRadio(sweep) {
    const calls = { pause: 0, resume: 0, reset: 0 };
    const radio = {
      pauseStreaming: () => { calls.pause += 1; },
      resumeStreaming: () => { calls.resume += 1; },
      getDevice: () => ({
        testAllSampleRates: sweep,
        resetBuffer: async () => { calls.reset += 1; },
      }),
    };
    return [radio, calls];
  }

  it('pauses, sweeps, flushes and resumes', async () => {
    const canned = [{ sampleRate: 3200000, recommendation: 'excellent' }];
    const seen = [];
    const [radio, calls] = fakeRadio(async ({ onRate }) => {
      onRate(canned[0], 0, 1);
      return canned;
    });
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = radio;
    const results = await sdrService.runUsbTest({ onRate: r => seen.push(r) });
    expect(results).toEqual(canned);
    expect(seen).toEqual(canned);
    expect(calls).toEqual({ pause: 1, resume: 1, reset: 1 });
    expect(sdrService.usbTestRunning).toBe(false);
  });

  it('stops a running capture first and says so once per session (audio + IQ is one capture)', async () => {
    const [radio] = fakeRadio(async () => []);
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = radio;
    const engine = sdrService.recordingEngine;
    const ids = vi.spyOn(engine, 'activeEntryIds').mockReturnValue(['rec-audio', 'rec-iq']);
    const stop = vi.spyOn(engine, 'stop').mockImplementation(async () => {
      ids.mockReturnValue([]);
      return true;
    });
    const reasons = [];
    const onAuto = reason => reasons.push(reason);
    eventBus.on('sdrRecordingAutoStopped', onAuto);
    try {
      await sdrService.runUsbTest({});
    } finally {
      eventBus.off('sdrRecordingAutoStopped', onAuto);
      vi.restoreAllMocks();
    }
    expect(stop).toHaveBeenCalledTimes(1);
    expect(reasons).toEqual(['interrupted']);
  });

  it('refuses null with no live radio and resumes after a throw', async () => {
    sdrService.status = SDR_STATUS.IDLE;
    sdrService.radio = null;
    expect(await sdrService.runUsbTest({})).toBe(null);
    const [radio, calls] = fakeRadio(async () => { throw new Error('unplugged'); });
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = radio;
    await expect(sdrService.runUsbTest({})).rejects.toThrow('unplugged');
    expect(calls).toEqual({ pause: 1, resume: 1, reset: 1 });
  });

  it('serializes sweeps and lets a gone caller leave', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const [radio] = fakeRadio(async () => {
      await gate;
      return [];
    });
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = radio;
    const first = sdrService.runUsbTest({});
    const gone = sdrService.runUsbTest({ aborted: () => true });
    await expect(gone).resolves.toEqual([]);
    release();
    await expect(first).resolves.toEqual([]);
  });
});

describe('sdrService EEPROM dump and Bias-T guard', () => {
  const saved = { radio: sdrService.radio, deviceInfo: sdrService.deviceInfo };
  afterEach(() => {
    sdrService.radio = saved.radio;
    sdrService.deviceInfo = saved.deviceInfo;
  });

  it('reads the dump through the radio or throws with none', async () => {
    sdrService.radio = null;
    await expect(sdrService.readEepromDump()).rejects.toThrow('no-radio');
    const bytes = new Uint8Array(256);
    sdrService.radio = { getDevice: () => ({ readEeprom: async () => bytes }) };
    await expect(sdrService.readEepromDump()).resolves.toBe(bytes);
  });

  it('setBiasT refuses forced sticks and reports GPIO failures', async () => {
    sdrService.deviceInfo = { label: 'SMArTee', manufacturer: 'Nooelec', biasTForced: 'hardwired' };
    sdrService.radio = { enableBiasTee: vi.fn() };
    expect(await sdrService.setBiasT(true)).toBe(false);
    expect(sdrService.radio.enableBiasTee).not.toHaveBeenCalled();
    sdrService.deviceInfo = { label: 'Blog V4', manufacturer: 'RTLSDRBlog', biasTForced: null };
    sdrService.radio = { enableBiasTee: async () => { throw new Error('gpio'); } };
    expect(await sdrService.setBiasT(true)).toBe(false);
    sdrService.radio = { enableBiasTee: vi.fn(), isBiasTeeEnabled: () => true };
    expect(await sdrService.setBiasT(true)).toBe(true);
    expect(sdrService.radio.enableBiasTee).toHaveBeenCalledWith(true);
  });
});
