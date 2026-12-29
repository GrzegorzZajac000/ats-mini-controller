/* Contract: the Scanner tab: the plan form, one
 * Start ↔ Pause/Resume button and Stop, the holding card, hits, lockouts
 * and Activity; the workspace announces scan transitions once and toasts
 * the service's stop reasons. The scan state is driven through the
 * service's own publishers (onScanState / onScanHits / onScanActivity),
 * which only publish while no scan run exists. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Profiler, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SCAN_IDLE, SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../../tests/utils/contexts';
import { SdrProvider } from '../../SdrProvider/SdrProvider';
import SdrWorkspace from '../../SdrWorkspace/SdrWorkspace';
import SdrSidePanel from '../SdrSidePanel';
import HoldingCard from './HoldingCard';
import ScanForm from './ScanForm';
import { resetScannerView } from './ScannerTab';

const SCANNING = { ...SCAN_IDLE, state: 'sweeping', channels: 161, windows: 1, sweep: 3, sweepMs: 4200, progress: 0.4, vfoId: 'A', fromHz: 144_000_000, toHz: 146_000_000, stepHz: 12_500 };
const HOLDING = { ...SCANNING, state: 'holding', hold: { key: '145625000', freqHz: 145_625_000, dbfs: -58, resumeInMs: 2000 } };

// With no scan run, onScanState carries the span and the threshold note over
// from the scan before (a run would set them): seed them, then publish.
const publish = snapshot => act(() => {
  sdrService.scan = Object.freeze({
    ...sdrService.scan,
    ...(snapshot.fromHz ? { fromHz: snapshot.fromHz, toHz: snapshot.toHz, stepHz: snapshot.stepHz } : null),
    thresholdNote: snapshot.thresholdNote ?? null,
  });
  sdrService.onScanState(Object.freeze({ ...SCAN_IDLE, ...snapshot }));
});

function Panel({ initialTab = 'scanner' }) {
  const [tab, setTab] = useState(initialTab);
  return <SdrSidePanel tab={tab} onTabChange={setTab} onCollapse={() => {}} />;
}
const renderPanel = () => renderWithDevice(<Panel />, { wrapper: SdrProvider });

describe('the Scanner tab', () => {
  const saved = {
    status: sdrService.status,
    error: sdrService.error,
    captureCenterHz: sdrService.captureCenterHz,
    settings: { ...sdrService.settings },
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
  };
  beforeEach(() => {
    resetScannerView();
    sdrService.settings = { ...sdrService.settings, scanner: { ...sdrService.settings.scanner, lockouts: [] } };
  });
  afterEach(() => {
    Object.assign(sdrService, { status: saved.status, error: saved.error, captureCenterHz: saved.captureCenterHz, settings: { ...saved.settings } });
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.scan = SCAN_IDLE;
    sdrService.scanStatus = Object.freeze({ state: 'idle', vfoId: null, holdFreqHz: null, hops: false, fromHz: null, toHz: null, stepHz: null, thresholdNote: null });
    sdrService.scanHits = Object.freeze([]);
    sdrService.activity = Object.freeze({ since: null, elapsedMs: 0, rows: Object.freeze([]) });
    vi.restoreAllMocks();
  });

  const running = () => Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });

  it('without a stick Start is unavailable, says why, and a press starts nothing', async () => {
    const start = vi.spyOn(sdrService, 'startScan');
    const { user } = renderPanel();
    const button = screen.getByRole('button', { name: 'Start scan' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription('Connect the receiver first');
    await user.click(button);
    expect(start).not.toHaveBeenCalled();
  });

  it('Start runs startScan; a refusal is a polite toast with its reason', async () => {
    running();
    const start = vi.spyOn(sdrService, 'startScan').mockResolvedValue({ ok: false, reason: 'empty' });
    const { control, user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Start scan' }));
    expect(start).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Nothing to scan: the range, the group or the list is empty.', 'warning', 6000, null, { live: 'polite' },
    ));
  });

  it('while Start waits for its answer it is busy, still focused, and a second press starts nothing', async () => {
    running();
    let answer;
    const start = vi.spyOn(sdrService, 'startScan').mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const { control, user } = renderPanel();
    const button = screen.getByRole('button', { name: 'Start scan' });
    await user.click(button);
    expect(start).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveFocus();
    await user.click(button);
    expect(start).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ok: false, reason: 'notAnswering' }));
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).toHaveFocus();
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'The stick stopped answering. Unplug it and connect again.', 'warning', 6000, null, { live: 'polite' },
    );
  });

  it.each([
    [{ reason: 'stepTooFine', suggestRate: 1_200_000 }, 'The step is too fine at this sample rate: use 1.2 MS/s.'],
    [{ reason: 'stepTooFine', suggestRate: null }, 'The step is too fine at this sample rate: use a wider step.'],
    [{ reason: 'untunable', freqHz: 24_000_000 }, 'The stick cannot tune 24.000 MHz with its input as set: check the HF setting in Source, or start the range higher.'],
    // A hop the stick never answered holds the control lock.
    [{ reason: 'notAnswering' }, 'The stick stopped answering. Unplug it and connect again.'],
    [{ reason: 'somethingNew' }, 'The scan did not start.'],
  ])('a %o refusal says what to do', async (refusal, message) => {
    running();
    vi.spyOn(sdrService, 'startScan').mockResolvedValue({ ok: false, ...refusal });
    const { control, user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Start scan' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(message, 'warning', 6000, null, { live: 'polite' }));
  });

  it('the plan line: 144.2–145.8 fits the capture, moves it once, or names its windows', () => {
    // 144.2–145.8 MHz (1.6125 MHz) fits the measured 0.75 of 2.4 MS/s
    // (1.8 MHz); the full 2 m band (2.0125 MHz) does not.
    sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000, decimation: 1, scanner: { ...sdrService.settings.scanner, source: 'range', fromHz: 144_200_000, toHz: 145_800_000, stepHz: 12_500 } };
    // Between two channels: none on DC, so the capture as it is holds them all.
    sdrService.captureCenterHz = 145_006_250;
    const { unmount } = renderPanel();
    expect(screen.getByText('129 channels · inside the capture')).toBeInTheDocument();
    unmount();
    // On 145.000 MHz a channel sits on DC: the plan moves the capture once.
    sdrService.captureCenterHz = 145_000_000;
    renderPanel();
    expect(screen.getByText('129 channels · one window: the capture moves there at Start.')).toBeInTheDocument();
    act(() => { sdrService.setScannerOption('fromHz', 144_000_000); sdrService.setScannerOption('toHz', 146_000_000); });
    expect(screen.getByText(/^161 channels · 2 windows: the receiver retunes/)).toBeInTheDocument();
  });

  it('a From that is not a frequency keeps the old value and says why', async () => {
    const { user } = renderPanel();
    const from = screen.getByRole('textbox', { name: 'From' });
    const before = from.value;
    await user.clear(from);
    await user.type(from, 'abc{Enter}');
    expect(from).toHaveValue('abc');
    expect(from).toHaveAttribute('aria-invalid', 'true');
    expect(from).toHaveAccessibleDescription('Not a frequency: type MHz, e.g. 144 or 144.0125.');
    expect(sdrService.settings.scanner.fromHz).toBe(saved.settings.scanner.fromHz);
    await user.clear(from);
    await user.type(from, '144.5{Enter}');
    expect(sdrService.settings.scanner.fromHz).toBe(144_500_000);
    expect(from).toHaveValue('144.500');
    expect(before).not.toBe('');
  });

  it('while a scan runs the plan fields are unavailable with the reason; the others still apply', async () => {
    running();
    const { user } = renderPanel();
    publish(SCANNING);
    const from = screen.getByRole('textbox', { name: 'From' });
    expect(from).toHaveAttribute('aria-disabled', 'true');
    expect(from).toHaveAttribute('readonly');
    expect(from).toHaveAccessibleDescription('Stop the scan to change what it scans.');
    expect(screen.getByText('Stop the scan to change what it scans.')).toBeVisible();
    const dwell = screen.getByRole('combobox', { name: 'Dwell' });
    expect(dwell).not.toHaveAttribute('aria-disabled');
    const set = vi.spyOn(sdrService, 'setScannerOption');
    await user.selectOptions(dwell, '500');
    expect(set).toHaveBeenCalledWith('dwellMs', 500);
  });

  it('holding: the card says where, Skip and Lock out act and keep focus', async () => {
    running();
    const skip = vi.spyOn(sdrService, 'skipScan').mockReturnValue(true);
    const lock = vi.spyOn(sdrService, 'lockOutScan').mockReturnValue('145625000');
    const { user } = renderPanel();
    publish(HOLDING);
    expect(screen.getByText('Holding on 145.625.000 · −58 dBFS')).toBeInTheDocument();
    expect(screen.getByText('resumes in 2 s')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Sweep progress' })).toBeInTheDocument();
    const skipButton = screen.getByRole('button', { name: 'Skip' });
    await user.click(skipButton);
    expect(skip).toHaveBeenCalledTimes(1);
    publish(SCANNING);
    expect(skipButton).toHaveFocus();
    expect(skipButton).toHaveAttribute('aria-disabled', 'true');
    expect(skipButton).toHaveAccessibleDescription('Skip and Lock out work while the scanner holds a channel.');
    publish(HOLDING);
    const lockButton = screen.getByRole('button', { name: 'Lock out' });
    await user.click(lockButton);
    expect(lock).toHaveBeenCalledTimes(1);
    publish(SCANNING);
    expect(lockButton).toHaveFocus();
  });

  it('Start is one button that changes face; Stop puts focus back on it', async () => {
    running();
    const pause = vi.spyOn(sdrService, 'pauseScan').mockReturnValue(true);
    const stop = vi.spyOn(sdrService, 'stopScan').mockReturnValue(true);
    const { user } = renderPanel();
    const main = screen.getByRole('button', { name: 'Start scan' });
    publish(SCANNING);
    expect(main).toHaveAccessibleName('Pause');
    await user.click(main);
    expect(pause).toHaveBeenCalledTimes(1);
    publish({ ...HOLDING, state: 'paused' });
    expect(main).toHaveAccessibleName('Resume');
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledTimes(1);
    publish({ ...SCAN_IDLE, reason: 'user' });
    expect(main).toHaveAccessibleName('Start scan');
    expect(main).toHaveFocus();
  });

  it('a scan that stops by itself while focus is on Stop leaves focus on Start, never <body>', () => {
    running();
    renderPanel();
    publish(SCANNING);
    const stop = screen.getByRole('button', { name: 'Stop' });
    act(() => stop.focus());
    publish({ ...SCAN_IDLE, reason: 'tuned' });
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start scan' })).toHaveFocus();
  });

  it('focus that left for <body> by itself is not pulled back when the scan ends later', () => {
    running();
    renderPanel();
    publish(HOLDING);
    const skip = screen.getByRole('button', { name: 'Skip' });
    act(() => skip.focus());
    // In a browser the page keeps its focus when an element blurs to <body>
    // (jsdom reports none during the blur).
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => skip.blur());
    publish({ ...SCAN_IDLE, reason: 'tuned' });
    expect(document.activeElement).toBe(document.body);
  });

  it('a scan that stops while the window is in the background still puts focus on Start for the return', () => {
    running();
    renderPanel();
    publish(HOLDING);
    const skip = screen.getByRole('button', { name: 'Skip' });
    act(() => skip.focus());
    // Switching apps: the focused element blurs with no relatedTarget, and the page has no focus.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    act(() => skip.blur());
    publish({ ...SCAN_IDLE, reason: 'tuned' });
    expect(screen.getByRole('button', { name: 'Start scan' })).toHaveFocus();
  });

  it('a scan that stops by itself while focus is on Skip leaves focus on Start, never <body>', () => {
    running();
    renderPanel();
    publish(HOLDING);
    const skip = screen.getByRole('button', { name: 'Skip' });
    act(() => skip.focus());
    publish({ ...SCAN_IDLE, reason: 'tuned' });
    expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start scan' })).toHaveFocus();
  });

  it('a squelch threshold that falls back to Auto says so beside the threshold', () => {
    running();
    renderPanel();
    publish({ ...SCANNING, thresholdNote: 'squelchOff' });
    const threshold = screen.getByRole('combobox', { name: 'Threshold' });
    expect(threshold).toHaveAccessibleDescription('VFO A has its squelch off: the scan uses Auto.');
    publish({ ...SCANNING, progress: 0.5, thresholdNote: 'squelchSnr' });
    expect(threshold).toHaveAccessibleDescription('VFO A opens its squelch on SNR: the scan uses Auto.');
    publish({ ...SCANNING, progress: 0.6 });
    expect(threshold).not.toHaveAccessibleDescription();
  });

  it('while holding, the tab says Pause stays on the station; while sweeping, only what Stop does', () => {
    running();
    renderPanel();
    expect(screen.queryByText(/Stop puts VFO A back/)).not.toBeInTheDocument();
    publish(HOLDING);
    expect(screen.getByText('To stay on this station, press Pause. Stop puts VFO A back where it started.')).toBeVisible();
    publish(SCANNING);
    expect(screen.getByText('Stop puts VFO A back where it started.')).toBeVisible();
    expect(screen.queryByText(/press Pause/)).not.toBeInTheDocument();
  });

  it('a paused sweep names the scan VFO\'s frequency, never the start of the range', () => {
    running();
    sdrService.getActiveVfo().freqHz = 145_237_500;
    renderPanel();
    publish({ ...SCANNING, state: 'paused', hold: null });
    expect(screen.getByText('Paused on 145.237.500')).toBeInTheDocument();
  });

  // "wznowienie za 3 s" popping in and out made the tab's
  // scrollbar come and go. Every line of the card is there in every scan
  // state (sweeping, holding with and without a countdown, paused): a line
  // with nothing to say keeps its box, hidden from sight and from screen
  // readers, so the card never changes height on a hold.
  it('the holding card keeps the same lines in every state: nothing pops in or out', () => {
    running();
    renderWithDevice(<HoldingCard />, { wrapper: SdrProvider });
    const shape = () => [...screen.getByTestId('sdr-scan-card').children].map(el => `${el.tagName}.${el.className}`);
    publish(SCANNING);
    const sweeping = shape();
    publish(HOLDING);
    expect(shape()).toEqual(sweeping);
    expect(screen.getByText('resumes in 2 s')).toBeVisible();
    publish({ ...HOLDING, hold: { ...HOLDING.hold, resumeInMs: null } });
    expect(shape()).toEqual(sweeping);
    publish({ ...SCANNING, state: 'paused', hold: null });
    expect(shape()).toEqual(sweeping);
    // A reserved line says nothing to a screen reader.
    publish(SCANNING);
    const card = screen.getByTestId('sdr-scan-card');
    const reserved = card.querySelectorAll('[aria-hidden="true"][data-reserved]');
    expect(reserved.length).toBeGreaterThan(0);
  });

  it('ten progress publishes re-render the holding card, never the form', () => {
    running();
    const commits = { form: 0, card: 0 };
    const count = id => () => { commits[id] += 1; };
    renderWithDevice(
      <>
        <Profiler id="form" onRender={count('form')}><ScanForm /></Profiler>
        <Profiler id="card" onRender={count('card')}><HoldingCard /></Profiler>
      </>,
      { wrapper: SdrProvider },
    );
    publish(HOLDING);
    const before = { ...commits };
    for (let i = 1; i <= 10; i++) publish({ ...HOLDING, progress: i / 10, hold: { ...HOLDING.hold, dbfs: -58 - i, resumeInMs: 2000 - i * 100 } });
    expect(commits.card - before.card).toBeGreaterThanOrEqual(10);
    expect(commits.form - before.form).toBe(0);
  });

  it('a hit saves as a bookmark through the editor, with its frequency', async () => {
    running();
    const { user } = renderPanel();
    act(() => { sdrService.onScanHits([{ id: 'h1', at: '2026-10-15T12:43:02.000Z', key: '145625000', freqHz: 145_625_000, dbfs: -58, label: null, bookmarkId: null }]); });
    expect(screen.getByRole('tab', { name: 'Scanner 1' })).toHaveAttribute('aria-selected', 'true');
    const hits = screen.getByRole('list', { name: 'Hits' });
    expect(within(hits).getByRole('listitem')).toHaveTextContent('12:43:02');
    expect(within(hits).getByRole('listitem')).toHaveTextContent('145.625.000');
    expect(within(hits).getByRole('listitem')).toHaveTextContent('−58');
    await user.click(within(hits).getByRole('button', { name: 'Save 145.625 MHz as a bookmark' }));
    const dialog = await screen.findByRole('dialog', { name: 'New bookmark' });
    expect(within(dialog).getByLabelText('Frequency', { exact: true })).toHaveValue('145.625');
  });

  it('lockouts: one per row with Unlock, and Unlock all', async () => {
    const unlock = vi.spyOn(sdrService, 'unlockScanChannel');
    const clear = vi.spyOn(sdrService, 'clearScanLockouts');
    sdrService.settings = { ...sdrService.settings, scanner: { ...sdrService.settings.scanner, lockouts: ['144800000', '145350000'] } };
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: /Locked out · 2 frequencies/ }));
    await user.click(screen.getByRole('button', { name: 'Unlock 144.800 MHz' }));
    expect(unlock).toHaveBeenCalledWith('144800000');
    expect(screen.getByRole('button', { name: /Locked out · 1 frequency/ })).toBeInTheDocument();
    // The row went: focus moved to the next one, not <body>.
    expect(screen.getByRole('button', { name: 'Unlock 145.350 MHz' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Unlock all' }));
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('unlocking the only lockout hands focus to Start, never <body>', async () => {
    sdrService.settings = { ...sdrService.settings, scanner: { ...sdrService.settings.scanner, lockouts: ['144800000'] } };
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: /Locked out · 1 frequency/ }));
    await user.click(screen.getByRole('button', { name: 'Unlock 144.800 MHz' }));
    expect(screen.queryByRole('button', { name: /Locked out/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start scan' })).toHaveFocus();
  });

  it('To below From marks both fields and points them at the plan line; a value past the tuner is out of range', async () => {
    const { user } = renderPanel();
    const from = screen.getByRole('textbox', { name: 'From' });
    const to = screen.getByRole('textbox', { name: 'To' });
    await user.clear(from);
    await user.type(from, '146{Enter}');
    await user.clear(to);
    await user.type(to, '144{Enter}');
    for (const field of [from, to]) {
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAccessibleDescription('From must be below To.');
    }
    await user.clear(to);
    await user.type(to, '1800{Enter}');
    expect(to).toHaveAccessibleDescription(/^Out of range: the receiver tunes up to 1766 MHz\./);
    expect(sdrService.settings.scanner.toHz).toBe(144_000_000);
  });

  it('a list names its real failing line: past the tuner, a width too wide, or too many lines', async () => {
    const { user } = renderPanel();
    await user.click(screen.getByRole('radio', { name: 'List' }));
    const list = screen.getByRole('textbox', { name: 'Frequencies' });
    const enter = async text => {
      fireEvent.change(list, { target: { value: text } });
      fireEvent.blur(list);
    };
    await enter('145.5M\n1800M');
    expect(list).toHaveAccessibleDescription(/^Line 2: 1800\.000 MHz is outside what the receiver tunes \(up to 1766 MHz\)\./);
    await enter('145.5/600k');
    expect(list).toHaveAccessibleDescription(/^Line 1: a width is 50 Hz to 500 kHz\./);
    await enter('abc');
    expect(list).toHaveAccessibleDescription(/^Line 1 is not a frequency\./);
    await enter(Array.from({ length: 2001 }, (_, i) => `${145 + i / 1000}M`).join('\n'));
    expect(list).toHaveAccessibleDescription(/^2,001 lines is more than 2,000\./);
    await enter('145.5M\n162.4/12.5k');
    expect(list).not.toHaveAttribute('aria-invalid');
    expect(sdrService.settings.scanner.list).toEqual([{ freqHz: 145_500_000, bandwidthHz: null }, { freqHz: 162_400_000, bandwidthHz: 12_500 }]);
    expect(user).toBeTruthy();
  });

  it('a manual level that is not one says why and keeps what was typed', async () => {
    sdrService.settings = { ...sdrService.settings, scanner: { ...sdrService.settings.scanner, threshold: 'manual', thresholdDbfs: -62 } };
    const { user } = renderPanel();
    const level = screen.getByRole('textbox', { name: 'Level, dBFS' });
    expect(level).toHaveAttribute('inputmode', 'text');
    await user.clear(level);
    await user.type(level, '-130{Enter}');
    expect(level).toHaveValue('-130');
    expect(level).toHaveAttribute('aria-invalid', 'true');
    expect(level).toHaveAccessibleDescription('A level is a number from −120 to 0 dBFS.');
    expect(sdrService.settings.scanner.thresholdDbfs).toBe(-62);
    await user.clear(level);
    await user.type(level, '-70{Enter}');
    expect(sdrService.settings.scanner.thresholdDbfs).toBe(-70);
    expect(level).not.toHaveAttribute('aria-invalid');
  });

  it('the squelch threshold names a level only for a squelch that is on', () => {
    const vfo = sdrService.getActiveVfo();
    vfo.squelchDbfs = -40;
    vfo.squelchEnabled = false;
    renderPanel();
    expect(screen.getByRole('option', { name: 'Squelch (off on VFO A)' })).toBeInTheDocument();
  });

  // The stored dBFS threshold itself, the VFO bar field's number.
  it('the squelch threshold names the scan VFO\'s stored level when its squelch is on', () => {
    const vfo = sdrService.getActiveVfo();
    vfo.squelchDbfs = -62;
    vfo.squelchEnabled = true;
    renderPanel();
    expect(screen.getByRole('option', { name: 'Squelch · −62' })).toBeInTheDocument();
  });

  // A squelch that opens on SNR has no dBFS level to scan at, and
  // the service falls back to Auto (thresholdNote 'squelchSnr'): the option
  // says so before Start, as it does for a squelch that is off.
  it('the squelch threshold names the Auto fallback when the scan VFO\'s squelch opens on SNR', () => {
    const vfo = sdrService.getActiveVfo();
    vfo.squelchDbfs = -62;
    vfo.squelchEnabled = true;
    vfo.squelchOpenOn = 'snr';
    renderPanel();
    expect(screen.getByRole('option', { name: 'Squelch (SNR on VFO A, Auto used)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /−62/ })).toBeNull();
  });

  it('a bookmark scan says how many bookmarks it takes, under the group', async () => {
    sdrService.addBookmark({ freqHz: 145_500_000, mode: 'nfm', name: 'S20', group: 'Favourites' });
    sdrService.addBookmark({ freqHz: 144_800_000, mode: 'nfm', name: 'APRS', group: 'Favourites' });
    const { user } = renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Bookmarks' }));
    expect(screen.getByText('2 bookmarks marked for scans')).toBeInTheDocument();
  });

  const hit = (id, freqHz) => ({ id, at: '2026-10-15T12:43:02.000Z', key: String(freqHz), freqHz, dbfs: -58, label: null, bookmarkId: null });

  it('the hits list is one tab stop: arrows, Home and End move between the Save buttons, Tab leaves', async () => {
    running();
    const { user } = renderPanel();
    act(() => { sdrService.onScanHits([hit('h1', 145_100_000), hit('h2', 145_200_000), hit('h3', 145_300_000)]); });
    const list = screen.getByRole('list', { name: 'Hits' });
    expect(list).toHaveAccessibleDescription(/move between hits.*Enter saves/);
    const saves = within(list).getAllByRole('button');
    // Newest first: h3, h2, h1. Only one Save is in the tab order.
    expect(saves.map(b => b.tabIndex)).toEqual([0, -1, -1]);
    // Tab from the control before the list enters it once.
    screen.getByRole('button', { name: 'Export hits as CSV' }).focus();
    await user.tab();
    expect(saves[0]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(saves[1]).toHaveFocus();
    expect(saves.map(b => b.tabIndex)).toEqual([-1, 0, -1]);
    await user.keyboard('{End}');
    expect(saves[2]).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(saves[0]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(saves[2]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(saves[0]).toHaveFocus();
    // Tab leaves the list: no other Save takes focus.
    await user.tab();
    expect(saves).not.toContain(document.activeElement);
    // Coming back, Tab (Shift+Tab from after the list) lands on the same stop.
    await user.tab({ shift: true });
    expect(saves[0]).toHaveFocus();
  });

  it('the one tab stop follows the hit whose Save was last focused, and falls back when it goes', () => {
    running();
    renderPanel();
    act(() => { sdrService.onScanHits([hit('h1', 145_100_000), hit('h2', 145_200_000), hit('h3', 145_300_000)]); });
    const saves = () => within(screen.getByRole('list', { name: 'Hits' })).getAllByRole('button');
    act(() => saves()[1].focus());
    expect(saves().map(b => b.tabIndex)).toEqual([-1, 0, -1]);
    // A newer hit arrives: the tab stop stays on the same hit (h2), now third.
    act(() => { sdrService.onScanHits([hit('h1', 145_100_000), hit('h2', 145_200_000), hit('h3', 145_300_000), hit('h4', 145_400_000)]); });
    expect(saves().map(b => b.tabIndex)).toEqual([-1, -1, 0, -1]);
    // Its hit goes (and focus was elsewhere): the first Save is the stop again.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => saves()[2].blur());
    act(() => { sdrService.onScanHits([hit('h1', 145_100_000), hit('h3', 145_300_000), hit('h4', 145_400_000)]); });
    expect(saves().map(b => b.tabIndex)).toEqual([0, -1, -1]);
  });

  it('when the 500 cap drops the hit whose Save has focus, focus goes to the hit now in its place', () => {
    running();
    renderPanel();
    act(() => { sdrService.onScanHits([hit('h1', 145_100_000), hit('h2', 145_200_000), hit('h3', 145_300_000)]); });
    // Newest first: h3, h2, h1. Focus on the oldest.
    const oldest = within(screen.getByRole('list', { name: 'Hits' })).getAllByRole('button').at(-1);
    act(() => oldest.focus());
    act(() => { sdrService.onScanHits([hit('h2', 145_200_000), hit('h3', 145_300_000), hit('h4', 145_400_000)]); });
    const saves = within(screen.getByRole('list', { name: 'Hits' })).getAllByRole('button');
    expect(saves.at(-1)).toHaveFocus();
    expect(saves.at(-1)).toHaveAccessibleName(/145\.200/);
  });

  it('when the hits are cleared under a focused Save, focus goes to the hits heading', () => {
    running();
    renderPanel();
    act(() => { sdrService.onScanHits([hit('h1', 145_100_000)]); });
    act(() => within(screen.getByRole('list', { name: 'Hits' })).getByRole('button').focus());
    act(() => { sdrService.onScanHits([]); });
    const heading = screen.getByRole('heading', { name: /^Hits/ });
    expect(heading).toHaveAttribute('tabindex', '-1');
    expect(heading).toHaveFocus();
  });

  it('a Save left for <body> by itself is not pulled back when the hits change later', () => {
    running();
    renderPanel();
    act(() => { sdrService.onScanHits([hit('h1', 145_100_000), hit('h2', 145_200_000)]); });
    const save = within(screen.getByRole('list', { name: 'Hits' })).getAllByRole('button').at(-1);
    act(() => save.focus());
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => save.blur());
    act(() => { sdrService.onScanHits([hit('h2', 145_200_000)]); });
    expect(document.activeElement).toBe(document.body);
  });

  it('a bookmark scan on a group that no longer has bookmarks shows that group, marked, and says so', async () => {
    running();
    sdrService.bookmarks = [{ id: 'b1', kind: 'frequency', freqHz: 118_300_000, mode: 'am', name: 'Tower', group: 'Airband', includeInScan: true }];
    sdrService.settings = { ...sdrService.settings, scanner: { ...sdrService.settings.scanner, source: 'bookmarks', group: 'Gone' } };
    const { user } = renderPanel();
    const select = screen.getByRole('combobox', { name: 'Group' });
    // The scan filters on the stored group: the select says so, not "All groups".
    expect(select).toHaveValue('Gone');
    expect(within(select).getByRole('option', { name: 'Gone (no bookmarks)' }).selected).toBe(true);
    expect(select).toHaveAccessibleDescription('No bookmark is in “Gone” any more: choose another group or All groups.');
    await user.selectOptions(select, '');
    expect(sdrService.settings.scanner.group).toBe(null);
    expect(within(select).queryByRole('option', { name: /no bookmarks/ })).not.toBeInTheDocument();
    expect(select).not.toHaveAccessibleDescription(/any more/);
  });

  it('Activity: rows by rank with Live in words, the watched share, and Reset', async () => {
    running();
    const reset = vi.spyOn(sdrService, 'resetActivity').mockImplementation(() => {});
    const { user } = renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Activity' }));
    expect(screen.getByText('Start a scan to collect activity.')).toBeInTheDocument();
    act(() => {
      sdrService.onScanActivity({
        since: '2026-10-15T12:10:00.000Z',
        elapsedMs: 600_000,
        rows: [
          { key: '145500000', freqHz: 145_500_000, label: 'S20 · calling', openMs: 860_000, watchedMs: 600_000, transmissions: 38, live: true },
          { key: '145625000', freqHz: 145_625_000, label: null, openMs: 120_000, watchedMs: 300_000, transmissions: 1, live: false },
        ],
      });
    });
    expect(screen.getByText('Busiest frequencies since 12:10 UTC, by time above the scanner\'s threshold.')).toBeInTheDocument();
    const rows = within(screen.getByRole('list', { name: 'Busiest frequencies' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('145.500.000');
    expect(rows[0]).toHaveTextContent('S20 · calling');
    expect(within(rows[0]).getByText('Live')).toBeInTheDocument();
    expect(rows[0]).toHaveTextContent('14:20 open · 38 transmissions');
    expect(rows[1]).toHaveTextContent('02:00 open · 1 transmission');
    expect(rows[1]).toHaveTextContent('of 05:00 watched');
    expect(rows[0]).not.toHaveTextContent('watched');
    await user.click(screen.getByRole('button', { name: 'Reset statistics' }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Statistics reset.')).toBeInTheDocument();
  });

  it('the activity rows hold still while focus is inside the list', async () => {
    running();
    const { user } = renderPanel();
    await user.click(screen.getByRole('radio', { name: 'Activity' }));
    const row = (key, freqHz, openMs) => ({ key, freqHz, label: null, openMs, watchedMs: 600_000, transmissions: 2, live: false });
    act(() => { sdrService.onScanActivity({ since: '2026-10-15T12:10:00.000Z', elapsedMs: 600_000, rows: [row('a', 145_500_000, 9000), row('b', 145_625_000, 5000)] }); });
    const list = screen.getByRole('list', { name: 'Busiest frequencies' });
    act(() => list.focus());
    act(() => { sdrService.onScanActivity({ since: '2026-10-15T12:10:00.000Z', elapsedMs: 601_000, rows: [row('b', 145_625_000, 20000), row('a', 145_500_000, 9000)] }); });
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('145.500.000');
    act(() => list.blur());
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('145.625.000');
  });
});

describe('the workspace: scan announcements and stop toasts', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.scan = SCAN_IDLE;
    sdrService.scanStatus = Object.freeze({ state: 'idle', vfoId: null, holdFreqHz: null, hops: false });
    vi.restoreAllMocks();
  });

  it('without a stick there is no side panel, and S opens nothing (the shortcuts come with the grid)', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    const opened = vi.fn();
    eventBus.on('sdrOpenSidePanel', opened);
    try {
      renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
      expect(screen.queryByTestId('sdr-side-panel')).not.toBeInTheDocument();
      fireEvent.keyDown(window, { key: 's' });
      expect(opened).not.toHaveBeenCalled();
    } finally {
      eventBus.off('sdrOpenSidePanel', opened);
    }
  });

  it('announces a hold once over ten progress publishes, politely', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    const status = screen.getByTestId('sdr-scan-status');
    expect(status).toHaveAttribute('role', 'status');
    publish(SCANNING);
    expect(status).toHaveTextContent('Scanning 144.000–146.000 MHz, 161 channels.');
    publish(HOLDING);
    expect(status).toHaveTextContent('Holding on 145.625 MHz.');
    const writes = [];
    const observer = new MutationObserver(() => writes.push(status.textContent));
    observer.observe(status, { childList: true, characterData: true, subtree: true });
    for (let i = 1; i <= 10; i++) publish({ ...HOLDING, progress: i / 10, hold: { ...HOLDING.hold, dbfs: -58 - i } });
    await Promise.resolve();
    observer.disconnect();
    expect(writes).toEqual([]);
    publish(SCANNING);
    expect(status).toHaveTextContent('Scanning again.');
  });

  it('a stop the user did not ask for toasts its reason from the workspace, the Scanner tab not mounted', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const { control, user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    // The panel starts collapsed: open it on its first tab.
    await user.click(screen.getByRole('button', { name: 'Side panel' }));
    expect(screen.getByRole('tab', { name: /^Bookmarks/ })).toHaveAttribute('aria-selected', 'true');
    act(() => eventBus.emit('sdrScanStopped', { reason: 'tuned', vfoId: 'A', freqHz: 145_500_000 }));
    expect(control.toast.showToast).toHaveBeenCalledWith('Scan stopped: you tuned VFO A.', 'warning', 6000, null, { live: 'polite' });
    act(() => eventBus.emit('sdrScanStopped', { reason: 'tuneFailed', vfoId: 'A', freqHz: 147_000_000 }));
    expect(control.toast.showToast).toHaveBeenLastCalledWith('Scan stopped: the receiver refused 147.000 MHz.', 'warning', 6000, null, { live: 'polite' });
  });
});

describe('the scanner messages', () => {
  it('a sweep\'s seconds use the locale\'s decimal sign', async () => {
    const { createTranslator } = await import('next-intl');
    for (const [locale, expected] of [['en', '4.2 s'], ['pl', '4,2 s'], ['de', '4,2 s'], ['it', '4,2 s']]) {
      const messages = (await import(`@/i18n/messages/${locale}/SdrScanner.json`)).default;
      const t = createTranslator({ locale, messages: { SdrScanner: messages }, namespace: 'SdrScanner' });
      expect(t('status.sweep', { sweep: 3, channels: 160, secs: 4.2 })).toContain(expected);
    }
  });

  // Counts past the 2000 cap: pl few (2002) and many (2005); a one-line list
  // makes one channel. Numbers in the locale's own grouping.
  it.each([
    ['en', 'list.tooMany', 2002, '2,002 lines is more than 2,000.'],
    ['en', 'plan.tooMany', 2002, '2,002 channels is more than 2,000: narrow the range or take a larger step.'],
    ['en', 'startError.tooMany', 2002, '2,002 channels is more than 2,000: narrow the range or take a larger step.'],
    ['en', 'plan.fits', 1, '1 channel · inside the capture'],
    ['en', 'plan.recentre', 1, '1 channel · one window: the capture moves there at Start.'],
    ['en', 'announce.start', 1, 'Scanning 145.000–145.000 MHz, 1 channel.'],
    ['pl', 'list.tooMany', 2002, '2002 wiersze to więcej niż 2000.'],
    ['pl', 'list.tooMany', 2005, '2005 wierszy to więcej niż 2000.'],
    ['pl', 'plan.tooMany', 2002, '2002 kanały to więcej niż 2000: zawęź zakres albo weź większy krok.'],
    ['pl', 'plan.tooMany', 2005, '2005 kanałów to więcej niż 2000: zawęź zakres albo weź większy krok.'],
    ['pl', 'startError.tooMany', 2002, '2002 kanały to więcej niż 2000: zawęź zakres albo weź większy krok.'],
    ['pl', 'startError.tooMany', 2005, '2005 kanałów to więcej niż 2000: zawęź zakres albo weź większy krok.'],
    ['de', 'list.tooMany', 2002, '2.002 Zeilen: Mehr als 2.000 sind nicht möglich.'],
    ['de', 'plan.tooMany', 2002, '2.002 Kanäle: Mehr als 2.000 sind nicht möglich. Grenze den Bereich ein oder nimm einen größeren Schritt.'],
    ['de', 'startError.tooMany', 2002, '2.002 Kanäle: Mehr als 2.000 sind nicht möglich. Grenze den Bereich ein oder nimm einen größeren Schritt.'],
    ['de', 'plan.fits', 1, '1 Kanal · innerhalb des Erfassungsbereichs'],
    ['de', 'plan.recentre', 1, '1 Kanal · ein Fenster: Der Erfassungsbereich springt beim Start dorthin.'],
    ['de', 'announce.start', 1, 'Scan läuft: 145.000–145.000 MHz, 1 Kanal.'],
    ['it', 'list.tooMany', 2002, '2002 righe sono più di 2000.'],
    ['it', 'plan.tooMany', 2002, "2002 canali sono più di 2000: restringi l'intervallo o usa un passo più ampio."],
    ['it', 'startError.tooMany', 2002, "2002 canali sono più di 2000: restringi l'intervallo o usa un passo più ampio."],
    ['it', 'plan.fits', 1, '1 canale · dentro la cattura'],
    ['it', 'plan.recentre', 1, "1 canale · una finestra: all'avvio la cattura si sposta lì."],
    ['it', 'announce.start', 1, 'Scansione 145.000–145.000 MHz, 1 canale.'],
  ])('%s %s with %d says it in that number', async (locale, key, count, expected) => {
    const { createTranslator } = await import('next-intl');
    const messages = (await import(`@/i18n/messages/${locale}/SdrScanner.json`)).default;
    const t = createTranslator({ locale, messages: { SdrScanner: messages }, namespace: 'SdrScanner' });
    expect(t(key, { count, max: 2000, from: '145.000', to: '145.000' })).toBe(expected);
  });

  it.each([
    ['en', 'status.watching', 'Watching 1 channel'],
    ['en', 'status.sweep', 'Sweep 3 · 1 channel · 4.2 s per sweep'],
    ['de', 'status.watching', '1 Kanal wird überwacht'],
    ['de', 'status.sweep', 'Durchlauf 3 · 1 Kanal · 4,2 s pro Durchlauf'],
    ['it', 'status.watching', 'Osservo 1 canale'],
    ['it', 'status.sweep', 'Passata 3 · 1 canale · 4,2 s per passata'],
    ['pl', 'status.watching', 'Obserwuję kanały: 1'],
    ['pl', 'status.sweep', 'Przebieg 3 · kanały: 1 · 4,2 s na przebieg'],
  ])('%s %s for a one-channel scan', async (locale, key, expected) => {
    const { createTranslator } = await import('next-intl');
    const messages = (await import(`@/i18n/messages/${locale}/SdrScanner.json`)).default;
    const t = createTranslator({ locale, messages: { SdrScanner: messages }, namespace: 'SdrScanner' });
    expect(t(key, { channels: 1, sweep: 3, secs: 4.2 })).toBe(expected);
  });
});
