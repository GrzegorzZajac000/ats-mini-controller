import { act, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import messagesDe from '@/i18n/messages/de/index.js';
import messagesDeSdr from '@/i18n/messages/de/sdr.js';
import sdrService, { SCAN_IDLE, SDR_STATUS } from '@/sdr/SdrService';
import EventsBody from '@/features/sdr/SdrCenterColumn/EventsBody';
import SignalsTable from '@/features/sdr/SdrCenterColumn/SignalsTable';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import CalibrateDialog from '@/features/sdr/SdrSettingsRail/CalibrateDialog';
import HitsList from '@/features/sdr/SdrSidePanel/ScannerTab/HitsList';
import LockoutList from '@/features/sdr/SdrSidePanel/ScannerTab/LockoutList';
import HoldingCard from '@/features/sdr/SdrSidePanel/ScannerTab/HoldingCard';
import FullscreenHeader from '@/features/sdr/SdrSpectrum/FullscreenHeader';
import SdrStatusBar from '@/features/sdr/SdrStatusBar/SdrStatusBar';
import { addWaterfallMarks, clearWaterfallMarks } from '@/features/sdr/waterfallMarks';
import { renderWithDevice } from '../utils/contexts';

// A screen reader reads "145.500.000 MHz" badly in every
// language (145 million MHz), so every accessible name that carries a
// frequency says it in the readout valuetext's form: "145.500 MHz" in
// English, "145,500 MHz" in Polish, German and Italian. Text drawn as a
// readout keeps its digit groups.

const deMessages = { ...messagesDe, ...messagesDeSdr };
function German({ children }) {
  return (
    <SdrProvider>
      <NextIntlClientProvider locale="de" messages={deMessages} timeZone="UTC">{children}</NextIntlClientProvider>
    </SdrProvider>
  );
}
const render = (ui, locale) => renderWithDevice(ui, { wrapper: locale === 'de' ? German : SdrProvider });

const SIGNAL = { key: 's1', freqHz: 145_500_000, db: -50, widthHz: 12_500 };

describe('accessible names say a frequency in MHz, never in digit groups', () => {
  const savedHits = sdrService.scanHits;
  const savedScanner = sdrService.settings.scanner;
  afterEach(() => {
    act(() => clearWaterfallMarks());
    sdrService.scanHits = savedHits;
    sdrService.settings.scanner = savedScanner;
  });

  it.each([
    ['en', 'Tune to 145.500 MHz'],
    ['de', 'Auf 145,500 MHz abstimmen'],
  ])('should name a Signals cell in %s %j while it draws 145.500.000', (locale, name) => {
    render(<SignalsTable signals={[SIGNAL]} />, locale);
    const cell = screen.getByRole('gridcell', { name });
    expect(cell).toHaveTextContent('145.500.000');
  });

  it.each([
    ['en', 'Tune to 145.500 MHz'],
    ['de', 'Auf 145,500 MHz abstimmen'],
  ])('should name an Events cell in %s %j while it draws 145.500.000', (locale, name) => {
    const now = Date.now();
    act(() => { addWaterfallMarks([{ source: 'burst', freqHz: 145_500_000, widthHz: 12_500, startMs: now - 2000, endMs: now - 1000 }]); });
    render(<EventsBody />, locale);
    const cell = screen.getByRole('gridcell', { name });
    expect(cell).toHaveTextContent('145.500.000');
  });

  it.each([
    ['en', 'Save 145.500 MHz as a bookmark'],
    ['de', '145,500 MHz als Lesezeichen speichern'],
  ])('should name a hit\'s Save in %s %j', (locale, name) => {
    sdrService.scanHits = [{ id: 'h1', at: '2026-10-16T05:00:00.000Z', key: '145500000', freqHz: 145_500_000, dbfs: -40, label: null, bookmarkId: null }];
    render(<HitsList onSave={() => {}} />, locale);
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.getByRole('list')).toHaveTextContent('145.500.000');
  });

  it.each([
    ['en', 'Unlock 145.500 MHz'],
    ['de', '145,500 MHz wieder zulassen'],
  ])('should name a lockout\'s Unlock in %s %j', async (locale, name) => {
    sdrService.settings.scanner = { ...savedScanner, lockouts: ['145500000'] };
    const { user } = render(<LockoutList onEmptied={() => {}} />, locale);
    await user.click(screen.getByRole('button', { name: /·/ }));
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });
});

describe('Calibrate\'s peak readout', () => {
  const FFT = 8192;
  const RATE = 2_400_000;
  const CENTER = 169_650_000;
  const savedSettings = { ...sdrService.settings };
  afterEach(() => { sdrService.settings = { ...savedSettings }; });

  it('should draw the digit groups for the eye and say MHz with every Hz to a screen reader', async () => {
    const { user } = render(<CalibrateDialog open onClose={() => {}} />, 'en');
    const db = new Float32Array(FFT).fill(-110);
    const cBin = (140 * FFT) / RATE + FFT / 2;
    for (let b = Math.floor(cBin) - 12; b <= Math.ceil(cBin) + 12; b++) db[b] = -110 + 60 * Math.exp(-(((b - cBin) / 3) ** 2));
    act(() => { eventBus.emit('sdrSpectrum', { db, sampleRate: RATE, centerHz: CENTER, fftSize: FFT }); });
    await user.click(await screen.findByRole('button', { name: 'Measure' }));
    const value = screen.getByText('PEAK').closest('div').querySelector('dd');
    const drawn = within(value).getByText(/^169\.650\.\d{3} MHz$/);
    expect(drawn).toHaveAttribute('aria-hidden', 'true');
    expect(within(value).getByText(/^169\.65\d{0,4} MHz$/)).not.toHaveAttribute('aria-hidden');
  });
});

// A drawn readout followed by "MHz" ("145.500.000 MHz")
// is read as 145 million MHz too: the drawn digits are hidden from screen
// readers and a visually hidden twin says the MHz form. Off-raster channels
// (6.25 kHz, 100 Hz steps) keep every Hz in names, so two never sound alike.
const hiddenFromAt = el => el.closest('[aria-hidden="true"]') !== null;

describe('drawn readouts have a spoken MHz twin', () => {
  const savedStatus = sdrService.status;
  const savedFreq = sdrService.getActiveVfo().freqHz;
  const savedHits = sdrService.scanHits;
  const savedScanner = sdrService.settings.scanner;
  afterEach(() => {
    act(() => {
      sdrService.status = savedStatus;
      sdrService.getActiveVfo().freqHz = savedFreq;
      eventBus.emit('sdrStatus', sdrService.snapshotStatus());
    });
    sdrService.scan = SCAN_IDLE;
    sdrService.scanHits = savedHits;
    sdrService.settings.scanner = savedScanner;
  });
  const running = () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.getActiveVfo().freqHz = 145_500_000;
  };

  it.each([['en', '145.500 MHz'], ['de', '145,500 MHz']])('should give the strip frequency a spoken twin in %s (%j)', (locale, spoken) => {
    running();
    render(<SdrStatusBar />, locale);
    const bar = screen.getByTestId('sdr-status-bar');
    expect(hiddenFromAt(within(bar).getByText('145.500.000'))).toBe(true);
    expect(hiddenFromAt(within(bar).getByText(spoken))).toBe(false);
  });

  it.each([['en', '145.500 MHz'], ['de', '145,500 MHz']])('should give the fullscreen header a spoken twin in %s (%j)', (locale, spoken) => {
    running();
    render(<FullscreenHeader />, locale);
    const header = screen.getByTestId('sdr-fullscreen-header');
    expect(hiddenFromAt(within(header).getByText('145.500.000'))).toBe(true);
    expect(hiddenFromAt(within(header).getByText(spoken))).toBe(false);
  });

  const HOLD = { key: '145506250', freqHz: 145_506_250, dbfs: -58, resumeInMs: 2000 };
  const publish = snapshot => act(() => sdrService.onScanState(Object.freeze({
    ...SCAN_IDLE, channels: 161, windows: 1, vfoId: 'A', fromHz: 144_000_000, toHz: 146_000_000, stepHz: 6_250, ...snapshot,
  })));

  it.each([
    ['en', 'holding', 'Holding on 145.506.250 · −58 dBFS', 'Holding on 145.50625 MHz · −58 dBFS'],
    ['de', 'holding', 'Hält bei 145.506.250 · −58 dBFS', 'Hält bei 145,50625 MHz · −58 dBFS'],
    ['en', 'paused', 'Paused on 145.506.250', 'Paused on 145.50625 MHz'],
  ])('should say the scanner card line in MHz (%s, %s)', (locale, state, drawn, spoken) => {
    running();
    render(<HoldingCard />, locale);
    publish({ state, hold: HOLD });
    expect(hiddenFromAt(screen.getByText(drawn))).toBe(true);
    expect(hiddenFromAt(screen.getByText(spoken))).toBe(false);
  });

  it('should keep every Hz of an off-raster hit and lockout in their names', async () => {
    sdrService.scanHits = [{ id: 'h1', at: '2026-10-16T05:00:00.000Z', key: '446006250', freqHz: 446_006_250, dbfs: -40, label: null, bookmarkId: null }];
    sdrService.settings.scanner = { ...savedScanner, lockouts: ['145506250'] };
    render(<HitsList onSave={() => {}} />, 'en');
    expect(screen.getByRole('button', { name: 'Save 446.00625 MHz as a bookmark' })).toBeInTheDocument();
    const { user } = render(<LockoutList onEmptied={() => {}} />, 'en');
    await user.click(screen.getByRole('button', { name: /Locked out/ }));
    expect(screen.getByRole('button', { name: 'Unlock 145.50625 MHz' })).toBeInTheDocument();
  });
});
