// App code (not a port). Two service seams: the IQ container
// follows the source's native sample format, and the
// stream health carries the ADC overload share when the source counts it
// (the manual default clipped 74 % of samples and the app
// showed nothing). An RTL stick is cu8: every container, wav-u8 by default,
// so nothing changes for it; a cs16 driver literal shows the rule.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { driverById } from '@/sdr/sources/catalog.js';
import { RTLSDR_STATIC_CAPABILITIES } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'FMT' });
const KEY = '3034:10296:FMT';
// A second driver's descriptor: 16-bit samples (an Airspy-class source).
const CS16 = Object.freeze({ ...RTLSDR_STATIC_CAPABILITIES, driverId: 'cs16', sampleFormat: 'cs16' });
const cs16Driver = () => Object.freeze({
  ...driverById('rtlsdr'),
  id: 'cs16',
  staticCapabilities: CS16,
  capabilitiesFor: () => CS16,
});

const FIELDS = ['status', 'error', 'deviceInfo', 'driver', 'radio', 'settings', 'profileKey', 'lastProfileKey', 'activeVfoId'];
const saved = {};
beforeEach(() => {
  for (const field of FIELDS) saved[field] = sdrService[field];
  saved.vfos = JSON.stringify(sdrService.vfos);
});
afterEach(() => {
  for (const field of FIELDS) sdrService[field] = saved[field];
  sdrService.vfos = JSON.parse(saved.vfos);
  delete sdrService.profiles.sticks[KEY];
  sdrService.resetHealth();
  vi.restoreAllMocks();
});

const loadWith = iqFormat => {
  sdrService.profiles.sticks[KEY] = { iqFormat };
  sdrService.loadProfile({ ...STICK });
  return sdrService.settings.iqFormat;
};

describe('the IQ container follows the source\'s sample format', () => {
  it('an RTL stick (cu8): every container is kept, anything else is wav-u8', () => {
    for (const format of ['wav-u8', 'wav-s16', 'rf64', 'sigmf']) expect(loadWith(format), format).toBe(format);
    expect(loadWith('wav-f32')).toBe('wav-u8');
    expect(loadWith(undefined)).toBe('wav-u8');
  });

  it('a cs16 source: a container it cannot be written in falls back to its default; one it takes is kept', () => {
    sdrService.driver = cs16Driver();
    expect(loadWith('wav-u8')).toBe('sigmf');
    expect(loadWith('rf64')).toBe('rf64');
    expect(loadWith('wav-s16')).toBe('wav-s16');
  });

  it('setIqFormat refuses a container the source cannot write', () => {
    sdrService.driver = cs16Driver();
    sdrService.deviceInfo = { label: 'cs16', vendorId: 1, productId: 2, serialNumber: null };
    sdrService.settings = { ...sdrService.settings, iqFormat: 'sigmf' };
    vi.spyOn(sdrService, 'persistSettings').mockImplementation(() => {});
    sdrService.setIqFormat('wav-u8');
    expect(sdrService.settings.iqFormat).toBe('sigmf');
    sdrService.setIqFormat('rf64');
    expect(sdrService.settings.iqFormat).toBe('rf64');
  });

  it('startRecording hands the recording engine the source\'s native format', async () => {
    const start = vi.spyOn(sdrService.recordingEngine, 'start').mockResolvedValue({ ok: true });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, radio: {} });
    await sdrService.startRecording();
    expect(start.mock.calls.at(-1)[0]).toMatchObject({ sampleFormat: 'cu8' });
    sdrService.driver = cs16Driver();
    sdrService.deviceInfo = { label: 'cs16', vendorId: 1, productId: 2, serialNumber: null };
    await sdrService.startRecording();
    expect(start.mock.calls.at(-1)[0]).toMatchObject({ sampleFormat: 'cs16' });
  });
});

describe('the stream health carries the ADC overload share (health.clipped)', () => {
  const poll = stats => {
    sdrService.radio = { getStats: () => stats, getSampleRate: () => 2_400_000 };
    sdrService.resetHealth();
    return sdrService.pollHealth();
  };
  const STATS = Object.freeze({ totalTransfers: 10, droppedTransfers: 0, totalBytes: 1000, controlEpoch: 0 });

  it('the source\'s clippedFraction (last 2 s) goes out on sdrHealth, never on sdrSettings', () => {
    const health = [];
    const settings = vi.fn();
    const onHealth = h => health.push(h);
    eventBus.on('sdrHealth', onHealth);
    eventBus.on('sdrSettings', settings);
    try {
      expect(poll({ ...STATS, clippedFraction: 0.043 }).clipped).toBe(0.043);
    } finally {
      eventBus.off('sdrHealth', onHealth);
      eventBus.off('sdrSettings', settings);
    }
    expect(health.at(-1).clipped).toBe(0.043);
    expect(sdrService.lastHealth.clipped).toBe(0.043);
    expect(settings).not.toHaveBeenCalled();
  });

  it('a source without the counter adds no field; a value off the scale is clamped, garbage dropped', () => {
    expect(poll(STATS)).not.toHaveProperty('clipped');
    expect(poll(null)).not.toHaveProperty('clipped');
    expect(poll({ ...STATS, clippedFraction: Number.NaN })).not.toHaveProperty('clipped');
    expect(poll({ ...STATS, clippedFraction: '0.5' })).not.toHaveProperty('clipped');
    expect(poll({ ...STATS, clippedFraction: 1.5 }).clipped).toBe(1);
    expect(poll({ ...STATS, clippedFraction: -0.1 }).clipped).toBe(0);
    expect(poll({ ...STATS, clippedFraction: 0 }).clipped).toBe(0);
  });
});
