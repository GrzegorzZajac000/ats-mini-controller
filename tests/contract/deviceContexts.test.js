import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DeviceControlProvider, useDeviceControlContext } from '@/context/DeviceControlContext';
import { DeviceStatusProvider, useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { makeDeviceControl, makeDeviceStatus } from '../utils/contexts';

// The context doubles in tests/utils/contexts.js stand in for the real
// providers in every component test. If a provider grows, loses or retypes a
// field and the doubles do not follow, component tests keep passing against a
// shape the app no longer has. This renders the REAL providers (no radio: the
// hooks behind them start idle) and compares shapes.

function captureRealValues() {
  const seen = {};
  function Probe() {
    seen.status = useDeviceStatusContext();
    seen.control = useDeviceControlContext();
    return null;
  }
  render(
    <DeviceStatusProvider>
      <DeviceControlProvider>
        <Probe />
      </DeviceControlProvider>
    </DeviceStatusProvider>,
  );
  return seen;
}

// Key → 'function' | 'value', so a callback turned into a flag (or back) is caught.
const shape = obj => Object.fromEntries(
  Object.keys(obj).sort().map(k => [k, typeof obj[k] === 'function' ? 'function' : 'value']),
);

describe('device context doubles', () => {
  const real = captureRealValues();

  it('status double has the real provider\'s fields', () => {
    const double = makeDeviceStatus();
    expect(shape(double)).toEqual(shape(real.status));
    expect(shape(double.detection)).toEqual(shape(real.status.detection));
  });

  it('status double resolves capabilities from the real registry', () => {
    expect(makeDeviceStatus().capabilities).toEqual(real.status.capabilities);
    expect(makeDeviceStatus().device).toBe(real.status.device);
  });

  it('control double has the real provider\'s domains and fields', () => {
    const double = makeDeviceControl();
    expect(Object.keys(double).sort()).toEqual(Object.keys(real.control).sort());
    for (const domain of Object.keys(real.control)) {
      expect(shape(double[domain]), domain).toEqual(shape(real.control[domain]));
    }
  });

  it('the screenshot domain carries the capture announcement to the display', () => {
    // A field useScreenshot returned but the provider dropped: the display's
    // one live region stayed silent for every capture.
    expect(real.control.screenshot).toHaveProperty('screenshotAnnouncement', '');
  });

  it('control double starts idle, like a page with no radio', () => {
    const double = makeDeviceControl();
    for (const [domain, key] of [['serial', 'connected'], ['tuning', 'tuningInProgress'], ['memory', 'isUploading'], ['screenshot', 'screenshotLoading'], ['audio', 'audioActive'], ['pip', 'isOpen'], ['share', 'applying']]) {
      expect(double[domain][key], `${domain}.${key}`).toBe(real.control[domain][key]);
    }
    expect(double.memory.memorySlots).toEqual(real.control.memory.memorySlots);
  });

  it('rejects an override for a domain that does not exist', () => {
    expect(() => makeDeviceControl({ serail: { connected: true } })).toThrow(/unknown domain/);
  });
});
