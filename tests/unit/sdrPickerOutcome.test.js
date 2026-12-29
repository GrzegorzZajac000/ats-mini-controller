// App code (not a port). What the browser's USB
// picker rejected with reaches the analytics. connectOnce (byte-locked)
// treats every picker rejection as a silent cancel, and the person sees
// only "No stick chosen". RTL2832U.requestDevice keeps the rejection as the
// error's cause, the driver's requestDevice notes its class
// (sources/pickerRejection.js) and SdrService.setStatus hands it on the IDLE
// that follows as `facts.picker`: a dismissed picker (NotFoundError) is a
// `cancelled` result, a picker that failed (a SecurityError: the click's
// activation ran out while the driver's code loaded) an error
// `picker-SecurityError`. Driven through the real service, driver and
// RTL2832U, with the e2e fake stick's own chooser (its gesture rule).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { installFakeRtlsdr, RTLSDR_SCENARIOS } from '../../e2e/support/fakeRtlsdr.mjs';
import { startAnalytics } from '@/analytics/track';
import { startSdrTracker } from '@/analytics/sdrTracker';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import { resetClientErrorsForTests } from '@/reporting/clientErrors';
import { resetDeviceFamilyStore } from '@/shell/deviceFamilyStore';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';

let stop;
let statuses;
const onStatus = event => statuses.push(event);
const results = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'device_connect_result').map(a => a[2]);

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests(); resetClientErrorsForTests(); resetDeviceFamilyStore();
  window.dataLayer = undefined; window.gtag = undefined;
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
  saveChoice({ analytics: true }); startAnalytics();
  stop = startSdrTracker();
  statuses = [];
  eventBus.on('sdrStatus', onStatus);
});
afterEach(async () => {
  stop();
  eventBus.off('sdrStatus', onStatus);
  await sdrService.disconnect();
  delete navigator.usb;
  delete navigator.userActivation;
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

describe('the picker outcome, through the real service and driver', () => {
  it('dismissed (NotFoundError): idle with no error, as before, and a cancelled result', async () => {
    installFakeRtlsdr(window, RTLSDR_SCENARIOS.pickerCancel);
    expect(await sdrService.connect(null)).toBe(false);
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(sdrService.error).toBeNull();
    expect(statuses.at(-1).facts).toMatchObject({ kind: 'usb', picker: 'NotFoundError' });
    expect(results()).toHaveLength(1);
    expect(results()[0]).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'cancelled' });
  });

  it('refused for want of a user gesture (SecurityError): the same quiet idle, and an error picker-SecurityError', async () => {
    installFakeRtlsdr(window, RTLSDR_SCENARIOS.blogV4);
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true });
    expect(await sdrService.connect(null)).toBe(false);
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(sdrService.error).toBeNull();
    expect(results()).toHaveLength(1);
    expect(results()[0]).toMatchObject({ result: 'error', error_code: 'picker-SecurityError' });
  });

  it('the class rides on that one idle only: no later status carries it', async () => {
    installFakeRtlsdr(window, RTLSDR_SCENARIOS.pickerCancel);
    await sdrService.connect(null);
    sdrService.setStatus(SDR_STATUS.IDLE, null);
    expect(statuses.at(-1).facts).not.toHaveProperty('picker');
    expect(results()).toHaveLength(1);
  });
});
