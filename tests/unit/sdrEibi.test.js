/* Contract: the RTL-SDR side reads the EiBi schedule only from what this
 * browser already holds (eibiService.peek / peekMeta) and downloads it only
 * from a press (downloadEibi). useEibiAt names the stations on the air now
 * within 500 Hz of a frequency. Pinned as source too: nothing the SDR code
 * reaches starts the ATS reader, which downloads by itself. */
import fs from 'node:fs';
import path from 'node:path';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import computeSeason from '@/functions/computeSeason';
import { utcMinuteOfDay } from '@/functions/isOnAirNow';
import eibiService from '@/services/EibiService';
import {
  downloadEibi,
  loadEibi,
  resetSdrEibi,
  useEibiAt,
  useSdrEibi,
} from '@/features/sdr/stations/sdrEibi';

const record = (freqKHz, station, extra = {}) => ({
  freqKHz,
  freqHz: Math.round(freqKHz * 1000),
  startMin: -1,
  endMin: -1,
  days: '',
  itu: 'CAN',
  station,
  language: 'E',
  target: 'ENA',
  remarks: '',
  mode: 'AM',
  modeLabel: 'AM',
  ...extra,
});

const CFRX = record(6070, 'CFRX Toronto');
const META = { key: 'current', lastFetchedAt: Date.UTC(2026, 9, 13), publishDate: '20 Sep 2026' };

// A window that starts two hours from now and lasts an hour: off the air
// whatever minute the test runs in.
function offAirNow(freqKHz, station) {
  const now = utcMinuteOfDay();
  return record(freqKHz, station, { startMin: (now + 120) % 1440, endMin: (now + 180) % 1440 });
}

describe('the SDR EiBi store', () => {
  let peek;
  let peekMeta;
  let init;
  let refresh;
  beforeEach(() => {
    resetSdrEibi();
    peek = vi.spyOn(eibiService, 'peek').mockResolvedValue([CFRX]);
    peekMeta = vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(META);
    init = vi.spyOn(eibiService, 'init').mockResolvedValue();
    refresh = vi.spyOn(eibiService, 'refresh').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetSdrEibi();
  });

  it('loadEibi() peeks the stations and the meta once, and never downloads', async () => {
    await loadEibi();
    await loadEibi();
    expect(peek).toHaveBeenCalledTimes(1);
    expect(peekMeta).toHaveBeenCalledTimes(1);
    expect(init).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a mounted useSdrEibi reads the cache: ready with stations and meta, nothing downloaded', async () => {
    const { result } = renderHook(() => useSdrEibi());
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.stations).toEqual([CFRX]);
    expect(result.current.meta).toEqual(META);
    expect(result.current.refreshing).toBe(false);
    expect(peek).toHaveBeenCalled();
    expect(peekMeta).toHaveBeenCalled();
    expect(init).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('an empty cache is "empty", still without a download', async () => {
    peek.mockResolvedValue([]);
    peekMeta.mockResolvedValue(null);
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    expect(refresh).not.toHaveBeenCalled();
    expect(init).not.toHaveBeenCalled();
  });

  it('download() refreshes once (a second press joins it) and re-reads the cache', async () => {
    peek.mockResolvedValue([]);
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    let finish;
    refresh.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    act(() => { result.current.download(); });
    act(() => { result.current.download(); });
    // The service arrives through an import(): the call
    // lands a microtask after the press, and the second press still joins.
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ reason: 'manual' });
    expect(result.current.refreshing).toBe(true);
    peek.mockResolvedValue([CFRX]);
    await act(async () => { finish(); });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.refreshing).toBe(false);
    expect(init).not.toHaveBeenCalled();
  });

  it('a failed download keeps the error for the retry line', async () => {
    peek.mockResolvedValue([]);
    refresh.mockRejectedValue(new Error('EiBi proxy error: 502'));
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    await act(async () => { await downloadEibi(); });
    expect(result.current.error).toBe('EiBi proxy error: 502');
    expect(result.current.refreshing).toBe(false);
    // A new press clears it while it runs.
    refresh.mockImplementation(() => new Promise(() => {}));
    act(() => { result.current.download(); });
    expect(result.current.error).toBe(null);
    expect(result.current.refreshing).toBe(true);
  });

  it('re-reads when the schedule lands from elsewhere (eibi:refreshDone)', async () => {
    peek.mockResolvedValue([]);
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    peek.mockResolvedValue([CFRX]);
    act(() => eventBus.emit('eibi:refreshDone', { count: 1 }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
  });

  it('a failed press, then a schedule landing from elsewhere: the failure goes with it', async () => {
    peek.mockResolvedValue([]);
    refresh.mockRejectedValue(new Error('EiBi proxy error: 502'));
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    await act(async () => { await downloadEibi(); });
    expect(result.current.error).toBe('EiBi proxy error: 502');
    peek.mockResolvedValue([CFRX]);
    act(() => eventBus.emit('eibi:refreshDone', { count: 1 }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.error).toBe(null);
  });

  it('a download started elsewhere shows as downloading until it ends, and its failure is not ours to show', async () => {
    peek.mockResolvedValue([]);
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    act(() => eventBus.emit('eibi:refreshStart', { reason: 'no-data' }));
    expect(result.current.refreshing).toBe(true);
    act(() => eventBus.emit('eibi:refreshError', { error: 'EiBi proxy error: 503' }));
    expect(result.current.refreshing).toBe(false);
    expect(result.current.error).toBe(null);

    act(() => eventBus.emit('eibi:refreshStart', { reason: 'ttl' }));
    expect(result.current.refreshing).toBe(true);
    peek.mockResolvedValue([CFRX]);
    act(() => eventBus.emit('eibi:refreshDone', { count: 1 }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.refreshing).toBe(false);
    // Only a press of ours says "downloaded".
    expect(result.current.loaded).toBe(null);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('our own press is not taken for a download started elsewhere (the service announces it inside the call)', async () => {
    peek.mockResolvedValue([]);
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    refresh.mockImplementation(() => {
      eventBus.emit('eibi:refreshStart', { reason: 'manual' });
      eventBus.emit('eibi:refreshError', { error: 'EiBi proxy error: 502' });
      return Promise.reject(new Error('EiBi proxy error: 502'));
    });
    await act(async () => { await downloadEibi(); });
    // The failure is ours to show, and nothing is left "downloading".
    expect(result.current.error).toBe('EiBi proxy error: 502');
    expect(result.current.refreshing).toBe(false);
    act(() => eventBus.emit('eibi:refreshError', { error: 'late' }));
    expect(result.current.error).toBe('EiBi proxy error: 502');
  });

  it('a good press leaves the number of entries for one announcement; the next press clears it', async () => {
    peek.mockResolvedValue([]);
    const { result } = renderHook(() => useSdrEibi());
    await waitFor(() => expect(result.current.status).toBe('empty'));
    expect(result.current.loaded).toBe(null);
    peek.mockResolvedValue([CFRX, record(9420, 'ERT')]);
    await act(async () => { await downloadEibi(); });
    expect(result.current.loaded).toBe(2);
    refresh.mockImplementation(() => new Promise(() => {}));
    act(() => { result.current.download(); });
    expect(result.current.loaded).toBe(null);
  });
});

describe('useEibiAt (the EiBi name under the frequency)', () => {
  beforeEach(() => {
    resetSdrEibi();
    vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(META);
    vi.spyOn(eibiService, 'init').mockResolvedValue();
    vi.spyOn(eibiService, 'refresh').mockResolvedValue();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetSdrEibi();
  });

  async function at(freqHz, stations) {
    vi.spyOn(eibiService, 'peek').mockResolvedValue(stations);
    const view = renderHook(({ hz }) => useEibiAt(hz), { initialProps: { hz: freqHz } });
    await act(async () => { await loadEibi(); });
    return view;
  }

  it('names a 24/7 station on the frequency', async () => {
    const { result } = await at(6_070_000, [CFRX]);
    expect(result.current).toEqual({ names: ['CFRX Toronto'] });
  });

  it('nothing 1 kHz away, nothing above 30 MHz, nothing off the air now', async () => {
    const { result, rerender } = await at(6_071_000, [CFRX, offAirNow(9420, 'ERT')]);
    expect(result.current).toBe(null);
    rerender({ hz: 120_000_000 });
    expect(result.current).toBe(null);
    rerender({ hz: 9_420_000 });
    expect(result.current).toBe(null);
    rerender({ hz: 6_070_400 });
    expect(result.current).toEqual({ names: ['CFRX Toronto'] });
  });

  it('lists each station once and keeps its answer while the names stay the same', async () => {
    const twice = [CFRX, record(6070, 'CFRX Toronto', { language: 'F' }), record(6070.4, 'Radio Two')];
    const { result, rerender } = await at(6_070_000, twice);
    const first = result.current;
    expect(first).toEqual({ names: ['CFRX Toronto', 'Radio Two'] });
    rerender({ hz: 6_070_100 });
    expect(result.current).toBe(first);
  });
});

// A tiny IndexedDB with the two stores EibiService uses: counts the
// connections it opens and every write. `outcomes` scripts the opens in
// order ('success', 'error', or 'blocked' then a late success); past the
// list every open succeeds.
function fakeIndexedDb({ meta = null, stations = [], outcomes = [] } = {}) {
  const opens = [];
  const writes = [];
  const connections = [];
  const request = result => {
    const req = { result };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const makeDb = () => ({
    objectStoreNames: { contains: () => true },
    close: vi.fn(),
    onversionchange: null,
    transaction(name, mode) {
      const tx = {};
      if (mode === 'readwrite') {
        writes.push(name);
        queueMicrotask(() => tx.oncomplete?.());
      }
      tx.objectStore = () => ({
        get: () => request(name === 'eibi-meta' ? meta : undefined),
        getAll: () => request(name === 'eibi-stations' ? stations : []),
        put: value => { writes.push(value); return request(undefined); },
        clear: () => request(undefined),
      });
      return tx;
    },
  });
  return {
    opens,
    writes,
    connections,
    // A blocked open's late success, when the other tab lets go.
    lateSuccess: [],
    open() {
      const req = {};
      const outcome = outcomes[opens.length] ?? 'success';
      opens.push(req);
      const succeed = () => {
        req.result = makeDb();
        connections.push(req.result);
        req.onsuccess?.();
      };
      queueMicrotask(() => {
        if (outcome === 'error') {
          req.error = new Error('open failed');
          req.onerror?.();
        } else if (outcome === 'blocked') {
          req.onblocked?.();
          this.lateSuccess.push(succeed);
        } else {
          succeed();
        }
      });
      return req;
    },
  };
}

describe('EibiService.peekMeta (the real one, over a fake IndexedDB)', () => {
  const saved = {};
  let fetchSpy;
  let idb;
  beforeEach(() => {
    for (const key of ['db', 'meta', 'stations', 'initialized', 'initPromise', 'dbOpening']) saved[key] = eibiService[key];
    Object.assign(eibiService, { db: null, meta: null, stations: [], initialized: false, initPromise: null, dbOpening: null });
    saved.fetch = globalThis.fetch;
    fetchSpy = vi.fn(() => Promise.reject(new Error('no network in this test')));
    globalThis.fetch = fetchSpy;
  });
  afterEach(() => {
    Object.assign(eibiService, saved);
    delete saved.dbOpening;
    globalThis.fetch = saved.fetch;
    delete globalThis.indexedDB;
    vi.restoreAllMocks();
  });

  it('reads the stored meta: no fetch, no start of the service, nothing written', async () => {
    idb = fakeIndexedDb({ meta: META });
    globalThis.indexedDB = idb;
    const init = vi.spyOn(eibiService, 'init');
    expect(await eibiService.peekMeta()).toEqual(META);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(init).not.toHaveBeenCalled();
    expect(idb.writes).toEqual([]);
    // Read, not adopted: the service's own state is the start-up's business.
    expect(eibiService.meta).toBe(null);
  });

  it('memory first: a meta the service holds is returned without opening IndexedDB', async () => {
    idb = fakeIndexedDb({ meta: { key: 'current', lastFetchedAt: 1 } });
    globalThis.indexedDB = idb;
    eibiService.meta = META;
    expect(await eibiService.peekMeta()).toBe(META);
    expect(idb.opens).toHaveLength(0);
  });

  it('no IndexedDB: null, never a throw and never a fetch', async () => {
    expect(await eibiService.peekMeta()).toBe(null);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a failed open answers null, and the next read opens again', async () => {
    idb = fakeIndexedDb({ meta: META, outcomes: ['error'] });
    globalThis.indexedDB = idb;
    expect(await eibiService.peekMeta()).toBe(null);
    expect(eibiService.db).toBe(null);
    expect(await eibiService.peekMeta()).toEqual(META);
    expect(idb.opens).toHaveLength(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a blocked open answers null; a connection that opens after all is closed at once, and a retry opens anew', async () => {
    idb = fakeIndexedDb({ meta: META, outcomes: ['blocked'] });
    globalThis.indexedDB = idb;
    expect(await eibiService.peekMeta()).toBe(null);
    // The other tab lets go: the open we gave up on completes.
    idb.lateSuccess[0]();
    expect(idb.connections[0].close).toHaveBeenCalledTimes(1);
    expect(eibiService.db).toBe(null);
    expect(await eibiService.peekMeta()).toEqual(META);
    expect(idb.opens).toHaveLength(2);
  });

  it("another tab's upgrade closes the shared connection and forgets it; the next read opens again", async () => {
    idb = fakeIndexedDb({ meta: META });
    globalThis.indexedDB = idb;
    expect(await eibiService.peekMeta()).toEqual(META);
    const [connection] = idb.connections;
    expect(typeof connection.onversionchange).toBe('function');
    connection.onversionchange();
    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(eibiService.db).toBe(null);
    expect(eibiService.dbOpening).toBe(null);
    expect(await eibiService.peekMeta()).toEqual(META);
    expect(idb.opens).toHaveLength(2);
  });

  it('peek and peekMeta at once share one connection (a second one would leak and block an upgrade)', async () => {
    idb = fakeIndexedDb({ meta: META, stations: [CFRX] });
    globalThis.indexedDB = idb;
    const [stations, meta] = await Promise.all([eibiService.peek(), eibiService.peekMeta()]);
    expect(stations).toEqual([CFRX]);
    expect(meta).toEqual(META);
    expect(idb.opens).toHaveLength(1);
    // The service's own start-up reuses it too.
    const fresh = { ...META, season: computeSeason(new Date()), lastFetchedAt: Date.now() };
    idb = fakeIndexedDb({ meta: fresh, stations: [CFRX] });
    globalThis.indexedDB = idb;
    Object.assign(eibiService, { db: null, dbOpening: null });
    await Promise.all([eibiService.peek(), eibiService.init()]);
    expect(idb.opens).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('source pin: SDR code never starts the EiBi download by itself', () => {
  // The import graph from every file under src/features/sdr and src/sdr, the
  // resolver of tests/unit/sdrLazyService.test.js, every import form (a lazy
  // chunk still runs when it mounts). Read with comments stripped: prose
  // naming a call must not satisfy or trip a pin.
  const ROOT = process.cwd();
  const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const specs = source => [
    ...[...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
    ...[...source.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
    ...[...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]),
  ];
  const isFile = rel => { try { return fs.statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };
  const resolveSpec = (from, spec) => {
    let base;
    if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
    else if (spec.startsWith('.')) base = path.join(path.dirname(from), spec);
    else return null;
    return [base, `${base}.js`, path.join(base, 'index.js')].find(isFile) ?? base;
  };
  const list = dir => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => (
    entry.isDirectory() ? list(path.join(dir, entry.name))
      : /\.js$/.test(entry.name) && !/\.test\.js$/.test(entry.name) ? [path.join(dir, entry.name)] : []
  ));
  const own = [...list('src/features/sdr'), ...list('src/sdr')];
  const reached = new Set();
  const queue = [...own];
  while (queue.length) {
    const file = queue.shift();
    if (reached.has(file)) continue;
    reached.add(file);
    for (const spec of specs(read(file))) {
      const target = resolveSpec(file, spec);
      if (target && !/\.(s?css|json)$/.test(target) && isFile(target) && !reached.has(target)) queue.push(target);
    }
  }
  const containing = re => [...reached].filter(file => re.test(read(file))).sort();

  it('walks the real graph', () => {
    expect(own.length).toBeGreaterThan(50);
    expect(reached.has(path.join('src', 'features', 'sdr', 'stations', 'sdrEibi.js'))).toBe(true);
    expect(reached.has(path.join('src', 'services', 'EibiService.js'))).toBe(true);
  });

  it('reaches no controller overlays (their EiBi reader downloads on mount)', () => {
    expect(reached.has(path.join('src', 'features', 'overlays', 'NextOverlays.js'))).toBe(false);
  });

  // useLogbook.js comes along with the strip's Logbook dialog (LogbookPanel
  // reads the log through it) and imports the ATS reader for its write half,
  // useLogEntry. That half must stay out of the SDR: the one reached caller
  // of useEibi() is that definition, and no reached file calls it.
  it('calls the ATS EiBi reader nowhere it reaches', () => {
    expect(containing(/(?<!function\s)\buseEibi\(\s*\)/)).toEqual([path.join('src', 'hooks', 'useLogbook.js')]);
    const callers = [...reached].filter(file => /(?<!function\s)\buseLogEntry\(/.test(read(file)));
    expect(callers).toEqual([]);
  });

  it('starts a download only from sdrEibi.js, and never the service itself', () => {
    const refreshers = containing(/\beibiService\.refresh\(/).filter(file => file !== path.join('src', 'hooks', 'useEibi.js'));
    expect(refreshers).toEqual([path.join('src', 'features', 'sdr', 'stations', 'sdrEibi.js')]);
    expect(own.filter(file => /\beibiService\.init\(/.test(read(file)))).toEqual([]);
  });
});
