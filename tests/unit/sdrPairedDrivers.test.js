// App code (not a port). The device abstraction: the paired list and
// the lost stick by driver. The connect card's rows carry the driver that
// claims each granted device (`driverId`, derived from vid:pid through the
// catalog, never stored: the privacy policy lists the stored fields one by
// one), a granted USB device no driver claims is not listed, and the stored
// `ats-mini-sdr-paired` JSON is exactly what it was before (a byte snapshot).
// Also the end of the old squelch shim: the 0–100 `setVfoSquelch(level)`
// and the snapshot's derived `squelch` are gone, and nothing in src/ or e2e/
// calls or reads them (a source pin).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import config from '@/const/config';

vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
const { driverById } = await import('@/sdr/sources/catalog.js');
const { RTLSDR_STATIC_CAPABILITIES } = await import('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js');

const V4 = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PAIR1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const OLD = Object.freeze({ vendorId: 0x0bda, productId: 0x2832, serialNumber: 'PAIR2', productName: 'RTL2832U', manufacturerName: 'Generic' });
// A HackRF One: granted to this origin by some other page, claimed by no driver yet.
const HACKRF = Object.freeze({ vendorId: 0x1d50, productId: 0x6089, serialNumber: 'HRF', productName: 'HackRF One', manufacturerName: 'Great Scott Gadgets' });

const KEY = config.sdr.pairedStorageKey;
const stored = () => window.localStorage.getItem(KEY);
const grant = devices => Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => devices }, configurable: true });

// What a test changes on the singleton, put back after it.
const FIELDS = ['status', 'error', 'deviceInfo', 'driver', 'profileKey', 'lastProfileKey', 'settings', 'activeVfoId'];
const saved = {};
beforeEach(() => {
  for (const field of FIELDS) saved[field] = sdrService[field];
  saved.vfos = JSON.stringify(sdrService.vfos);
  window.localStorage.removeItem(KEY);
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.recordingEngine.disarmSchedule();
  for (const field of FIELDS) sdrService[field] = saved[field];
  sdrService.vfos = JSON.parse(saved.vfos);
  window.localStorage.removeItem(KEY);
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('the paired list by driver', () => {
  const STORED = JSON.stringify({
    sticks: [
      { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PAIR1', label: 'Blog V4', tuner: 'R828D', lastUsed: '2026-10-01' },
      { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'AWAY', label: 'Spare', tuner: 'R820T', lastUsed: '2026-09-01' },
      // A row no driver claims (an older build, a hand edit): not shown, never rewritten here.
      { vendorId: 0x1d50, productId: 0x6089, serialNumber: 'HRF-OLD', label: 'HackRF', tuner: null, lastUsed: '2026-08-01' },
    ],
  });

  it('a granted row carries the driver that claims it; a device no driver claims is not listed', async () => {
    window.localStorage.setItem(KEY, STORED);
    grant([{ ...V4 }, { ...HACKRF }, { ...OLD }]);
    const rows = await sdrService.getPairedDevices();
    expect(rows.map(r => [r.key, r.driverId])).toEqual([
      ['3034:10296:PAIR1', 'rtlsdr'],
      ['3034:10290:PAIR2', 'rtlsdr'],
    ]);
    // The stored label and tuner still merge in.
    expect(rows[0]).toMatchObject({ label: 'Blog V4', tuner: 'R828D', lastUsed: '2026-10-01', pluggedIn: true });
    expect(rows.every(r => r.device && r.driverId === driverById('rtlsdr').id)).toBe(true);
  });

  it('a remembered row (not plugged in) carries its driver too; one no driver claims is not listed', async () => {
    window.localStorage.setItem(KEY, STORED);
    const rows = sdrService.getRememberedDevices(new Set(['3034:10296:PAIR1']));
    expect(rows.map(r => [r.serialNumber, r.driverId, r.pluggedIn, r.device])).toEqual([['AWAY', 'rtlsdr', false, null]]);
  });

  it('reading the list never writes it: the stored JSON is byte for byte what it was', async () => {
    window.localStorage.setItem(KEY, STORED);
    grant([{ ...V4 }, { ...HACKRF }]);
    await sdrService.getPairedDevices();
    sdrService.getRememberedDevices(new Set());
    expect(stored()).toBe(STORED);
  });

  it('a connect stores exactly the six listed fields, no driver id (byte snapshot)', async () => {
    window.localStorage.setItem(KEY, STORED);
    grant([]);
    expect(await sdrService.connect({ ...V4 })).toBe(true);
    const today = new Date().toISOString().slice(0, 10);
    // The fake radio's tuner is an R828D; the connected stick goes first,
    // its old row goes, the others keep their order and their bytes.
    const old = JSON.parse(STORED).sticks;
    expect(stored()).toBe(JSON.stringify({
      sticks: [
        { vendorId: 3034, productId: 10296, serialNumber: 'PAIR1', label: 'Blog V4', tuner: 'R828D', lastUsed: today },
        old[1],
        old[2],
      ],
    }));
    expect(stored()).not.toMatch(/driverId/);
  });

  it('a stick with no strings and no serial stores the fallback label and a null serial, as before', async () => {
    grant([]);
    expect(await sdrService.connect({ vendorId: 0x0bda, productId: 0x2838 })).toBe(true);
    const today = new Date().toISOString().slice(0, 10);
    expect(stored()).toBe(`{"sticks":[{"vendorId":3034,"productId":10296,"serialNumber":null,"label":"RTL-SDR","tuner":"R828D","lastUsed":"${today}"}]}`);
  });
});

describe('Reconnect is a USB driver\'s', () => {
  const LOST = { code: 'lost', at: '2026-10-16T08:00:00.000Z', recordingSaved: false };
  // A source with no device to find again (a file, a network stream).
  const FILE_CAPS = Object.freeze({ ...RTLSDR_STATIC_CAPABILITIES, transport: 'file' });

  it('a lost source whose transport is not WebUSB is not reopened: "unsupported", no device lookup', async () => {
    const lookups = vi.fn(async () => [{ ...V4 }]);
    Object.defineProperty(navigator, 'usb', { value: { getDevices: lookups }, configurable: true });
    const rtl = driverById('rtlsdr');
    sdrService.driver = Object.freeze({ ...rtl, transport: 'file', capabilitiesFor: () => FILE_CAPS });
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: { label: 'capture.wav', vendorId: V4.vendorId, productId: V4.productId, serialNumber: V4.serialNumber } });
    const connect = vi.spyOn(sdrService, 'connect');
    expect(sdrService.capabilities.transport).toBe('file');
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'unsupported' });
    expect(lookups).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
  });

  it('a lost WebUSB stick is still found again by vid:pid:serial', async () => {
    grant([{ ...HACKRF, serialNumber: 'PAIR1' }]);
    expect(await sdrService.connect({ ...V4 })).toBe(true);
    const { radios } = await import('./helpers/fakeSdrRadio.js');
    radios.at(-1).emit({ type: 'error', error: new Error('gone') });
    await vi.waitFor(() => expect(sdrService.error?.code).toBe('lost'));
    expect(sdrService.capabilities.transport).toBe('webusb');
    // Same serial, but a device no driver claims: never the lost stick.
    expect(await sdrService.reconnectLost()).toEqual({ ok: false, reason: 'notPlugged' });
    grant([{ ...V4 }]);
    expect(await sdrService.reconnectLost()).toEqual({ ok: true });
  });
});

describe('the squelch shim is gone', () => {
  it('no 0–100 setter, no derived level in the VFOs or their event', () => {
    expect('setVfoSquelch' in sdrService).toBe(false);
    expect(typeof sdrService.setVfoSquelchDb).toBe('function');
    for (const vfo of sdrService.getVfos()) {
      expect(Object.hasOwn(vfo, 'squelch')).toBe(false);
      expect(vfo).toEqual(expect.objectContaining({ squelchEnabled: expect.any(Boolean), squelchDbfs: expect.any(Number), squelchSnrDb: expect.any(Number) }));
    }
    let payload = null;
    const onVfos = event => { payload = event; };
    eventBus.on('sdrVfos', onVfos);
    try {
      sdrService.emitVfos();
    } finally {
      eventBus.off('sdrVfos', onVfos);
    }
    expect(payload.vfos.length).toBeGreaterThan(0);
    expect(payload.vfos.some(v => Object.hasOwn(v, 'squelch'))).toBe(false);
  });

  // Source pin, comments stripped (prose explaining a removed line cannot
  // satisfy it). Stored profiles in e2e seeds may still hold the old
  // `squelch: N` level (that is the migration under test), so only calls
  // and reads are banned: `setVfoSquelch(`, the 0–100 helpers, and a
  // `<…vfo…>.squelch` read.
  const ROOT = process.cwd();
  const strip = source => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const walk = dir => readdirSync(path.join(ROOT, dir)).flatMap(name => {
    const rel = path.join(dir, name);
    return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
  });
  const files = () => [...walk('src'), ...walk('e2e')].filter(f => /\.(m?js)$/.test(f));
  const BANNED = [
    ['the 0–100 setter', /\bsetVfoSquelch\s*\(/],
    ['the level → dBFS helpers', /\b(squelchToDbfs|dbfsToSquelch|squelchToSnrMargin|SNR_MARGIN_MAX_DB)\b/],
    ['a derived-level read', /\b\w*(?:vfo|Vfo|VFO)\w*\??\.squelch\b(?![\w$])/],
  ];

  it('no caller of setVfoSquelch(level) and no reader of the derived squelch remains in src/ or e2e/', () => {
    const list = files();
    expect(list).toEqual(expect.arrayContaining(['src/sdr/SdrService.js', 'src/features/sdr/SdrSidePanel/ScannerTab/ScanForm.js']));
    const hits = [];
    for (const file of list) {
      const text = strip(readFileSync(path.join(ROOT, file), 'utf8'));
      for (const [what, re] of BANNED) if (re.test(text)) hits.push(`${file}: ${what}`);
    }
    expect(hits).toEqual([]);
  });

  it('the pin is live: it catches each banned shape', () => {
    const probes = ['sdrService.setVfoSquelch(\'A\', 50);', 'formatSigned(squelchToDbfs(level))', 'scanVfo.squelch > 0', 'activeVfo?.squelch'];
    for (const probe of probes) expect(BANNED.some(([, re]) => re.test(probe)), probe).toBe(true);
    for (const fine of ['setVfoSquelchDb(\'A\', -62)', 'vfo.squelchDbfs', 'vfo.squelchEnabled', 'feed.squelch.clear()', '{ squelch: 100 }']) {
      expect(BANNED.some(([, re]) => re.test(fine)), fine).toBe(false);
    }
  });

  it('the light store\'s idle VFO carries the dB fields only', () => {
    const text = readFileSync(path.join(ROOT, 'src/sdr/sdrStore.js'), 'utf8');
    const idle = strip(text).match(/const IDLE_VFO = Object\.freeze\(\{([\s\S]*?)\}\);/)[1];
    expect(idle).toMatch(/squelchDbfs:/);
    expect(idle).not.toMatch(/\bsquelch:/);
  });
});
