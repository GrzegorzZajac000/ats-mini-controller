/* Contract: in a file session the Source panel says
 * "Connection · File" and lists the recording (name, format, rate, length,
 * start, size) as label-value pairs, offers the centre frequency as a field
 * in the page's decimal (setFileCentre, nothing stored) with the
 * "guessed" note while the centre came from the file name, says that the
 * session's changes are not saved, and closes the file with "Close the
 * file", focus then inside the connect card. None of the stick's rows. */
import { act, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import messagesDe from '@/i18n/messages/de/index.js';
import messagesDeSdr from '@/i18n/messages/de/sdr.js';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { FILE_INFO, fileSession, keepService } from '../../../../tests/unit/helpers/sdrFileUi';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrStatusBar from '../SdrStatusBar/SdrStatusBar';
import SdrWorkspace from '../SdrWorkspace/SdrWorkspace';
import SourceBody from './SourceBody';

const deMessages = { ...messagesDe, ...messagesDeSdr };
function German({ children }) {
  return (
    <SdrProvider>
      <NextIntlClientProvider locale="de" messages={deMessages} timeZone="UTC">{children}</NextIntlClientProvider>
    </SdrProvider>
  );
}

let restore;
beforeEach(() => { restore = keepService(sdrService); });
afterEach(() => {
  restore();
  vi.restoreAllMocks();
});

// A label-value row of the file list (a <dl>'s dt + dd).
const valueOf = label => {
  const term = screen.getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent;
};

describe('the Source panel in a file session', () => {
  it('says "Connection · File" and lists the recording, none of the stick\'s rows', () => {
    fileSession(sdrService);
    renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.getByText('Connection').closest('[class*="row"]')).toHaveTextContent(/^Connection\s*File$/);
    expect(screen.getByText(FILE_INFO.label)).toBeInTheDocument();
    expect(valueOf('Format')).toBe('Raw IQ · cu8');
    expect(valueOf('Sample rate')).toBe('1.02 MS/s');
    expect(valueOf('Length')).toBe('10:05');
    expect(valueOf('Start')).toBe('2026-10-24 12:10:42 UTC');
    expect(valueOf('Size')).toBe('1.2 GB');
    for (const name of ['Sample rate', 'Decimation', 'Gain', 'HF', 'Bias-T', 'Correction', 'Tuner bandwidth', 'Converter offset']) {
      expect(screen.queryByRole('combobox', { name: new RegExp(`^${name}`) }), name).not.toBeInTheDocument();
      expect(screen.queryByRole('switch', { name: new RegExp(`^${name}`) }), name).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('textbox', { name: /Converter|Correction/ })).not.toBeInTheDocument();
    // The stick's tools are not there, so neither is the line saying they wait.
    expect(screen.queryByText(/Connect the stick/)).not.toBeInTheDocument();
    expect(screen.getByText('Changes made while a file plays are not saved.')).toBeInTheDocument();
  });

  it('keeps the IQ clean-up switches: they work on a file as on a stick', () => {
    fileSession(sdrService);
    renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.getByRole('switch', { name: /DC/ })).toBeInTheDocument();
  });

  it('offers the centre in MHz and corrects it with setFileCentre, the guessed note while approximate', async () => {
    fileSession(sdrService);
    const setCentre = vi.spyOn(sdrService, 'setFileCentre').mockReturnValue({ ok: true });
    const { user } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    const field = screen.getByRole('textbox', { name: 'Centre frequency' });
    expect(field).toHaveValue('145.000');
    expect(field).toHaveAccessibleDescription(/Guessed from the file name: check it\./);
    await user.clear(field);
    await user.type(field, '145.0125{Enter}');
    expect(setCentre).toHaveBeenCalledWith(145_012_500);
  });

  it('drops the guessed note once the centre is known', () => {
    fileSession(sdrService, { info: { ...FILE_INFO, file: { ...FILE_INFO.file, centreApprox: false } } });
    renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.queryByText(/Guessed from the file name/)).not.toBeInTheDocument();
  });

  it('reads and writes the centre with the page\'s decimal comma (de)', async () => {
    fileSession(sdrService);
    const setCentre = vi.spyOn(sdrService, 'setFileCentre').mockReturnValue({ ok: true });
    const { user } = renderWithDevice(<SourceBody />, { wrapper: German });
    const field = screen.getByRole('textbox', { name: 'Mittenfrequenz' });
    expect(field).toHaveValue('145,000');
    await user.clear(field);
    await user.type(field, '144,9{Enter}');
    expect(setCentre).toHaveBeenCalledWith(144_900_000);
  });

  it('keeps the old value on an entry that is no frequency', async () => {
    fileSession(sdrService);
    const setCentre = vi.spyOn(sdrService, 'setFileCentre');
    const { user } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    const field = screen.getByRole('textbox', { name: 'Centre frequency' });
    await user.clear(field);
    await user.type(field, 'abc{Enter}');
    expect(setCentre).not.toHaveBeenCalled();
    expect(field).toHaveValue('145.000');
  });

  it('keeps the old value on a centre the receiver cannot name: 0 MHz or past 2 GHz, as the open dialog', async () => {
    fileSession(sdrService);
    const setCentre = vi.spyOn(sdrService, 'setFileCentre').mockReturnValue({ ok: true });
    const { user } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    const field = screen.getByRole('textbox', { name: 'Centre frequency' });
    for (const text of ['0', '2000.5', '5800']) {
      await user.clear(field);
      await user.type(field, `${text}{Enter}`);
      expect(setCentre, text).not.toHaveBeenCalled();
      expect(field).toHaveValue('145.000');
    }
    // The ceiling itself is a centre (positive control).
    await user.clear(field);
    await user.type(field, '2000{Enter}');
    expect(setCentre).toHaveBeenCalledWith(2_000_000_000);
  });

  it('closes the file with "Close the file", focus then inside the connect card', async () => {
    fileSession(sdrService);
    sdrService.radio = null;
    const disconnect = vi.spyOn(sdrService, 'disconnect');
    const { user } = renderWithDevice(<><SdrStatusBar /><SdrWorkspace /></>, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    const rail = screen.getByTestId('sdr-settings-rail');
    await user.click(within(rail).getByRole('button', { name: 'Close the file' }));
    expect(disconnect).toHaveBeenCalledOnce();
    const card = await screen.findByTestId('sdr-connect');
    await waitFor(() => expect(card.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
  });

  it('shows the stick\'s rows again once a stick is the source (positive control)', () => {
    fileSession(sdrService);
    const view = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.queryByRole('combobox', { name: /^Decimation/ })).not.toBeInTheDocument();
    view.unmount();
    restore();
    act(() => {
      sdrService.status = SDR_STATUS.IDLE;
      sdrService.deviceInfo = null;
      eventBus.emit('sdrStatus', sdrService.snapshotStatus());
      eventBus.emit('sdrSettings', sdrService.snapshotSettings());
    });
    renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.getByRole('combobox', { name: /^Decimation/ })).toBeInTheDocument();
    expect(screen.getByText('Connection').closest('[class*="row"]')).toHaveTextContent(/^Connection\s*USB$/);
  });
});
