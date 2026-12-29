import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import serialService from '@/services/SerialService';
import { setMedia } from '../../../tests/setup/browserStubs';
import { INITIAL_SCREEN_STATE, screenStateMemory } from '@/functions/screenState';
import { renderWithIntl } from '../../../tests/utils/render';
import { DeviceContexts, makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import ConnectCard from './ConnectCard/ConnectCard';
import ControlsCard from './ControlsCard/ControlsCard';
import RadioDisplayCard from './RadioDisplayCard/RadioDisplayCard';
import { RECENT_TUNES_KEY } from './recentTunes';
import TuneCard from './TuneCard/TuneCard';
import IntroCard from './IntroCard/IntroCard';

const FRAME = {
  version: 238, frequencyHz: 9580000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k',
  agcIdx: 0, volume: 35, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02', tuningCapacitor: 0,
};
const connectedUsb = (extra = {}) => makeDeviceControl({ serial: { connected: true, transport: 'usb', baudRate: 115200 }, ...extra });

describe('ConnectCard', () => {
  it('offers the two transports as radios, the baud rate for USB, and connects', async () => {
    const control = makeDeviceControl();
    const { user } = renderWithDevice(<ConnectCard />, { control });
    const group = screen.getByRole('group', { name: 'Connection' });
    expect(within(group).getByRole('radio', { name: /USB serial/ })).toBeChecked();
    expect(within(group).getByRole('radio', { name: /Bluetooth LE/ })).toHaveAccessibleDescription(/free of USB noise/);
    expect(screen.getByRole('combobox', { name: 'Baud rate' })).toHaveValue('115200');
    await user.click(within(group).getByRole('radio', { name: /Bluetooth LE/ }));
    expect(control.serial.setTransport).toHaveBeenCalledWith('ble');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(control.serial.connect).toHaveBeenCalledTimes(1);
  });

  it('a USB chooser the browser never opened says so in its live region, and blames no cable', async () => {
    renderWithDevice(<ConnectCard />);
    const region = screen.getAllByRole('status').find(el => el.textContent === '');
    expect(region).toBeInTheDocument();
    act(() => eventBus.emit('usbConnectError'));
    await waitFor(() => expect(region).toHaveTextContent(/did not open the list of ports/));
    expect(region).not.toHaveTextContent(/charge-only/);
  });

  it('a failed Bluetooth connection explains range, Ad hoc mode and the Windows pairing fix', async () => {
    renderWithDevice(<ConnectCard />, { control: makeDeviceControl({ serial: { transport: 'ble' } }) });
    act(() => eventBus.emit('bleConnectError', { name: 'NetworkError' }));
    const region = await waitFor(() => {
      const found = screen.getAllByRole('status').find(el => /Bluetooth & devices/.test(el.textContent));
      expect(found).toBeInTheDocument();
      return found;
    });
    expect(region.textContent).toMatch(/Ad hoc/);
  });

  it('a port that was picked but would not open is blamed on another program, not on the cable', async () => {
    renderWithDevice(<ConnectCard />);
    // The radio was in the picker, so the cable carries data.
    act(() => eventBus.emit('usbConnectError', { name: 'NetworkError', stage: 'open' }));
    await waitFor(() => expect(screen.getAllByRole('status').find(el => /another program/i.test(el.textContent))).toBeInTheDocument());
    expect(screen.queryByText(/charge-only/)).not.toBeInTheDocument();
  });

  it('a browser with neither API gets an alert and no working Connect', () => {
    renderWithDevice(<ConnectCard />, { control: makeDeviceControl({ serial: { usbAvailable: false, bleAvailable: false } }) });
    expect(screen.getByRole('alert')).toHaveTextContent(/Chrome, Edge or Opera, or Firefox 151 or newer/);
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  it('gives way once a radio is connected', () => {
    const { container } = renderWithDevice(<ConnectCard />, { control: connectedUsb() });
    expect(container).toBeEmptyDOMElement();
  });
});

describe('RadioDisplayCard', () => {
  beforeEach(() => { screenStateMemory.value = INITIAL_SCREEN_STATE; });

  it('disconnected: a drawn screen that says so, and dashes in the readings', () => {
    renderWithDevice(<RadioDisplayCard />, { status: makeDeviceStatus({ deviceStatus: FRAME }) });
    expect(screen.getByRole('region', { name: 'Radio display' })).toHaveTextContent('Not connected');
    expect(screen.getAllByRole('definition')[0]).toHaveTextContent('—');
  });

  it('connected: every reading, and the screenshot described by the radio state', () => {
    renderWithDevice(<RadioDisplayCard />, {
      status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }),
      control: connectedUsb({ screenshot: { autoScreenshot: true, screenshotSeq: 1, screenshot: 'data:image/bmp;base64,Qk0=', screenshotGallery: [{ data: 'x', timestamp: Date.UTC(2026, 8, 27, 12, 43, 5) }] } }),
    });
    expect(screen.getByRole('img', { name: /9\s580\.000 kHz, AM, 31M, signal 42 dBµV/ })).toBeInTheDocument();
    const readings = screen.getByRole('region', { name: 'Radio display' });
    expect(within(readings).getByText('9580 kHz')).toBeInTheDocument();
    expect(within(readings).getByText('Good')).toBeInTheDocument();
    // The capture time is a short note by the title, not a line of its own.
    expect(readings).toHaveTextContent('captured 12:43:05 UTC');
    expect(screen.getByRole('switch', { name: 'Auto-capture' })).toBeInTheDocument();
  });

  it('has exactly one live region, and Capture stays focusable while capturing', async () => {
    const control = connectedUsb({ screenshot: { screenshotLoading: true, screenshotProgress: 40960, screenshotAnnouncement: 'Screen capture started.' } });
    const seen = [];
    eventBus.on('screenshot', () => seen.push(true));
    const { user } = renderWithDevice(<RadioDisplayCard />, { status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }), control });
    const statuses = screen.getAllByRole('status');
    expect(statuses.filter(el => el.textContent === 'Screen capture started.')).toHaveLength(1);
    expect(screen.getByText('40 KB').closest('[role]')).toBeNull();
    const capture = screen.getByRole('button', { name: 'Capture' });
    expect(capture).not.toBeDisabled();
    expect(capture).toHaveAttribute('aria-disabled', 'true');
    await user.click(capture);
    expect(seen).toEqual([]);
  });
  it('on a phone the screen comes first, then the buttons, then an explained auto-capture switch', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderWithDevice(<RadioDisplayCard />, { status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }), control: connectedUsb() });
    const card = screen.getByRole('region', { name: 'Radio display' });
    const drawn = card.querySelector('figure');
    const capture = screen.getByRole('button', { name: 'Capture' });
    const auto = screen.getByRole('switch', { name: 'Auto-capture' });
    // Document order is reading and focus order: screen, Capture, switch.
    expect(drawn.compareDocumentPosition(capture) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(capture.compareDocumentPosition(auto) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(auto).toHaveAccessibleDescription('New screenshot after every change on the radio');
  });

  it('a capture in progress leaves the previous screenshot looking exactly as it did', () => {
    const shot = { autoScreenshot: true, screenshotSeq: 1, screenshot: 'data:image/bmp;base64,Qk0=', screenshotGallery: [{ data: 'x', timestamp: Date.UTC(2026, 8, 27, 12, 43, 5) }] };
    const status = makeDeviceStatus({ version: 241, deviceStatus: FRAME });
    const { rerender } = renderWithDevice(<RadioDisplayCard />, { status, control: connectedUsb({ screenshot: shot }) });
    const idle = screen.getByRole('img', { name: /Radio screen/ }).className;
    rerender(
      <DeviceContexts status={status} control={connectedUsb({ screenshot: { ...shot, screenshotLoading: true, screenshotProgress: 40960 } })}>
        <RadioDisplayCard />
      </DeviceContexts>,
    );
    expect(screen.getByRole('img', { name: /Radio screen/ }).className).toBe(idle);
  });

  describe('screenshot or imitation', () => {
    const SHOT = { screenshot: 'data:image/bmp;base64,Qk0=', screenshotGallery: [{ data: 'x', timestamp: Date.UTC(2026, 8, 27, 12, 43, 5) }] };
    const frame = patch => makeDeviceStatus({ version: 241, deviceStatus: { ...FRAME, ...patch } });
    const view = (shot, status) => (
      <DeviceContexts status={status} control={connectedUsb({ screenshot: { ...SHOT, ...shot } })}><RadioDisplayCard /></DeviceContexts>
    );
    const image = () => screen.queryByRole('img', { name: /Radio screen/ });
    const note = () => screen.getByRole('region', { name: 'Radio display' }).textContent.includes('captured');

    it('auto-capture on: the screenshot, with its capture time', () => {
      renderWithIntl(view({ ...SHOT, autoScreenshot: true, screenshotSeq: 1 }, frame({})));
      expect(image()).toBeInTheDocument();
      expect(note()).toBe(true);
    });

    it('auto-capture off: the imitation and no capture time, though an image exists', () => {
      renderWithIntl(view({ ...SHOT, screenshotSeq: 1 }, frame({})));
      expect(image()).toBeNull();
      expect(note()).toBe(false);
    });

    it('a manual capture shows until the radio changes, not for RSSI or SNR', () => {
      const { rerender } = renderWithIntl(view({ ...SHOT, screenshotSeq: 0 }, frame({})));
      expect(image()).toBeNull();
      rerender(view({ screenshotSeq: 1 }, frame({})));
      expect(image()).toBeInTheDocument();
      expect(note()).toBe(true);
      rerender(view({ screenshotSeq: 1 }, frame({ rssi: 12, snr: 3, voltage: '3.80' })));
      expect(image()).toBeInTheDocument();
      rerender(view({ screenshotSeq: 1 }, frame({ frequencyHz: 9590000, frequency: 9590 })));
      expect(image()).toBeNull();
      expect(note()).toBe(false);
      // Back to the old state: the image does not come back.
      rerender(view({ screenshotSeq: 1 }, frame({})));
      expect(image()).toBeNull();
    });

    it('a manual capture survives the card being mounted again (a trip to another page)', () => {
      const status = frame({});
      const first = renderWithIntl(view({ ...SHOT, screenshotSeq: 0 }, status));
      first.rerender(view({ screenshotSeq: 1 }, status));
      expect(image()).toBeInTheDocument();
      first.unmount();
      renderWithIntl(view({ screenshotSeq: 1 }, status));
      expect(image()).toBeInTheDocument();
    });

    it('switching auto-capture on shows the imitation until a newer capture lands; off removes the image', () => {
      const status = frame({});
      const { rerender } = renderWithIntl(view({ autoScreenshot: true, screenshotSeq: 1 }, status));
      expect(image()).toBeInTheDocument();
      rerender(view({ autoScreenshot: false, screenshotSeq: 1 }, status));
      expect(image()).toBeNull();
      rerender(view({ autoScreenshot: true, screenshotSeq: 1 }, status));
      expect(image()).toBeNull();
      rerender(view({ autoScreenshot: true, screenshotSeq: 2 }, status));
      expect(image()).toBeInTheDocument();
    });
  });
});

describe('TuneCard', () => {
  it('Enter tunes, and the frequency joins Recent', async () => {
    const control = connectedUsb({ tuning: { tuneInput: '9580', tuneUnit: 'kHz' } });
    const { user } = renderWithDevice(<TuneCard />, { status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }), control });
    const field = screen.getByRole('textbox', { name: 'Frequency' });
    expect(field).toHaveAttribute('inputmode', 'decimal');
    expect(field).toHaveAccessibleDescription(/Enter tunes/);
    field.focus();
    await user.keyboard('{Enter}');
    expect(control.tuning.handleTuneToFrequency).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(RECENT_TUNES_KEY))).toEqual([9580000]);
  });

  it('Tune with nothing typed is not a dead grey button: it sends you to the field', async () => {
    const control = connectedUsb({ tuning: { tuneInput: '' } });
    const { user } = renderWithDevice(<TuneCard />, { status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }), control });
    const tune = screen.getByRole('button', { name: 'Tune' });
    expect(tune).not.toBeDisabled();
    await user.click(tune);
    expect(control.tuning.handleTuneToFrequency).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Frequency' })).toHaveFocus();
  });

  it('recent frequencies (behind the history button) retune; Quick bands mark the band the radio is on', async () => {
    localStorage.setItem(RECENT_TUNES_KEY, JSON.stringify([6070000]));
    const control = connectedUsb();
    const { user } = renderWithDevice(<TuneCard />, { status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }), control });
    await user.click(screen.getByRole('button', { name: 'Recent' }));
    await user.click(screen.getByRole('button', { name: /6\s070\.000 kHz/ }));
    expect(control.tuning.tuneToFreqHz).toHaveBeenCalledWith(6070000);
    expect(screen.getByRole('button', { name: 'Switch to the 31 m band', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to the 49 m band', pressed: false })).toBeInTheDocument();
  });

  it('while tuning, Cancel replaces Tune', async () => {
    const control = connectedUsb({ tuning: { tuningInProgress: true, tuningStatus: 'Tuning to 9580 kHz…' } });
    const { user } = renderWithDevice(<TuneCard />, { control });
    expect(screen.getByRole('status')).toHaveTextContent('Tuning to 9580 kHz…');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(control.tuning.cancelTuning).toHaveBeenCalled();
  });

  it('a firmware that cannot tune says so where the field was', () => {
    renderWithDevice(<TuneCard />, { status: makeDeviceStatus({ deviceId: 'berndt' }) });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('region', { name: 'Tune' })).toHaveTextContent(/.+/);
  });
});

describe('ControlsCard', () => {
  it('official: the full set; steppers send their commands', async () => {
    const seen = [];
    eventBus.on('command', c => seen.push(c.command));
    const { user } = renderWithDevice(<ControlsCard />, { status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }), control: connectedUsb() });
    const band = screen.getByRole('group', { name: 'Band' });
    expect(within(band).getByText('31M')).toBeInTheDocument();
    await user.click(within(band).getByRole('button', { name: 'Next band' }));
    await user.click(screen.getByRole('button', { name: 'OK' }));
    expect(seen).toEqual(['nextBand', 'ok']);
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuetext', '35 of 63');
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('Berndt: hidden groups are explained, the memory hole is explained, and the gate is a timer', () => {
    Object.defineProperty(serialService, 'commandGapMs', { value: 5200, configurable: true });
    renderWithDevice(<ControlsCard />, { status: makeDeviceStatus({ deviceId: 'berndt' }), control: connectedUsb() });
    const card = screen.getByRole('region', { name: 'Controls' });
    expect(card).toHaveTextContent(/Some controls are hidden/);
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByRole('timer')).toBeInTheDocument();
    const extra = screen.getByRole('button', { name: 'Show station list' });
    expect(extra.getAttribute('aria-describedby').split(' ')).toContain(screen.getByRole('timer').id);
    expect(screen.getByRole('button', { name: 'Open Terminal' })).toBeInTheDocument();
    Object.defineProperty(serialService, 'commandGapMs', { value: 0, configurable: true });
  });
});

describe('IntroCard', () => {
  it('says what the app is, lists six things it does, and links onward', () => {
    renderWithDevice(<IntroCard />);
    const card = screen.getByRole('region', { name: 'What is ATS Mini Controller?' });
    expect(card).toHaveTextContent(/remote-controls the ATS Mini/);
    const features = within(card).getAllByRole('listitem').filter(li => !li.closest('nav'));
    expect(features).toHaveLength(6);
    const more = within(card).getByRole('navigation', { name: 'Learn more' });
    expect(within(more).getAllByRole('link').map(a => a.getAttribute('href'))).toEqual(['/en/guides', '/en/firmware', '/en/about']);
  });
});
