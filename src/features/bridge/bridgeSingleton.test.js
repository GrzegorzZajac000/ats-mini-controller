import { act } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import messagesEn from '@/i18n/messages/en/index.js';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { createHostController } from './hostController';
import useBridgeHost, { setHostControllerForTests } from './useBridgeHost';

vi.mock('./hostController', () => ({
  createHostController: vi.fn(() => {
    const snapshot = { stage: 'setup' };
    return {
    subscribe: () => () => {}, getSnapshot: () => snapshot, bind: vi.fn(),
    statusFrame: vi.fn(), connectionChanged: vi.fn(), volumeRefused: vi.fn(), openDialog: vi.fn(), togglePanel: vi.fn(),
    audioChanged: vi.fn(), askFirmware: vi.fn(), pageHide: vi.fn(),
    };
  }),
}));

const FRAME = { version: 242, frequencyHz: 9_580_000, frequency: 9580, mode: 'AM', bandName: 'x', volume: 47 };
const ctx = () => ({ status: makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed' }), control: makeDeviceControl({ serial: { connected: true } }) });
function Probe() {
  useBridgeHost();
  return null;
}

describe('the host controller singleton', () => {
  beforeEach(() => {
    setHostControllerForTests(null);
    createHostController.mockClear();
  });

  it('survives a language switch: one controller, rebound with the new locale', () => {
    const first = renderWithDevice(<Probe />, ctx());
    expect(createHostController).toHaveBeenCalledTimes(1);
    const controller = createHostController.mock.results[0].value;
    expect(controller.bind.mock.calls.at(-1)[0].locale).toBe('en');
    first.unmount();
    // The [locale] layout remounts under another locale.
    renderWithDevice(<NextIntlClientProvider locale="pl" messages={messagesEn}><Probe /></NextIntlClientProvider>, ctx());
    act(() => {});
    expect(createHostController).toHaveBeenCalledTimes(1);
    expect(controller.bind.mock.calls.at(-1)[0].locale).toBe('pl');
  });
});
