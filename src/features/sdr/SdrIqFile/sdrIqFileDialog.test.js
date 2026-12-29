/* Contract: one way to open an IQ file.
 * The hidden <input type="file" multiple> takes the pick, the service
 * probes it (never the driver itself), a file whose rate and centre come
 * from its metadata opens at once, any other asks in a modal dialog: the
 * summary, the centre (required when unknown, prefilled from a hint and
 * saying so), the rate and the datatype only when the file does not say.
 * Field errors are inline, named by aria-describedby, and focus goes to the
 * first invalid field. A refusal is ONE alert with "Choose again". Focus
 * returns to the opener on Cancel / Escape and goes to the frequency field
 * on success; a cancelled open is quiet. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import messagesDe from '@/i18n/messages/de/index.js';
import messagesDeSdr from '@/i18n/messages/de/sdr.js';
import messagesIt from '@/i18n/messages/it/index.js';
import messagesItSdr from '@/i18n/messages/it/sdr.js';
import messagesPl from '@/i18n/messages/pl/index.js';
import messagesPlSdr from '@/i18n/messages/pl/sdr.js';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { useOpenIqFile } from './useOpenIqFile';

const LOCALE_MESSAGES = {
  pl: { ...messagesPl, ...messagesPlSdr },
  de: { ...messagesDe, ...messagesDeSdr },
  it: { ...messagesIt, ...messagesItSdr },
};

function file(name, bytes = 64) {
  return new File([new Uint8Array(bytes)], name);
}

const DATA = { offset: 0, bytes: 8_192_000 };

function probeOf(overrides) {
  return {
    container: 'wav',
    name: 'capture.wav',
    sampleFormat: 'cu8',
    sampleRate: 1_024_000,
    centreHz: 145_000_000,
    centreFrom: 'comment',
    centreApprox: false,
    centreChanges: false,
    startedAt: '2026-10-24T12:00:00.000Z',
    frames: 4_096_000,
    durationSec: 4,
    sizeBytes: 8_192_100,
    hint: {},
    data: { ...DATA, file: file('capture.wav') },
    rateFrom: 'wav',
    complete: true,
    ...overrides,
  };
}

// Our own capture with the ICMT comment: rate and centre from metadata.
const COMPLETE = probeOf({});
// A GQRX raw file: rate and centre from its name only.
const GQRX = probeOf({
  container: 'raw', name: 'gqrx_20261024_120000_145500000_1024000_fc.raw', sampleFormat: 'cf32',
  centreHz: 145_500_000, centreFrom: 'gqrx', startedAt: null, frames: 1_024_000, durationSec: 1, rateFrom: 'gqrx', complete: false,
});
// An older capture of ours: the name names the VFO, not the centre.
const APPROX = probeOf({
  name: '145500000_NFM_20261024T120000Z_iq.wav', centreHz: 145_500_000, centreFrom: 'name', centreApprox: true,
  hint: { vfoHz: 145_500_000, mode: 'nfm' }, complete: false,
});
// rtl_sdr's .bin: nothing known but the guess at its datatype.
const UNKNOWN = probeOf({
  container: 'raw', name: 'capture.bin', sampleRate: null, centreHz: null, centreFrom: null, startedAt: null,
  frames: 4_096_000, durationSec: null, rateFrom: null, complete: false,
});

function fakeService({ probe = COMPLETE, open = { ok: true } } = {}) {
  return {
    probeIqFile: vi.fn(async () => (probe.ok === false ? probe : { ok: true, probe })),
    openIqFile: vi.fn(async () => open),
    openRecordingAsSource: vi.fn(async () => open),
    snapshotStatus: () => ({ status: 'idle', error: null }),
  };
}

function Harness({ service, inlineAlert = false }) {
  const flow = useOpenIqFile({ service, inlineAlert });
  return (
    <>
      <button type="button" onClick={event => flow.openPicker(event.currentTarget)}>Open</button>
      <button type="button" onClick={event => flow.openRecording('rec-1', event.currentTarget, { name: 'rec-1_iq.sigmf-meta' })}>Open as source</button>
      {flow.input}
      {flow.dialog}
      {flow.alert}
      <input data-sdr-freq="" aria-label="VFO A frequency" />
    </>
  );
}

function localeWrapper(locale) {
  return function LocaleWrapper({ children }) {
    return (
      <NextIntlClientProvider locale={locale} messages={LOCALE_MESSAGES[locale]} timeZone="UTC">
        <SdrProvider>{children}</SdrProvider>
      </NextIntlClientProvider>
    );
  };
}

function setup(service, { inlineAlert = false, locale = null } = {}) {
  const view = renderWithDevice(<Harness service={service} inlineAlert={inlineAlert} />, {
    wrapper: locale ? localeWrapper(locale) : SdrProvider,
  });
  const input = () => document.querySelector('input[data-testid="sdr-iq-input"]');
  // The user's way in: the opener takes focus, then the picker answers.
  const pick = async (...files) => {
    const opener = screen.getByRole('button', { name: 'Open' });
    await view.user.click(opener);
    await act(async () => {
      fireEvent.change(input(), { target: { files: files.length ? files : [file('capture.wav')] } });
    });
    return opener;
  };
  return { ...view, input, pick };
}

const dialog = () => screen.queryByRole('dialog');

describe('opening an IQ file', () => {
  afterEach(() => vi.restoreAllMocks());

  it('offers a hidden multiple file input that takes the IQ formats, clicked by openPicker', async () => {
    const service = fakeService();
    const { input, user } = setup(service);
    const element = input();
    expect(element).toHaveAttribute('type', 'file');
    expect(element).toHaveAttribute('multiple');
    expect(element.getAttribute('accept')).toContain('.sigmf-meta');
    expect(element.getAttribute('accept')).toContain('.wav');
    expect(element).toHaveAttribute('tabindex', '-1');
    const click = vi.spyOn(element, 'click');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(click).toHaveBeenCalledOnce();
  });

  it('opens a file whose rate and centre come from its metadata at once, with no dialog, and focuses the frequency field', async () => {
    const service = fakeService();
    const { pick } = setup(service);
    const picked = file('capture.wav');
    await pick(picked);
    expect(service.probeIqFile).toHaveBeenCalledWith([picked]);
    await waitFor(() => expect(service.openIqFile).toHaveBeenCalledWith(COMPLETE, {}));
    expect(dialog()).toBeNull();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'VFO A frequency' })).toHaveFocus());
  });

  it('asks in the dialog when complete metadata states a centre the receiver cannot name', async () => {
    const service = fakeService({ probe: { ...COMPLETE, centreHz: 24_000_000_000 } });
    const { pick } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    expect(within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' })).toHaveValue('');
    expect(service.openIqFile).not.toHaveBeenCalled();
  });

  it('passes every chosen file to the probe (a SigMF pair is chosen together)', async () => {
    const service = fakeService();
    const { pick } = setup(service);
    const meta = file('x.sigmf-meta');
    const data = file('x.sigmf-data');
    await pick(meta, data);
    expect(service.probeIqFile).toHaveBeenCalledWith([meta, data]);
  });

  it('shows the summary of a file that needs the dialog', async () => {
    const service = fakeService({ probe: GQRX });
    const { pick } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog', { name: 'Open an IQ recording' });
    expect(box).toHaveTextContent('gqrx_20261024_120000_145500000_1024000_fc.raw');
    expect(box).toHaveTextContent('Raw IQ · cf32');
    expect(box).toHaveTextContent('1.024 MS/s');
    expect(box).toHaveTextContent('00:01');
    expect(within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' })).toHaveValue('145.500');
    expect(box).toHaveTextContent('From the file name.');
    expect(service.openIqFile).not.toHaveBeenCalled();
  });

  it('prefills an approximate centre from our old file name and says it may differ', async () => {
    const service = fakeService({ probe: APPROX });
    const { pick } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    const centre = within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' });
    expect(centre).toHaveValue('145.500');
    expect(centre).toHaveAccessibleDescription(/tuned frequency/);
    // A WAV states its rate, and only raw files have a datatype to choose.
    expect(within(box).queryByRole('textbox', { name: /Sample rate/ })).toBeNull();
    expect(within(box).queryByRole('combobox', { name: 'Sample type' })).toBeNull();
  });

  it('asks for the rate and the datatype only for a file that does not say', async () => {
    const service = fakeService({ probe: UNKNOWN });
    const { pick } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    expect(within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' })).toHaveValue('');
    expect(within(box).getByRole('textbox', { name: 'Sample rate (MS/s)' })).toBeInTheDocument();
    expect(within(box).getByRole('combobox', { name: 'Sample type' })).toHaveValue('cu8');
    expect(box).toHaveTextContent('Unknown');
  });

  it('requires the centre when unknown: Play keeps the dialog, marks the field and focuses it', async () => {
    const service = fakeService({ probe: UNKNOWN });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.type(within(box).getByRole('textbox', { name: 'Sample rate (MS/s)' }), '2.048');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    const centre = within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' });
    expect(centre).toHaveAttribute('aria-invalid', 'true');
    expect(centre).toHaveAccessibleDescription(/Type the centre frequency in MHz/);
    expect(centre).toHaveFocus();
    expect(service.openIqFile).not.toHaveBeenCalled();
  });

  // The probe bounds nothing a name or metadata states.
  it.each([
    ['far above the receiver', 9_000_000_000],
    ['zero', 0],
    ['negative', -5_000_000],
  ])('treats a hinted centre %s as missing, and refuses a typed one out of range', async (_, centreHz) => {
    const service = fakeService({ probe: { ...APPROX, centreHz, centreFrom: 'sigmf', centreApprox: false } });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    const centre = within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' });
    expect(centre).toHaveValue('');
    expect(centre).toHaveAccessibleDescription('The frequency in the middle of the recording.');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    expect(centre).toHaveAccessibleDescription(/Type the centre frequency in MHz/);
    await user.type(centre, '2500');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    expect(centre).toHaveAttribute('aria-invalid', 'true');
    expect(centre).toHaveAccessibleDescription(/above 0 and up to 2000 MHz/);
    expect(centre).toHaveFocus();
    await user.clear(centre);
    await user.type(centre, '0');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    expect(centre).toHaveAccessibleDescription(/above 0 and up to 2000 MHz/);
    expect(service.openIqFile).not.toHaveBeenCalled();
  });

  it('focuses the first invalid field on submit: the centre when both it and the rate are wrong', async () => {
    const service = fakeService({ probe: UNKNOWN });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.type(within(box).getByRole('textbox', { name: 'Sample rate (MS/s)' }), '99');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    const centre = within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' });
    const rate = within(box).getByRole('textbox', { name: 'Sample rate (MS/s)' });
    expect(centre).toHaveAttribute('aria-invalid', 'true');
    expect(rate).toHaveAttribute('aria-invalid', 'true');
    expect(centre).toHaveFocus();
  });

  it('focuses the first invalid field on submit: the rate when only it is wrong', async () => {
    const service = fakeService({ probe: UNKNOWN });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.type(within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' }), '145.5');
    const rate = within(box).getByRole('textbox', { name: 'Sample rate (MS/s)' });
    await user.type(rate, '9');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    expect(rate).toHaveAttribute('aria-invalid', 'true');
    expect(rate).toHaveAccessibleDescription(/from 0.048 to 3.2 MS\/s/);
    expect(rate).toHaveFocus();
    expect(within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' })).not.toHaveAttribute('aria-invalid');
  });

  it('opens with the typed centre, rate and datatype, then focuses the frequency field', async () => {
    const service = fakeService({ probe: UNKNOWN });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.type(within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' }), '145.5');
    await user.type(within(box).getByRole('textbox', { name: 'Sample rate (MS/s)' }), '2.048');
    await user.selectOptions(within(box).getByRole('combobox', { name: 'Sample type' }), 'cs16');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(service.openIqFile).toHaveBeenCalledWith(UNKNOWN, {
      centreHz: 145_500_000, sampleRate: 2_048_000, sampleFormat: 'cs16',
    }));
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'VFO A frequency' })).toHaveFocus());
  });

  it('sends only the centre for a file that knows its rate', async () => {
    const service = fakeService({ probe: GQRX });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(service.openIqFile).toHaveBeenCalledWith(GQRX, { centreHz: 145_500_000, sampleFormat: 'cf32' }));
  });

  it.each([
    ['pl', 'Częstotliwość środkowa (MHz)', 'Częstotliwość próbkowania (MS/s)', 'Odtwórz'],
    ['de', 'Mittenfrequenz (MHz)', 'Abtastrate (MS/s)', 'Abspielen'],
    ['it', 'Frequenza centrale (MHz)', 'Frequenza di campionamento (MS/s)', 'Riproduci'],
  ])('%s: reads the decimal comma (and still the point)', async (locale, centreName, rateName, play) => {
    const service = fakeService({ probe: UNKNOWN });
    const { pick, user } = setup(service, { locale });
    await pick();
    const box = await screen.findByRole('dialog');
    await user.type(within(box).getByRole('textbox', { name: centreName }), '145,5');
    await user.type(within(box).getByRole('textbox', { name: rateName }), '2.048');
    await user.click(within(box).getByRole('button', { name: play }));
    await waitFor(() => expect(service.openIqFile).toHaveBeenCalledWith(UNKNOWN, {
      centreHz: 145_500_000, sampleRate: 2_048_000, sampleFormat: 'cu8',
    }));
  });

  it('pl: prefills the centre with the decimal comma', async () => {
    const service = fakeService({ probe: GQRX });
    const { pick } = setup(service, { locale: 'pl' });
    await pick();
    const box = await screen.findByRole('dialog');
    expect(within(box).getByRole('textbox', { name: 'Częstotliwość środkowa (MHz)' })).toHaveValue('145,500');
  });

  const REFUSALS = [
    [{ ok: false, reason: 'notIq' }, /is not an IQ recording/],
    [{ ok: false, reason: 'unsupported', detail: 'channels' }, /two channels/],
    [{ ok: false, reason: 'unsupported', detail: 'bits' }, /sample size/],
    [{ ok: false, reason: 'unsupported', detail: 'float64' }, /64-bit float/],
    [{ ok: false, reason: 'unsupported', detail: 'datatype', datatype: 'ri16_be' }, /ri16_be/],
    [{ ok: false, reason: 'unsupported', detail: 'format' }, /PCM or 32-bit float/],
    [{ ok: false, reason: 'needsData' }, /\.sigmf-data/],
    [{ ok: false, reason: 'empty' }, /holds no samples/],
    [{ ok: false, reason: 'unreadable' }, /Could not read/],
    [{ ok: false, reason: 'tooFast', sampleRate: 10_000_000, limitHz: 3_200_000 }, /10 MS\/s.*3.2 MS\/s/],
    [{ ok: false, reason: 'tooSlow', sampleRate: 8000, limitHz: 48_000 }, /8 kS\/s.*48 kS\/s/],
  ];

  it.each(REFUSALS)('a %o refusal in the card is one alert with "Choose again"', async (refusal, text) => {
    const service = fakeService({ probe: refusal });
    const { pick, input, user } = setup(service, { inlineAlert: true });
    await pick();
    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(text);
    expect(dialog()).toBeNull();
    const click = vi.spyOn(input(), 'click');
    await user.click(screen.getByRole('button', { name: 'Choose again' }));
    expect(click).toHaveBeenCalledOnce();
    expect(service.openIqFile).not.toHaveBeenCalled();
  });

  it('a refusal outside the card shows in the dialog, as one alert, and Choose again picks inside it', async () => {
    const service = fakeService({ probe: { ok: false, reason: 'notIq' } });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    expect(within(box).getAllByRole('alert')).toHaveLength(1);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const inner = box.querySelector('input[type="file"]');
    const click = vi.spyOn(inner, 'click');
    await user.click(within(box).getByRole('button', { name: 'Choose again' }));
    expect(click).toHaveBeenCalledOnce();
  });

  it('a SigMF metadata file alone asks for its data file, with a re-pick', async () => {
    const service = fakeService({ probe: { ok: false, reason: 'needsData' } });
    const { pick, user, input } = setup(service, { inlineAlert: true });
    await pick(file('x.sigmf-meta'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose the .sigmf-meta and its .sigmf-data together.');
    // The re-pick with both files opens.
    service.probeIqFile.mockResolvedValueOnce({ ok: true, probe: COMPLETE });
    const click = vi.spyOn(input(), 'click');
    await user.click(screen.getByRole('button', { name: 'Choose again' }));
    expect(click).toHaveBeenCalledOnce();
    await act(async () => {
      fireEvent.change(input(), { target: { files: [file('x.sigmf-meta'), file('x.sigmf-data')] } });
    });
    await waitFor(() => expect(service.openIqFile).toHaveBeenCalledWith(COMPLETE, {}));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['recording', /Stop the recording first/],
    ['busy', /receiver is busy/],
    ['invalid', /not usable/],
    ['failed', /would not play/],
  ])('an open refused as %s is one alert in the open dialog, the form kept', async (reason, text) => {
    const service = fakeService({ probe: GQRX, open: { ok: false, reason } });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    const alerts = await within(box).findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(text);
    expect(within(box).getByRole('textbox', { name: 'Centre frequency (MHz)' })).toBeInTheDocument();
  });

  it('Cancel closes the dialog and puts focus back on the opener', async () => {
    const service = fakeService({ probe: GQRX });
    const { pick, user } = setup(service);
    const opener = await pick();
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
    expect(service.openIqFile).not.toHaveBeenCalled();
  });

  it('Escape closes the dialog and puts focus back on the opener', async () => {
    const service = fakeService({ probe: GQRX });
    const { pick, user } = setup(service);
    const opener = await pick();
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('Cancel while Play runs: the file that opens anyway still gets focus on the frequency field', async () => {
    let resolve;
    const service = fakeService({ probe: GQRX });
    service.openIqFile.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    await user.click(within(box).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => resolve({ ok: true }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'VFO A frequency' })).toHaveFocus());
  });

  it('Cancel while Play runs: a refusal that follows is still said, once', async () => {
    let resolve;
    const service = fakeService({ probe: GQRX });
    service.openIqFile.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const { pick, user } = setup(service, { inlineAlert: true });
    await pick();
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    await user.click(within(box).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => resolve({ ok: false, reason: 'busy' }));
    expect(await screen.findAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(/The receiver is busy/);
  });

  it('a cancelled open (a Disconnect meanwhile) is quiet: no alert, the dialog closed, focus on the opener', async () => {
    const service = fakeService({ probe: GQRX, open: { ok: false, reason: 'cancelled' } });
    const { pick, user } = setup(service);
    const opener = await pick();
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('a recording reopened as the source needs no dialog; a refused probe says why', async () => {
    const service = fakeService({ open: { ok: false, reason: 'failed', probeReason: 'unreadable' } });
    const { user } = setup(service, { inlineAlert: true });
    await user.click(screen.getByRole('button', { name: 'Open as source' }));
    expect(service.openRecordingAsSource).toHaveBeenCalledWith('rec-1');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not read/);
  });

  it('a refused recording names its file (the {name} was empty)', async () => {
    const service = fakeService({ open: { ok: false, reason: 'failed', probeReason: 'unreadable' } });
    const { user } = setup(service, { inlineAlert: true });
    await user.click(screen.getByRole('button', { name: 'Open as source' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read rec-1_iq.sigmf-meta.');
  });

  it('"Choose again" inside the dialog keeps focus in the dialog when the new file is asked about', async () => {
    // An open refused from the dialog leaves the form and the refusal; the
    // second pick unmounts "Choose again" under focus.
    const service = fakeService({ probe: GQRX, open: { ok: false, reason: 'failed' } });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Play' }));
    await within(box).findByRole('alert');
    const again = within(box).getByRole('button', { name: 'Choose again' });
    await user.click(again);
    expect(again).toHaveFocus();
    await act(async () => {
      fireEvent.change(box.querySelector('input[data-testid="sdr-iq-input-dialog"]'), { target: { files: [file('other.raw')] } });
    });
    await waitFor(() => expect(within(box).queryByRole('alert')).toBeNull());
    expect(dialog()).not.toBeNull();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(box.contains(document.activeElement)).toBe(true);
  });

  it('an inline "Choose again" whose next file is refused too keeps focus off <body>, and says the new refusal', async () => {
    const service = fakeService({ probe: { ok: false, reason: 'notIq' } });
    const { pick, user, input } = setup(service, { inlineAlert: true });
    await pick();
    const first = await screen.findByRole('alert');
    const again = screen.getByRole('button', { name: 'Choose again' });
    await user.click(again);
    await act(async () => {
      fireEvent.change(input(), { target: { files: [file('other.raw')] } });
    });
    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('other.raw');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('an inline refusal replaced by a dialog question, then cancelled, gives focus back to the opener', async () => {
    const service = fakeService({ probe: { ok: false, reason: 'notIq' } });
    const { pick, user, input } = setup(service, { inlineAlert: true });
    const opener = await pick();
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Choose again' }));
    service.probeIqFile.mockResolvedValueOnce({ ok: true, probe: GQRX });
    await act(async () => {
      fireEvent.change(input(), { target: { files: [file('gqrx.raw')] } });
    });
    const box = await screen.findByRole('dialog');
    await user.click(within(box).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog()).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('"Choose again" inside a refusal-only dialog keeps focus in the dialog when the next file is refused too', async () => {
    const service = fakeService({ probe: { ok: false, reason: 'notIq' } });
    const { pick, user } = setup(service);
    await pick();
    const box = await screen.findByRole('dialog');
    const again = within(box).getByRole('button', { name: 'Choose again' });
    await waitFor(() => expect(again).toHaveFocus());
    await user.click(again);
    await act(async () => {
      fireEvent.change(box.querySelector('input[data-testid="sdr-iq-input-dialog"]'), { target: { files: [file('other.raw')] } });
    });
    await within(box).findByRole('alert');
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(box.contains(document.activeElement)).toBe(true);
  });
});
