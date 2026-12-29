import { act, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import ErrorView from '@/features/content/views/ErrorView';
import ConnectCard from '@/features/controller/ConnectCard/ConnectCard';
import RadioToolsMenu from '@/features/controller/StatusBar/RadioToolsMenu';
import { PanelsProvider } from '@/features/controller/panels/PanelsContext';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';

// The places that offer "Send a report". Each only emits report:open with its
// source; the dialog itself is report.test.js. None of them reads a measurement
// ID or a consent decision.

let opened;
beforeEach(() => {
  opened = vi.fn();
  eventBus.on('report:open', opened);
});

describe('the error screen', () => {
  it('offers "Send a report" next to Try again and Reload, and hands the error over', async () => {
    const error = new Error('boom');
    const { user } = renderWithIntl(<ErrorView error={error} reset={() => {}} />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send a report' }));
    expect(opened).toHaveBeenCalledWith({ source: 'error_view', error });
  });

  it('is there with no consent and no measurement ID', () => {
    expect(process.env.NEXT_PUBLIC_GA_ID ?? '').toBe('');
    renderWithIntl(<ErrorView error={new Error('x')} reset={() => {}} />);
    expect(screen.getByRole('button', { name: 'Send a report' })).toBeEnabled();
  });
});

describe('a failed connection', () => {
  const renderCard = () => renderWithDevice(<ConnectCard />);
  const reportButton = () => screen.queryByRole('button', { name: 'Send a report' });

  it('has no report action before anything failed', () => {
    renderCard();
    expect(reportButton()).toBeNull();
  });

  it('a failed USB open offers it, and opens the report with the error class', async () => {
    const { user } = renderCard();
    act(() => eventBus.emit('usbConnectError', { name: 'NetworkError', deviceKey: 'usb:1:2' }));
    await user.click(reportButton());
    expect(opened).toHaveBeenCalledWith({ source: 'connect_failed', error: { name: 'NetworkError' } });
  });

  it('a failed Bluetooth connection offers it too, whatever the failure', async () => {
    const { user } = renderCard();
    act(() => eventBus.emit('bleConnectError', { name: 'ServiceNotFound' }));
    await user.click(reportButton());
    expect(opened).toHaveBeenCalledWith({ source: 'connect_failed', error: { name: 'ServiceNotFound' } });
  });

  it('a failure with no usable name still offers it', () => {
    renderCard();
    act(() => eventBus.emit('usbConnectError'));
    expect(reportButton()).toBeInTheDocument();
  });

  it('a cancelled picker offers nothing: the pickers emit no error when closed', () => {
    renderCard();
    act(() => {
      eventBus.emit('connectStart', { transport: 'usb' });
      eventBus.emit('connectDone', { transport: 'usb', ok: false, deviceKey: null });
    });
    expect(reportButton()).toBeNull();
  });

  it('the next Connect attempt clears it', async () => {
    const control = makeDeviceControl();
    const { user } = renderWithDevice(<ConnectCard />, { control });
    act(() => eventBus.emit('usbConnectError', { name: 'NetworkError' }));
    expect(reportButton()).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(reportButton()).toBeNull();
  });
});

describe('Radio tools', () => {
  it('has "Report a problem", enabled with no radio connected, that opens the report from radio_tools', async () => {
    const { user } = renderWithDevice(<PanelsProvider><RadioToolsMenu /></PanelsProvider>, { status: makeDeviceStatus(), control: makeDeviceControl() });
    await user.click(screen.getByRole('button', { name: 'Radio tools' }));
    const item = screen.getByRole('button', { name: /Report a problem/ });
    expect(item).toBeEnabled();
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    expect(opened).toHaveBeenCalledWith({ source: 'radio_tools' });
  });
});
