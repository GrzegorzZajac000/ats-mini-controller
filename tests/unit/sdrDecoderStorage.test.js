// App code (not a port). The decoders' storage: sanitizeDecoders,
// acknowledgeDecoderNotice and setDecoderReceiver write only `decoders`
// ({ noticeAck, receiverGrid, tle }; the ISM "mine" list is gone), and a
// decoder run by itself leaves both storages byte for byte as they were,
// opens no IndexedDB, makes no Blob URL and loads nothing of src/bridge.
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_SDR_DECODER_PROBE = '1'; });
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
// The meteor module (the stub, PENDING) as a main-thread double, so a run's settings can be read.
vi.mock('@/sdr/decoders/meteor/load.js', () => ({
  createWorker: undefined,
  loadDecoder: undefined,
  createDecoder: () => ({ process() {}, snapshot: () => null, stats: () => ({ messages: 0 }), setSettings() {}, reset() {}, dispose() {} }),
}));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

// Every module of src/bridge, replaced by a recorder: loading one, in any
// import form, during these tests is a finding.
const bridgeLoads = [];
const root = join(process.cwd(), 'src/bridge');
const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));
const BRIDGE_FILES = walk(root).filter(f => f.endsWith('.js') && !f.endsWith('.test.js'));
for (const file of BRIDGE_FILES) {
  vi.doMock(`@/bridge/${relative(root, file)}`, () => { bridgeLoads.push(file); return {}; });
}

const { default: config } = await import('@/const/config');
const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, sanitizeDecoders } = await import('@/sdr/SdrService');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');
const { TLE_MAX_BYTES, TLE_MAX_SATS, checkTleText } = await import('@/sdr/decoders/tleText.js');
const { iqSource } = await import('./helpers/scanSignal.js');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'DEC-ST1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const KEY = config.sdr.settingsStorageKey;

function snapshot() {
  const read = storage => Object.fromEntries(Array.from({ length: storage.length }, (_, i) => storage.key(i)).sort().map(k => [k, storage.getItem(k)]));
  return JSON.stringify({ local: read(localStorage), session: read(sessionStorage) });
}

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null, tle: null };
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  delete sdrService.profiles.decoders;
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null, tle: null };
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('sanitizeDecoders', () => {
  it('bad values become the defaults; a 4- or 6-character locator is kept, anything else refused', () => {
    expect(sanitizeDecoders(undefined)).toEqual({ noticeAck: 0, receiverGrid: null, tle: null });
    expect(sanitizeDecoders([1])).toEqual({ noticeAck: 0, receiverGrid: null, tle: null });
    expect(sanitizeDecoders({ noticeAck: 7, receiverGrid: 12 })).toEqual({ noticeAck: 0, receiverGrid: null, tle: null });
    // The old L1 notice's acknowledgement (1) asks again; the current version is kept.
    expect(sanitizeDecoders({ noticeAck: 1, receiverGrid: 'ko02' })).toEqual({ noticeAck: 0, receiverGrid: 'KO02', tle: null });
    expect(sanitizeDecoders({ noticeAck: NOTICE_VERSION }).noticeAck).toBe(NOTICE_VERSION);
    expect(sanitizeDecoders({ noticeAck: String(NOTICE_VERSION) }).noticeAck).toBe(0);
    // A stored ISM "mine" list (removed feature) is dropped.
    expect(sanitizeDecoders({ noticeAck: NOTICE_VERSION, ismMine: ['oregon:1D20:5a'] })).toEqual({ noticeAck: NOTICE_VERSION, receiverGrid: null, tle: null });
    expect(sanitizeDecoders({ receiverGrid: 'KO02MD' }).receiverGrid).toBe('KO02md');
    for (const bad of ['KO0', 'KO02m', 'KO02mdx', 'ZZ00', '1234', 'KO02yy', 'KO02md12']) {
      expect(sanitizeDecoders({ receiverGrid: bad }).receiverGrid, bad).toBeNull();
    }
  });
});

describe('acknowledgeDecoderNotice and setDecoderReceiver', () => {
  it('write only `decoders` of the settings key', () => {
    sdrService.saveProfilesNow();
    const before = JSON.parse(localStorage.getItem(KEY));
    sdrService.acknowledgeDecoderNotice();
    expect(sdrService.setDecoderReceiver('KO02md')).toEqual({ ok: true });
    expect(sdrService.setDecoderReceiver('nonsense')).toEqual({ ok: false, reason: 'invalid' });
    const after = JSON.parse(localStorage.getItem(KEY));
    const { decoders, ...rest } = after;
    expect(rest).toEqual(before);
    expect(decoders).toEqual({ noticeAck: NOTICE_VERSION, receiverGrid: 'KO02md', tle: null });
    expect(sdrService.snapshotSettings().decoders).toEqual({ noticeAck: NOTICE_VERSION, receiverGrid: 'KO02md', tle: null });
    expect(sdrService.setDecoderReceiver(null)).toEqual({ ok: true });
    expect(JSON.parse(localStorage.getItem(KEY)).decoders.receiverGrid).toBeNull();
  });
});

describe('the ISM "mine" feature is gone', () => {
  it('the service has no setIsmMine; an ism run gets no `mine` setting', async () => {
    expect(sdrService.setIsmMine).toBeUndefined();
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.acknowledgeDecoderNotice();
    expect(await sdrService.startDecoder('ism', { kind: 'freq', freqHz: sdrService.captureCenterHz + 100_000 })).toMatchObject({ ok: true });
    const settings = sdrService.decoderHost.runMap.get('ism')?.settings;
    expect(settings).toBeTruthy();
    expect('mine' in settings).toBe(false);
    sdrService.stopDecoder('ism');
  });
});

describe('a decoder run by itself stores and bridges nothing', () => {
  it('the storage snapshot is identical before, during and after; no IndexedDB, no Blob URL, no bridge module', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const radio = radios.at(-1);
    sdrService.acknowledgeDecoderNotice();
    sdrService.flushSettings();
    const idb = globalThis.indexedDB ? vi.spyOn(globalThis.indexedDB, 'open') : null;
    const blobUrl = vi.fn(() => 'blob:x');
    const savedUrl = URL.createObjectURL;
    URL.createObjectURL = blobUrl;
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    try {
      const before = snapshot();
      const vfo = sdrService.vfos[0];
      expect(await sdrService.startDecoder('probeWorker', { kind: 'freq', freqHz: vfo.freqHz })).toEqual({ ok: true });
      const rate = radio.getSampleRate();
      const src = iqSource({ rate, tones: [{ offsetHz: vfo.freqHz - sdrService.captureCenterHz, dbfs: -20, keying: { onMs: 200, offMs: 200 } }] });
      for (let n = 0; n < rate; n += 16_384) {
        const { I, Q } = src.next(16_384);
        radio.emit({ type: 'samples', I, Q });
      }
      expect(sdrService.getDecoderRuns()[0]).toMatchObject({ id: 'probeWorker', legalClass: 'L0' });
      expect(snapshot()).toBe(before);
      sdrService.stopDecoder('probeWorker');
      expect(snapshot()).toBe(before);
      expect(setItem).not.toHaveBeenCalled();
      if (idb) expect(idb).not.toHaveBeenCalled();
      expect(blobUrl).not.toHaveBeenCalled();
      expect(bridgeLoads).toEqual([]);
    } finally {
      URL.createObjectURL = savedUrl;
    }
  });

  it('the bridge recorder fires (positive control)', async () => {
    const before = bridgeLoads.length;
    await import('@/bridge/lease.js');
    expect(bridgeLoads.length).toBe(before + 1);
    bridgeLoads.length = before;
  });
});

// --- TLE text -------------------------------------------------

// The classic ISS example of the NORAD TLE format description (checksums 7 and 7).
const ISS = [
  'ISS (ZARYA)',
  '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
];
/** Column 69 from the format's rule, written here: digits by value, '-' as 1, mod 10. */
const withSum = line68 => {
  let s = 0;
  for (const c of line68) s += c >= '0' && c <= '9' ? Number(c) : c === '-' ? 1 : 0;
  return line68 + (s % 10);
};
/** A Meteor-like set for catalogue number `n` (5 digits), valid checksums. */
const set = (n, name = `METEOR ${n}`) => [
  name,
  withSum(`1 ${n}U 23091A   24300.50000000  .00000100  00000-0  60000-4 0  999`),
  withSum(`2 ${n}  98.7000 300.0000 0004000  90.0000 270.0000 14.23000000 6000`),
];

describe('checkTleText (tleText.js)', () => {
  it('accepts the published ISS example, with and without its name line, CRLF and blank lines; trims', () => {
    expect(ISS[1].length).toBe(69);
    expect(withSum(ISS[1].slice(0, 68))).toBe(ISS[1]);
    expect(checkTleText(ISS.join('\n'))).toEqual({ ok: true, count: 1, text: ISS.join('\n') });
    expect(checkTleText(ISS.slice(1).join('\n'))).toMatchObject({ ok: true, count: 1 });
    const two = `\r\n  ${ISS.join('\r\n')}\r\n\r\n${set(57166).join('\r\n')}\r\n `;
    const r = checkTleText(two);
    expect(r).toMatchObject({ ok: true, count: 2 });
    expect(r.text).not.toMatch(/\r/);
    expect(r.text.startsWith('ISS (ZARYA)')).toBe(true);
  });

  it('refuses shape, checksum, too long and too many, each with its reason', () => {
    expect(checkTleText(null)).toEqual({ ok: false, reason: 'shape' });
    expect(checkTleText('')).toEqual({ ok: false, reason: 'shape' });
    expect(checkTleText('hello')).toEqual({ ok: false, reason: 'shape' });
    expect(checkTleText([ISS[0], ISS[1]].join('\n'))).toEqual({ ok: false, reason: 'shape' }); // line 2 missing
    expect(checkTleText([ISS[0], ISS[1].slice(0, 68), ISS[2]].join('\n'))).toEqual({ ok: false, reason: 'shape' }); // 68 columns
    expect(checkTleText([ISS[0], ISS[2], ISS[1]].join('\n'))).toEqual({ ok: false, reason: 'shape' }); // swapped
    const other = set(57166);
    expect(checkTleText([ISS[0], ISS[1], other[2]].join('\n'))).toEqual({ ok: false, reason: 'shape' }); // catalogue numbers differ
    expect(checkTleText(['X'.repeat(25), ISS[1], ISS[2]].join('\n'))).toEqual({ ok: false, reason: 'shape' }); // name too long
    const badSum = ISS[1].slice(0, 68) + ((Number(ISS[1][68]) + 1) % 10);
    expect(checkTleText([ISS[0], badSum, ISS[2]].join('\n'))).toEqual({ ok: false, reason: 'checksum' });
    const nine = Array.from({ length: TLE_MAX_SATS + 1 }, (_, i) => set(57100 + i).join('\n')).join('\n');
    expect(checkTleText(nine)).toEqual({ ok: false, reason: 'tooMany' });
    const eight = Array.from({ length: TLE_MAX_SATS }, (_, i) => set(57100 + i).join('\n')).join('\n');
    expect(checkTleText(eight)).toMatchObject({ ok: true, count: 8 });
    expect(checkTleText(`${ISS.join('\n')}\n${' '.repeat(TLE_MAX_BYTES)}x`)).toEqual({ ok: false, reason: 'tooLong' });
  });
});

describe('setDecoderTle', () => {
  it('stores { text, savedAt } in decoders only, refuses bad text (nothing written), null clears; snapshotSettings carries it', () => {
    sdrService.saveProfilesNow();
    const before = JSON.parse(localStorage.getItem(KEY));
    expect(sdrService.setDecoderTle(`${ISS.join('\r\n')}\r\n`)).toEqual({ ok: true, count: 1 });
    const after = JSON.parse(localStorage.getItem(KEY));
    const { decoders, ...rest } = after;
    const { decoders: _was, ...beforeRest } = before;
    expect(rest).toEqual(beforeRest);
    expect(decoders.tle.text).toBe(ISS.join('\n'));
    expect(Number.isFinite(Date.parse(decoders.tle.savedAt))).toBe(true);
    expect(Object.keys(decoders.tle).sort()).toEqual(['savedAt', 'text']);
    expect(sdrService.snapshotSettings().decoders.tle.text).toBe(ISS.join('\n'));
    const stored = localStorage.getItem(KEY);
    expect(sdrService.setDecoderTle('garbage')).toEqual({ ok: false, reason: 'shape' });
    expect(sdrService.setDecoderTle(42)).toEqual({ ok: false, reason: 'shape' });
    expect(localStorage.getItem(KEY)).toBe(stored);
    expect(sdrService.setDecoderTle(null)).toEqual({ ok: true, count: 0 });
    expect(JSON.parse(localStorage.getItem(KEY)).decoders.tle).toBeNull();
  });

  it('sanitizeDecoders re-checks a stored TLE: valid text kept, anything else null', () => {
    expect(sanitizeDecoders({ tle: { text: ISS.join('\n'), savedAt: '2026-10-30T00:00:00.000Z' } }).tle).toEqual({ text: ISS.join('\n'), savedAt: '2026-10-30T00:00:00.000Z' });
    expect(sanitizeDecoders({ tle: { text: ISS.join('\n'), savedAt: 'yesterday' } }).tle).toEqual({ text: ISS.join('\n'), savedAt: null });
    expect(sanitizeDecoders({ tle: { text: 'nope' } }).tle).toBeNull();
    expect(sanitizeDecoders({ tle: ISS.join('\n') }).tle).toBeNull();
    expect(sanitizeDecoders({ tle: { text: ISS.join('\n'), extra: 'x'.repeat(9000) } }).tle).toEqual({ text: ISS.join('\n'), savedAt: null });
  });

  it('an orbit run (meteor) gets tle and receiverGrid at its start and on every change, never in the run list; other runs never get tle', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setDecoderReceiver('KO02md');
    sdrService.setDecoderTle(ISS.join('\n'));
    sdrService.acknowledgeDecoderNotice();
    await sdrService.setSampleRate(1_800_000);
    const c = sdrService.captureCenterHz;
    expect(await sdrService.startDecoder('meteor', { kind: 'freq', freqHz: c + 200_000 })).toMatchObject({ ok: true });
    expect(await sdrService.startDecoder('ism', { kind: 'freq', freqHz: c + 100_000 })).toMatchObject({ ok: true });
    const settingsOf = id => sdrService.decoderHost.runMap.get(id)?.settings;
    expect(settingsOf('meteor')).toMatchObject({ tle: ISS.join('\n'), receiverGrid: 'KO02md', mode: 'auto' });
    expect('tle' in settingsOf('ism')).toBe(false);
    const run = () => sdrService.getDecoderRuns().find(r => r.id === 'meteor');
    expect(run().settings).toEqual({ mode: 'auto' });
    const two = `${ISS.join('\n')}\n${set(57166).join('\n')}`;
    expect(sdrService.setDecoderTle(two)).toEqual({ ok: true, count: 2 });
    expect(settingsOf('meteor').tle).toBe(two);
    expect('tle' in settingsOf('ism')).toBe(false);
    expect(run().settings).toEqual({ mode: 'auto' });
    sdrService.setDecoderTle(null);
    expect(settingsOf('meteor').tle).toBeNull();
    sdrService.stopDecoder('meteor');
    sdrService.stopDecoder('ism');
  });
});
