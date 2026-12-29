// App code (not a port). A fault seen on the real stick,
// as its repro: every transferIn answers { status: 'stall' } and
// the stream must die (the Radio's 'error' event, which the service turns
// into a lost stick), not run on as silence with a flat spectrum. Through
// the real RtlCom, RTL2832U, tuner driver and Radio, on the fake stick.
import { afterEach, describe, expect, it } from 'vitest';
import { installFakeRtlsdr, RTLSDR_SCENARIOS } from '../../e2e/support/fakeRtlsdr.mjs';
import { RadioErrorType } from '@/sdr/errors.js';
import { Radio } from '@/sdr/radio/radio.js';
import { USB_DEVICE_FILTERS } from '@/sdr/usb/constants.js';

let radio;
afterEach(async () => {
  if (radio) await radio.stop().catch(() => {});
  radio = null;
  delete navigator.usb;
});

describe('a stick whose every transfer stalls', () => {
  it('should end the stream with a UsbTransferError instead of streaming silence', async () => {
    installFakeRtlsdr(window, { ...RTLSDR_SCENARIOS.r820t });
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    radio = new Radio({ sampleRate: 2_400_000, frequency: 100_000_000, fftSize: 2048 });
    radio.setSpectrumEnabled(false);
    let blocks = 0;
    let silentAfterStall = 0;
    let stalling = false;
    const errors = [];
    radio.addEventListener('radio', event => {
      const { type } = event.detail;
      if (type === 'samples') {
        blocks += 1;
        if (stalling) silentAfterStall += 1;
      } else if (type === 'error') {
        errors.push(event.detail.error);
      }
    });
    await radio.start(device);
    await expect.poll(() => blocks, { timeout: 5_000 }).toBeGreaterThan(3);
    stalling = true;
    device.transferIn = async () => {
      await new Promise(resolve => setTimeout(resolve, 2));
      return { status: 'stall' };
    };
    await expect.poll(() => errors.length, { timeout: 3_000, interval: 20 }).toBeGreaterThan(0);
    expect(errors[0].type).toBe(RadioErrorType.UsbTransferError);
    // A few silent blocks while the recovery is tried, not seconds of them.
    expect(silentAfterStall).toBeLessThan(12);
  }, 15_000);
});
