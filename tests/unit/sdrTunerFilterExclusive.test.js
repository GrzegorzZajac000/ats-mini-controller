// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// "Measure tuner filter" owns the stick: the device's
// guard, its prepare and restore order, and (below) the service's
// exclusive mode with a stubbed radio and device.
import { describe, expect, it, vi } from 'vitest';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import { RadioError, RadioErrorType } from '@/sdr/errors.js';
import { ControlPriority, RtlCom } from '@/sdr/usb/rtl-com.js';

// A com double that logs locks (with their priority), queue drains, FIFO
// resets and demod writes; bulk reads return a little noise. The lock is
// RtlCom's own promise chain, so a path that took it twice without
// releasing it would hang here (each test has a timeout) instead of
// passing.
function loggingCom() {
  const log = [];
  const lock = {
    controlLock: Promise.resolve(),
    currentRelease: null,
    controlDepth: 0,
    controlEpoch: 0,
    transferQueue: [],
  };
  const begin = RtlCom.prototype.beginControlTransfer.bind(lock);
  const end = RtlCom.prototype.endControlTransfer.bind(lock);
  return {
    log,
    lock,
    beginControlTransfer: async priority => { await begin(priority); log.push(['lock', priority]); },
    endControlTransfer: () => { log.push(['unlock']); end(); },
    drainTransferQueue: () => { log.push(['drain']); },
    clearBulkHalt: async () => { log.push(['clearHalt']); },
    setDemodReg: async (page, addr, value) => { log.push(['demod', page, addr, value]); },
    setUsbReg: async (addr, value) => { log.push(['usb', addr, value]); },
    adjustForSampleRate: () => {},
    openI2C: async () => { log.push(['i2c-open']); },
    closeI2C: async () => { log.push(['i2c-close']); },
    getI2CRegBuffer: async () => new Uint8Array(32),
    getSamples: async len => Uint8Array.from({ length: len }, (_, i) => 120 + (i % 16)),
    getSamplesQueued: async len => new Uint8Array(len),
    setGpioOutput: async () => {},
    setGpioBit: async () => {},
  };
}

function measurableTuner() {
  return {
    constructor: { getInfo: () => ({ name: 'R820T' }) },
    programFilterCodes: async () => {},
    getFilterCalCode: () => 6,
    getIntermediateFrequency: () => 3_570_000,
    setFrequency: async hz => hz,
    setBandwidth: async () => ({ mode: 'default' }),
    getBandwidthState: () => ({ loLimited: false }),
    pllFrequencyFor: hz => hz,
    getMinimumFrequency: () => 24_000_000,
    setLNAGain: async () => {},
    setMixerGain: async () => {},
    setVGAGain: async () => {},
    setAutoGain: async () => {},
    setManualGain: async () => {},
    setFilterTable: () => ({ accepted: false, reason: 'none' }),
  };
}

function stickWithTuner() {
  const com = loggingCom();
  const device = new RTL2832U(com);
  device.tuner = measurableTuner();
  device.centerFrequency = 145_500_000;
  device.sampleRate = 2_048_000;
  return { device, com };
}

const GUARDED = [
  ['setSampleRate', d => d.setSampleRate(2_400_000)],
  ['setCenterFrequency', d => d.setCenterFrequency(100_000_000)],
  ['setGain', d => d.setGain(null)],
  ['setAgcMode', d => d.setAgcMode(true)],
  ['setTunerBandwidth', d => d.setTunerBandwidth(0)],
  ['setFrequencyCorrection', d => d.setFrequencyCorrection(1)],
  ['setDirectSamplingMethod', d => d.setDirectSamplingMethod(1)],
  ['setHfUpconverter', d => d.setHfUpconverter(false)],
  ['enableBiasTee', d => d.enableBiasTee(true)],
  ['runLockedI2C', d => d.runLockedI2C(async () => {})],
  ['setTunerFilterTable', d => d.setTunerFilterTable(null)],
  ['testSampleRateStability', d => d.testSampleRateStability(1_024_000, { durationMs: 1 })],
  ['testAllSampleRates', d => d.testAllSampleRates({ durationMs: 1 })],
  ['getMaxAchievableSampleRate', d => d.getMaxAchievableSampleRate()],
  ['readEeprom', d => d.readEeprom()],
];

describe('RTL2832U.measureTunerFilter: the device guard', () => {
  it('refuses every public setter with DeviceBusy while the run is on, readSamples excepted', async () => {
    const { device } = stickWithTuner();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let inside = null;
    const run = device.measureTunerFilter({
      runner: async () => {
        inside = (async () => {
          const outcomes = {};
          for (const [name, call] of GUARDED) {
            try {
              await call(device);
              outcomes[name] = 'resolved';
            } catch (e) {
              outcomes[name] = e?.type ?? String(e);
            }
          }
          const block = await device.readSamples(64);
          outcomes.readSamples = block.data.length;
          return outcomes;
        })();
        await gate;
        return { status: 'done', table: null };
      },
    });
    await vi.waitFor(() => expect(inside).not.toBe(null));
    const outcomes = await inside;
    release();
    await run;
    for (const [name] of GUARDED) expect(outcomes[name], name).toBe(RadioErrorType.DeviceBusy);
    expect(outcomes.readSamples).toBe(128);
    // After the run everything works again.
    expect(device.measuring).toBe(false);
    await expect(device.setTunerBandwidth(0)).resolves.toBeUndefined();
  });

  it('refuses up front, changing nothing, without a measurable tuner, in direct sampling, or twice', async () => {
    const plain = new RTL2832U(loggingCom());
    expect(await plain.measureTunerFilter()).toEqual({ status: 'failed', code: 'unsupported-tuner' });
    const { device, com } = stickWithTuner();
    device.directSampling = 2;
    expect(await device.measureTunerFilter()).toEqual({ status: 'failed', code: 'direct-sampling' });
    device.directSampling = 0;
    device.measuring = true;
    expect(await device.measureTunerFilter()).toEqual({ status: 'failed', code: 'busy' });
    expect(com.log).toEqual([]);
  });
});

describe('RTL2832U.measureTunerFilter: prepare and restore', () => {
  it('takes one immediate lock, switches queued transfers off and resets the FIFO inside it, then the rate', async () => {
    const { device, com } = stickWithTuner();
    let atRunner = null;
    await device.measureTunerFilter({
      runner: async () => {
        atRunner = [...com.log];
        return { status: 'cancelled' };
      },
    });
    const kinds = atRunner.map(([kind, a]) => (kind === 'usb' ? `usb:${a.toString(16)}` : kind === 'lock' ? `lock:${a}` : kind));
    expect(kinds.slice(0, 6)).toEqual(['lock:0', 'drain', 'usb:2148', 'usb:2148', 'unlock', 'lock:0']);
    expect(atRunner[0]).toEqual(['lock', ControlPriority.IMMEDIATE]);
    // The resampler ratio for 2.4 MS/s, after the FIFO lock was released.
    const ratio = atRunner.findIndex(([kind, , addr]) => kind === 'demod' && addr === 0x9f);
    expect(ratio).toBeGreaterThan(4);
    expect(device.sampleRate).toBe(2_048_000);
    expect(device.useQueuedTransfers).toBe(true);
  });

  it('restores AGC, rate, gain, queued transfers and the FIFO, in that order', async () => {
    const { device } = stickWithTuner();
    device.rtlAgcEnabled = true;
    const order = [];
    let measuringDone = false;
    const spy = (name, label = name) => {
      const original = device[name].bind(device);
      vi.spyOn(device, name).mockImplementation(async (...args) => {
        if (measuringDone) order.push([label, ...args]);
        return original(...args);
      });
    };
    spy('enableRtlAgc');
    spy('setSampleRateUnchecked');
    spy('setGainInternal');
    spy('resetBuffer');
    const setQueued = device.setUseQueuedTransfers.bind(device);
    vi.spyOn(device, 'setUseQueuedTransfers').mockImplementation(enabled => {
      if (measuringDone) order.push(['setUseQueuedTransfers', enabled]);
      return setQueued(enabled);
    });
    const result = await device.measureTunerFilter({
      runner: async () => {
        measuringDone = true;
        return { status: 'done', table: { v: 1 } };
      },
    });
    expect(result).toEqual({ status: 'done', table: { v: 1 } });
    const names = order.map(([name]) => name);
    expect(names.indexOf('enableRtlAgc')).toBe(0);
    expect(order[0]).toEqual(['enableRtlAgc', true]);
    expect(names.indexOf('setSampleRateUnchecked')).toBeGreaterThan(0);
    expect(order[names.indexOf('setSampleRateUnchecked')]).toEqual(['setSampleRateUnchecked', 2_048_000, { applyBandwidth: true }]);
    expect(names.indexOf('setGainInternal')).toBeGreaterThan(names.indexOf('setSampleRateUnchecked'));
    expect(names.indexOf('setUseQueuedTransfers')).toBeGreaterThan(names.indexOf('setGainInternal'));
    expect(names.lastIndexOf('resetBuffer')).toBeGreaterThan(names.indexOf('setUseQueuedTransfers'));
    expect(device.useQueuedTransfers).toBe(true);
    // Every lock taken was given back.
    expect(device.com.lock.controlDepth).toBe(0);
    expect(device.com.lock.currentRelease).toBe(null);
  });

  it('retries a failing rate restore once, then reports restore and drops the result', async () => {
    const { device } = stickWithTuner();
    let afterRun = false;
    let rateCalls = 0;
    const original = device.setSampleRateUnchecked.bind(device);
    vi.spyOn(device, 'setSampleRateUnchecked').mockImplementation(async (rate, opts) => {
      if (afterRun) {
        rateCalls += 1;
        throw RadioError.usbTransferError('rate');
      }
      return original(rate, opts);
    });
    const gain = vi.spyOn(device, 'setGainInternal');
    const result = await device.measureTunerFilter({
      runner: async () => {
        afterRun = true;
        return { status: 'done', table: { v: 1 } };
      },
    });
    expect(rateCalls).toBe(2);
    expect(result).toMatchObject({ status: 'failed', code: 'restore' });
    // The later steps still ran.
    expect(gain).toHaveBeenCalled();
    expect(device.measuring).toBe(false);
  });

  it('turns an orchestrator exception into internal (or usb), with the restore done', async () => {
    const { device } = stickWithTuner();
    const restore = vi.spyOn(device, 'restoreAfterFilterMeasurement');
    const boom = await device.measureTunerFilter({ runner: async () => { throw new Error('boom'); } });
    expect(boom).toEqual({ status: 'failed', code: 'internal', detail: 'boom' });
    expect(restore).toHaveBeenCalledTimes(1);
    const gone = await device.measureTunerFilter({ runner: async () => { throw RadioError.usbTransferError('read'); } });
    expect(gone).toMatchObject({ status: 'failed', code: 'usb' });
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it('reports prepare first and restore last through onProgress', async () => {
    const { device } = stickWithTuner();
    const phases = [];
    await device.measureTunerFilter({
      onProgress: p => phases.push(p.phase),
      runner: async (port, { onProgress }) => {
        onProgress({ phase: 'level', done: 1, total: 10, fraction: 0.1, etaMs: null, current: null });
        return { status: 'cancelled' };
      },
    });
    expect(phases).toEqual(['prepare', 'level', 'restore']);
  });

  it('builds a port of internal calls: the cached IF bytes skip what did not change', async () => {
    const { device, com } = stickWithTuner();
    const ifWrites = () => com.log.filter(([k, page, addr]) => k === 'demod' && page === 1 && addr >= 0x19 && addr <= 0x1b).length;
    const result = await device.measureTunerFilter({
      runner: async port => {
        com.log.length = 0;
        await port.setDemodIf(3_000_000);
        const first = ifWrites();
        com.log.length = 0;
        await port.setDemodIf(3_025_000);
        const second = ifWrites();
        const fifo = com.log.filter(([k, addr]) => k === 'usb' && addr === 0x2148).length;
        const bytes = await port.read(1000);
        return { status: 'done', table: { tuner: port.tuner, calCode: port.calCode, first, second, fifo, read: bytes.length } };
      },
    });
    // 3.0 → 3.025 MHz changes only the low bytes; each step resets the FIFO.
    expect(result.table).toMatchObject({ tuner: 'R820T', calCode: 6, first: 3, fifo: 2, read: 2000 });
    expect(result.table.second).toBeLessThan(3);
    expect(result.table.second).toBeGreaterThan(0);
  });
});
