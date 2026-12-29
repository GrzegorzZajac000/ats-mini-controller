/* Contract: every connect failure the card shows has
 * "Send a report", same as the ATS Mini's connect card. It hands the report
 * dialog the error's CODE as its class and nothing else (not `detail`, which
 * can carry device text). A closed picker is no failure: no button, no report. */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { startFrictionTracker } from '@/analytics/frictionTracker';
import { startAnalytics } from '@/analytics/track';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrConnectCard from './SdrConnectCard';

const CODES = ['no-usb', 'winusb', 'linux-busy', 'unknown-tuner', 'transfer'];
const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, radio: sdrService.radio };
let opened;
const onOpen = payload => opened(payload);

beforeEach(() => {
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [], addEventListener() {}, removeEventListener() {} }, configurable: true });
  opened = vi.fn();
  eventBus.on('report:open', onOpen);
});
afterEach(() => {
  eventBus.off('report:open', onOpen);
  Object.assign(sdrService, saved);
  delete navigator.usb;
  vi.restoreAllMocks();
});

const showError = async code => {
  const view = renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
  await act(async () => { sdrService.setStatus(SDR_STATUS.ERROR, { code, detail: 'DETAIL-SECRET' }); });
  return view;
};

describe('the report action in the SDR connect errors', () => {
  it.each(CODES)('%s: one "Send a report" button that opens the report with the code only', async code => {
    const { user } = await showError(code);
    const button = screen.getByRole('button', { name: 'Send a report' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    await user.click(button);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledWith({ source: 'connect_failed', error: { name: code } });
    expect(JSON.stringify(opened.mock.calls)).not.toContain('DETAIL-SECRET');
  });

  it('a closed picker shows the quiet line and no report button', async () => {
    const { user } = renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    await user.click(screen.getByRole('button', { name: /choose your receiver/i }));
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send a report' })).toBeNull();
    expect(opened).not.toHaveBeenCalled();
  });

  it('no failure, no button', () => {
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    expect(screen.queryByRole('button', { name: 'Send a report' })).toBeNull();
  });
});

/* Contract: a tab closed with a connect error
 * still on screen is a flow_abandon { flow: 'sdr_connect_error', step: the
 * code }: the existing data-flow mechanism (frictionTracker.js), a fixed
 * word per banner, never the error's text. Not on the quiet cancel line, and
 * not while the banner's own reopen runs (the connect's step covers that). */
describe('leaving with a connect error on screen', () => {
  let stop;
  const abandons = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'flow_abandon').map(a => a[2]);
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
    window.localStorage.clear(); resetConsentForTests();
    window.dataLayer = undefined; window.gtag = undefined;
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    saveChoice({ analytics: true }); startAnalytics();
    stop = startFrictionTracker();
  });
  afterEach(() => { stop(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it.each(CODES)('%s: flow_abandon { flow: sdr_connect_error, step: the code } at pagehide', async code => {
    await showError(code);
    window.dispatchEvent(new Event('pagehide'));
    const sent = abandons();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ flow: 'sdr_connect_error', step: code });
    expect(JSON.stringify(sent)).not.toContain('DETAIL-SECRET');
  });

  it('a code outside the banners is the generic banner\'s step, never the code\'s own text', async () => {
    await showError('Some free text');
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons()[0]).toMatchObject({ flow: 'sdr_connect_error', step: 'transfer' });
  });

  it('no error, a closed picker, or the banner\'s own reopen running: no such abandon', async () => {
    const { user } = renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    await user.click(screen.getByRole('button', { name: /choose your receiver/i }));
    expect(document.querySelector('[data-flow]')).toBeNull();
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons()).toEqual([]);

    vi.spyOn(sdrService, 'resolvePendingDevice').mockResolvedValue(null);
    sdrService.connect.mockImplementation(() => {
      sdrService.setStatus(SDR_STATUS.STARTING, null);
      return new Promise(() => {});
    });
    await act(async () => { sdrService.setStatus(SDR_STATUS.ERROR, { code: 'winusb', detail: 'x' }); });
    expect(document.querySelector('[data-flow="sdr_connect_error"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {});
    expect(screen.getByTestId('sdr-error-winusb')).not.toHaveAttribute('data-flow');
    // Leaving now is a connect still opening, not an error left on screen.
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons().filter(a => a.flow === 'sdr_connect_error')).toEqual([]);
  });
});
