import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import UsbSerialTransport from '@/services/transports/UsbSerialTransport';

// The USB transport's own timing and stages, with a bare Web Serial double
// (tests/contract/fakeRadio.test.js runs the full fake radio).

let events;
const names = ['usbConnectError', 'connectPicked'];
const handlers = names.map(name => [name, payload => events.push([name, payload])]);
const errorsOf = () => events.filter(([name]) => name === 'usbConnectError').map(([, payload]) => payload);

function serialDouble({ pick = async port => port, opens = [] } = {}) {
  const queue = [...opens];
  const port = {
    getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
    open: vi.fn(async () => {
      const next = queue.shift();
      if (next) throw next;
      port.readable = new ReadableStream();
      port.writable = new WritableStream();
    }),
    close: vi.fn(async () => {}),
    readable: null,
    writable: null,
  };
  return { port, serial: { requestPort: vi.fn(() => pick(port)) } };
}

beforeEach(() => {
  events = [];
  for (const [name, fn] of handlers) eventBus.on(name, fn);
});
afterEach(() => {
  for (const [name, fn] of handlers) eventBus.off(name, fn);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('UsbSerialTransport: the second open waits, once', () => {
  it('opens again only after openRetryDelayMs, and connects', async () => {
    vi.useFakeTimers();
    const { port, serial } = serialDouble({ opens: [new DOMException('Failed to open serial port.', 'NetworkError')] });
    vi.stubGlobal('navigator', { serial });
    const transport = new UsbSerialTransport();
    const done = transport.connect();
    await vi.advanceTimersByTimeAsync(config.serial.openRetryDelayMs - 1);
    expect(port.open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(port.open).toHaveBeenCalledTimes(2);
    expect(await done).toBe(true);
    expect(errorsOf()).toEqual([]);
    // Nothing was closed between the two opens: no DTR/RTS edge from this page.
    expect(port.close).not.toHaveBeenCalled();
    await transport.disconnect().catch(() => {});
  });

  it('never retries an error other than NetworkError', async () => {
    const { port, serial } = serialDouble({ opens: [new DOMException('The port is already open.', 'InvalidStateError')] });
    vi.stubGlobal('navigator', { serial });
    const ok = await new UsbSerialTransport().connect();
    expect(ok).toBe(false);
    expect(port.open).toHaveBeenCalledTimes(1);
    expect(errorsOf()).toEqual([{ name: 'InvalidStateError', deviceKey: 'usb:12346:4097', stage: 'open' }]);
  });
});

describe('UsbSerialTransport: a port that is not a USB device', () => {
  const refused = () => new DOMException('Failed to open serial port.', 'NetworkError');

  it('that would not open is named no-usb-id, not a busy port', async () => {
    const { port, serial } = serialDouble({ opens: [refused(), refused()] });
    port.getInfo = () => ({});
    vi.stubGlobal('navigator', { serial });
    expect(await new UsbSerialTransport().connect()).toBe(false);
    expect(errorsOf()).toEqual([{ name: 'no-usb-id', deviceKey: null, stage: 'open' }]);
  });

  it.each([[{}, true], [{ usbVendorId: 12346, usbProductId: 4097 }, false]])('once open with %o: portLacksUsbId is %s, and false after a disconnect', async (info, expected) => {
    const { port, serial } = serialDouble();
    port.getInfo = () => info;
    vi.stubGlobal('navigator', { serial });
    const transport = new UsbSerialTransport();
    expect(transport.portLacksUsbId).toBe(false);
    expect(await transport.connect()).toBe(true);
    expect(transport.portLacksUsbId).toBe(expected);
    await transport.disconnect().catch(() => {});
    expect(transport.portLacksUsbId).toBe(false);
  });
});

describe('UsbSerialTransport: what a press that opened nothing reports', () => {
  it('a chooser the browser refused to open: its class, at the picker stage, and no pick', async () => {
    const { serial } = serialDouble({ pick: async () => { throw new DOMException('Must be handling a user gesture to show a permission request.', 'SecurityError'); } });
    vi.stubGlobal('navigator', { serial });
    expect(await new UsbSerialTransport().connect()).toBe(false);
    expect(errorsOf()).toEqual([{ name: 'SecurityError', stage: 'picker' }]);
    expect(events.filter(([name]) => name === 'connectPicked')).toEqual([]);
  });

  it('a closed chooser: nothing at all', async () => {
    const { serial } = serialDouble({ pick: async () => { throw new DOMException('No port selected by the user.', 'NotFoundError'); } });
    vi.stubGlobal('navigator', { serial });
    expect(await new UsbSerialTransport().connect()).toBe(false);
    expect(events).toEqual([]);
  });

  it('a pick is announced before the port is opened', async () => {
    const { port, serial } = serialDouble();
    port.open.mockImplementation(async () => {
      events.push(['open']);
      port.readable = new ReadableStream();
      port.writable = new WritableStream();
    });
    vi.stubGlobal('navigator', { serial });
    const transport = new UsbSerialTransport();
    expect(await transport.connect()).toBe(true);
    expect(events.map(([name]) => name)).toEqual(['connectPicked', 'open']);
    expect(events[0][1]).toEqual({ transport: 'usb' });
    await transport.disconnect().catch(() => {});
  });
});

describe('UsbSerialTransport: the port beacon never outlives a failed connect', () => {
  const settle = () => new Promise(resolve => { setTimeout(resolve, 0); });

  it('opened, then the streams failed: the beacon is released', async () => {
    const { createFakeLocks } = await import('./helpers/fakeLocks');
    const locks = createFakeLocks();
    const { port, serial } = serialDouble();
    // open() succeeds (the beacon is taken), then the writer cannot be had.
    const open = port.open.getMockImplementation();
    port.open.mockImplementation(async () => {
      await open();
      port.writable = { getWriter: () => { throw new TypeError('writer unavailable'); } };
    });
    vi.stubGlobal('navigator', { serial, locks: locks.manager });
    expect(await new UsbSerialTransport().connect()).toBe(false);
    await settle();
    expect(locks.held).toEqual([]);
    expect(errorsOf()).toEqual([{ name: 'TypeError', deviceKey: 'usb:12346:4097', stage: 'open' }]);
  });

  it('positive control: a connect that succeeds holds it until disconnect', async () => {
    const { createFakeLocks } = await import('./helpers/fakeLocks');
    const locks = createFakeLocks();
    const { serial } = serialDouble();
    vi.stubGlobal('navigator', { serial, locks: locks.manager });
    const transport = new UsbSerialTransport();
    expect(await transport.connect()).toBe(true);
    await settle();
    expect(locks.held.length).toBe(1);
    await transport.disconnect().catch(() => {});
    await settle();
    expect(locks.held).toEqual([]);
  });
});
