/* Contract: a tune a recording cannot hold (the service
 * refuses it with `{ code: 'outsideRecording', fromHz, toHz }` before
 * anything moves) is one polite toast that names the recording's band in the
 * page's decimal ("This recording covers 144.488–145.512 MHz."), from every
 * guarded tune and from the VFO bar's field; any other refusal keeps
 * "Could not tune VFO A to … MHz.". */
import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messagesDe from '@/i18n/messages/de/index.js';
import messagesEn from '@/i18n/messages/en/index.js';
import messagesEnSdr from '@/i18n/messages/en/sdr.js';
import messagesDeSdr from '@/i18n/messages/de/sdr.js';
import sdrService from '@/sdr/SdrService';
import { DeviceContexts, makeDeviceControl, renderWithDevice } from '../../../tests/utils/contexts';
import { fileSession, keepService } from '../../../tests/unit/helpers/sdrFileUi';
import { SdrProvider } from './SdrProvider/SdrProvider';
import { useTuneGuard } from './tuneFailure';

const OUTSIDE = () => Object.assign(new Error('Outside the recording'), { code: 'outsideRecording', fromHz: 144_488_000, toHz: 145_512_000 });

const deMessages = { ...messagesDe, ...messagesDeSdr };
const enMessages = { ...messagesEn, ...messagesEnSdr };
function guardIn(locale) {
  const control = makeDeviceControl();
  const wrapper = ({ children }) => (
    <NextIntlClientProvider locale={locale} messages={locale === 'de' ? deMessages : enMessages} timeZone="UTC">
      <DeviceContexts control={control}>{children}</DeviceContexts>
    </NextIntlClientProvider>
  );
  return { control, ...renderHook(() => useTuneGuard(), { wrapper }) };
}

describe('the outside-the-recording refusal', () => {
  let restore;
  beforeEach(() => { restore = keepService(sdrService); });
  afterEach(() => {
    restore();
    vi.restoreAllMocks();
  });

  it('names the band, not the frequency that failed', async () => {
    const { result, control } = guardIn('en');
    let ok;
    await act(async () => { ok = await result.current(() => Promise.reject(OUTSIDE()), 'A', 146_000_000); });
    expect(ok).toBe(false);
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'This recording covers 144.488–145.512 MHz.', 'warning', expect.any(Number), null, { live: 'polite' },
    );
  });

  it('says it with the decimal comma in German', async () => {
    const { result, control } = guardIn('de');
    await act(async () => { await result.current(() => Promise.reject(OUTSIDE()), 'B', 146_000_000); });
    expect(control.toast.showToast.mock.calls[0][0]).toMatch(/144,488–145,512 MHz/);
  });

  it('keeps "Could not tune" for any other refusal (positive control)', async () => {
    const { result, control } = guardIn('en');
    await act(async () => { await result.current(() => Promise.reject(new Error('no')), 'C', 146_000_000); });
    expect(control.toast.showToast.mock.calls[0][0]).toBe('Could not tune VFO C to 146.000 MHz.');
  });

  it('the VFO bar\'s typed entry outside the band toasts the band too', async () => {
    fileSession(sdrService);
    const { VfoTuningRow } = await import('./SdrTuning/VfoBar');
    vi.spyOn(sdrService, 'tune').mockRejectedValue(OUTSIDE());
    const vfo = sdrService.getActiveVfo();
    const { control } = renderWithDevice(<VfoTuningRow vfo={vfo} />, { wrapper: SdrProvider });
    const spin = screen.getByRole('spinbutton', { name: `VFO ${vfo.id} frequency` });
    // A frequency past the band's top is typed, not refused as "not a
    // frequency": the band is what the user needs to hear.
    for (const key of '146M') fireEvent.keyDown(spin, { key });
    fireEvent.keyDown(spin, { key: 'Enter' });
    await act(async () => {});
    expect(sdrService.tune).toHaveBeenCalledWith(vfo.id, 146_000_000);
    expect(control.toast.showToast.mock.calls.at(-1)[0]).toBe('This recording covers 144.488–145.512 MHz.');
  });
});
