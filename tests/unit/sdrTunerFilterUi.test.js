// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// The Source panel's tuner bandwidth row and the "Measure tuner filter"
// dialog.
import { act, screen, within } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import SourceBody from '@/features/sdr/SdrSettingsRail/SourceBody';
import TunerFilterDialog from '@/features/sdr/SdrSettingsRail/TunerFilterDialog';
import messagesEnSdr from '@/i18n/messages/en/sdr.js';
import messagesPlSdr from '@/i18n/messages/pl/sdr.js';
import { renderWithDevice } from '../utils/contexts';

const INFO = Object.freeze({
  label: 'RTL2838UHIDIR',
  manufacturer: 'Realtek',
  serialNumber: '00000001',
  vendorId: 0x0bda,
  productId: 0x2838,
  tuner: 'R820T',
  basicMode: false,
  biasTForced: null,
});

const TABLE = Object.freeze({
  v: 1,
  algo: 1,
  tuner: 'R820T',
  measuredAt: '2026-10-14T12:00:00.000Z',
  calCode: 6,
  fingerprint: { eepromHash: null },
  configs: [
    { filtBw: 1, filtCode: 4, hpf: 5, lowHz: 3_000_000, highHz: 4_100_000, low1Hz: 3_200_000, high1Hz: 3_900_000 },
    { filtBw: 2, filtCode: 6, hpf: 8, lowHz: 1_400_000, highHz: 5_700_000, low1Hz: 1_700_000, high1Hz: 5_400_000 },
    { filtBw: 3, filtCode: 6, hpf: 11, lowHz: 600_000, highHz: 6_600_000, low1Hz: 900_000, high1Hz: 6_300_000 },
  ],
  warnings: [],
});

let bandwidthState = null;
const saved = {
  status: sdrService.status,
  deviceInfo: sdrService.deviceInfo,
  radio: sdrService.radio,
  settings: { ...sdrService.settings },
};

function seed({ table = null, tunerBandwidth = 0, state = null, connected = true } = {}) {
  bandwidthState = state;
  sdrService.status = connected ? SDR_STATUS.RUNNING : SDR_STATUS.IDLE;
  sdrService.deviceInfo = connected ? { ...INFO } : null;
  sdrService.tunerFilterInfo = null;
  sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000, tunerFilterCal: table, tunerBandwidth };
  sdrService.radio = connected
    ? {
      isBiasTeeEnabled: () => false,
      getSampleRate: () => 2_400_000,
      getDevice: () => ({
        getTunerBandwidthState: () => bandwidthState,
        getTuner: () => ({ constructor: { getInfo: () => ({ name: 'R820T' }) } }),
      }),
    }
    : null;
}

beforeEach(() => {
  vi.spyOn(sdrService, 'persistSettings').mockImplementation(() => {});
});
afterEach(() => {
  sdrService.status = saved.status;
  sdrService.deviceInfo = saved.deviceInfo;
  sdrService.radio = saved.radio;
  sdrService.settings = { ...saved.settings };
  sdrService.exclusive = null;
  sdrService.tunerFilterInfo = null;
  vi.restoreAllMocks();
});

const renderSource = () => renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
const bwSelect = () => screen.getByRole('combobox', { name: 'Tuner bandwidth' });
const option = hz => within(bwSelect()).getAllByRole('option').find(o => o.value === String(hz));

describe('Source: the tuner bandwidth row', () => {
  it('without a measurement offers only Auto and the measure button', () => {
    seed();
    renderSource();
    expect(option(0)).not.toBeDisabled();
    for (const hz of [500_000, 1_000_000, 8_000_000]) expect(option(hz)).toBeDisabled();
    expect(screen.getByText("Manual widths need a one-time measurement of this stick's tuner filter.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Measure tuner filter…' })).toBeEnabled();
    expect(bwSelect()).toHaveAccessibleDescription(/one-time measurement/);
  });

  it('with an accepted measurement enables the widths that fit and says the measured passband', () => {
    seed({
      table: TABLE,
      tunerBandwidth: 1_000_000,
      state: { mode: 'manual', reason: null, warnings: [], passband: { lowHz: 3_000_000, highHz: 4_100_000, widthHz: 1_100_000 } },
    });
    renderSource();
    expect(option(1_000_000)).not.toBeDisabled();
    expect(option(4_000_000)).not.toBeDisabled();
    expect(option(6_500_000)).toBeDisabled();
    expect(screen.getByText('Measured passband: 1.1 MHz (−3 dB).')).toBeInTheDocument();
  });

  it('says in each label why a width is not offered, and gives the selected one its measured width', () => {
    seed({ table: TABLE, tunerBandwidth: 1_000_000 });
    const measured = renderSource();
    // 0.5 MHz would get the 1.1 MHz passband: not offered on this stick.
    expect(option(500_000)).toHaveTextContent('500 kHz · not available on this stick');
    expect(option(500_000)).toBeDisabled();
    expect(option(2_000_000)).toHaveTextContent('2 MHz · not available on this stick');
    expect(option(2_000_000)).toBeDisabled();
    // The selected one always shows what it gets; others within
    // max(100 kHz, 10 %) show the plain width.
    expect(option(1_000_000)).toHaveTextContent('1 MHz (≈1.1 MHz)');
    expect(option(4_000_000)).toHaveTextContent(/^4 MHz$/);
    expect(option(0)).toHaveTextContent('Auto');
    // One sentence says so next to the select, and describes it.
    expect(screen.getByText("Widths this stick's filter can't give at this rate aren't offered.")).toBeVisible();
    expect(bwSelect()).toHaveAccessibleDescription(/can't give at this rate aren't offered/);
    // Read once, and without the measure button's own reason.
    const description = bwSelect().getAttribute('aria-describedby').split(' ')
      .map(id => document.getElementById(id).textContent).join(' ');
    expect(description.match(/aren't offered/g)).toHaveLength(1);
    expect(description).not.toMatch(/Connect the stick/);
    measured.unmount();
    seed();
    renderSource();
    expect(screen.queryByText(/can't give at this rate/)).toBe(null);
    expect(option(1_000_000)).toHaveTextContent('1 MHz · measure the tuner filter first');
    expect(option(1_000_000)).toBeDisabled();
  });

  it('keeps a selected width that stopped fitting selected and enabled, and says what happens instead', () => {
    seed({
      table: TABLE,
      tunerBandwidth: 7_000_000,
      state: { mode: 'manual', reason: 'clamped', warnings: [], passband: { lowHz: 600_000, highHz: 6_600_000, widthHz: 6_000_000 } },
    });
    const { unmount } = renderSource();
    expect(bwSelect()).toHaveValue('7000000');
    expect(option(7_000_000)).not.toBeDisabled();
    expect(option(7_500_000)).toBeDisabled();
    expect(screen.getByText('Not available at this sample rate. Using the widest measured passband: 6 MHz.')).toBeInTheDocument();
    unmount();
    seed({ table: TABLE, tunerBandwidth: 7_000_000, state: { mode: 'default', reason: 'no-fit', warnings: [], passband: null } });
    renderSource();
    expect(screen.getByText("Not available at this sample rate. Using the tuner's default filter.")).toBeInTheDocument();
  });

  it("says Auto's width, the default filter, the LO limit and why a stored measurement was not accepted", () => {
    seed({ table: TABLE, state: { mode: 'auto', reason: null, warnings: ['lo-limit'], passband: { widthHz: 4_300_000 } } });
    const first = renderSource();
    expect(screen.getByText('Auto: 4.3 MHz passband at this sample rate. Near the top of the tuning range the passband sits off-centre.')).toBeInTheDocument();
    first.unmount();
    seed({ table: TABLE, state: { mode: 'default', reason: 'no-fit', warnings: [], passband: null } });
    const second = renderSource();
    expect(screen.getByText("Auto uses the tuner's default filter.")).toBeInTheDocument();
    second.unmount();
    seed({ table: TABLE });
    sdrService.tunerFilterInfo = { accepted: false, reason: 'calibration' };
    renderSource();
    expect(screen.getByText("The tuner's filter calibration changed since the measurement.")).toBeInTheDocument();
    expect(option(1_000_000)).toBeDisabled();
  });

  it('while not connected, offers what the stored measurement gives at the stored rate', () => {
    seed({ table: TABLE, tunerBandwidth: 1_000_000, connected: false });
    renderSource();
    expect(bwSelect()).not.toBeDisabled();
    expect(option(1_000_000)).not.toBeDisabled();
    expect(screen.getByText('Measured passband: 1.1 MHz (−3 dB).')).toBeInTheDocument();
    // Focusable, refusing, and saying why.
    const measure = screen.getByRole('button', { name: 'Measure tuner filter…' });
    expect(measure).toHaveAttribute('aria-disabled', 'true');
    // The section's one shared "connect the stick" line.
    const why = 'Connect the stick to read its details, test the USB link or measure its filter.';
    expect(measure).toHaveAccessibleDescription(why);
    expect(screen.getByText(why)).toBeVisible();
  });

  it('disables the whole Source section while the measurement owns the stick', () => {
    seed();
    sdrService.exclusive = { kind: 'filter-measure', cancel: false, done: Promise.resolve(), reapplying: false };
    renderSource();
    expect(screen.getByText('Measuring the tuner filter. These settings apply when it finishes.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Sample rate' })).toBeDisabled();
    expect(bwSelect()).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Bias-T' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'RTL digital AGC' })).toBeDisabled();
  });
});

describe('Source: the measure dialog and focus', () => {
  it('returns focus to the trigger when the dialog closes mid-run', async () => {
    seed();
    let finish;
    vi.spyOn(sdrService, 'runTunerFilterMeasurement').mockImplementation(() => {
      // As the service does: exclusive mode on, published.
      sdrService.exclusive = { kind: 'filter-measure', cancel: false, done: Promise.resolve(), reapplying: false };
      eventBus.emit('sdrSettings', sdrService.snapshotSettings());
      return new Promise(resolve => { finish = resolve; });
    });
    const cancel = vi.spyOn(sdrService, 'cancelTunerFilterMeasurement');
    const { user } = renderSource();
    const trigger = screen.getByRole('button', { name: 'Measure tuner filter…' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    // The run disables the section, but not the trigger.
    expect(screen.getByRole('combobox', { name: 'Sample rate' })).toBeDisabled();
    expect(trigger).not.toBeDisabled();
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    expect(trigger).toHaveAccessibleDescription('Measuring the tuner filter. These settings apply when it finishes.');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(cancel).toHaveBeenCalled();
    expect(trigger).toHaveFocus();
    finish({ status: 'cancelled' });
  });
});

describe('TunerFilterDialog', () => {
  function controllableRun() {
    let finish;
    let progress;
    const run = vi.spyOn(sdrService, 'runTunerFilterMeasurement').mockImplementation(({ onProgress }) => {
      progress = onProgress;
      return new Promise(resolve => { finish = resolve; });
    });
    return { run, finish: result => finish(result), progress: p => progress(p) };
  }
  const renderDialog = () => renderWithDevice(<TunerFilterDialog open onClose={() => {}} />, { wrapper: SdrProvider });

  it('shows the progress bar, announces phases only, and waits Start and Forget while running', async () => {
    seed({ table: TABLE });
    const run = controllableRun();
    const { user } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    expect(within(dialog).getByText(/Disconnect the antenna first, or fit a terminator with the bias-T off/)).toBeInTheDocument();
    expect(within(dialog).getByText(/about 6 minutes at 2\.4 MS\/s/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Measure again' }));
    expect(run.run).toHaveBeenCalledTimes(1);
    act(() => run.progress({ phase: 'level', done: 1, total: 100, fraction: 0.01, etaMs: null, current: null }));
    const bar = within(dialog).getByRole('progressbar', { name: 'Measurement progress' });
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(bar).toHaveAttribute('aria-valuenow', '1');
    expect(bar).toHaveAttribute('aria-valuetext', '1 %');
    const live = within(dialog).getByRole('status');
    expect(live).toHaveTextContent('Setting the gain');
    act(() => run.progress({ phase: 'lpf', done: 42, total: 100, fraction: 0.42, etaMs: 150_000, current: null }));
    expect(bar).toHaveAttribute('aria-valuetext', '42 %, about 02:30 left');
    expect(live).toHaveTextContent('Measuring low-pass settings');
    expect(live.textContent).not.toMatch(/%/);
    // The pressed button keeps focus: busy and refusing, not disabled.
    const again = within(dialog).getByRole('button', { name: 'Measure again' });
    expect(again).toHaveFocus();
    expect(again).toHaveAttribute('aria-busy', 'true');
    expect(again).toHaveAttribute('aria-disabled', 'true');
    await user.click(again);
    expect(run.run).toHaveBeenCalledTimes(1);
    // Forget waits too, focusable, with the reason (not a bare disabled).
    const forgetButton = within(dialog).getByRole('button', { name: 'Forget measurement' });
    expect(forgetButton).not.toBeDisabled();
    expect(forgetButton).toHaveAttribute('aria-disabled', 'true');
    expect(forgetButton).toHaveAccessibleDescription('Waits until the current measurement has finished.');
    const forget = vi.spyOn(sdrService, 'forgetTunerFilterMeasurement');
    await user.click(forgetButton);
    expect(forget).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('says why Start waits while a measurement still owns the stick (reopened during the restore)', async () => {
    seed({ table: TABLE });
    sdrService.exclusive = { kind: 'filter-measure' };
    sdrService.settings = { ...sdrService.settings };
    const { user } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    act(() => eventBus.emit('sdrSettings', sdrService.snapshotSettings()));
    const again = within(dialog).getByRole('button', { name: 'Measure again' });
    expect(again).toHaveAttribute('aria-disabled', 'true');
    expect(again).toHaveAccessibleDescription('Waits until the current measurement has finished.');
    const run = vi.spyOn(sdrService, 'runTunerFilterMeasurement');
    await user.click(again);
    expect(run).not.toHaveBeenCalled();
  });

  it('moves focus to the result heading when the run ends, with the summary and the table', async () => {
    seed();
    const run = controllableRun();
    const { user } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    // As the service does at the end of a run: the table stored, the
    // settings published, then the result.
    sdrService.settings = { ...sdrService.settings, tunerFilterCal: TABLE };
    await act(async () => {
      eventBus.emit('sdrSettings', sdrService.snapshotSettings());
      run.finish({ status: 'done', table: TABLE });
    });
    const heading = within(dialog).getByRole('heading', { name: 'Result' });
    expect(heading).toHaveFocus();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Measured 3 bandwidths, from 1.1 MHz to 6 MHz.');
    expect(within(dialog).getByText(/^Measured on /)).toBeInTheDocument();
    const table = within(dialog).getByRole('table', { name: 'Measured passbands' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByRole('rowheader', { name: '4.3 MHz' })).toBeInTheDocument();
  });

  it('cancels the run when the dialog closes', async () => {
    seed();
    controllableRun();
    const cancel = vi.spyOn(sdrService, 'cancelTunerFilterMeasurement');
    const { user, unmount } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    cancel.mockClear();
    unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it.each([
    ['no-radio', 'Connect the stick first.'],
    ['unsupported-tuner', "This stick's tuner can't be measured."],
    ['direct-sampling', 'Tune to 24 MHz or above first.'],
    ['bias-t', 'Switch the bias-T off first.'],
    ['busy', 'Another test is running.'],
    ['schedule', 'A scheduled recording starts soon. Measure after it.'],
    ['level', "Couldn't set a usable gain. Disconnect the antenna and try again."],
    ['interference', 'Signals got into the measurement. Disconnect the antenna and try again.'],
    ['not-measurable', "The filter edges couldn't be measured on this stick."],
    ['inconsistent', 'The results were inconsistent. Try again; if it repeats, keep Auto.'],
    ['alias', "The receiver's own filtering let signals through. Keep Auto on this stick."],
    ['unstable', 'The results drifted during the run. Let the stick warm up for a few minutes and try again.'],
    ['usb', 'The USB connection failed during the measurement.'],
    ['restore', "Your settings couldn't be restored. Disconnect the stick and connect it again."],
    ['internal', 'Something went wrong. Nothing was saved.'],
  ])('says the %s failure', async (code, text) => {
    seed();
    const run = controllableRun();
    const { user } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    await act(async () => run.finish({ status: 'failed', code }));
    expect(within(dialog).getByRole('status')).toHaveTextContent(text.replaceAll("'", "'"));
  });

  it('says why Start waits when the stick is gone', async () => {
    seed({ connected: false });
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    const startButton = within(dialog).getByRole('button', { name: 'Start' });
    expect(startButton).toHaveAttribute('aria-disabled', 'true');
    expect(startButton).toHaveAccessibleDescription('Connect the stick first.');
  });

  it('tells a stick that always powers its antenna not to take a terminator', async () => {
    seed();
    sdrService.deviceInfo = { ...INFO, biasTForced: 'hardwired' };
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    expect(within(dialog).getByText(/Don't fit a terminator: this stick always powers its antenna input\./)).toBeInTheDocument();
  });

  it('forgets a measurement', async () => {
    seed({ table: TABLE });
    const forget = vi.spyOn(sdrService, 'forgetTunerFilterMeasurement').mockReturnValue(true);
    const { user } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    await user.click(within(dialog).getByRole('button', { name: 'Forget measurement' }));
    expect(forget).toHaveBeenCalled();
  });
});

describe('copy', () => {
  it('has the Polish plural forms for the result', () => {
    const t = createTranslator({ locale: 'pl', messages: messagesPlSdr, namespace: 'SdrTunerFilter' });
    const done = count => t('done', { count, narrowest: '1 MHz', widest: '6 MHz' });
    expect(done(1)).toBe('Zmierzono 1 pasmo, od 1 MHz do 6 MHz.');
    expect(done(3)).toBe('Zmierzono 3 pasma, od 1 MHz do 6 MHz.');
    expect(done(5)).toBe('Zmierzono 5 pasm, od 1 MHz do 6 MHz.');
    expect(done(22)).toBe('Zmierzono 22 pasma, od 1 MHz do 6 MHz.');
    const en = createTranslator({ locale: 'en', messages: messagesEnSdr, namespace: 'SdrTunerFilter' });
    expect(en('done', { count: 1, narrowest: '1 MHz', widest: '1 MHz' })).toBe('Measured 1 bandwidth, from 1 MHz to 1 MHz.');
  });
});
