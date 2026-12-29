import { act, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { DeviceControlContext } from '@/context/DeviceControlContext';
import enGlobal from '@/i18n/messages/en/index.js';
import serialService from '@/services/SerialService';
import DialVolumeBanner from '../DialVolumeBanner/DialVolumeBanner';
import ConnectCard from './ConnectCard';

// The help words cannot load (their chunk is gone after a deploy): a failure
// must still say something, and the dial banner must still work. Every load
// of the English help chunk fails here, so this file renders with the page's
// own messages only (not tests/utils/render.js, which merges help.js).
vi.mock('@/i18n/messages/en/help', () => {
  throw new Error('Failed to load chunk /_next/static/chunks/help-en.js');
});

const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 30); }));

function Page({ children, control }) {
  return (
    <NextIntlClientProvider locale="en" messages={enGlobal} timeZone="UTC">
      {control ? <DeviceControlContext.Provider value={control}>{children}</DeviceControlContext.Provider> : children}
    </NextIntlClientProvider>
  );
}

const control = {
  serial: {
    connected: false, baudRate: 115200, setBaudRate: vi.fn(), transport: 'usb', setTransport: vi.fn(),
    bleAvailable: true, usbAvailable: true, connect: vi.fn(), disconnect: vi.fn(),
  },
};

describe('when the help words cannot load', () => {
  it('a failed connect still says the radio did not connect, and offers the report', async () => {
    render(<Page control={control}><ConnectCard /></Page>);
    const region = screen.getByRole('status');
    act(() => eventBus.emit('usbConnectError', { name: 'NetworkError', stage: 'open', deviceKey: 'usb:1:2' }));
    await settle();
    expect(region).toHaveTextContent(enGlobal.ConnectionPanel.connectFailed);
    expect(screen.getByRole('button', { name: 'Send a report' })).toBeInTheDocument();
  });

  it('a cancel shows nothing rather than half a help', async () => {
    render(<Page control={control}><ConnectCard /></Page>);
    act(() => {
      eventBus.emit('connectStart', { transport: 'usb' });
      eventBus.emit('connectDone', { transport: 'usb', ok: false });
    });
    await settle();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: /not in the list/ })).toBeNull();
  });

  it('the dial banner keeps its title and its button', async () => {
    const state = { tripped: true, restoring: false };
    vi.spyOn(serialService, 'dialVolume', 'get').mockImplementation(() => state);
    const reset = vi.spyOn(serialService, 'resetDialGuard').mockImplementation(() => {});
    render(<Page><DialVolumeBanner /></Page>);
    await settle();
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(enGlobal.DialVolumeBanner.title);
    await waitFor(() => expect(screen.getByRole('button', { name: enGlobal.DialVolumeBanner.resume })).toBeEnabled());
    act(() => screen.getByRole('button', { name: enGlobal.DialVolumeBanner.resume }).click());
    expect(reset).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});
