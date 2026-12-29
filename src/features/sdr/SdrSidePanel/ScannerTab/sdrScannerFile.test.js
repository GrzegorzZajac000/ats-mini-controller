/* Contract: the Scanner tab with a recording as the
 * source. A recording's capture never moves (the service plans one
 * window round the file's centre, or refuses `outsideRecording`), so the
 * plan line never says "the capture moves there at Start": it says the scan
 * stays inside the recording's band, the usable share round the centre
 * (144.616–145.384 MHz for 1.024 MS/s at 145.000 MHz), and names that band
 * when the range leaves it. A refused Start says what to do for both new
 * reasons, `outsideRecording` (the band, in the page's decimal) and `speed`
 * (a scan needs 1× playback), never "The scan did not start.". */
import { screen, waitFor } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sdrFormatter } from '@/functions/sdrFormat';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../../tests/utils/contexts';
import { fileSession, keepService } from '../../../../../tests/unit/helpers/sdrFileUi';
import { SdrProvider } from '../../SdrProvider/SdrProvider';
import SdrSidePanel from '../SdrSidePanel';
import { recordingScanBand } from './ScanForm';
import { resetScannerView, startErrorText } from './ScannerTab';

function Panel() {
  const [tab, setTab] = useState('scanner');
  return <SdrSidePanel tab={tab} onTabChange={setTab} onCollapse={() => {}} />;
}
const renderPanel = () => renderWithDevice(<Panel />, { wrapper: SdrProvider });

const range = (fromHz, toHz, stepHz = 12_500) => {
  sdrService.settings = { ...sdrService.settings, scanner: { ...sdrService.settings.scanner, source: 'range', fromHz, toHz, stepHz, lockouts: [] } };
};

describe('the Scanner tab in a file session', () => {
  let restore;
  let savedScanner;
  beforeEach(() => {
    resetScannerView();
    restore = keepService(sdrService);
    savedScanner = sdrService.settings.scanner;
  });
  afterEach(() => {
    restore();
    sdrService.settings = { ...sdrService.settings, scanner: savedScanner };
    vi.restoreAllMocks();
  });

  it('the band a recording scans: the usable share round its centre, null for a stick', () => {
    fileSession(sdrService);
    expect(recordingScanBand(sdrService)).toEqual({ fromHz: 144_616_000, toHz: 145_384_000 });
    restore();
    restore = keepService(sdrService);
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    expect(recordingScanBand(sdrService)).toBeNull();
  });

  it('the plan line says the scan stays inside the recording\'s band, never that the capture moves', () => {
    fileSession(sdrService);
    // 145.000 MHz is the file's centre and a channel of this range: a stick
    // would move its capture off DC (positive control below).
    range(144_700_000, 145_350_000);
    renderPanel();
    expect(screen.getByText('53 channels · the scan stays inside the recording\'s band (144.616–145.384 MHz)')).toBeInTheDocument();
    expect(screen.queryByText(/the capture moves there/)).not.toBeInTheDocument();
  });

  it('a range past the band: the plan line names the band', () => {
    fileSession(sdrService);
    range(144_000_000, 145_000_000);
    renderPanel();
    expect(screen.getByText('Keep the scan inside the recording\'s band: 144.616–145.384 MHz.')).toBeInTheDocument();
  });

  it('positive control: the same range on a stick centred on 145.000 MHz moves the capture', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, captureCenterHz: 145_000_000 });
    sdrService.settings = { ...sdrService.settings, sampleRate: 1_024_000, decimation: 1 };
    range(144_700_000, 145_350_000);
    renderPanel();
    expect(screen.getByText('53 channels · one window: the capture moves there at Start.')).toBeInTheDocument();
  });

  it.each([
    [{ reason: 'outsideRecording' }, 'This scan reaches outside the recording: keep it inside 144.616–145.384 MHz.'],
    [{ reason: 'speed' }, 'Set the playback speed to 1× first: a scan needs real time.'],
  ])('a %o refusal says what to do', async (refusal, message) => {
    fileSession(sdrService);
    vi.spyOn(sdrService, 'startScan').mockResolvedValue({ ok: false, ...refusal });
    const { control, user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Start scan' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(message, 'warning', 6000, null, { live: 'polite' }));
  });

  it.each([
    ['en', 'This scan reaches outside the recording: keep it inside 144.616–145.384 MHz.'],
    ['pl', 'To skanowanie wychodzi poza nagranie: trzymaj je w paśmie 144,616–145,384 MHz.'],
    ['de', 'Dieser Scan reicht über die Aufnahme hinaus: Bleibe im Bereich 144,616–145,384 MHz.'],
    ['it', 'Questa scansione esce dalla registrazione: restringila a 144,616–145,384 MHz.'],
  ])('%s: the band in the page\'s decimal', async (locale, expected) => {
    const messages = (await import(`@/i18n/messages/${locale}/SdrScanner.json`)).default;
    const t = createTranslator({ locale, messages: { SdrScanner: messages }, namespace: 'SdrScanner' });
    const band = { fromHz: 144_616_000, toHz: 145_384_000 };
    expect(startErrorText(t, { ok: false, reason: 'outsideRecording' }, 'A', sdrFormatter(locale), band)).toBe(expected);
  });

  it('without a band (no recording to name) outsideRecording falls back to the plain refusal', async () => {
    const messages = (await import('@/i18n/messages/en/SdrScanner.json')).default;
    const t = createTranslator({ locale: 'en', messages: { SdrScanner: messages }, namespace: 'SdrScanner' });
    expect(startErrorText(t, { ok: false, reason: 'outsideRecording' }, 'A', sdrFormatter('en'), null)).toBe('The scan did not start.');
  });
});
