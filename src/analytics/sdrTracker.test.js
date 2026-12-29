import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import { resetClientErrorsForTests } from '@/reporting/clientErrors';
import { buildReport } from '@/reporting/buildReport';
import { attachDeviceFacts, deviceFacts, resetDeviceFactsForTests } from '@/reporting/deviceFacts';
import { attachLogBuffer, resetLogBufferForTests } from '@/reporting/connectionLogBuffer';
import { setDeviceFamily, resetDeviceFamilyStore } from '@/shell/deviceFamilyStore';
import { startAnalytics, EVENTS } from './track';
import { activeSdrConnectStep, startSdrTracker } from './sdrTracker';
import { startConnectionTracker } from './connectionTracker';
import { startFrictionTracker } from './frictionTracker';
import { resetSdrFeaturesForTests, trackSdrFeature } from './sdrFeatures';

// What SdrService puts on 'sdrStatus' (payload.facts: ids only, never the serial).
// Even if a careless caller put more on the facts, only ids get through.
const STICK = { kind: 'usb', driverId: 'rtlsdr', vendorId: 0x0bda, productId: 0x2838, tuner: 'R820T', serialNumber: 'SERIAL-SECRET', detail: 'DETAIL-SECRET' };
const DEVICE_INFO = { label: 'Generic RTL2832U', serialNumber: 'SERIAL-SECRET', vendorId: 0x0bda, productId: 0x2838, tuner: 'R820T' };
const status = (state, { error = null, facts = STICK, deviceInfo = null } = {}) => eventBus.emit('sdrStatus', { status: state, error, deviceInfo, facts });

const layer = () => (window.dataLayer ?? []).map(a => [...a]);
const events = name => layer().filter(a => a[0] === 'event' && a[1] === name);
const bodies = fetchMock => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
let fetchMock;
let stops;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests(); resetClientErrorsForTests(); resetDeviceFamilyStore();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
  fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
  vi.stubGlobal('fetch', fetchMock);
  resetLogBufferForTests(); attachLogBuffer();
  resetDeviceFactsForTests(); attachDeviceFacts();
  resetSdrFeaturesForTests();
  stops = [];
  history.replaceState(null, '', '/en');
});
afterEach(() => { stops.forEach(stop => stop()); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };
const track = () => { stops.push(startSdrTracker()); };

describe('without consent nothing leaves', () => {
  it('a failed connect touches neither dataLayer nor fetch', () => {
    track();
    status('starting'); status('error', { error: { code: 'winusb', detail: 'DETAIL-SECRET' }, deviceInfo: DEVICE_INFO });
    trackSdrFeature('scanner');
    expect(window.dataLayer).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('with consent', () => {
  it('a connected stick: family, tuner, chip and vid_pid, in the same format as the ATS', () => {
    consent(); track();
    status('starting');
    status('running', { deviceInfo: DEVICE_INFO });
    expect(events('device_connect_start')[0][2]).toMatchObject({ family: 'rtlsdr', transport: 'usb' });
    const [result] = events('device_connect_result');
    expect(result[2]).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'ok', tuner: 'R820T', chip: 'RTL2832U', vid_pid: `usb:${0x0bda}:${0x2838}` });
    expect(result[2].vid_pid).toMatch(/^usb:\d{1,6}:\d{1,6}$/);
    expect(result[2]).not.toHaveProperty('error_code');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['winusb', 'linux-busy', 'unknown-tuner', 'transfer'])('a failed connect (%s): error_code is the code, and it is reported to /api/client-error', code => {
    consent(); track();
    status('starting');
    status('error', { error: { code, detail: 'DETAIL-SECRET' }, deviceInfo: DEVICE_INFO });
    const [result] = events('device_connect_result');
    expect(result[2]).toMatchObject({ family: 'rtlsdr', result: 'error', error_code: code, tuner: 'R820T', chip: 'RTL2832U' });
    const [body] = bodies(fetchMock);
    expect(body).toMatchObject({ kind: 'connection', family: 'rtlsdr', tuner: 'R820T', chip: 'RTL2832U', vid_pid: `usb:${0x0bda}:${0x2838}`, transport: 'usb' });
    expect(body.code).toBe(code);
    expect(body.message).toBe('');
  });

  // The generic transfer card hides other source errors (a tuner that never
  // locked, a refused parameter, an error of the app's own): with no browser
  // class under it, the source code goes along, from a fixed list only.
  it.each([['tuner', 'transfer-tuner'], ['invalid', 'transfer-invalid'], ['unknown', 'transfer-unknown'], ['out-of-range', 'transfer-out-of-range']])(
    'a transfer whose source code is %s: error_code and the report code say it', (sourceCode, code) => {
      consent(); track();
      status('starting');
      status('error', { error: { code: 'transfer', detail: 'DETAIL-SECRET', sourceCode }, facts: { kind: 'usb', driverId: 'rtlsdr', vendorId: 0x0bda, productId: 0x2832 } });
      expect(events('device_connect_result')[0][2]).toMatchObject({ result: 'error', error_code: code, vid_pid: `usb:${0x0bda}:${0x2832}` });
      expect(bodies(fetchMock)[0]).toMatchObject({ kind: 'connection', code, message: '' });
    },
  );

  it('the browser class wins over the source code; an unlisted source code is dropped', () => {
    consent(); track();
    status('starting');
    status('error', { error: { code: 'transfer', cause: 'NetworkError', sourceCode: 'tuner' }, facts: STICK });
    status('starting');
    status('error', { error: { code: 'transfer', sourceCode: 'DETAIL SECRET' }, facts: STICK });
    expect(events('device_connect_result').map(e => e[2].error_code)).toEqual(['transfer-NetworkError', 'transfer']);
  });

  // The real service sets ERROR 'no-usb' with no 'starting' before it (tests/unit/sdrConnectFacts.test.js).
  it('no-usb arrives with no starting, and is still one failed attempt', () => {
    consent(); track();
    status('error', { error: { code: 'no-usb' }, facts: { kind: 'usb' } });
    expect(events('device_connect_result')[0][2]).toMatchObject({ family: 'rtlsdr', result: 'error', error_code: 'no-usb' });
    expect(events('device_connect_start')).toHaveLength(1);
    expect(bodies(fetchMock)[0]).toMatchObject({ kind: 'connection', code: 'no-usb', family: 'rtlsdr' });
    expect(buildReport({ source: 'footer', includeLog: true }).log_text).toMatch(/connect failed code=no-usb/);
  });

  it('two consecutive no-usb attempts are two events each, and one client error by signature', () => {
    consent(); track();
    const noUsb = { code: 'no-usb' };
    status('error', { error: noUsb, facts: { kind: 'usb' } });
    status('error', { error: { code: 'no-usb' }, facts: { kind: 'usb' } });
    expect(events('device_connect_result')).toHaveLength(2);
    expect(events('device_connect_start')).toHaveLength(2);
    expect(bodies(fetchMock).filter(b => b.kind === 'connection' && b.code === 'no-usb')).toHaveLength(1);
  });

  it('the service re-publishing the same error object is not a second attempt', () => {
    consent(); track();
    const noUsb = { code: 'no-usb' };
    status('error', { error: noUsb, facts: { kind: 'usb' } });
    status('error', { error: noUsb, facts: { kind: 'usb' } });
    expect(events('device_connect_result')).toHaveLength(1);
  });

  it('an error with no attempt behind it is not one: a lost stream, a file, no facts', () => {
    consent(); track();
    status('error', { error: { code: 'lost' }, facts: STICK });
    status('error', { error: { code: 'transfer' }, facts: { kind: 'file' } });
    status('error', { error: { code: 'transfer' }, facts: { kind: null } });
    expect(layer().filter(a => a[0] === 'event')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // One card code covers several causes (a WinUSB
  // banner is a TV driver, another program holding the stick or a stale
  // handle); the browser's error class under it, a fixed word from
  // sourceErrors.js causeClass, rides after the code.
  it.each([['winusb', 'NetworkError'], ['linux-busy', 'SecurityError'], ['transfer', 'other'], ['unknown-tuner', 'InvalidStateError']])('%s with the class %s under it: error_code and the client-error code carry both', (code, cause) => {
    consent(); track();
    status('starting');
    status('error', { error: { code, detail: 'DETAIL-SECRET', cause }, deviceInfo: DEVICE_INFO });
    const [result] = events('device_connect_result');
    expect(result[2]).toMatchObject({ family: 'rtlsdr', result: 'error', error_code: `${code}-${cause}` });
    expect(bodies(fetchMock)[0].code).toBe(`${code}-${cause}`);
    expect(JSON.stringify([layer(), bodies(fetchMock)])).not.toContain('DETAIL-SECRET');
  });

  it('a class that is not a plain word is never sent: the code alone', () => {
    consent(); track();
    status('starting');
    status('error', { error: { code: 'winusb', detail: 'x', cause: 'Unable to open /dev/bus/usb/001/004' } });
    expect(events('device_connect_result')[0][2].error_code).toBe('winusb');
  });

  it('a code outside the list is not sent as it is', () => {
    consent(); track();
    status('starting');
    status('error', { error: { code: 'Some free text with a /dev/bus/usb/001/004 path', detail: 'x' } });
    const [result] = events('device_connect_result');
    expect(result[2].error_code).toBe('other');
  });

  // The picker's own outcome, from the class the
  // browser rejected it with (facts.picker, SdrService.setStatus). Dismissed
  // (NotFoundError) is 'cancelled' as on the ATS side: start + result, no
  // vid_pid (nothing was chosen), no client error, no log line.
  it('a dismissed picker is a cancelled result, nothing else', () => {
    consent(); track();
    status('starting', { facts: { kind: 'usb' } });
    status('idle', { error: null, facts: { kind: 'usb', picker: 'NotFoundError' } });
    expect(events('device_connect_start').map(a => a[2])).toEqual([{ family: 'rtlsdr', transport: 'usb' }]);
    const [result] = events('device_connect_result');
    expect(result[2]).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'cancelled' });
    expect(result[2].duration_bucket).toMatch(/^[a-z0-9]+$/);
    for (const key of ['error_code', 'vid_pid', 'tuner', 'chip']) expect(result[2]).not.toHaveProperty(key);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(buildReport({ source: 'footer', includeLog: true })).not.toHaveProperty('log_text');
  });

  // A picker that failed is no cancel: the click's activation ran out while
  // the driver's code loaded (SecurityError), and the person saw only "No
  // stick chosen".
  it.each(['SecurityError', 'other'])('a picker that failed (%s) is an error picker-<class>, reported like any failure', cause => {
    consent(); track();
    status('starting', { facts: { kind: 'usb' } });
    status('idle', { error: null, facts: { kind: 'usb', picker: cause } });
    const [result] = events('device_connect_result');
    expect(result[2]).toMatchObject({ family: 'rtlsdr', transport: 'usb', result: 'error', error_code: `picker-${cause}` });
    expect(bodies(fetchMock)[0]).toMatchObject({ kind: 'connection', code: `picker-${cause}`, family: 'rtlsdr', transport: 'usb' });
  });

  it('an idle with no picker behind it sends and logs nothing (no class known, or a connect called off after the stick was chosen)', () => {
    consent(); track();
    status('starting');
    status('idle', { error: null, facts: { kind: 'usb' } });
    status('starting');
    eventBus.emit('sdrVfos', []);
    // Disconnect while the chosen stick opened: connectOnce ends it idle.
    status('idle', { error: null, facts: { kind: 'usb', driverId: 'rtlsdr', vendorId: 0x0bda, productId: 0x2838, picker: 'NotFoundError' } });
    expect(layer().filter(a => a[0] === 'event')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(buildReport({ source: 'footer', includeLog: true })).not.toHaveProperty('log_text');
  });

  it('a picker class that is not a plain word is sent as picker-other', () => {
    consent(); track();
    status('starting', { facts: { kind: 'usb' } });
    status('idle', { error: null, facts: { kind: 'usb', picker: 'No device: /dev/bus/usb/001' } });
    expect(events('device_connect_result')[0][2].error_code).toBe('picker-other');
  });

  it('a lost stream is logged, not sent as a connect result', () => {
    consent(); track();
    status('starting'); status('running', { deviceInfo: DEVICE_INFO });
    const before = events('device_connect_result').length;
    status('error', { error: { code: 'lost', detail: 'DETAIL-SECRET' }, deviceInfo: DEVICE_INFO });
    expect(events('device_connect_result')).toHaveLength(before);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(buildReport({ source: 'footer', includeLog: true }).log_text).toMatch(/lost/i);
  });
});

describe('no serial number, no detail, no file name, anywhere', () => {
  const FILE_INFO = { label: 'moja-nazwa.wav', file: { name: 'moja-nazwa.wav', centreHz: 7_100_000 }, serialNumber: null };
  const everything = () => JSON.stringify([window.dataLayer ?? [], fetchMock.mock.calls, buildReport({ source: 'connect_failed', includeLog: true, error: { name: 'transfer' } })]);

  it('a failed and a successful stick, the report included', () => {
    consent(); track();
    status('starting'); status('error', { error: { code: 'transfer', detail: 'DETAIL-SECRET' }, deviceInfo: DEVICE_INFO });
    status('starting'); status('running', { deviceInfo: DEVICE_INFO });
    status('error', { error: { code: 'lost', detail: 'DETAIL-SECRET' }, deviceInfo: DEVICE_INFO });
    const text = everything();
    expect(text).not.toContain('SERIAL-SECRET');
    expect(text).not.toContain('DETAIL-SECRET');
    // The check looks at something: the facts are there.
    expect(text).toContain('R820T');
  });

  it('an IQ file: no device_connect event, no name, no frequency', () => {
    consent(); track();
    setDeviceFamily('rtlsdr');
    const file = { kind: 'file', driverId: 'iqfile' };
    status('starting', { facts: file });
    status('running', { facts: file, deviceInfo: FILE_INFO });
    expect(events('device_connect_start')).toEqual([]);
    expect(events('device_connect_result')).toEqual([]);
    const text = everything();
    expect(text).not.toContain('moja-nazwa');
    expect(text).not.toContain('7100000');
    const facts = deviceFacts();
    expect(facts).toEqual({ family: 'rtlsdr' });
  });

  it('a failed file open is not a stick failure', () => {
    consent(); track();
    const file = { kind: 'file', driverId: 'iqfile' };
    status('starting', { facts: file });
    status('error', { facts: file, error: { code: 'transfer', detail: 'moja-nazwa.wav DETAIL-SECRET' } });
    expect(events('device_connect_result')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a report from a failed connect names the stick, scrubs nothing else in', () => {
    status('starting'); status('error', { error: { code: 'winusb', detail: 'DETAIL-SECRET' }, deviceInfo: DEVICE_INFO });
    setDeviceFamily('rtlsdr');
    const report = buildReport({ source: 'connect_failed', error: { name: 'winusb' }, includeLog: true });
    expect(report).toMatchObject({ family: 'rtlsdr', tuner: 'R820T', chip: 'RTL2832U', vid_pid: `usb:${0x0bda}:${0x2838}`, error_code: 'winusb' });
    expect(report).not.toHaveProperty('firmware');
    expect(JSON.stringify(report)).not.toMatch(/SERIAL-SECRET|DETAIL-SECRET/);
    expect(report.log_text).toMatch(/winusb/);
    // Fixed event strings: no frequency, no file name, nothing but codes and ids.
    for (const line of report.log_text.split('\n')) expect(line).toMatch(/^\[[^\]]+\] SDR [a-z ]+( [a-z]+=[A-Za-z0-9_-]+)*$/);
  });
});

describe('the other family never leaks in', () => {
  it('an ATS connection, then the switch to RTL-SDR, then a failure: no ATS facts', () => {
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectDone', { ok: true, deviceKey: 'usb:6790:29987' });
    eventBus.emit('serialLog', { version: 238, profileId: 'official' });
    expect(deviceFacts()).toMatchObject({ family: 'ats', vid_pid: 'usb:6790:29987', firmware: 'official 2.38' });
    setDeviceFamily('rtlsdr');
    eventBus.emit('profileChanged', { profileId: 'rtlsdr' });
    status('starting');
    status('error', { error: { code: 'transfer', detail: '' }, facts: { kind: 'usb' } });
    const facts = deviceFacts();
    expect(facts).toEqual({ family: 'rtlsdr', transport: 'usb' });
    expect(JSON.stringify(buildReport({ source: 'connect_failed', includeLog: true }))).not.toMatch(/6790|29987|official/);
  });

  it('a stick, then the switch back to the ATS Mini: no SDR facts, no SDR log', () => {
    setDeviceFamily('rtlsdr');
    eventBus.emit('profileChanged', { profileId: 'rtlsdr' });
    status('starting'); status('running', { deviceInfo: DEVICE_INFO });
    expect(deviceFacts()).toMatchObject({ family: 'rtlsdr', tuner: 'R820T' });
    setDeviceFamily('ats');
    eventBus.emit('profileChanged', { profileId: 'official' });
    const facts = deviceFacts();
    expect(facts.family).toBe('ats');
    for (const key of ['transport', 'vid_pid', 'tuner', 'chip']) expect(facts).not.toHaveProperty(key);
    const report = buildReport({ source: 'footer', includeLog: true });
    expect(JSON.stringify(report)).not.toMatch(/R820T|RTL2832U|2088|10296/);
  });

  it('an ATS connection after the switch back does not inherit the stick', () => {
    consent();
    stops.push(startConnectionTracker());
    setDeviceFamily('rtlsdr'); eventBus.emit('profileChanged', { profileId: 'rtlsdr' });
    status('starting'); status('running', { deviceInfo: DEVICE_INFO });
    setDeviceFamily('ats'); eventBus.emit('profileChanged', { profileId: 'official' });
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('usbConnectError', { name: 'NetworkError' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false });
    const [result] = events('device_connect_result');
    expect(result[2]).toMatchObject({ family: 'ats', error_code: 'NetworkError' });
    for (const key of ['tuner', 'chip']) expect(result[2]).not.toHaveProperty(key);
    expect(bodies(fetchMock)[0]).toMatchObject({ family: 'ats' });
    for (const key of ['tuner', 'chip']) expect(bodies(fetchMock)[0]).not.toHaveProperty(key);
  });
});

// The step tells a picker left open from a stick
// that never answered. connectOnce's first event after the device is chosen
// is 'sdrVfos' (sdrConnectCallLog.test.js, the 'picker' and
// 'disconnectDuringPicker' cases pin starting → requestDevice → sdrVfos): a
// reorder there would mislabel the step, so both pins go together. The
// assertions read flow and step only: the friction tracker may add more
// params (exit).
const abandons = () => events('flow_abandon').map(a => a[2]);
const vfoListeners = () => eventBus.listeners.sdrVfos?.length ?? 0;

describe('a tab closed during starting', () => {
  it('is flow_abandon { connect, sdr_picker } before a stick was chosen, with consent, and only while the attempt is open', () => {
    consent(); track(); stops.push(startFrictionTracker());
    status('starting');
    expect(activeSdrConnectStep()).toBe('sdr_picker');
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons()).toHaveLength(1);
    expect(abandons()[0]).toMatchObject({ flow: 'connect', step: 'sdr_picker' });
    status('running', { deviceInfo: DEVICE_INFO });
    window.dispatchEvent(new Event('pagehide'));
    expect(events('flow_abandon')).toHaveLength(1);
  });

  it('is { connect, sdr_opening } once the stick was chosen (the first sdrVfos)', () => {
    consent(); track(); stops.push(startFrictionTracker());
    status('starting');
    eventBus.emit('sdrVfos', [{ id: 'A' }]);
    expect(activeSdrConnectStep()).toBe('sdr_opening');
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons()).toHaveLength(1);
    expect(abandons()[0]).toMatchObject({ flow: 'connect', step: 'sdr_opening' });
  });

  it('hears sdrVfos only while an attempt waits for its stick (VFO changes fire it all the time)', () => {
    const before = vfoListeners();
    track();
    expect(vfoListeners()).toBe(before);
    status('starting');
    expect(vfoListeners()).toBe(before + 1); // the positive control
    eventBus.emit('sdrVfos', []);
    expect(vfoListeners()).toBe(before);
    status('starting');
    expect(vfoListeners()).toBe(before + 1);
    status('error', { error: { code: 'transfer' } });
    expect(vfoListeners()).toBe(before);
    // A new attempt never stacks a second listener on a pending one.
    status('starting'); status('starting');
    expect(vfoListeners()).toBe(before + 1);
    stops.forEach(stop => stop()); stops = [];
    expect(vfoListeners()).toBe(before);
    // Outside an attempt a VFO change moves nothing.
    eventBus.emit('sdrVfos', []);
    expect(activeSdrConnectStep()).toBeNull();
  });

  it('opening an IQ file is not a connect: closing the tab during it abandons nothing', () => {
    consent(); track(); stops.push(startFrictionTracker());
    const file = { kind: 'file', driverId: 'iqfile' };
    status('starting', { facts: file });
    window.dispatchEvent(new Event('pagehide'));
    expect(events('flow_abandon')).toEqual([]);
    expect(activeSdrConnectStep()).toBeNull();
  });

  it('a stick attempt after a file attempt is an attempt again', () => {
    consent(); track(); stops.push(startFrictionTracker());
    status('starting', { facts: { kind: 'file', driverId: 'iqfile' } });
    status('running', { facts: { kind: 'file', driverId: 'iqfile' } });
    status('starting');
    window.dispatchEvent(new Event('pagehide'));
    expect(abandons()).toHaveLength(1);
    expect(abandons()[0]).toMatchObject({ flow: 'connect', step: 'sdr_picker' });
  });

  it('a closed picker is not an abandon, and without consent nothing is sent', () => {
    track(); stops.push(startFrictionTracker());
    status('starting');
    window.dispatchEvent(new Event('pagehide'));
    expect(window.dataLayer).toBeUndefined();
    consent();
    status('idle');
    window.dispatchEvent(new Event('pagehide'));
    expect(events('flow_abandon')).toEqual([]);
  });
});

describe('hot paths do not call track', () => {
  it('samples, tune, decoder output, waterfall and scan steps send nothing', () => {
    consent(); track();
    status('starting'); status('running', { deviceInfo: DEVICE_INFO });
    const sent = layer().length;
    for (let i = 0; i < 50; i++) {
      eventBus.emit('sdrSpectrum', new Float32Array(8));
      eventBus.emit('sdrLevels', { A: { dbfs: -40 } });
      eventBus.emit('sdrSettings', { freqHz: 7_100_000 + i });
      eventBus.emit('sdrScan', { state: 'sweeping', hops: i });
      eventBus.emit('sdrDecoders', [{ id: 'adsb', status: 'decoding', msgsPerSec: i }]);
      eventBus.emit('sdrDecoder:adsb', { text: 'DECODED-SECRET' });
      eventBus.emit('sdrHealth', { rate: 1 });
    }
    expect(layer()).toHaveLength(sent);
    expect(JSON.stringify(layer())).not.toContain('DECODED-SECRET');
  });
});

describe('feature_use', () => {
  const used = () => events('feature_use').map(a => a[2].feature);

  it('sdr_<name>, once per page view per feature', () => {
    consent();
    for (const name of ['scanner', 'scanner', 'recording', 'iq_file', 'stations', 'spots', 'dock', 'filter_measurement']) trackSdrFeature(name);
    expect(used()).toEqual(['sdr_scanner', 'sdr_recording', 'sdr_iq_file', 'sdr_stations', 'sdr_spots', 'sdr_dock', 'sdr_filter_measurement']);
  });

  it('a decoder registry id is accepted, anything that is not a slug is dropped', () => {
    consent();
    for (const name of ['adsb', 'pocsag', 'x y', 'a/b', '', 'Name with 7.100 MHz', 'a'.repeat(60), undefined, 42]) trackSdrFeature(name);
    expect(used()).toEqual(['sdr_adsb', 'sdr_pocsag']);
  });

  it('use before consent does not use up the once', () => {
    trackSdrFeature('scanner');
    consent();
    trackSdrFeature('scanner');
    expect(used()).toEqual(['sdr_scanner']);
  });
});

describe('the event allow-list', () => {
  it.each(['device_connect_start', 'device_connect_result'])('%s may carry family, tuner and chip', name => {
    for (const key of ['family', 'tuner', 'chip']) expect(EVENTS[name]).toContain(key);
  });
  it('and nothing like a serial, a detail or a name', () => {
    for (const key of ['serial', 'serial_number', 'detail', 'label', 'file', 'filename', 'freq']) {
      expect(EVENTS.device_connect_result).not.toContain(key);
    }
  });
});
