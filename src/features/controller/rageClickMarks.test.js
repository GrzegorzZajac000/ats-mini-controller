import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFrictionTracker } from '@/analytics/frictionTracker';
import { startAnalytics } from '@/analytics/track';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { usePathname } from '@/i18n/navigation';
import pipMessages from '@/i18n/messages/en/PipControls.json';
import { resetRadioDockStore } from '@/shell/radioDockStore';
import { setMedia } from '../../../tests/setup/browserStubs';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import ControlsCard from './ControlsCard/ControlsCard';
import MemorySlotRow from './MemorySlotRow/MemorySlotRow';
import RadioDisplayCard from './RadioDisplayCard/RadioDisplayCard';
import RadioDock from './RadioDock/RadioDock';
import StationRow from './StationRow/StationRow';
import TuneCard from './TuneCard/TuneCard';

// What the rage_click tracker learns from the controller's markup: the part
// of the page (data-track-area), the surfaces people may click expecting
// something (data-track), and the steppers people press fast on purpose
// (data-repeatable). Driven through the real tracker with real clicks.

const FRAME = {
  version: 238, frequencyHz: 9580000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k',
  agcIdx: 0, volume: 35, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02', tuningCapacitor: 0,
};
const SLOTS = [{ slotNumber: 1, band: '31M', frequency: 9580000, mode: 'AM' }];
const status = () => makeDeviceStatus({ version: 238, deviceStatus: FRAME });
const connected = (extra = {}) => makeDeviceControl({
  serial: { connected: true, transport: 'usb', baudRate: 115200 },
  memory: { memorySlots: SLOTS, recallSlot: vi.fn(async () => true) },
  ...extra,
});

const rages = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'rage_click').map(a => a[2]);
// Three pointer clicks (detail 1) on one element inside a second.
const mash = el => { for (let i = 0; i < 3; i += 1) fireEvent.click(el, { detail: 1 }); };
const areaOf = el => el.closest('[data-track-area]')?.getAttribute('data-track-area') ?? null;
let stop;

beforeAll(() => vi.importActual('./RadioDock/ActiveDock'));
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
  saveChoice({ analytics: true }); startAnalytics();
  stop = startFrictionTracker();
  vi.mocked(usePathname).mockReturnValue('/guides');
});
afterEach(() => {
  stop?.(); stop = undefined;
  resetRadioDockStore();
  document.documentElement.removeAttribute('data-radio-dock');
});

describe('radio dock', () => {
  it('rail (tablet): volume steps are repeatable, a dead click on the frequency is a dock rage', async () => {
    renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    const aside = await screen.findByRole('complementary', { name: 'Radio' });
    const up = within(aside).getByRole('button', { name: pipMessages.volumeUp });
    const down = within(aside).getByRole('button', { name: pipMessages.volumeDown });
    for (const button of [up, down]) {
      expect(button).toHaveAttribute('data-repeatable');
      mash(button);
    }
    expect(rages()).toEqual([]);
    mash(within(aside).getByText('9580'));
    expect(rages()).toEqual([{ target: 'span', area: 'dock' }]);
  });

  describe('phone', () => {
    beforeEach(() => setMedia({ [MOBILE_QUERY]: true }));

    it('the mini bar\'s volume steps are repeatable, and everything in the sheet is in the dock', async () => {
      const { user } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
      const bar = await screen.findByRole('region', { name: 'Radio' });
      expect(areaOf(bar)).toBe('dock');
      for (const name of [pipMessages.volumeUp, pipMessages.volumeDown]) {
        const button = within(bar).getByRole('button', { name });
        expect(button).toHaveAttribute('data-repeatable');
        mash(button);
      }
      expect(rages()).toEqual([]);
      await user.click(within(bar).getByRole('button', { name: /Open the radio panel/ }));
      const sheet = screen.getByRole('dialog', { name: 'Radio' });
      for (const el of [
        within(sheet).getByRole('textbox', { name: 'Frequency' }),
        within(sheet).getByRole('region', { name: 'Now playing' }),
        within(sheet).getByRole('group', { name: 'Band' }),
        within(sheet).getByRole('link', { name: 'Open controller' }),
      ]) expect(areaOf(el)).toBe('dock');
    });
  });
});

describe('controller cards', () => {
  it('controls: the stepper value is a named surface, its buttons keep their own name and stay repeatable', () => {
    renderWithDevice(<ControlsCard />, { status: status(), control: connected() });
    const band = screen.getByRole('group', { name: 'Band' });
    mash(within(band).getByRole('button', { name: 'Next band' }));
    expect(rages()).toEqual([]);
    mash(within(band).getByText('31M'));
    expect(rages()).toEqual([{ target: 'stepper', area: 'controls' }]);
  });

  it('display: the screen is a named surface; Capture pressed during a capture is a refused press', () => {
    const control = connected({ screenshot: { screenshotLoading: true, screenshotProgress: 0 } });
    renderWithDevice(<RadioDisplayCard />, { status: status(), control });
    const card = screen.getByRole('region', { name: 'Radio display' });
    mash(card.querySelector('figure'));
    mash(within(card).getByRole('button', { name: 'Capture' }));
    expect(rages()).toEqual([
      { target: 'radio-screen', area: 'display' },
      { target: 'capture', state: 'disabled', area: 'display' },
    ]);
  });

  it('display: the readouts are a named surface', () => {
    renderWithDevice(<RadioDisplayCard />, { status: status(), control: connected() });
    mash(screen.getAllByRole('definition')[0]);
    expect(rages()).toEqual([{ target: 'readouts', area: 'display' }]);
  });

  it('tune: its own area on the controller, the dock\'s inside the dock', () => {
    const { unmount } = renderWithDevice(<TuneCard />, { status: status(), control: connected() });
    expect(areaOf(screen.getByRole('textbox', { name: 'Frequency' }))).toBe('tune');
    unmount();
    renderWithDevice(<TuneCard variant="dock" />, { status: status(), control: connected() });
    expect(areaOf(screen.getByRole('textbox', { name: 'Frequency' }))).toBe('dock');
  });

  it('memory and station rows: the text is a named surface, the row\'s buttons are not renamed', () => {
    const onTune = vi.fn();
    renderWithIntl(
      <>
        <ul><MemorySlotRow number={1} slot={SLOTS[0]} name="" canTune canEdit onTune={onTune} onEdit={vi.fn()} /></ul>
        <StationRow freq="9580" unit="kHz" name="SP9XYZ Radio" meta="0700–0800" tuneLabel="Tune to SP9XYZ Radio" canTune onTune={onTune} />
      </>,
    );
    const memoryRow = screen.getAllByRole('listitem')[0];
    mash(within(memoryRow).getByText('01'));
    mash(screen.getByText('SP9XYZ Radio'));
    mash(screen.getByRole('button', { name: 'Tune to SP9XYZ Radio' }));
    expect(rages()).toEqual([{ target: 'memory-row' }, { target: 'station-row' }, { target: 'button' }]);
    expect(JSON.stringify(window.dataLayer)).not.toMatch(/SP9XYZ/);
  });
});
