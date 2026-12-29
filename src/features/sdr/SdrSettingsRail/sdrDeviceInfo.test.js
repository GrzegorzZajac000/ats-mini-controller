/* Contract: the device-info dialog snapshots the stick, sweeps the design's six
 * USB rates with verdicts, and saves a read-only EEPROM dump. */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { USB_TEST_RATES_HZ } from '@/sdr/tuning';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import DeviceInfoDialog from './DeviceInfoDialog';
import SourceBody from './SourceBody';
import { FILE_INFO, fileSession, keepService } from '../../../../tests/unit/helpers/sdrFileUi';

const INFO = {
  label: 'Blog V4',
  manufacturer: 'RTLSDRBlog',
  serialNumber: '00000001',
  vendorId: 0x0bda,
  productId: 0x2838,
  tuner: 'R828D',
  basicMode: false,
  biasTForced: null,
};

const SWEEP = [
  { sampleRate: 3200000, successRate: 0.968, avgTransferTimeMs: 11.9, recommendation: 'not_recommended' },
  { sampleRate: 2880000, successRate: 0.996, avgTransferTimeMs: 10.4, recommendation: 'marginal' },
  { sampleRate: 2560000, successRate: 1, avgTransferTimeMs: 8.8, recommendation: 'good' },
  { sampleRate: 2400000, successRate: 1, avgTransferTimeMs: 7.9, recommendation: 'excellent' },
  { sampleRate: 2048000, successRate: 1, avgTransferTimeMs: 6.7, recommendation: 'excellent' },
  { sampleRate: 1024000, successRate: 1, avgTransferTimeMs: 3.4, recommendation: 'excellent' },
];

function mockSweep(results = SWEEP) {
  return vi.spyOn(sdrService, 'runUsbTest').mockImplementation(async ({ onRate } = {}) => {
    for (const [index, result] of results.entries()) onRate?.(result, index, results.length);
    return results;
  });
}

describe('DeviceInfoDialog', () => {
  const saved = {
    status: sdrService.status,
    deviceInfo: sdrService.deviceInfo,
    radio: sdrService.radio,
    settings: { ...sdrService.settings },
  };
  afterEach(() => {
    sdrService.status = saved.status;
    sdrService.deviceInfo = saved.deviceInfo;
    sdrService.radio = saved.radio;
    sdrService.settings = { ...saved.settings };
    vi.restoreAllMocks();
  });

  function seed({ info = INFO, sampleRate = 2400000 } = {}) {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.deviceInfo = { ...info };
    sdrService.settings.sampleRate = sampleRate;
    sdrService.radio = {
      isBiasTeeEnabled: () => false,
      getDevice: () => ({
        getTuner: () => ({
          constructor: {
            getInfo: () => ({
              name: 'R828D', minFrequency: 24000000, maxFrequency: 1766000000, ifFrequency: 0,
            }),
          },
        }),
      }),
    };
  }

  function renderDialog() {
    return renderWithDevice(<DeviceInfoDialog open onClose={() => {}} />, { wrapper: SdrProvider });
  }

  it('shows the identity, capabilities and the swept table', async () => {
    seed();
    mockSweep();
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Blog V4' });
    expect(within(dialog).getByText('Connected')).toBeInTheDocument();
    expect(within(dialog).getByText('RTLSDRBlog')).toBeInTheDocument();
    expect(within(dialog).getByText('00000001')).toBeInTheDocument();
    expect(within(dialog).getByText('0bda:2838')).toBeInTheDocument();
    expect(within(dialog).getByText('R828D')).toBeInTheDocument();
    expect(within(dialog).getByText('28.8 MHz · TCXO')).toBeInTheDocument();
    for (const cap of [
      '24 MHz – 1.766 GHz',
      'HF via upconverter (0.5–28.8 MHz)',
      'Bias-T (4.5 V, GPIO0)',
      'Auto notch filters',
      '29 gain steps, 0–49.6 dB',
      'No offset tuning (low-IF)',
    ]) {
      expect(within(dialog).getByText(cap)).toBeInTheDocument();
    }
    expect(await within(dialog).findByText('3.200 MS/s')).toBeInTheDocument();
    expect(within(dialog).getByText('96.8 %')).toBeInTheDocument();
    expect(within(dialog).getByText('Not recommended')).toBeInTheDocument();
    expect(within(dialog).getAllByText('100 %')).toHaveLength(4);
    expect(within(dialog).getByText('Excellent · selected')).toBeInTheDocument();
    expect(within(dialog).getByText(/Ran .* UTC · 5 s per rate/)).toBeInTheDocument();
  });

  it('re-runs the sweep on demand and reports a refusal', async () => {
    seed();
    const sweep = mockSweep();
    const { user } = renderDialog();
    await screen.findByText('3.200 MS/s');
    const calls = sweep.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Run the test again' }));
    expect(sweep.mock.calls.length).toBe(calls + 1);

    sweep.mockResolvedValueOnce(null);
    await user.click(screen.getByRole('button', { name: 'Run the test again' }));
    expect(await screen.findByText('The test stopped — the stick stopped responding.')).toBeInTheDocument();
  });

  it('keeps "Run the test again" focusable while its sweep runs: busy, the progress as its reason, a press starting nothing', async () => {
    seed();
    const sweep = mockSweep();
    renderDialog();
    await screen.findByText('3.200 MS/s');
    let finish;
    sweep.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(SWEEP); }));
    const again = screen.getByRole('button', { name: 'Run the test again' });
    again.focus();
    fireEvent.click(again);
    expect(again).toHaveFocus();
    expect(again).not.toBeDisabled();
    expect(again).toHaveAttribute('aria-disabled', 'true');
    expect(again).toHaveAttribute('aria-busy', 'true');
    expect(again).toHaveAccessibleDescription('Testing 3.200 MS/s (0 of 6)…');
    const calls = sweep.mock.calls.length;
    fireEvent.click(again);
    expect(sweep.mock.calls.length).toBe(calls);
    await act(async () => finish());
    expect(again).not.toHaveAttribute('aria-disabled');
    expect(again).toHaveFocus();
  });

  it('keeps focus on its stick-only buttons when the stick drops under the open dialog, says why, and does nothing', async () => {
    seed();
    const sweep = mockSweep();
    const read = vi.spyOn(sdrService, 'readEepromDump');
    renderDialog();
    await screen.findByText('3.200 MS/s');
    const save = screen.getByRole('button', { name: 'Save EEPROM dump' });
    const again = screen.getByRole('button', { name: 'Run the test again' });
    save.focus();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    act(() => {
      sdrService.radio = null;
      sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: false });
    });
    const why = 'The stick is not connected: connect it again to save the EEPROM or run the test.';
    expect(save).toHaveFocus();
    expect(screen.getByText(why)).toBeVisible();
    // No "Connected" badge next to a line saying it is not.
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    for (const button of [save, again]) {
      expect(button).not.toBeDisabled();
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(why);
    }
    const calls = sweep.mock.calls.length;
    fireEvent.click(save);
    fireEvent.click(again);
    await act(async () => {});
    expect(read).not.toHaveBeenCalled();
    expect(sweep.mock.calls.length).toBe(calls);
  });

  // The dialog no longer carries the EEPROM sentence.
  it('shows no EEPROM write warning, and keeps Save EEPROM dump', async () => {
    seed();
    mockSweep();
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Blog V4' });
    expect(within(dialog).queryByText(/EEPROM is only read/)).toBeNull();
    expect(within(dialog).queryByText(/brick/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Save EEPROM dump' })).toBeInTheDocument();
  });

  // Seen on a real stick: "Not recommended"
  // showed at once and the real rows came later. A sweep the dialog itself
  // gave up on (the mount it started from went away: StrictMode's first
  // mount here, a fast reopen in the app) is cancelled mid-rate, and the
  // stick reports that rate measured over no time at all. Nothing from it
  // may reach the table or the status line: the dialog says "Testing…"
  // until ITS sweep reports a rate.
  it('shows "Testing…" and no verdict until its own sweep reports a rate, whatever an abandoned sweep reports', async () => {
    seed();
    let busy = false;
    let cancelled = false;
    let releaseSecond;
    const secondGo = new Promise(resolve => { releaseSecond = resolve; });
    vi.spyOn(sdrService, 'cancelUsbTest').mockImplementation(() => { cancelled = true; });
    let call = 0;
    vi.spyOn(sdrService, 'runUsbTest').mockImplementation(async ({ onRate, aborted } = {}) => {
      const n = ++call;
      // Single flight, as the service: a second sweep waits for the first.
      while (busy) {
        if (aborted?.()) return [];
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      busy = true;
      cancelled = false;
      try {
        if (n === 1) {
          // Wait for the cancel, then report the cut rate as the stick does.
          while (!cancelled) await new Promise(resolve => setTimeout(resolve, 5));
          const cut = { sampleRate: 3200000, successRate: 0, avgTransferTimeMs: 0, recommendation: 'not_recommended' };
          onRate?.(cut, 0, 6);
          return [cut];
        }
        await secondGo;
        for (const [index, result] of SWEEP.entries()) onRate?.(result, index, SWEEP.length);
        return SWEEP;
      } finally {
        busy = false;
      }
    });
    // StrictMode at the root, as `next dev` renders the app: RTL's own
    // option (the helpers' StrictMode sits inside a wrapper, where React 19
    // does not replay a mount's effects).
    renderWithDevice(<DeviceInfoDialog open onClose={() => {}} />, { wrapper: SdrProvider, reactStrictMode: true });
    const dialog = await screen.findByRole('dialog', { name: 'Blog V4' });
    // StrictMode mounted, cleaned up (cancel) and mounted again: let the
    // abandoned first sweep end and the second one start waiting.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    expect(call).toBe(2);
    expect(within(dialog).queryByText(/Not recommended/)).toBeNull();
    expect(within(dialog).queryByText('0 %')).toBeNull();
    expect(within(dialog).queryByText(/stopped/)).toBeNull();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Testing 3.200 MS/s (0 of 6)…');
    expect(within(dialog).getByRole('button', { name: 'Run the test again' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => { releaseSecond(); await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(within(dialog).getByText('96.8 %')).toBeInTheDocument();
    expect(within(dialog).getByText('Not recommended')).toBeInTheDocument();
    expect(within(dialog).getByRole('status')).toHaveTextContent(/Ran .* UTC · 5 s per rate/);
  });

  it('cancels the sweep when it unmounts', () => {
    seed();
    mockSweep([]);
    const cancel = vi.spyOn(sdrService, 'cancelUsbTest');
    const { unmount } = renderDialog();
    unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it('saves the EEPROM dump with the serial in the name', async () => {
    seed();
    mockSweep([]);
    vi.spyOn(sdrService, 'readEepromDump').mockResolvedValue(new Uint8Array(256).fill(0x42));
    let blob = null;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(b => { blob = b; return 'blob:x'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const anchors = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag, ...rest) => {
      const el = origCreate(tag, ...rest);
      if (tag === 'a') anchors.push(el);
      return el;
    });
    const { user } = renderDialog();
    await user.click(await screen.findByRole('button', { name: 'Save EEPROM dump' }));
    expect(new Uint8Array(await blob.arrayBuffer())).toHaveLength(256);
    expect(anchors[0].download).toBe('rtl-sdr-eeprom-00000001.bin');
  });
});

describe('Source device-info entries and forced Bias-T', () => {
  const saved = {
    status: sdrService.status,
    deviceInfo: sdrService.deviceInfo,
    radio: sdrService.radio,
    settings: { ...sdrService.settings },
  };
  afterEach(() => {
    sdrService.status = saved.status;
    sdrService.deviceInfo = saved.deviceInfo;
    sdrService.radio = saved.radio;
    sdrService.settings = { ...saved.settings };
    vi.restoreAllMocks();
  });

  // The icon button beside the name is gone; in the rail the
  // dialog opens from the sample rate's "Test USB" link.
  it('opens the dialog from the Test USB link', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.deviceInfo = { ...INFO };
    sdrService.radio = { isBiasTeeEnabled: () => false, getDevice: () => null };
    mockSweep([]);
    const { user } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.queryByRole('button', { name: 'Device info and USB test' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Test USB' }));
    expect(await screen.findByRole('dialog', { name: 'Blog V4' })).toBeInTheDocument();
  });

  it('locks the Bias-T switch read-only on a hardwired stick', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.deviceInfo = {
      ...INFO, label: 'Nooelec SMArTee', manufacturer: 'Nooelec', biasTForced: 'hardwired',
    };
    sdrService.radio = { isBiasTeeEnabled: () => false, getDevice: () => null };
    const biasT = vi.spyOn(sdrService, 'setBiasT');
    const { user } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    const row = screen.getByRole('switch', { name: /Bias-T/ });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Hardwired')).toBeInTheDocument();
    expect(screen.getByText(/wired on; it cannot be switched off/)).toBeInTheDocument();
    await user.click(row);
    expect(biasT).not.toHaveBeenCalled();
  });
});

// The identity labels are words of each language, written in
// sentence case (the readout's overline style draws them in capitals).
describe('DeviceInfoDialog labels', () => {
  const KEYS = ['manufacturer', 'product', 'serial', 'usbId', 'tuner', 'crystal'];
  const EXPECTED = {
    en: ['Manufacturer', 'Product', 'Serial number', 'USB ID', 'Tuner', 'Crystal'],
    pl: ['Producent', 'Produkt', 'Numer seryjny', 'ID USB', 'Tuner', 'Kwarc'],
    de: ['Hersteller', 'Produkt', 'Seriennummer', 'USB-ID', 'Tuner', 'Quarz'],
    it: ['Produttore', 'Prodotto', 'Numero di serie', 'ID USB', 'Sintonizzatore', 'Quarzo'],
  };
  it.each(Object.keys(EXPECTED))('%s: each label in its language', async locale => {
    const { default: messages } = await import(`@/i18n/messages/${locale}/SdrDeviceInfo.json`);
    expect(KEYS.map(key => messages[key])).toEqual(EXPECTED[locale]);
  });
});


/* In a file session the dialog is "File info": the recording's
 * facts (format, rate, length, start, centre, size) and the band it covers;
 * no USB identity, no sweep, no EEPROM, no "Connected" badge. */
describe('File info', () => {
  let restore;
  afterEach(() => {
    restore?.();
    vi.restoreAllMocks();
  });

  it('lists the recording, its band and nothing of a stick', async () => {
    restore = keepService(sdrService);
    fileSession(sdrService);
    const sweep = mockSweep();
    renderWithDevice(<DeviceInfoDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    const dialog = await screen.findByRole('dialog', { name: FILE_INFO.label });
    expect(sweep).not.toHaveBeenCalled();
    for (const text of ['Raw IQ · cu8', '1.02 MS/s', '10:05', '2026-10-24 12:10:42 UTC', '145.000 MHz']) {
      expect(within(dialog).getByText(text), text).toBeInTheDocument();
    }
    expect(within(dialog).getByText('144.488–145.512 MHz')).toBeInTheDocument();
    expect(within(dialog).getByText('Centre guessed from the file name')).toBeInTheDocument();
    for (const label of ['Manufacturer', 'USB ID', 'Serial number', 'Tuner']) {
      expect(within(dialog).queryByText(label), label).not.toBeInTheDocument();
    }
    expect(within(dialog).queryByText('Connected')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('table')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'In this recording' })).toBeInTheDocument();
  });

  it('says when the file names no start', async () => {
    restore = keepService(sdrService);
    fileSession(sdrService, { info: { ...FILE_INFO, file: { ...FILE_INFO.file, startedAt: null } } });
    renderWithDevice(<DeviceInfoDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    const dialog = await screen.findByRole('dialog', { name: FILE_INFO.label });
    expect(within(dialog).getByText('Not in the file')).toBeInTheDocument();
  });
});
