import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFrictionTracker } from '@/analytics/frictionTracker';
import { startAnalytics } from '@/analytics/track';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import cockpitMessages from '@/i18n/messages/en/CockpitMode.json';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import Cockpit from './Cockpit/Cockpit';
import GalleryDialog from './GalleryDialog/GalleryDialog';
import SpectrumPlot from './ScannerDialog/SpectrumPlot';

// What the rage_click tracker learns from the overlays' markup, driven
// through the real tracker with real clicks: the cockpit's volume steps are
// pressed fast on purpose, its big frequency and the gallery's images are
// surfaces people may click expecting something, and the scanner plot tunes
// on every click while it can (and ignores clicks while it cannot).

const FRAME = {
  version: 238, frequencyHz: 9580000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k',
  agcIdx: 0, volume: 35, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02', tuningCapacitor: 0,
};
const connected = () => makeDeviceControl({ serial: { connected: true, transport: 'usb', baudRate: 115200 } });
const live = () => makeDeviceStatus({ version: 238, deviceStatus: FRAME });

const rages = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'rage_click').map(a => a[2]);
const mash = el => { for (let i = 0; i < 3; i += 1) fireEvent.click(el, { detail: 1 }); };
let stop;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
  saveChoice({ analytics: true }); startAnalytics();
  stop = startFrictionTracker();
});
afterEach(() => { stop?.(); stop = undefined; });

describe('Cockpit', () => {
  it('volume steps are repeatable; the frequency and a stepper value are named surfaces in the cockpit', () => {
    renderWithDevice(<Cockpit open onClose={vi.fn()} />, { status: live(), control: connected() });
    const cockpit = screen.getByRole('dialog', { name: 'Cockpit' });
    for (const name of [cockpitMessages.volumeUp, cockpitMessages.volumeDown]) {
      const button = within(cockpit).getByRole('button', { name });
      expect(button).toHaveAttribute('data-repeatable');
      mash(button);
    }
    mash(within(cockpit).getByRole('button', { name: 'Next band' }));
    expect(rages()).toEqual([]);
    mash(within(cockpit).getByText(/^9\s580\.000$/));
    mash(within(within(cockpit).getByRole('group', { name: 'Band' })).getByText('31M'));
    expect(rages()).toEqual([
      { target: 'cockpit-frequency', area: 'cockpit' },
      { target: 'stepper', area: 'cockpit' },
    ]);
  });
});

describe('scanner plot', () => {
  const plot = clickable => (
    <SpectrumPlot data={[{ freqHz: 9580000, rssi: 30 }]} markers={[]} clickable={clickable} label="Spectrum" onTuneIndex={vi.fn()} onTuneMarker={vi.fn()} />
  );

  it('clicks that tune are use; clicks it ignores while scanning are a rage on the plot', () => {
    const { rerender } = render(plot(true));
    const canvas = screen.getByRole('img', { name: 'Spectrum' });
    mash(canvas);
    expect(rages()).toEqual([]);
    rerender(plot(false));
    expect(canvas).not.toHaveAttribute('data-repeatable');
    mash(canvas);
    expect(rages()).toEqual([{ target: 'scanner-spectrum' }]);
  });
});

describe('gallery', () => {
  it('an image is a named surface in the gallery; its buttons keep their own names', () => {
    const shots = [{ data: 'data:image/bmp;base64,AA==', timestamp: Date.UTC(2026, 8, 27, 18, 40, 51) }];
    renderWithDevice(<GalleryDialog open onClose={vi.fn()} screenshots={shots} onRemove={vi.fn()} onClear={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Screenshot gallery' });
    mash(within(dialog).getByRole('img'));
    mash(within(dialog).getByRole('button', { name: /^Download screenshot/ }));
    expect(rages()).toEqual([
      { target: 'gallery-image', area: 'gallery' },
      { target: 'button', area: 'gallery' },
    ]);
  });
});
