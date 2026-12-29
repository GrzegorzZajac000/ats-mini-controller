// Two seams, driven through the REAL Radio, RTL2832U and
// R820T code against a recording com double (no mocked radio): what a failed
// open tells the user, and an HF switch on a classic stick that is
// direct-sampling below 24 MHz. Plus the radio's own teardown and a
// fast reconnect.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import { RadioError } from '@/sdr/errors.js';
import { Radio } from '@/sdr/radio/radio.js';
import { R820T } from '@/sdr/tuner/r820t';
import { DirectSampling } from '@/sdr/usb/constants.js';

const STATUS = [0x00, 0x00, 0x02, 0x00, 0x08];

// The com surface the device, the tuner and the radio's stream loop use.
function fakeCom({ readFails = false, closeMs = 0 } = {}) {
  const calls = [];
  const com = {
    calls,
    closed: false,
    getDeviceStrings: () => ({ manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' }),
    async setI2CReg(addr, reg, value) { calls.push(['i2c', addr, reg, value]); },
    async setI2CRegBuffer(addr, reg, bytes) { calls.push(['i2cbuf', addr, reg, [...bytes]]); },
    async getI2CReg() { return 0; },
    async getI2CRegBuffer(addr, reg, len) {
      const out = new Uint8Array(len);
      out.set(STATUS.slice(0, len));
      return out;
    },
    async setGpioOutput() {},
    async setGpioBit() {},
    async setDemodReg(page, addr, value, len) { calls.push(['demod', page, addr, value, len]); },
    async openI2C() {},
    async closeI2C() {},
    async setUsbReg() {},
    async beginControlTransfer() {},
    endControlTransfer() {},
    adjustForSampleRate: () => {},
    getSamplesQueued: len => new Promise((resolve, reject) => setTimeout(() => {
      if (readFails) reject(new Error('LIBUSB_ERROR_PIPE'));
      else resolve(new Uint8Array(len));
    }, 0)),
    getSamples: len => new Promise(resolve => setTimeout(() => resolve(new Uint8Array(len)), 0)),
    drainTransferQueue: () => {},
    async clearBulkHalt() {},
    async close() {
      if (closeMs) await new Promise(resolve => setTimeout(resolve, closeMs));
      com.closed = true;
    },
  };
  return com;
}

async function classicStick(options) {
  const com = fakeCom(options);
  const device = new RTL2832U(com);
  device.tuner = new R820T(com);
  await device.tuner.open();
  return { com, device };
}

const USB = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'REAL', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });

afterEach(() => {
  delete navigator.userAgentData;
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('a stick that fails to open still gets the driver advice', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  });
  afterEach(async () => {
    await sdrService.disconnect();
    sdrService.profiles.sticks = {};
  });

  // A claim the OS refuses: the real Radio.start dispatches 'error', then throws.
  function openFails() {
    vi.spyOn(RTL2832U, 'open').mockRejectedValue(RadioError.usbTransferError('claimInterface', new Error('Access denied')));
  }

  it('Windows: the WinUSB / Zadig advice', async () => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows' }, configurable: true });
    openFails();
    expect(await sdrService.connect({ ...USB })).toBe(false);
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    expect(sdrService.error.code).toBe('winusb');
  });

  it('Linux: the busy-device (kernel driver) advice', async () => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Linux' }, configurable: true });
    openFails();
    expect(await sdrService.connect({ ...USB })).toBe(false);
    expect(sdrService.error.code).toBe('linux-busy');
  });
});

// After a replug or Zadig's driver swap the
// browser hands out a NEW USBDevice for the same stick, and the one the
// failed attempt kept only throws NotFoundError at open(). The real RtlCom
// wraps that as a transfer error, so on Windows the old handle showed the
// WinUSB advice again even when the fix had worked. The banner's Try again
// now asks resolvePendingDevice() for the stick as it is plugged in now.
describe('a retry after a replug opens the stick as the browser holds it now', () => {
  const realOpen = RTL2832U.open;
  let granted;
  beforeEach(() => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows' }, configurable: true });
    granted = [];
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => granted }, configurable: true });
    vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  });
  afterEach(async () => {
    await sdrService.disconnect();
    sdrService.profiles.sticks = {};
    sdrService.pendingDevice = null;
  });

  // A USBDevice gone stale: the browser says the device is not there.
  const staleDevice = () => ({
    ...USB,
    configuration: { configurationValue: 1 },
    async open() { throw new DOMException('The device was disconnected.', 'NotFoundError'); },
  });

  it('the stale handle fails through the real open (WinUSB advice, class NotFoundError); the fresh one is found and opens', async () => {
    const stale = staleDevice();
    const fresh = { ...USB };
    const { device } = await classicStick();
    vi.spyOn(RTL2832U, 'open').mockImplementation((usb, options) => (usb === fresh ? Promise.resolve(device) : realOpen.call(RTL2832U, usb, options)));
    granted = [stale];
    expect(await sdrService.connect(stale)).toBe(false);
    expect(sdrService.error).toMatchObject({ code: 'winusb', cause: 'NotFoundError' });
    // Still listed: the very handle comes back (no picker, basic mode keeps its no-prompt path).
    expect(await sdrService.resolvePendingDevice()).toBe(stale);

    // Unplugged and plugged back in: the browser lists a new object.
    granted = [fresh];
    // What the old 'pending' path did: the stale handle again, the same advice.
    expect(await sdrService.connect('pending')).toBe(false);
    expect(sdrService.error.code).toBe('winusb');
    const target = await sdrService.resolvePendingDevice();
    expect(target).toBe(fresh);
    expect(await sdrService.connect(target)).toBe(true);
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
  });

  it('finds nothing to guess: no pending stick, none granted, two serial-less twins, a refused device list', async () => {
    expect(await sdrService.resolvePendingDevice()).toBeNull();
    const twin = { ...USB, serialNumber: null };
    sdrService.pendingDevice = twin;
    granted = [];
    expect(await sdrService.resolvePendingDevice()).toBeNull();
    granted = [{ ...twin }, { ...twin }];
    expect(await sdrService.resolvePendingDevice()).toBeNull();
    const only = { ...twin };
    granted = [only];
    expect(await sdrService.resolvePendingDevice()).toBe(only);
    navigator.usb.getDevices = async () => { throw new DOMException('disallowed by permissions policy', 'SecurityError'); };
    expect(await sdrService.resolvePendingDevice()).toBeNull();
  });
});

describe('HF → off on a classic stick parked below 24 MHz in direct sampling', () => {
  const saved = {
    radio: sdrService.radio,
    status: sdrService.status,
    deviceInfo: sdrService.deviceInfo,
    captureCenterHz: sdrService.captureCenterHz,
    settings: { ...sdrService.settings },
  };
  let radio = null;
  afterEach(async () => {
    await radio?.stop();
    radio = null;
    Object.assign(sdrService, { ...saved, settings: { ...saved.settings } });
  });

  async function streamingAt(centreHz) {
    const { device } = await classicStick();
    vi.spyOn(RTL2832U, 'open').mockResolvedValue(device);
    radio = new Radio();
    await radio.setFrequency(centreHz);
    await radio.setDirectSamplingMethod(DirectSampling.Q); // what 'auto' picks at HF
    await radio.start({ ...USB });
    expect(device.directSampling).toBe(DirectSampling.Q);
    sdrService.radio = radio;
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.deviceInfo = { label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T' };
    sdrService.captureCenterHz = centreHz;
    sdrService.settings.hfMode = 'auto';
    sdrService.settings.converterOffsetMhz = 0;
    return device;
  }

  it('moves the capture to 24 MHz through the tuner, never asking it for the old 7.1 MHz', async () => {
    const device = await streamingAt(7_100_000);
    await expect(sdrService.setHfMode('off')).resolves.toEqual({ recentredHz: 24_000_000 });
    expect(sdrService.settings.hfMode).toBe('off');
    expect(device.directSampling).toBe(DirectSampling.Off);
    expect(device.getCenterFrequency()).toBe(24_000_000);
    expect(sdrService.captureCenterHz).toBe(24_000_000);
  });

  it('an external converter takes the same HF centre to the stick in range, without an error', async () => {
    const device = await streamingAt(7_100_000);
    sdrService.settings.converterOffsetMhz = -125;
    await expect(sdrService.setHfMode('converter')).resolves.toEqual({ recentredHz: null });
    expect(device.directSampling).toBe(DirectSampling.Off);
    expect(device.getCenterFrequency()).toBe(132_100_000);
    expect(sdrService.captureCenterHz).toBe(7_100_000);
  });

  it('and back to auto below the floor engages direct sampling again', async () => {
    const device = await streamingAt(7_100_000);
    await sdrService.setHfMode('off');
    await sdrService.tune(sdrService.getActiveVfo().id, 30_000_000);
    sdrService.getActiveVfo().tuningMode = 'centre';
    await sdrService.setHfMode('auto');
    await sdrService.tune(sdrService.getActiveVfo().id, 7_100_000);
    expect(device.directSampling).toBe(DirectSampling.Q);
    expect(device.getCenterFrequency()).toBe(7_100_000);
  });
});

describe('the radio’s own teardown and a fast reconnect', () => {
  it('stop() during the loop’s own teardown waits for the device to close', async () => {
    const { com, device } = await classicStick({ readFails: true, closeMs: 80 });
    vi.spyOn(RTL2832U, 'open').mockResolvedValue(device);
    const radio = new Radio();
    await radio.setFrequency(100_000_000);
    const died = new Promise(resolve => radio.addEventListener('radio', event => {
      if (event.detail.type === 'error') resolve();
    }));
    await radio.start({ ...USB });
    await died; // the loop gave up and is tearing itself down (close takes 80 ms)
    expect(com.closed).toBe(false);
    await radio.stop();
    // Only now is the USBDevice free for a new connect.
    expect(com.closed).toBe(true);
    expect(radio.isRunning()).toBe(false);
  });
});
