// App code (not a port). What SdrService puts on 'sdrStatus' for the reports
// and analytics (the `facts` field) and on 'sdrFeature': ids only. The serial
// number, the product string, a file name and an error's detail are never in
// it, and a cancelled picker leaves no failed attempt behind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { startAnalytics } from '@/analytics/track';
import { startSdrTracker } from '@/analytics/sdrTracker';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import { buildReport } from '@/reporting/buildReport';
import { resetClientErrorsForTests } from '@/reporting/clientErrors';
import { attachLogBuffer, resetLogBufferForTests } from '@/reporting/connectionLogBuffer';
import { attachDeviceFacts, resetDeviceFactsForTests } from '@/reporting/deviceFacts';
import { resetDeviceFamilyStore, setDeviceFamily } from '@/shell/deviceFamilyStore';

const ctl = vi.hoisted(() => ({ startError: null }));
vi.mock('@/sdr/radio/radio.js', async () => {
  const fake = await import('./helpers/fakeSdrRadio.js');
  class Radio extends fake.Radio {
    async start(...args) {
      if (ctl.startError) throw ctl.startError;
      return super.start(...args);
    }
  }
  return { Radio, radios: fake.radios };
});
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'SERIAL-SECRET', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });
let statuses;
let features;
const onStatus = e => statuses.push(e);
const onFeature = name => features.push(name);

beforeEach(() => {
  statuses = []; features = []; ctl.startError = null;
  eventBus.on('sdrStatus', onStatus); eventBus.on('sdrFeature', onFeature);
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  eventBus.off('sdrStatus', onStatus); eventBus.off('sdrFeature', onFeature);
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  delete navigator.usb;
  vi.restoreAllMocks();
});

const last = state => statuses.filter(s => s.status === state).at(-1);

describe("'sdrStatus' facts", () => {
  it('a connected stick: kind, driver, vendor/product and tuner; nothing else', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const { facts } = last('running');
    expect(facts).toMatchObject({ kind: 'usb', driverId: 'rtlsdr', vendorId: 0x0bda, productId: 0x2838 });
    expect(Object.keys(facts).sort()).toEqual(['driverId', 'kind', 'productId', 'tuner', 'vendorId']);
    expect(JSON.stringify(facts)).not.toContain('SERIAL-SECRET');
  });

  it('a failed open names the stick that failed, and the facts carry no detail', async () => {
    ctl.startError = Object.assign(new Error('DETAIL-SECRET'), { type: 'UsbTransferError' });
    expect(await sdrService.connect({ ...STICK })).toBe(false);
    const failed = last('error');
    expect(failed.error.code).toBeTruthy();
    expect(failed.facts).toMatchObject({ kind: 'usb', vendorId: 0x0bda, productId: 0x2838 });
    expect(JSON.stringify(failed.facts)).not.toMatch(/DETAIL-SECRET|SERIAL-SECRET/);
  });

  it('a closed picker ends idle with no error, and no stick from an earlier attempt', async () => {
    ctl.startError = Object.assign(new Error('x'), { type: 'UsbTransferError' });
    await sdrService.connect({ ...STICK });
    expect(await sdrService.connect(null)).toBe(false);
    const idle = last('idle');
    expect(idle.error).toBeNull();
    expect(idle.facts).toEqual({ kind: 'usb' });
  });
});

describe("'sdrFeature'", () => {
  it('says nothing for a connect, and nothing carries a frequency', async () => {
    await sdrService.connect({ ...STICK });
    expect(features).toEqual([]);
  });
});

// A browser with no WebUSB: connectOnce sets ERROR 'no-usb' with NO 'starting'
// before it (the real sequence). The tracker and the report log must still see
// it, on an attempt only, once.
describe('a connect that fails before any "starting" (no WebUSB)', () => {
  let fetchMock;
  let stop;
  const layer = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event');
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
    window.localStorage.clear(); resetConsentForTests(); resetClientErrorsForTests(); resetDeviceFamilyStore();
    document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
    fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);
    resetLogBufferForTests(); attachLogBuffer(); resetDeviceFactsForTests(); attachDeviceFacts();
    delete navigator.usb;
    setDeviceFamily('rtlsdr');
  });
  afterEach(() => { stop?.(); stop = undefined; vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };

  it('the service really emits no starting before it', async () => {
    expect(await sdrService.connect(null)).toBe(false);
    expect(statuses.map(s => s.status)).toEqual(['error']);
    expect(statuses[0].error.code).toBe('no-usb');
    expect(statuses[0].facts).toEqual({ kind: 'usb' });
  });

  it('is reported once with consent: result, client-error and the report log line', async () => {
    consent(); stop = startSdrTracker();
    await sdrService.connect(null);
    const results = layer().filter(a => a[1] === 'device_connect_result');
    expect(results).toHaveLength(1);
    expect(results[0][2]).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'error', error_code: 'no-usb' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ kind: 'connection', code: 'no-usb', family: 'rtlsdr' });
    // The same error object re-published (setStatus(this.status, this.error)) is not a second attempt.
    sdrService.setStatus(sdrService.status, sdrService.error);
    expect(layer().filter(a => a[1] === 'device_connect_result')).toHaveLength(1);
    expect(buildReport({ source: 'connect_failed', includeLog: true }).log_text).toMatch(/SDR connect failed code=no-usb/);
  });

  it('without consent: no dataLayer, no fetch, but the report log still has the line', async () => {
    stop = startSdrTracker();
    await sdrService.connect(null);
    expect(window.dataLayer).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(buildReport({ source: 'connect_failed', includeLog: true }).log_text).toMatch(/code=no-usb/);
  });

  it('a page visit is not an attempt: nothing without a connect', () => {
    consent(); stop = startSdrTracker();
    sdrService.setStatus(SDR_STATUS.IDLE, null);
    expect(layer().filter(a => a[1] !== 'page_view')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
