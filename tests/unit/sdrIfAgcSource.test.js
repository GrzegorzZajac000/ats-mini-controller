// App code (not a port).
//
// The software IF VGA loop inside RtlSdrSource: the
// stream's own statistics per 100 ms window drive R12's VGA_CODE in Auto,
// and nothing moves in manual gain, while held, or outside a running
// tuner path.
import { describe, expect, it, vi } from 'vitest';
import { Radio } from '@/sdr/radio/radio.js';
import { IQConverter } from '@/sdr/dsp/converters.js';
import { RtlSdrSource } from '@/sdr/sources/rtlsdr/RtlSdrSource.js';
import { IF_AGC_UP_WINDOWS, IF_AGC_DOWN_HOLD_WINDOWS } from '@/sdr/sources/rtlsdr/ifAgc.js';

const RATE = 2_400_000;
const PAIRS = 24_000; // 10 ms a block: 10 blocks a window
const RUNNING = 2;

function samples(kind) {
  const data = new Uint8Array(PAIRS * 2);
  for (let k = 0; k < data.length; k++) {
    const swing = kind === 'clip' ? 140 : kind === 'quiet' ? 20 : 70;
    data[k] = Math.max(0, Math.min(255, Math.round(127.5 + swing * Math.sin(k * 0.37))));
  }
  return data;
}
const BLOCKS = { clip: samples('clip'), quiet: samples('quiet'), mid: samples('mid') };

function stick({ agc = true } = {}) {
  const writes = [];
  const tuner = {
    vga: 11,
    lnaAgcEnabled: agc,
    mixerAgcEnabled: agc,
    getVGAGain() { return this.vga; },
    async setIfVgaCode(code) {
      if (!this.lnaAgcEnabled) return false;
      writes.push(code);
      this.vga = code;
      return true;
    },
  };
  const device = {
    directSampling: 0,
    getTuner: () => tuner,
    runLockedI2C: fn => fn(),
    getDetailedTransferStats: () => ({ totalTransfers: 1, droppedTransfers: 0, totalBytes: 1, controlEpoch: 0 }),
  };
  const source = new RtlSdrSource({ sampleRate: RATE, frequency: 145_000_000 });
  source.setSpectrumEnabled(false);
  source.device = device;
  source.state = RUNNING;
  return { source, tuner, device, writes };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
async function feed(source, kind, windows) {
  for (let w = 0; w < windows; w++) {
    for (let b = 0; b < 10; b++) source.processSampleBlock({ data: BLOCKS[kind], frequency: 145_000_000, sampleRate: RATE });
    await settle();
  }
}

describe('IQConverter peak', () => {
  it('reports the largest |I| or |Q| of the last block, 0 … 1, rail = 1', () => {
    const converter = new IQConverter();
    converter.convert(new Uint8Array([128, 127, 128, 128]));
    expect(converter.peak).toBeCloseTo(1 / 255, 6);
    converter.convert(new Uint8Array([128, 0, 200, 100]));
    expect(converter.peak).toBe(1);
    converter.convert(new Uint8Array([254, 128]));
    expect(converter.peak).toBeCloseTo(253 / 255, 6);
  });
});

describe('RtlSdrSource software IF loop', () => {
  it('in Auto, a clipping stream steps the code down and getStats() reports it', async () => {
    const { source, writes } = stick();
    await feed(source, 'clip', 3);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes[0]).toBe(9); // > 5 % on a rail: two steps
    expect(source.getStats().ifGainCode).toBe(source.ifAgc.code);
    expect(source.ifAgc.code).toBeLessThan(11);
  });

  it('a quiet stream climbs back after the hold-off, a mid-level one does not move', async () => {
    const { source, writes } = stick();
    await feed(source, 'clip', 1);
    const low = source.ifAgc.code;
    await feed(source, 'mid', 20);
    expect(source.ifAgc.code).toBe(low);
    // The hold-off counts from the down step (10 s), then one step a calm second.
    let upAt = null;
    for (let w = 1; w <= IF_AGC_DOWN_HOLD_WINDOWS; w++) {
      await feed(source, 'quiet', 1);
      if (upAt === null && source.ifAgc.code > low) upAt = w + 20;
    }
    expect(upAt).toBeGreaterThanOrEqual(IF_AGC_DOWN_HOLD_WINDOWS - 3);
    expect(upAt).toBeLessThanOrEqual(IF_AGC_DOWN_HOLD_WINDOWS + 3);
    expect(source.ifAgc.code).toBeLessThanOrEqual(low + 3);
    expect(writes.at(-1)).toBe(source.ifAgc.code);
    expect(IF_AGC_UP_WINDOWS).toBe(10);
  });

  it('writes nothing in manual gain, outside the tuner path, or while held', async () => {
    const manual = stick();
    manual.source.gain = 19.7;
    await feed(manual.source, 'clip', 3);
    expect(manual.writes).toEqual([]);
    expect(manual.source.getStats().ifGainCode).toBeUndefined();

    const direct = stick();
    direct.device.directSampling = 2;
    await feed(direct.source, 'clip', 3);
    expect(direct.writes).toEqual([]);

    const stages = stick({ agc: false });
    await feed(stages.source, 'clip', 3);
    expect(stages.writes).toEqual([]);

    const held = stick();
    expect(held.source.holdGainLoop('scan', true)).toBe(true);
    await feed(held.source, 'clip', 3);
    expect(held.writes).toEqual([]);
    held.source.holdGainLoop('scan', false);
    await feed(held.source, 'clip', 2);
    expect(held.writes.length).toBeGreaterThan(0);
  });

  it('follows an outside write of the code (setAutoGain puts 11 back) instead of fighting it', async () => {
    const { source, tuner } = stick();
    await feed(source, 'clip', 2);
    expect(source.ifAgc.code).toBeLessThan(11);
    tuner.vga = 11; // setAutoGain, a reopened tuner
    await feed(source, 'mid', 1);
    expect(source.ifAgc.code).toBe(11);
  });

  it('a rate change and a retune restart the windows without touching the code', async () => {
    const { source } = stick();
    await feed(source, 'clip', 1);
    const code = source.ifAgc.code;
    source.ifRestart();
    expect(source.ifAgc.code).toBe(code);
    expect(source.ifWindow.samples).toBe(0);
  });

  it('allocates nothing per block', async () => {
    const { source } = stick();
    const window = source.ifWindow;
    await feed(source, 'mid', 5);
    expect(source.ifWindow).toBe(window);
  });
});

describe('RtlSdrSource software IF loop: pins', () => {
  it('the first block after a retune is not counted (skip = 1)', () => {
    const { source } = stick();
    source.ifRetuned();
    source.processSampleBlock({ data: BLOCKS.mid, frequency: 145_000_000, sampleRate: RATE });
    expect(source.ifWindow.samples).toBe(0);
    source.processSampleBlock({ data: BLOCKS.mid, frequency: 145_000_000, sampleRate: RATE });
    expect(source.ifWindow.samples).toBe(PAIRS);
  });

  it('stop() lets a parked write land before the stick closes', async () => {
    const { source, tuner } = stick();
    let land;
    tuner.setIfVgaCode = code => new Promise(resolve => { land = () => { tuner.vga = code; resolve(true); }; });
    const order = [];
    const radioStop = vi.spyOn(Radio.prototype, 'stop').mockImplementation(async () => { order.push('close'); });
    await feed(source, 'clip', 1);
    expect(source.ifWriting).not.toBeNull();
    const stopping = source.stop();
    await settle();
    expect(radioStop).not.toHaveBeenCalled();
    order.push('write');
    land();
    await stopping;
    expect(order).toEqual(['write', 'close']);
    radioStop.mockRestore();
  });

  it("applySetting('hfPath') restarts the loop's windows when the flip retuned the stick", async () => {
    const { source } = stick();
    const retuned = vi.spyOn(source.ifAgc, 'retuned');
    const flip = vi.spyOn(Radio.prototype, 'setHfUpconverter').mockResolvedValue({ retuned: true });
    await source.applySetting('hfPath', 'auto');
    expect(retuned).toHaveBeenCalledTimes(1);
    expect(source.ifWindow.skip).toBe(1);
    flip.mockResolvedValue({ retuned: false, reason: 'unchanged' });
    await source.applySetting('hfPath', 'auto');
    expect(retuned).toHaveBeenCalledTimes(1);
    flip.mockRestore();
  });

  it('a reapply in Auto with the tuner already in Auto skips setAutoGain (the loop keeps its code)', async () => {
    const { source, tuner } = stick();
    tuner.getGain = () => null;
    const setGain = vi.spyOn(Radio.prototype, 'setGain').mockResolvedValue();
    const settings = { ppm: 0, rtlAgc: false, gainMode: 'auto', gain: 19.7, stageGain: { lna: 0, mixer: 0, vga: 0 }, hfMode: 'auto', tunerBandwidth: 0 };
    await source.applySettings(settings, { reapply: true });
    expect(setGain).not.toHaveBeenCalled();
    // After a filter measurement the stages are manual: Auto is set again.
    tuner.lnaAgcEnabled = false;
    await source.applySettings(settings, { reapply: true });
    expect(setGain).toHaveBeenCalledWith(null);
    setGain.mockRestore();
  });
});
