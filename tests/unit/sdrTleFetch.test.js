// App code (not a port). The TLE refresh:
// the CelesTrak fetch runs only on a press, straight from
// the browser to https://celestrak.org with catalogue numbers only (no
// locator, no referrer, no credentials, no redirect), at most once per 2 h
// per catalogue set, stops on any non-200 and never retries; nothing else
// in the meteor path touches the network.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/decoders/meteor/load.js', () => ({
  createWorker: undefined,
  loadDecoder: undefined,
  createDecoder: () => ({ process() {}, snapshot: () => null, stats: () => ({ messages: 0 }), setSettings() {}, reset() {}, dispose() {} }),
}));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: config } = await import('@/const/config');
const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, sanitizeDecoders } = await import('@/sdr/SdrService');
const tleFetch = await import('@/sdr/tleFetch.js');
const { CELESTRAK_GP, METEOR_CATALOGUE, fetchTleText } = tleFetch;
/** The cap (16 KB of answers in all). */
const TLE_FETCH_MAX_BYTES = 16 * 1024;
const { createPassTable } = await import('@/sdr/decoders/meteor/passes.js');
const { NOTICE_VERSION } = await import('@/sdr/decoders/legal.js');

const ORACLE = JSON.parse(readFileSync(join(process.cwd(), 'tests/unit/fixtures/sdrSgp4Oracle.json'), 'utf8'));
const KEY = config.sdr.settingsStorageKey;
const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'TLE-ST1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });

/** A valid set for catalogue number `n` (name, lines 1 and 2, checksums made). */
function set(n, name = `SAT ${n}`) {
  const sum = l => {
    let s = 0;
    for (const c of l) {
      if (c >= '0' && c <= '9') s += Number(c);
      else if (c === '-') s += 1;
    }
    return l + (s % 10);
  };
  const id = String(n).padStart(5, '0');
  return [name.padEnd(24), sum(`1 ${id}U 23091A   26300.50000000  .00000050  00000-0  42000-4 0  999`), sum(`2 ${id}  98.7500 330.1234 0004500 120.0000 240.1500 14.24000000 1234`)].join('\r\n');
}
const ok = body => new Response(body, { status: 200, headers: { 'content-type': 'text/plain; charset=UTF-8' } });

let fetchSpy;
const netCalls = [];
beforeEach(() => {
  netCalls.length = 0;
  fetchSpy = vi.fn(async () => { throw new TypeError('unexpected fetch'); });
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('XMLHttpRequest', vi.fn(() => { netCalls.push('xhr'); }));
  vi.stubGlobal('WebSocket', vi.fn(() => { netCalls.push('ws'); }));
  if (navigator.sendBeacon) vi.spyOn(navigator, 'sendBeacon').mockImplementation(() => { netCalls.push('beacon'); return true; });
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  // The one notice is acknowledged (these tests are about the network).
  sdrService.decoderPrefs = { noticeAck: NOTICE_VERSION, receiverGrid: null, tle: null };
  sdrService.tleFetchLast = null;
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  delete sdrService.profiles.decoders;
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null, tle: null };
  sdrService.tleFetchLast = null;
  delete navigator.usb;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fetchTleText (the request itself)', () => {
  it('one simple GET per catalogue number to celestrak.org, TLE format, no credentials, no referrer, no redirect, no headers', async () => {
    fetchSpy.mockImplementation(async url => ok(set(Number(new URL(url).searchParams.get('CATNR')))));
    const out = await fetchTleText([57166, 59051]);
    expect(out.ok).toBe(true);
    expect(out.text).toContain('1 57166U');
    expect(out.text).toContain('1 59051U');
    expect(CELESTRAK_GP).toBe('https://celestrak.org/NORAD/elements/gp.php');
    expect(fetchSpy.mock.calls.map(c => c[0])).toEqual([
      'https://celestrak.org/NORAD/elements/gp.php?CATNR=57166&FORMAT=TLE',
      'https://celestrak.org/NORAD/elements/gp.php?CATNR=59051&FORMAT=TLE',
    ]);
    for (const [url, init] of fetchSpy.mock.calls) {
      const u = new URL(url);
      expect(u.origin).toBe('https://celestrak.org');
      expect([...u.searchParams.keys()]).toEqual(['CATNR', 'FORMAT']);
      expect(init).toEqual({ method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
      expect('headers' in init).toBe(false);
    }
  });

  it('stops at the first non-200 (no retry, the rest not asked), and reports the status', async () => {
    for (const status of [301, 403, 404, 500, 204]) {
      fetchSpy.mockReset();
      fetchSpy.mockResolvedValue(new Response(status === 204 ? null : 'x', { status }));
      expect(await fetchTleText([57166, 59051])).toEqual({ ok: false, reason: 'status', status });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    }
  });

  it('a network failure (CORS, offline, a refused redirect) is network; nothing retried', async () => {
    fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await fetchTleText([57166, 59051])).toEqual({ ok: false, reason: 'network' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('more than 16 KB in all is tooLong, whether streamed or not', async () => {
    fetchSpy.mockResolvedValue(ok('x'.repeat(TLE_FETCH_MAX_BYTES + 1)));
    expect(await fetchTleText([57166])).toEqual({ ok: false, reason: 'tooLong' });
    fetchSpy.mockReset();
    const half = 'y'.repeat(TLE_FETCH_MAX_BYTES / 2 + 10);
    fetchSpy.mockImplementation(async () => ok(half));
    expect(await fetchTleText([57166, 59051])).toEqual({ ok: false, reason: 'tooLong' });
    const noBody = { status: 200, body: null, text: async () => 'z'.repeat(TLE_FETCH_MAX_BYTES + 1) };
    fetchSpy.mockReset();
    fetchSpy.mockResolvedValue(noBody);
    expect(await fetchTleText([57166])).toEqual({ ok: false, reason: 'tooLong' });
  });

  it('only 1 … 8 five-digit catalogue numbers: anything else is catalogue, with no request', async () => {
    for (const bad of [[], [100000], [57166, 123456], [0], [-5], [1.5], ['57166'], Array.from({ length: 9 }, (_, i) => 10000 + i), 'x']) {
      sdrService.tleFetchLast = null;
      expect(await sdrService.fetchDecoderTle({ catalogue: bad }), JSON.stringify(bad)).toEqual({ ok: false, reason: 'catalogue' });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(METEOR_CATALOGUE.every(n => Number.isInteger(n) && n < 100000)).toBe(true);
  });
});

describe('SdrService.fetchDecoderTle', () => {
  it('stores the fetched text through setDecoderTle and remembers the set and time; a second press within 2 h asks nothing', async () => {
    fetchSpy.mockImplementation(async url => ok(set(Number(new URL(url).searchParams.get('CATNR')))));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-30T10:00:00Z'));
    const res = await sdrService.fetchDecoderTle();
    expect(res).toEqual({ ok: true, count: METEOR_CATALOGUE.length });
    expect(fetchSpy).toHaveBeenCalledTimes(METEOR_CATALOGUE.length);
    const stored = JSON.parse(localStorage.getItem(KEY)).decoders.tle;
    expect(stored.text).toContain(`1 ${METEOR_CATALOGUE[0]}U`);
    expect(stored.fetched).toEqual({ set: [...METEOR_CATALOGUE].sort((a, b) => a - b).join(','), at: '2026-10-30T10:00:00.000Z' });
    expect(Object.values(stored).every(v => typeof v === 'string' || (v && typeof v === 'object'))).toBe(true);

    vi.setSystemTime(new Date('2026-10-30T11:59:00Z'));
    const again = await sdrService.fetchDecoderTle();
    expect(again).toEqual({ ok: false, reason: 'recent', nextAtMs: Date.parse('2026-10-30T12:00:00Z') });
    expect(fetchSpy).toHaveBeenCalledTimes(METEOR_CATALOGUE.length);

    // after a reload (memory gone), the stored time still counts
    sdrService.tleFetchLast = null;
    sdrService.decoderPrefs = sanitizeDecoders(JSON.parse(localStorage.getItem(KEY)).decoders);
    expect((await sdrService.fetchDecoderTle()).reason).toBe('recent');

    vi.setSystemTime(new Date('2026-10-30T12:00:01Z'));
    expect((await sdrService.fetchDecoderTle()).ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(METEOR_CATALOGUE.length * 2);
  });

  it('fetches the catalogue numbers of the stored TLE when there is one; a different set is not held back', async () => {
    sdrService.setDecoderTle(set(25544, 'ISS'));
    fetchSpy.mockImplementation(async url => ok(set(Number(new URL(url).searchParams.get('CATNR')), 'ISS (ZARYA)')));
    expect(await sdrService.fetchDecoderTle()).toEqual({ ok: true, count: 1 });
    expect(fetchSpy.mock.calls.map(c => c[0])).toEqual([`${CELESTRAK_GP}?CATNR=25544&FORMAT=TLE`]);
    expect((await sdrService.fetchDecoderTle({ catalogue: [57166] })).ok).toBe(true);
    expect((await sdrService.fetchDecoderTle({ catalogue: [25544] })).reason).toBe('recent');
  });

  it('a non-200 is reported and counts toward the 2 h (no retry by pressing again); a network failure does not', async () => {
    fetchSpy.mockResolvedValue(new Response('', { status: 403 }));
    expect(await sdrService.fetchDecoderTle()).toEqual({ ok: false, reason: 'status', status: 403 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((await sdrService.fetchDecoderTle()).reason).toBe('recent');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sdrService.decoderPrefs.tle).toBeNull();

    sdrService.tleFetchLast = null;
    fetchSpy.mockReset();
    fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await sdrService.fetchDecoderTle()).toEqual({ ok: false, reason: 'network' });
    expect(await sdrService.fetchDecoderTle()).toEqual({ ok: false, reason: 'network' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('a 200 whose text is not a TLE is refused like pasted text and stores nothing', async () => {
    fetchSpy.mockResolvedValue(ok('No GP data found'));
    const before = localStorage.getItem(KEY);
    expect(await sdrService.fetchDecoderTle({ catalogue: [57166] })).toEqual({ ok: false, reason: 'shape' });
    expect(localStorage.getItem(KEY)).toBe(before);
  });

  it('two presses at once make one set of requests', async () => {
    fetchSpy.mockImplementation(async url => ok(set(Number(new URL(url).searchParams.get('CATNR')))));
    const [a, b] = await Promise.all([sdrService.fetchDecoderTle(), sdrService.fetchDecoderTle()]);
    expect(a).toEqual(b);
    expect(fetchSpy).toHaveBeenCalledTimes(METEOR_CATALOGUE.length);
  });

  it('a paste clears the fetched mark; sanitizeDecoders keeps a valid one only', () => {
    const text = set(57166);
    expect(sanitizeDecoders({ tle: { text, savedAt: '2026-10-30T00:00:00.000Z', fetched: { set: '57166', at: '2026-10-30T00:00:00.000Z' } } }).tle.fetched).toEqual({ set: '57166', at: '2026-10-30T00:00:00.000Z' });
    for (const bad of [{ set: '57166' }, { set: 'x', at: '2026-10-30T00:00:00.000Z' }, { set: '57166', at: 'soon' }, 'yes']) {
      expect('fetched' in sanitizeDecoders({ tle: { text, savedAt: null, fetched: bad } }).tle, JSON.stringify(bad)).toBe(false);
    }
    sdrService.decoderPrefs = { ...sdrService.decoderPrefs, tle: { text, savedAt: null, fetched: { set: '57166', at: '2026-10-30T00:00:00.000Z' } } };
    sdrService.setDecoderTle(text);
    expect(Object.keys(sdrService.decoderPrefs.tle).sort()).toEqual(['savedAt', 'text']);
  });
});

describe('nothing reaches the network by itself', () => {
  it('connect, a meteor run, its output, a paste, the locator and the pass table make 0 network calls', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setDecoderReceiver('JO91');
    expect(sdrService.setDecoderTle(ORACLE.tles.meteorLike)).toEqual({ ok: true, count: 1 });
    await sdrService.setSampleRate(1_800_000);
    const c = sdrService.captureCenterHz;
    expect(await sdrService.startDecoder('meteor', { kind: 'freq', freqHz: c + 200_000 })).toMatchObject({ ok: true });
    sdrService.getDecoderOutput('meteor');
    sdrService.setDecoderTle(`${ORACLE.tles.meteorLike}\n${ORACLE.tles.issLike}`);
    const table = createPassTable({ tleText: ORACLE.tles.meteorLike, receiverGrid: 'JO91', nowMs: ORACLE.passes.meteorLike.fromMs });
    expect(table.rows.length).toBeGreaterThan(0);
    sdrService.stopDecoder('meteor');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(netCalls).toEqual([]);
  });

  it('the stored decoders.tle holds text only', () => {
    sdrService.setDecoderTle(ORACLE.tles.issLike);
    const stored = JSON.parse(localStorage.getItem(KEY)).decoders.tle;
    expect(Object.keys(stored).sort()).toEqual(['savedAt', 'text']);
    expect(typeof stored.text).toBe('string');
    expect(stored.text).toMatch(/^[\x20-\x7e\n]+$/);
  });

  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]));
  const src = rel => readFileSync(join(process.cwd(), rel), 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1');
  const NET = /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|navigator\.geolocation|getCurrentPosition/;

  it('sat/* and meteor/passes.js have no network or position call; tleFetch.js names no locator', () => {
    const files = [...walk(join(process.cwd(), 'src/sdr/sat')).map(f => relative(process.cwd(), f)), 'src/sdr/decoders/meteor/passes.js'];
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) expect(src(f), f).not.toMatch(NET);
    const fetchFile = src('src/sdr/tleFetch.js');
    expect(fetchFile).not.toMatch(/grid|locator|receiver|geolocation|latDeg|lonDeg|document\.referrer|cookie/i);
    expect(fetchFile.match(/https?:\/\/[^\s'"`]+/g)).toEqual(['https://celestrak.org/NORAD/elements/gp.php']);
    expect(fetchFile).not.toMatch(/\bimport\b/);
  });

  it('SdrService is the one import() site of tleFetch.js, inside fetchDecoderTle; nothing imports it statically', () => {
    const service = src('src/sdr/SdrService.js');
    expect(service.match(/import\(\s*['"]\.\/tleFetch\.js['"]\s*\)/g)).toHaveLength(1);
    const all = walk(join(process.cwd(), 'src')).filter(f => /\.(js|mjs|jsx)$/.test(f) && !f.endsWith('.test.js'));
    const users = all.map(f => relative(process.cwd(), f)).filter(f => f !== 'src/sdr/tleFetch.js' && /tleFetch\.js/.test(src(f)));
    expect(users).toEqual(['src/sdr/SdrService.js']);
    // a worker never fetches TLEs: no file under src/sdr/decoders mentions celestrak
    const decoders = walk(join(process.cwd(), 'src/sdr/decoders')).filter(f => f.endsWith('.js') && !f.endsWith('.test.js'));
    for (const f of decoders) expect(src(relative(process.cwd(), f)), f).not.toMatch(/celestrak/i);
  });
});
