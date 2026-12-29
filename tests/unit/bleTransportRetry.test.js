import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import BleTransport, { blePickerFailure } from '@/services/transports/BleTransport';
import ble from '@/const/ble';
import { createFakeLocks } from './helpers/fakeLocks';

// Windows reports from November 2026 (#4, #5 and 19 client errors): the GATT
// connection or the service lookup right after pairing failed with
// "Connection attempt failed." / "GATT Server is disconnected", and a second
// press usually worked. The transport now retries those itself, and the failed
// attempts no longer announce a lost device.

const networkError = message => new DOMException(message, 'NetworkError');

function fakeBluetooth({ failures = [] } = {}) {
  const listeners = new Map();
  const characteristic = {
    startNotifications: vi.fn(async () => {}),
    stopNotifications: vi.fn(async () => {}),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const service = { getCharacteristic: vi.fn(async () => characteristic) };
  const server = { getPrimaryService: vi.fn(async () => service) };
  const queue = [...failures];
  const device = {
    name: 'ATS-Mini',
    gatt: {
      connected: false,
      connect: vi.fn(async () => {
        const next = queue.shift();
        if (next) {
          // A real failed attempt tells the page the GATT server went away.
          listeners.get('gattserverdisconnected')?.forEach(fn => fn());
          throw next;
        }
        device.gatt.connected = true;
        return server;
      }),
      disconnect: vi.fn(() => { device.gatt.connected = false; }),
    },
    addEventListener: vi.fn((type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); }),
    removeEventListener: vi.fn((type, fn) => listeners.get(type)?.delete(fn)),
  };
  return { device, server, service, bluetooth: { requestDevice: vi.fn(async () => device) } };
}

let events;
const record = name => payload => events.push([name, payload]);
const handlers = ['deviceLost', 'bleConnectError', 'connectionChange', 'connectPicked'].map(name => [name, record(name)]);

beforeEach(() => {
  vi.useFakeTimers();
  events = [];
  for (const [name, fn] of handlers) eventBus.on(name, fn);
});
afterEach(() => {
  for (const [name, fn] of handlers) eventBus.off(name, fn);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function connectWith(fake, extra = {}) {
  vi.stubGlobal('navigator', { bluetooth: fake.bluetooth, ...extra });
  const transport = new BleTransport();
  const done = transport.connect();
  await vi.runAllTimersAsync();
  return { ok: await done, transport };
}

describe('BleTransport.connect retries a GATT network failure', () => {
  it('two failed attempts, then success: connected, with no lost-device news on the way', async () => {
    const fake = fakeBluetooth({ failures: [networkError('Connection attempt failed.'), networkError('GATT Server is disconnected. Cannot retrieve services.')] });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(true);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(3);
    expect(events.filter(([name]) => name === 'deviceLost')).toEqual([]);
    expect(events.filter(([name]) => name === 'bleConnectError')).toEqual([]);
    expect(events).toContainEqual(['connectionChange', true]);
  });

  it('a failure on every attempt gives up after three and reports one error', async () => {
    const fake = fakeBluetooth({ failures: [1, 2, 3, 4].map(() => networkError('Connection attempt failed.')) });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(3);
    expect(events.filter(([name]) => name === 'bleConnectError')).toEqual([['bleConnectError', { name: 'NetworkError', stage: 'gatt' }]]);
    expect(events.filter(([name]) => name === 'deviceLost')).toEqual([]);
  });

  it('a missing UART service is not retried: another try cannot make it appear', async () => {
    const fake = fakeBluetooth();
    fake.server.getPrimaryService = vi.fn(async () => { throw new DOMException(`No Services matching UUID ${ble.serviceUuid} found in Device.`, 'NotFoundError'); });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(1);
    expect(events.filter(([name]) => name === 'bleConnectError')).toEqual([['bleConnectError', { name: 'ServiceNotFound', stage: 'gatt' }]]);
  });

  it('once connected, a dropped link is still reported as a lost device', async () => {
    const fake = fakeBluetooth();
    const { ok } = await connectWith(fake);
    expect(ok).toBe(true);
    const [, onDisconnect] = fake.device.addEventListener.mock.calls.find(([type]) => type === 'gattserverdisconnected');
    onDisconnect();
    expect(events.filter(([name]) => name === 'deviceLost')).toHaveLength(1);
  });
});

// Seen on macOS Chrome: the radio was picked and showed the green
// Bluetooth icon, but Connect spun for ever. A GATT promise that never settles
// must not hold the page: every step has a time limit, a timed-out attempt is
// retried like a network failure, and the last one ends as an error.
const never = () => new Promise(() => {});

describe('BleTransport GATT steps that never answer', () => {
  it('a service lookup that never answers is retried, and a later answer connects', async () => {
    const fake = fakeBluetooth();
    const answer = fake.server.getPrimaryService;
    fake.server.getPrimaryService = vi.fn().mockImplementationOnce(never).mockImplementation(answer);
    const { ok } = await connectWith(fake);
    expect(ok).toBe(true);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(2);
    expect(events).toContainEqual(['connectionChange', true]);
  });

  it('a step that never answers on any attempt ends the connect with one timeout error', async () => {
    const fake = fakeBluetooth();
    fake.server.getPrimaryService = vi.fn(never);
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(ble.connectRetryDelaysMs.length + 1);
    expect(events.filter(([name]) => name === 'bleConnectError')).toEqual([['bleConnectError', { name: 'TimeoutError', stage: 'gatt' }]]);
    expect(events).not.toContainEqual(['connectionChange', true]);
    expect(fake.device.gatt.connected).toBe(false);
  });

  it('a GATT connect that never answers is cancelled before the next attempt', async () => {
    const fake = fakeBluetooth();
    fake.device.gatt.connect = vi.fn(never);
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    // Chrome cancels a pending connect() on disconnect(); without it the
    // radio keeps its link and the next attempt meets a busy device.
    expect(fake.device.gatt.disconnect.mock.calls.length).toBeGreaterThanOrEqual(fake.device.gatt.connect.mock.calls.length);
  });

  it('notifications that never start do not leave the button spinning', async () => {
    const fake = fakeBluetooth();
    const characteristic = await fake.service.getCharacteristic();
    characteristic.startNotifications = vi.fn(never);
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(events.filter(([name]) => name === 'bleConnectError')).toEqual([['bleConnectError', { name: 'TimeoutError', stage: 'gatt' }]]);
  });

  it('a disconnect whose stopNotifications never answers still ends as disconnected', async () => {
    const fake = fakeBluetooth();
    const { ok, transport } = await connectWith(fake);
    expect(ok).toBe(true);
    const characteristic = await fake.service.getCharacteristic();
    characteristic.stopNotifications = vi.fn(never);
    const done = transport.disconnect();
    await vi.runAllTimersAsync();
    await done;
    expect(transport.connected).toBe(false);
    expect(fake.device.gatt.connected).toBe(false);
    expect(events).toContainEqual(['connectionChange', false]);
  });

  it('a lost link is torn down without asking the dead link to stop notifications', async () => {
    const fake = fakeBluetooth();
    const { transport } = await connectWith(fake);
    const characteristic = await fake.service.getCharacteristic();
    fake.device.gatt.connected = false;
    await transport.disconnect();
    expect(characteristic.stopNotifications).not.toHaveBeenCalled();
    expect(events).toContainEqual(['connectionChange', false]);
  });
});

const errorsOf = () => events.filter(([name]) => name === 'bleConnectError').map(([, payload]) => payload);
const pickerRejects = err => {
  const fake = fakeBluetooth();
  fake.bluetooth.requestDevice = vi.fn(async () => { throw err; });
  return fake;
};

// Chromium (bluetooth_error.cc) rejects requestDevice() with NotFoundError for
// a closed chooser AND when no chooser could open. Only the second kind, by a
// short allowlist of its fixed messages, becomes an error with a fixed word.
describe('BleTransport: a chooser that could not open is an error, a closed one a cancel', () => {
  const CHROMIUM = [
    ['Bluetooth adapter not available.', 'bt-no-adapter'],
    ['User denied the browser permission to scan for Bluetooth devices.', 'bt-permission'],
    ['Web Bluetooth API globally disabled.', 'bt-disabled'],
    ['User or their enterprise policy has disabled Web Bluetooth.', 'bt-disabled'],
    ['Web Bluetooth is not supported on this platform. For a list of supported platforms see: https://goo.gl/J6ASzs', 'bt-unsupported'],
    ['Bluetooth Low Energy not available.', 'bt-unsupported'],
    ["User selected a device that doesn't exist anymore.", 'bt-vanished'],
  ];

  it.each(CHROMIUM)('%s -> %s, at the picker stage, before any pick', async (message, word) => {
    const { ok } = await connectWith(pickerRejects(new DOMException(message, 'NotFoundError')));
    expect(ok).toBe(false);
    expect(errorsOf()).toEqual([{ name: word, stage: 'picker' }]);
    expect(events.filter(([name]) => name === 'connectPicked')).toEqual([]);
  });

  it.each([
    ['User cancelled the requestDevice() chooser.', 'NotFoundError'],
    // The e2e fake's own words, not Chrome's: a cancel, not an error.
    ['No device matches the filters.', 'NotFoundError'],
    // A reworded message must never turn a cancel into an error.
    ['The Bluetooth adapter is unavailable right now.', 'NotFoundError'],
    ['', 'NotFoundError'],
    ['Bluetooth adapter not available.', 'AbortError'],
  ])('"%s" (%s) stays a cancel: no error event', async (message, name) => {
    const { ok } = await connectWith(pickerRejects(new DOMException(message, name)));
    expect(ok).toBe(false);
    expect(errorsOf()).toEqual([]);
  });

  it('another picker failure keeps its class, at the picker stage', async () => {
    await connectWith(pickerRejects(new DOMException('Must be handling a user gesture to show a permission request.', 'SecurityError')));
    expect(errorsOf()).toEqual([{ name: 'SecurityError', stage: 'picker' }]);
  });

  it('only the fixed word leaves, never text from the message (seeded fuzz)', () => {
    const WORDS = new Set(CHROMIUM.map(([, word]) => word));
    let seed = 31337;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
    const pieces = ['adapter not available', 'permission to scan', 'globally disabled', 'exist anymore', 'SERIAL-1234', 'ATS-Mini', ' ', '.', 'Low Energy not available', 'cancelled'];
    for (let i = 0; i < 300; i += 1) {
      const message = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pieces[Math.floor(rnd() * pieces.length)]).join(' ');
      const word = blePickerFailure(new DOMException(message, rnd() < 0.8 ? 'NotFoundError' : 'NetworkError'));
      expect(word === null || WORDS.has(word), message).toBe(true);
    }
  });

  it('a browser without Web Bluetooth: an error at the api stage, never a silent cancel', async () => {
    vi.stubGlobal('navigator', {});
    const ok = await new BleTransport().connect();
    expect(ok).toBe(false);
    expect(errorsOf()).toEqual([{ name: 'NotSupportedError', stage: 'api' }]);
  });

  it('announces the pick before the link is opened', async () => {
    const fake = fakeBluetooth();
    const connect = fake.device.gatt.connect;
    fake.device.gatt.connect = vi.fn((...args) => { events.push(['gatt.connect']); return connect(...args); });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(true);
    const order = events.map(([name]) => name).filter(name => name === 'connectPicked' || name === 'gatt.connect');
    expect(order).toEqual(['connectPicked', 'gatt.connect']);
    expect(events).toContainEqual(['connectPicked', { transport: 'ble' }]);
  });
});

describe('BleTransport: failures another attempt cannot change', () => {
  const outOfRange = () => networkError('Bluetooth Device is no longer in range.');

  it('report #10: a connect that never answers, then "no longer in range", stops after the second attempt', async () => {
    const fake = fakeBluetooth();
    fake.device.gatt.connect = vi.fn()
      .mockImplementationOnce(never)
      .mockImplementation(async () => { throw outOfRange(); });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(2);
    expect(errorsOf()).toEqual([{ name: 'bt-out-of-range', stage: 'gatt' }]);
    expect(events).not.toContainEqual(['connectionChange', true]);
  });

  it('"no longer in range" on the first attempt is not retried at all', async () => {
    const fake = fakeBluetooth({ failures: [outOfRange(), outOfRange(), outOfRange()] });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(1);
    expect(errorsOf()).toEqual([{ name: 'bt-out-of-range', stage: 'gatt' }]);
  });

  it('a notify set-up that did not go through is retried, and the next attempt connects', async () => {
    const fake = fakeBluetooth();
    const characteristic = await fake.service.getCharacteristic();
    characteristic.startNotifications = vi.fn()
      .mockImplementationOnce(async () => { throw new DOMException('GATT operation failed for unknown reason.', 'NotSupportedError'); })
      .mockImplementation(async () => {});
    const { ok } = await connectWith(fake);
    expect(ok).toBe(true);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(2);
    expect(errorsOf()).toEqual([]);
  });

  it('a notify set-up that keeps failing ends as NotSupportedError after the last attempt', async () => {
    const fake = fakeBluetooth();
    const characteristic = await fake.service.getCharacteristic();
    characteristic.startNotifications = vi.fn(async () => { throw new DOMException('GATT Error Unknown.', 'NotSupportedError'); });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(ble.connectRetryDelaysMs.length + 1);
    expect(errorsOf()).toEqual([{ name: 'NotSupportedError', stage: 'gatt' }]);
  });

  it('"GATT Error: Not supported." (no notify on the radio, as the computer sees it) is final', async () => {
    const fake = fakeBluetooth();
    const characteristic = await fake.service.getCharacteristic();
    characteristic.startNotifications = vi.fn(async () => { throw new DOMException('GATT Error: Not supported.', 'NotSupportedError'); });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(1);
    expect(errorsOf()).toEqual([{ name: 'bt-notify-unsupported', stage: 'gatt' }]);
  });

  it('a non-Chromium "Service not found" still reads as a missing service, not retried', async () => {
    const fake = fakeBluetooth();
    fake.server.getPrimaryService = vi.fn(async () => { throw new DOMException('Service not found', 'NotFoundError'); });
    const { ok } = await connectWith(fake);
    expect(ok).toBe(false);
    expect(fake.device.gatt.connect).toHaveBeenCalledTimes(1);
    expect(errorsOf()).toEqual([{ name: 'ServiceNotFound', stage: 'gatt' }]);
  });
});

describe('BleTransport: the "radio connected here" beacon', () => {
  it('is held while connected (Bluetooth, no device id in it) and released on disconnect', async () => {
    const locks = createFakeLocks();
    const fake = fakeBluetooth();
    const { ok, transport } = await connectWith(fake, { locks: locks.manager });
    expect(ok).toBe(true);
    await vi.runAllTimersAsync();
    const names = locks.held.map(lock => lock.name);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^ats-mini-port\|ats\|controller\|ble\|/);
    expect(names[0]).not.toContain(fake.device.name);
    await transport.disconnect();
    await vi.runAllTimersAsync();
    expect(locks.held).toEqual([]);
  });

  it('a failed connect holds nothing', async () => {
    const locks = createFakeLocks();
    const fake = fakeBluetooth({ failures: [1, 2, 3].map(() => networkError('Connection attempt failed.')) });
    const { ok } = await connectWith(fake, { locks: locks.manager });
    expect(ok).toBe(false);
    await vi.runAllTimersAsync();
    expect(locks.held).toEqual([]);
  });
});
