import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import { startAnalytics } from '@/analytics/track';
import { activeConnectStep, startConnectionTracker } from '@/analytics/connectionTracker';
import { resetClientErrorsForTests } from '@/reporting/clientErrors';
import { portLockName } from '@/services/portLock';
import BleTransport from '@/services/transports/BleTransport';
import UsbSerialTransport from '@/services/transports/UsbSerialTransport';
import { createFakeLocks } from './helpers/fakeLocks';

// The fixed words the transports put in usb/bleConnectError reach analytics
// as error_code through the connection tracker, unchanged, and never with the
// browser's message. A closed chooser stays 'cancelled'.

const results = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'device_connect_result').map(a => a[2]);
let stop;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests(); resetClientErrorsForTests?.();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
  saveChoice({ analytics: true }); startAnalytics();
  stop = startConnectionTracker();
});
afterEach(() => {
  stop?.(); stop = undefined;
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

// The service's own pair of events round a transport's connect().
async function attempt(transport, run) {
  eventBus.emit('connectStart', { transport });
  const ok = await run();
  eventBus.emit('connectDone', { transport, ok, deviceKey: null });
  return ok;
}

const bleRejecting = message => ({
  bluetooth: { requestDevice: vi.fn(async () => { throw new DOMException(message, 'NotFoundError'); }) },
});

describe('Bluetooth chooser failures as error_code', () => {
  it.each([
    ['Bluetooth adapter not available.', 'bt-no-adapter'],
    ['User denied the browser permission to scan for Bluetooth devices.', 'bt-permission'],
    ['Web Bluetooth API globally disabled.', 'bt-disabled'],
  ])('%s -> result error, error_code %s, no message', async (message, word) => {
    vi.stubGlobal('navigator', bleRejecting(message));
    await attempt('ble', () => new BleTransport().connect());
    const [result] = results();
    expect(result).toMatchObject({ transport: 'ble', result: 'error', error_code: word });
    // Only the word: none of the browser's sentence.
    expect(JSON.stringify(result)).not.toMatch(/not available|User denied|API globally|\./);
  });

  it('a closed chooser is still cancelled', async () => {
    vi.stubGlobal('navigator', bleRejecting('User cancelled the requestDevice() chooser.'));
    await attempt('ble', () => new BleTransport().connect());
    expect(results()).toEqual([expect.objectContaining({ transport: 'ble', result: 'cancelled' })]);
    expect(results()[0]).not.toHaveProperty('error_code');
  });

  it('a browser without Web Bluetooth is an error, not a cancel', async () => {
    vi.stubGlobal('navigator', {});
    await attempt('ble', () => new BleTransport().connect());
    expect(results()).toEqual([expect.objectContaining({ result: 'error', error_code: 'NotSupportedError' })]);
  });
});

describe('a USB port this app holds in another tab', () => {
  it('is error_code busy-tab, and the step moves from picker to opening at the pick', async () => {
    const locks = createFakeLocks();
    const port = {
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      open: vi.fn(async () => { throw new DOMException('Failed to open serial port.', 'NetworkError'); }),
      close: vi.fn(async () => {}),
    };
    const steps = [];
    const serial = { requestPort: vi.fn(async () => { steps.push(activeConnectStep()); return port; }) };
    port.open.mockImplementation(async () => { steps.push(activeConnectStep()); throw new DOMException('Failed to open serial port.', 'NetworkError'); });
    vi.stubGlobal('navigator', { serial, locks: locks.manager });
    locks.manager.request(portLockName({ family: 'ats', role: 'controller', device: 'usb:12346:4097', pageId: 'other' }), { mode: 'shared' }, () => new Promise(() => {}));
    await new Promise(resolve => setTimeout(resolve, 0));
    await attempt('usb', () => new UsbSerialTransport().connect());
    expect(steps).toEqual(['picker', 'opening']);
    expect(results()).toEqual([expect.objectContaining({ transport: 'usb', result: 'error', error_code: 'busy-tab', vid_pid: 'usb:12346:4097' })]);
  });
});
