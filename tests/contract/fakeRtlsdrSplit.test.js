// App code (not a port). The e2e fake stick, split into a WebUSB bus and a
// device model: installFakeUsbBus is Chromium's side of USB, createFakeRtlsdrDevice
// the stick, installFakeRtlsdr the wrapper the `rtlsdr` fixture and
// tests/contract/fakeRtlsdr.test.js keep calling, unchanged. What this pins:
//
// - every part the page runs stands alone as source text (the fixture ships
//   `(${installFakeRtlsdr})(window, config)` through addInitScript; a
//   reference to anything outside a function body is a ReferenceError
//   there, not here, unless the text is evaluated alone);
// - the test API keeps its shape (the specs read snapshot() and counters());
// - the bus is not the stick's: a second stick, or another device's model,
//   sits on the same bus, with the bus's own errors.
import { afterEach, describe, expect, it } from 'vitest';
import {
  RTLSDR_SCENARIOS, createFakeRtlsdrDevice, installFakeRtlsdr, installFakeUsbBus,
} from '../../e2e/support/fakeRtlsdr.mjs';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import { USB_DEVICE_FILTERS } from '@/sdr/usb/constants.js';

// Evaluated in the global scope only (as an init script is): no module name is visible.
const alone = (source, ...names) => new Function(...names, `return (${source})(${names.join(', ')});`);

afterEach(() => {
  delete navigator.usb;
  delete window.__fakeRtlsdr;
});

async function streams(device) {
  const rtl = await RTL2832U.open(device);
  await rtl.setSampleRate(1_024_000);
  await rtl.setCenterFrequency(100_000_000);
  await rtl.resetBuffer();
  rtl.setUseQueuedTransfers(false);
  const { data } = await rtl.readSamples(8192);
  return { rtl, bytes: data.length };
}

describe('the split fake: source text that stands alone', () => {
  it('installFakeRtlsdr\'s text (what the fixture ships) installs a working stick by itself', async () => {
    const text = installFakeRtlsdr.toString();
    expect(text).toContain('function installFakeUsbBus');
    expect(text).toContain('function createFakeRtlsdrDevice');
    const api = alone(text, 'window', 'config')(window, RTLSDR_SCENARIOS.blogV4);
    expect(window.__fakeRtlsdr).toBe(api);
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    const { rtl, bytes } = await streams(device);
    expect(bytes).toBe(16384);
    expect(api.snapshot()).toMatchObject({ plugged: true, granted: true, opened: true, streaming: true });
    await rtl.close();
  });

  it('installFakeUsbBus and createFakeRtlsdrDevice each stand alone, and compose as the wrapper does', async () => {
    const bus = alone(installFakeUsbBus.toString(), 'target', 'options')(window, {});
    const stick = alone(createFakeRtlsdrDevice.toString(), 'config', 'target')(RTLSDR_SCENARIOS.r820t, window);
    bus.add(stick);
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    expect(device.productName).toBe('RTL2838UHIDIR');
    const { rtl } = await streams(device);
    expect(stick.snapshot().tuner.chip).toBe('r820t');
    await rtl.close();
  });

  it('keeps the test API\'s shape: snapshot and counters key for key, in their order', () => {
    const api = installFakeRtlsdr(window, {});
    expect(Object.keys(api.snapshot())).toEqual([
      'plugged', 'granted', 'opened', 'claimed', 'streaming', 'bulkHalted', 'sampleRate', 'mode', 'centreHz', 'hfPath',
      'tuner', 'demod', 'gpio', 'biasTee', 'upconverter', 'visibleCarriers', 'streamMs', 'carriers',
    ]);
    expect(Object.keys(api.counters())).toEqual(['control', 'bulk', 'opens', 'resets', 'pickerCalls']);
    expect(Object.keys(api).sort()).toEqual(['config', 'counters', 'device', 'disconnect', 'eeprom', 'plugIn', 'requests', 'set', 'snapshot']);
  });
});

describe('the bus carries more than one device', () => {
  it('two sticks: the picker takes a plugged match, each unplugs on its own, the other keeps streaming', async () => {
    const bus = installFakeUsbBus(window);
    const a = createFakeRtlsdrDevice({ serialNumber: 'A' });
    const b = createFakeRtlsdrDevice({ ...RTLSDR_SCENARIOS.r820t, serialNumber: 'B' });
    const portA = bus.add(a);
    const portB = bus.add(b, { granted: true });
    expect((await navigator.usb.getDevices()).map(d => d.serialNumber)).toEqual(['B']);
    const gone = [];
    navigator.usb.addEventListener('disconnect', event => gone.push(event.device.serialNumber));
    const first = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    expect(first.serialNumber).toBe('A');
    const { rtl: rtlA } = await streams(first);
    const { rtl: rtlB } = await streams(portB.device);
    portA.unplug();
    expect(gone).toEqual(['A']);
    await expect(rtlA.readSamples(8192)).rejects.toBeTruthy();
    expect((await rtlB.readSamples(8192)).data).toHaveLength(16384);
    expect(b.snapshot().streaming).toBe(true);
    expect(bus.counters.pickerCalls).toBe(1);
    await rtlB.close();
  });

  it('another device\'s model: the bus matches it by its ids, keeps Chromium\'s rules, and hands it the transfers', async () => {
    const bus = installFakeUsbBus(window, { requireGesture: false });
    const transfers = [];
    // A toy receiver with one bulk IN endpoint (2) on interface 0.
    const model = {
      identity: { vendorId: 0x1d50, productId: 0x6089, manufacturerName: 'Toy', productName: 'Toy SDR', serialNumber: 'T1' },
      configuration: {
        configurationValue: 1,
        configurationName: null,
        interfaces: [{
          interfaceNumber: 0,
          claimed: false,
          alternate: { alternateSetting: 0, interfaceClass: 0xff, interfaceSubclass: 0, interfaceProtocol: 0, interfaceName: null, endpoints: [{ endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 512 }] },
          alternates: [],
        }],
      },
      attach() {},
      open() {},
      close() {},
      reset() {},
      control: (direction, setup) => (setup.request === 1 ? { status: 'ok', data: new Uint8Array([7]) } : { status: 'stall' }),
      transferIn: (endpoint, length) => { transfers.push([endpoint, length]); return { status: 'ok', data: new DataView(new ArrayBuffer(length)) }; },
      clearHalt() {},
      unplugged() {},
      pluggedIn() {},
    };
    bus.add(model);
    await expect(navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS })).rejects.toMatchObject({ name: 'NotFoundError' });
    const device = await navigator.usb.requestDevice({ filters: [{ vendorId: 0x1d50 }] });
    await expect(device.transferIn(2, 512)).rejects.toMatchObject({ name: 'InvalidStateError' });
    await device.open();
    await expect(device.transferIn(2, 512)).rejects.toMatchObject({ name: 'NotFoundError' });
    await device.claimInterface(0);
    await expect(device.claimInterface(1)).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(device.transferIn(1, 512)).rejects.toMatchObject({ name: 'NotFoundError' });
    expect((await device.transferIn(2, 1024)).data.byteLength).toBe(1024);
    const setup = { requestType: 'vendor', recipient: 'device', request: 1, value: 0, index: 0 };
    expect(new Uint8Array((await device.controlTransferIn(setup, 1)).data.buffer)).toEqual(new Uint8Array([7]));
    expect((await device.controlTransferIn({ ...setup, request: 2 }, 1)).status).toBe('stall');
    expect(transfers).toEqual([[2, 1024]]);
  });
});
