import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { newRoomId } from '@/bridge/protocol';
import { buildReport, MAX_DESCRIPTION, MAX_REPORT_BYTES } from './buildReport';
import { attachLogBuffer, resetLogBufferForTests } from './connectionLogBuffer';
import { attachDeviceFacts, resetDeviceFactsForTests } from './deviceFacts';
import { registerSecretSource } from './secretSources';

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.39 Mobile Safari/537.36';
const SAFARI_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const FIREFOX_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0';
const EDGE_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.51';

const userAgent = ua => vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
const log = message => eventBus.emit('addLog', { message });
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;

beforeEach(() => {
  resetLogBufferForTests(); attachLogBuffer();
  resetDeviceFactsForTests(); attachDeviceFacts();
  history.replaceState(null, '', '/en/controller');
});
afterEach(() => { window.location.hash = ''; });

describe('browser and OS: coarse family and major version, never the user agent', () => {
  it.each([
    ['Chrome on macOS', CHROME_MAC, 'chrome 131', 'macos'],
    ['Chrome on Android', CHROME_ANDROID, 'chrome 131', 'android 14'],
    ['Safari on iOS', SAFARI_IOS, 'safari 17', 'ios 17'],
    ['Firefox on Windows', FIREFOX_WIN, 'firefox 132', 'windows'],
    ['Edge on Windows', EDGE_WIN, 'edge 131', 'windows'],
  ])('%s', (_name, ua, browser, os) => {
    userAgent(ua);
    const report = buildReport({ source: 'footer' });
    expect(report.browser).toBe(browser);
    expect(report.os).toBe(os);
    const text = JSON.stringify(report);
    for (const fragment of ['Mozilla', '537.36', '10_15_7', 'Pixel', '6778', '15E148', 'Gecko', '20100101', '2903']) expect(text).not.toContain(fragment);
  });

  it('an unknown agent is "other", not an error', () => {
    userAgent('SomethingElse/1.0');
    const report = buildReport({ source: 'footer' });
    expect(report.browser).toBe('other');
    expect(report.os).toBe('other');
  });
});

describe('the report object', () => {
  it('has the context fields and exactly the keys it can have', () => {
    const report = buildReport({ source: 'footer' });
    expect(report.source).toBe('footer');
    expect(report.route).toBe('/en/controller');
    expect(report.locale).toBe('en');
    expect(report.build).toMatch(/^[A-Za-z0-9._-]{1,40}$/);
    const allowed = ['source', 'build', 'locale', 'route', 'browser', 'os', 'family', 'transport', 'vid_pid', 'firmware', 'tuner', 'chip', 'error_code', 'error_stack', 'description', 'log_text'];
    expect(Object.keys(report).every(key => allowed.includes(key))).toBe(true);
    expect(Object.values(report).every(value => typeof value === 'string')).toBe(true);
  });

  it('takes the locale from the address, not from <html lang> a page translator rewrites', () => {
    const before = document.documentElement.lang;
    try {
      // Chrome's translator sets <html lang> to the language it translates into.
      document.documentElement.lang = 'pl';
      expect(buildReport({ source: 'footer' }).locale).toBe('en');
    } finally {
      document.documentElement.lang = before;
    }
  });

  it('the route has neither query nor fragment', () => {
    history.replaceState(null, '', '/en/remote?x=1#r00mSecretValue');
    const report = buildReport({ source: 'footer' });
    expect(report.route).toBe('/en/remote');
    expect(JSON.stringify(report)).not.toContain('r00mSecretValue');
  });

  it('carries no serial number, IP address or device name, and the key set has no such field', () => {
    eventBus.emit('connectStart', { transport: 'ble' });
    eventBus.emit('connectDone', { transport: 'ble', ok: true, deviceKey: 'ble:AA:BB:CC:DD', profileId: 'official' });
    const report = buildReport({ source: 'footer' });
    expect(Object.keys(report).some(key => /serial|ip|device_name|name/.test(key))).toBe(false);
    expect(JSON.stringify(report)).not.toContain('AA:BB:CC:DD');
  });

  it('a description is scrubbed with the known secrets, trimmed, capped, and left out when empty', () => {
    const room = newRoomId();
    const unregister = registerSecretSource(() => [room, 'my own long passphrase']);
    try {
      const report = buildReport({ source: 'footer', description: `  link /remote#${room} and my own long passphrase ok  ` });
      expect(report.description).not.toContain(room);
      expect(report.description).not.toContain('my own long passphrase');
      expect(report.description).toContain('ok');
      expect(report.description).toBe(report.description.trim());
    } finally { unregister(); }
    expect(buildReport({ source: 'footer', description: '   ' })).not.toHaveProperty('description');
    expect(buildReport({ source: 'footer' })).not.toHaveProperty('description');
    expect(buildReport({ source: 'footer', description: 'x'.repeat(5000) }).description.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
  });

  it('the page address hash (the guest room id) counts as a secret too', () => {
    window.location.hash = '#guestRoom1234567890ab';
    const report = buildReport({ source: 'footer', description: 'room guestRoom1234567890ab broke' });
    expect(report.description).not.toContain('guestRoom1234567890ab');
  });
});

describe('the error', () => {
  it('has a code from the error class and a scrubbed stack', () => {
    const room = newRoomId();
    const unregister = registerSecretSource(() => [room]);
    try {
      const error = new TypeError(`bad ${room}`);
      error.stack = `TypeError: bad ${room}\n    at f (https://site.test/_next/a.js?v=1:1:2)`;
      const report = buildReport({ source: 'error_view', error });
      expect(report.error_code).toBe('TypeError');
      expect(report.error_stack).not.toContain(room);
      expect(report.error_stack).not.toContain('v=1');
      expect(report.error_stack).toContain('at f');
    } finally { unregister(); }
  });

  it('a plain object with a name (a connection failure) has a code and no stack', () => {
    const report = buildReport({ source: 'connect_failed', error: { name: 'NetworkError' } });
    expect(report.error_code).toBe('NetworkError');
    expect(report).not.toHaveProperty('error_stack');
  });

  it('no error: no code, no stack', () => {
    const report = buildReport({ source: 'footer' });
    expect(report).not.toHaveProperty('error_code');
    expect(report).not.toHaveProperty('error_stack');
  });

  it('a stack is capped at 4000 characters', () => {
    const error = new Error('x');
    error.stack = `Error: x\n${'    at g (a.js:1:1)\n'.repeat(1000)}`;
    expect(buildReport({ source: 'error_view', error }).error_stack.length).toBeLessThanOrEqual(4000);
  });
});

describe('the device, from what the app already knows', () => {
  it('USB: transport, VID/PID, firmware family and version', () => {
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:6790:29987', profileId: null });
    eventBus.emit('serialLog', { version: 238, profileId: 'official' });
    const report = buildReport({ source: 'footer' });
    expect(report).toMatchObject({ transport: 'usb', vid_pid: 'usb:6790:29987', firmware: 'official 2.38' });
  });

  it('a failed USB open still names the receiver that failed, and has no firmware', () => {
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('usbConnectError', { name: 'NetworkError', deviceKey: 'usb:1:2' });
    eventBus.emit('connectDone', { transport: 'usb', ok: false, deviceKey: null });
    const report = buildReport({ source: 'connect_failed', error: { name: 'NetworkError' } });
    expect(report).toMatchObject({ transport: 'usb', vid_pid: 'usb:1:2' });
    expect(report).not.toHaveProperty('firmware');
  });

  it('a new attempt forgets the previous receiver', () => {
    eventBus.emit('connectStart', { transport: 'usb' });
    eventBus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:6790:29987' });
    eventBus.emit('serialLog', { version: 238, profileId: 'official' });
    eventBus.emit('connectStart', { transport: 'ble' });
    const report = buildReport({ source: 'footer' });
    expect(report.transport).toBe('ble');
    expect(report).not.toHaveProperty('vid_pid');
    expect(report).not.toHaveProperty('firmware');
  });

  it('nothing connected yet: no device fields at all', () => {
    const report = buildReport({ source: 'footer' });
    for (const key of ['transport', 'vid_pid', 'firmware']) expect(report).not.toHaveProperty(key);
  });
});

describe('the connection log', () => {
  it('is included when asked, scrubbed of the bridge secrets, and device text stays', () => {
    const room = newRoomId();
    const unregister = registerSecretSource(() => [room, 'abcd-efgh-ijkl-mnop']);
    try {
      log('Received: 0x2.38 FM 10250 kHz');
      log(`Share link https://atsminiradio.com/en/remote#${room} password abcd-efgh-ijkl-mnop`);
      const report = buildReport({ source: 'footer', includeLog: true });
      expect(report.log_text).toContain('Received: 0x2.38 FM 10250 kHz');
      expect(report.log_text).not.toContain(room);
      expect(report.log_text).not.toContain('abcd-efgh-ijkl-mnop');
      expect(report.log_text.split('\n')).toHaveLength(2);
    } finally { unregister(); }
  });

  it('is left out when not asked, and when the log is empty', () => {
    log('a line');
    expect(buildReport({ source: 'footer', includeLog: false })).not.toHaveProperty('log_text');
    expect(buildReport({ source: 'footer' })).not.toHaveProperty('log_text');
    resetLogBufferForTests();
    expect(buildReport({ source: 'footer', includeLog: true })).not.toHaveProperty('log_text');
  });
});

describe('size', () => {
  it('whatever goes in, the serialised report fits the 32 KiB the server accepts, keeping the newest log lines', () => {
    for (let i = 0; i < 300; i += 1) log(`line ${i} ${'ż'.repeat(300)}`);
    const error = new Error('x');
    error.stack = `Error: x\n${'    at g (ż.js:1:1)\n'.repeat(2000)}`;
    const report = buildReport({ source: 'error_view', error, includeLog: true, description: 'ż'.repeat(2000) });
    expect(bytes(report)).toBeLessThanOrEqual(MAX_REPORT_BYTES);
    expect(MAX_REPORT_BYTES).toBeLessThanOrEqual(32 * 1024);
    expect(report.log_text.split('\n').at(-1)).toMatch(/line 299 /);
  });
});

describe('what production does: nothing calls attach', () => {
  it('freshly loaded modules know the device and the log from the bus alone', async () => {
    vi.resetModules();
    const { default: bus } = await import('@/class/EventBus');
    const fresh = await import('./buildReport');
    bus.emit('connectStart', { transport: 'usb' });
    bus.emit('connectDone', { transport: 'usb', ok: true, deviceKey: 'usb:6790:29987' });
    bus.emit('addLog', { message: 'Received: 0x2.38 FM 10250 kHz' });
    const report = fresh.buildReport({ source: 'footer', includeLog: true });
    expect(report).toMatchObject({ transport: 'usb', vid_pid: 'usb:6790:29987' });
    expect(report.log_text).toContain('Received: 0x2.38 FM 10250 kHz');
  });
});
