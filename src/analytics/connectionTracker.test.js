import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import { resetDeviceIdentity } from '@/shell/deviceIdentityStore';
import { startAnalytics } from './track';
import { IDENTIFY_DEADLINE_MS, activeConnectStep, startConnectionTracker } from './connectionTracker';
import { startFrictionTracker } from './frictionTracker';
import { resetClientErrorsForTests } from '@/reporting/clientErrors';

const events = name => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === name);
let stop;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests(); resetDeviceIdentity();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
});
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); });

const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };

it('without consent nothing reaches dataLayer', () => {
  stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'usb' });
  eventBus.emit('usbConnectError', { name: 'NetworkError' });
  eventBus.emit('connectDone', { transport: 'usb', ok: false });
  expect(window.dataLayer).toBeUndefined();
});

it('a failed USB connect is a device_connect_result with result error and the error name only', () => {
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'usb' });
  eventBus.emit('usbConnectError', { name: 'NetworkError', message: 'COM3 SP9XYZ 7100' });
  eventBus.emit('connectDone', { transport: 'usb', ok: false, deviceKey: null });
  expect(events('device_connect_start')).toHaveLength(1);
  expect(events('device_connect_start')[0][2]).toEqual({ family: 'ats', transport: 'usb' });
  const [result] = events('device_connect_result');
  expect(result[2]).toMatchObject({ transport: 'usb', result: 'error', error_code: 'NetworkError' });
  expect(JSON.stringify(result)).not.toMatch(/SP9XYZ|COM3|7100/);
  expect(events('device_connect_result')).toHaveLength(1);
});

it('a closed picker is cancelled, not an error', () => {
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'ble' });
  eventBus.emit('connectDone', { transport: 'ble', ok: false });
  expect(events('device_connect_result')[0][2]).toMatchObject({ transport: 'ble', result: 'cancelled' });
});

it('a successful USB connect reports vid_pid as getDeviceKey gave it and the firmware that was identified', () => {
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'usb' });
  eventBus.emit('connectionChange', true);
  eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:6790:29987' });
  expect(events('device_connect_result')).toHaveLength(0); // waits for the firmware identity
  eventBus.emit('firmwareDetection', { type: 'auto', profileId: 'monster' });
  const [result] = events('device_connect_result');
  expect(result[2]).toMatchObject({ transport: 'usb', result: 'ok', vid_pid: 'usb:6790:29987', firmware: 'monster' });
  expect(typeof result[2].duration_bucket).toBe('string');
  eventBus.emit('firmwareDetection', { type: 'auto', profileId: 'berndt' });
  expect(events('device_connect_result')).toHaveLength(1);
});

it('the default profile applied before detection is not the firmware (a reconnect after Monster)', () => {
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'usb' });
  eventBus.emit('profileChanged', { profileId: 'official' }); // _beginDetection resets to the default
  eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:6790:29987' });
  eventBus.emit('profileChanged', { profileId: 'official' });
  expect(events('device_connect_result')).toHaveLength(0);
  eventBus.emit('profileConfirmed', { profileId: 'monster' });
  const [result] = events('device_connect_result');
  expect(result[2].firmware).toBe('monster');
});

it('a persisted-confirmed profile carried by connectDone is reported at once', () => {
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'usb' });
  eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:1:2', profileId: 'berndt' });
  expect(events('device_connect_result')[0][2].firmware).toBe('berndt');
});

it('a receiver that is never identified is reported as unknown at the deadline, not as a guess', () => {
  vi.useFakeTimers();
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'usb' });
  eventBus.emit('profileChanged', { profileId: 'official' });
  eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:1:2' });
  vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS - 1);
  expect(events('device_connect_result')).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(events('device_connect_result')).toHaveLength(1);
  expect(events('device_connect_result')[0][2]).toMatchObject({ result: 'ok', firmware: 'unknown' });
});

it('BLE sends no vid_pid even though a key exists', () => {
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'ble' });
  eventBus.emit('connectionChange', true);
  eventBus.emit('connectDone', { transport: 'ble', ok: true, deviceKey: 'ble:AbCdEf123' });
  eventBus.emit('firmwareDetection', { type: 'auto', profileId: 'official' });
  const [result] = events('device_connect_result');
  expect(result[2]).not.toHaveProperty('vid_pid');
  expect(JSON.stringify(result)).not.toContain('AbCdEf123');
});

it('an identified firmware that is not a plain id is dropped', () => {
  consent(); stop = startConnectionTracker();
  eventBus.emit('connectStart', { transport: 'usb' });
  eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:1:2' });
  eventBus.emit('profileConfirmed', { profileId: 'SP9XYZ 7100 kHz' });
  const [result] = events('device_connect_result');
  expect(result[2]).toMatchObject({ result: 'ok', firmware: 'unknown' });
  expect(JSON.stringify(result)).not.toMatch(/SP9XYZ|7100/);
});

it('a BLE service-not-found is an error, however the name is spelled; only a missing error is a cancel', () => {
  consent(); stop = startConnectionTracker();
  for (const name of ['ServiceNotFound', 'NotFoundError']) {
    eventBus.emit('connectStart', { transport: 'ble' });
    eventBus.emit('bleConnectError', { name });
    eventBus.emit('connectDone', { transport: 'ble', ok: false });
  }
  const results = events('device_connect_result').map(r => r[2]);
  expect(results.map(r => r.result)).toEqual(['error', 'error']);
  expect(results[0].error_code).toBe('ServiceNotFound');
});

it('the BLE transport reports a missing service under its own name', async () => {
  const { default: BleTransport } = await import('@/services/transports/BleTransport');
  const seen = [];
  const on = e => seen.push(e);
  eventBus.on('bleConnectError', on);
  try {
    const transport = new (BleTransport.constructor === Function ? BleTransport : BleTransport.constructor)();
    const nf = new DOMException('No Services matching UUID', 'NotFoundError');
    vi.stubGlobal('navigator', { ...navigator, bluetooth: { requestDevice: async () => ({ id: 'x', addEventListener() {}, removeEventListener() {}, gatt: { connect: async () => ({ getPrimaryService: async () => { throw nf; } }), connected: false } }) } });
    expect(await transport.connect()).toBe(false);
  } finally { eventBus.off('bleConnectError', on); }
  expect(seen[0].name).toBe('ServiceNotFound');
});

it('a throwing tracker never rejects ConnectionService.connect', async () => {
  consent(); stop = startConnectionTracker();
  window.gtag = () => { throw new Error('boom'); };
  const { default: service } = await import('@/services/ConnectionService');
  const fake = { connect: async () => true, getDeviceKey: () => 'usb:1:2', setDetector() {}, get connected() { return true; }, get baudRate() { return 115200; } };
  const before = service.transports.usb;
  service.transports.usb = fake;
  try {
    await expect(service.connect('usb')).resolves.toBe(true);
  } finally { service.transports.usb = before; service.active = null; service._stopDetectorTimer?.(); }
  expect(() => eventBus.emit('connectStart', { transport: 'usb' })).not.toThrow();
  expect(() => eventBus.emit('connectDone', { transport: 'usb', ok: true })).not.toThrow();
});

const abandons = () => events('flow_abandon').map(e => e[2]);

it('closing the page with the picker open is a flow_abandon of connect at the picker', () => {
  consent(); stop = startConnectionTracker(); const stopFriction = startFrictionTracker();
  try {
    eventBus.emit('connectStart', { transport: 'usb' });
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons()).toEqual([{ flow: 'connect', step: 'picker' }]);
  } finally { stopFriction(); }
});

it('closing the page while the receiver is being identified, or after the result, is not an abandon', () => {
  consent(); stop = startConnectionTracker(); const stopFriction = startFrictionTracker();
  try {
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:1:2' });
    window.dispatchEvent(new Event('pagehide'));
    eventBus.emit('profileConfirmed', { profileId: 'official' });
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons()).toEqual([]);
  } finally { stopFriction(); }
});

// --- Why a receiver stayed unnamed, and never losing a result -------------
const results = () => events('device_connect_result').map(e => e[2]);
const connected = (transport = 'usb') => {
  eventBus.emit('connectStart', { transport });
  eventBus.emit('connectDone', { transport, ok: true, deviceKey: transport === 'usb' ? 'usb:12346:4097' : 'ble:x' });
};
const decide = (type, extra = {}) => eventBus.emit('firmwareDetection', { type, ...extra });

describe('the firmware word when nobody identified the receiver', () => {
  beforeEach(() => vi.useFakeTimers());

  it('a silence ask waits: the radio may still be switched to Ad hoc', () => {
    consent(); stop = startConnectionTracker();
    connected();
    decide('probe');
    decide('ask', { evidence: 'silence', profileId: 'official' });
    expect(results()).toEqual([]);
    decide('auto', { profileId: 'official' });
    expect(results()).toEqual([expect.objectContaining({ result: 'ok', firmware: 'official', vid_pid: 'usb:12346:4097' })]);
  });

  it('a silence ask nobody resolved is silent at the deadline', () => {
    consent(); stop = startConnectionTracker();
    connected();
    decide('probe');
    decide('ask', { evidence: 'silence', profileId: 'official' });
    vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS);
    expect(results()).toEqual([expect.objectContaining({ result: 'ok', firmware: 'silent' })]);
  });

  it('CAT mode ends the wait at once, whichever order the silence and CAT asks arrive in', () => {
    consent(); stop = startConnectionTracker();
    connected();
    decide('ask', { evidence: 'silence', profileId: 'official' });
    decide('ask', { evidence: 'cat', profileId: 'official' });
    connected('ble');
    decide('ask', { evidence: 'cat', profileId: 'official' });
    decide('ask', { evidence: 'silence', profileId: 'official' });
    expect(results().map(r => [r.transport, r.firmware])).toEqual([['usb', 'cat'], ['ble', 'cat']]);
    vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS * 2);
    expect(results()).toHaveLength(2);
  });

  it('an unrecognised reply ends the wait at once as unidentified', () => {
    consent(); stop = startConnectionTracker();
    connected();
    decide('unidentified', { evidence: 'unrecognised-reply', sample: ['SP9XYZ 7100'] });
    expect(results()).toEqual([expect.objectContaining({ firmware: 'unidentified' })]);
    expect(JSON.stringify(window.dataLayer)).not.toMatch(/SP9XYZ|7100/);
  });

  it('a Berndt question waits for the answer: a confirmation is berndt, no answer is ask_berndt', () => {
    consent(); stop = startConnectionTracker();
    connected();
    decide('ask', { evidence: 'fingerprint', profileId: 'berndt' });
    eventBus.emit('profileConfirmed', { profileId: 'berndt' });
    connected();
    decide('ask', { evidence: 'fingerprint', profileId: 'berndt' });
    vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS);
    expect(results().map(r => r.firmware)).toEqual(['berndt', 'ask_berndt']);
  });

  it('the latest question wins: silence, then a Berndt fingerprint, is ask_berndt', () => {
    consent(); stop = startConnectionTracker();
    connected();
    decide('ask', { evidence: 'silence', profileId: 'official' });
    decide('ask', { evidence: 'fingerprint', profileId: 'berndt' });
    vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS);
    expect(results().map(r => r.firmware)).toEqual(['ask_berndt']);
  });

  it('a probe, a recheck or an unknown decision is not a reason', () => {
    consent(); stop = startConnectionTracker();
    connected();
    decide('probe');
    decide('recheck', { profileId: 'berndt' });
    decide('ask', { evidence: 'SP9XYZ 7100' });
    decide('mystery');
    vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS);
    expect(results().map(r => r.firmware)).toEqual(['unknown']);
  });
});

describe('a connection that ends before its receiver is named still sends its result, once', () => {
  it('closing the connection sends closed, or the reason already known', () => {
    consent(); stop = startConnectionTracker();
    connected();
    eventBus.emit('connectionChange', true); // a resync, not an end
    expect(results()).toEqual([]);
    eventBus.emit('connectionChange', false);
    connected();
    decide('ask', { evidence: 'silence', profileId: 'official' });
    eventBus.emit('connectionChange', false);
    eventBus.emit('connectionChange', false);
    expect(results().map(r => [r.result, r.firmware])).toEqual([['ok', 'closed'], ['ok', 'silent']]);
  });

  it('a lost device sends closed', () => {
    consent(); stop = startConnectionTracker();
    connected('ble');
    eventBus.emit('deviceLost');
    eventBus.emit('connectionChange', false); // the teardown that follows adds nothing
    expect(results()).toEqual([expect.objectContaining({ transport: 'ble', result: 'ok', firmware: 'closed' })]);
  });

  it('a new connect while the previous receiver is unnamed sends both results, the first one ok', () => {
    vi.useFakeTimers();
    consent(); stop = startConnectionTracker();
    connected();
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false });
    expect(events('device_connect_start')).toHaveLength(2);
    expect(results().map(r => [r.result, r.firmware])).toEqual([['ok', 'closed'], ['cancelled', undefined]]);
    vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS * 2);
    expect(results()).toHaveLength(2);
  });

  it('closing the page sends the pending result: unknown without a reason, the reason with one', () => {
    consent(); stop = startConnectionTracker();
    connected();
    window.dispatchEvent(new Event('pagehide'));
    connected();
    decide('ask', { evidence: 'silence', profileId: 'official' });
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pagehide'));
    expect(results().map(r => r.firmware)).toEqual(['unknown', 'silent']);
  });

  it('after the result, later decisions, closes and page hides add nothing', () => {
    vi.useFakeTimers();
    consent(); stop = startConnectionTracker();
    connected();
    decide('auto', { profileId: 'official' });
    decide('auto', { profileId: 'official' });
    decide('ask', { evidence: 'cat' });
    eventBus.emit('profileConfirmed', { profileId: 'berndt' });
    eventBus.emit('connectionChange', false);
    window.dispatchEvent(new Event('pagehide'));
    vi.advanceTimersByTime(IDENTIFY_DEADLINE_MS * 2);
    expect(results().map(r => r.firmware)).toEqual(['official']);
  });

  it('a stopped tracker no longer listens to the page', () => {
    consent(); stop = startConnectionTracker();
    connected();
    stop(); stop = undefined;
    window.dispatchEvent(new Event('pagehide'));
    expect(results()).toEqual([]);
  });

  it('without consent none of it is sent', () => {
    stop = startConnectionTracker();
    connected();
    decide('ask', { evidence: 'cat' });
    connected();
    eventBus.emit('connectionChange', false);
    window.dispatchEvent(new Event('pagehide'));
    expect(window.dataLayer).toBeUndefined();
  });
});

describe('the connect step a closed page abandons', () => {
  it('is picker until the chooser returns a device, then opening', () => {
    consent(); stop = startConnectionTracker();
    eventBus.emit('connectStart', { transport: 'ble' });
    expect(activeConnectStep()).toBe('picker');
    eventBus.emit('connectPicked', { transport: 'usb' }); // another transport's pick is not this one
    expect(activeConnectStep()).toBe('picker');
    eventBus.emit('connectPicked', { transport: 'ble' });
    expect(activeConnectStep()).toBe('opening');
    eventBus.emit('connectDone', { transport: 'ble', ok: true, deviceKey: 'ble:x' });
    expect(activeConnectStep()).toBeNull();
  });

  it('a pagehide after the pick is a flow_abandon at opening', () => {
    consent(); stop = startConnectionTracker(); const stopFriction = startFrictionTracker();
    try {
      eventBus.emit('connectStart', { transport: 'usb' });
      eventBus.emit('connectPicked', { transport: 'usb' });
      window.dispatchEvent(new Event('pagehide'));
      expect(abandons()).toEqual([{ flow: 'connect', step: 'opening' }]);
    } finally { stopFriction(); }
  });

  it('a chooser closed without a pick is still cancelled, a failed open after a pick still an error', () => {
    consent(); stop = startConnectionTracker();
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false });
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectPicked', { transport: 'usb' });
    eventBus.emit('usbConnectError', { name: 'NetworkError', deviceKey: 'usb:12346:4097', stage: 'open' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false });
    expect(results().map(r => r.result)).toEqual(['cancelled', 'error']);
  });
});

// A failed connect after consent also goes to /api/client-error (code only,
// never a made-up stack); a closed picker is not an error and sends nothing.
describe('failed connections and /api/client-error', () => {
  let fetchMock;
  beforeEach(() => {
    resetClientErrorsForTests();
    fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());
  const posted = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));

  it('a failed USB open posts kind connection with transport and vid_pid, firmware unknown, and the result carries vid_pid', () => {
    consent(); stop = startConnectionTracker();
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('usbConnectError', { name: 'NetworkError', deviceKey: 'usb:6790:29987' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false, deviceKey: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/client-error');
    expect(posted()[0]).toMatchObject({ kind: 'connection', code: 'NetworkError', transport: 'usb', vid_pid: 'usb:6790:29987', firmware: 'unknown' });
    expect(posted()[0].stack).toBe('');
    expect(events('device_connect_result')[0][2]).toMatchObject({ result: 'error', error_code: 'NetworkError', vid_pid: 'usb:6790:29987' });
  });

  it('a failure with no port chosen reports no vid_pid, and a BLE failure never has one', () => {
    consent(); stop = startConnectionTracker();
    eventBus.emit('connectStart', { transport: 'ble' });
    eventBus.emit('bleConnectError', { name: 'ServiceNotFound', deviceKey: 'usb:1:2' });
    eventBus.emit('connectDone', { transport: 'ble', ok: false });
    expect(posted()[0]).toMatchObject({ kind: 'connection', transport: 'ble' });
    expect(posted()[0]).not.toHaveProperty('vid_pid');
    expect(events('device_connect_result')[0][2]).not.toHaveProperty('vid_pid');
  });

  it('a failure of the computer\'s setup is counted in GA4 but posts no report', () => {
    consent(); stop = startConnectionTracker();
    for (const [transport, name] of [['usb', 'busy-tab'], ['usb', 'busy-installer'], ['ble', 'bt-no-adapter'], ['ble', 'bt-permission']]) {
      eventBus.emit('connectStart', { transport });
      eventBus.emit(transport === 'usb' ? 'usbConnectError' : 'bleConnectError', { name });
      eventBus.emit('connectDone', { transport, ok: false });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events('device_connect_result').map(e => e[2].error_code)).toEqual(['busy-tab', 'busy-installer', 'bt-no-adapter', 'bt-permission']);
  });

  it('a closed picker posts nothing', () => {
    consent(); stop = startConnectionTracker();
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false });
    expect(events('device_connect_result')[0][2]).toMatchObject({ result: 'cancelled' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('without consent nothing is sent', () => {
    stop = startConnectionTracker();
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('usbConnectError', { name: 'NetworkError', deviceKey: 'usb:6790:29987' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.dataLayer).toBeUndefined();
  });

  it('two failures of different devices are two reports', () => {
    consent(); stop = startConnectionTracker();
    for (const key of ['usb:1:2', 'usb:3:4']) {
      eventBus.emit('connectStart', { transport: 'usb' });
      eventBus.emit('usbConnectError', { name: 'NetworkError', deviceKey: key });
      eventBus.emit('connectDone', { transport: 'usb', ok: false });
    }
    expect(posted().map(b => b.vid_pid)).toEqual(['usb:1:2', 'usb:3:4']);
  });
});
