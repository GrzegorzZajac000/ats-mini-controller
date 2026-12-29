// App code (not a port).
// The PSK Reporter live client (src/services/pskLiveClient.js) against a fake
// u8-mqtt, and the ATS hook usePskLive that reaches it only through import().
import { act, renderHook, waitFor } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '@/const/config';

// One fake MQTT client per mqtt_client() call; the tests drive its hooks.
const mqtt = vi.hoisted(() => {
  const state = { clients: [], connectGate: null, failConnect: false };
  function makeClient() {
    const c = {
      url: null,
      reconnectMs: null,
      subscriptions: [],
      routes: [],
      connects: 0,
      disconnects: 0,
      reconnects: 0,
      log_conn: null,
      on_disconnect: null,
      on_live: null,
      with_websock(url) { c.url = url; return c; },
      with_autoreconnect(ms) { c.reconnectMs = ms; return c; },
      on_topic(topic, flag, fn) { c.routes.push({ topic, flag, fn }); return c; },
      async connect() {
        c.connects += 1;
        if (state.connectGate) await state.connectGate;
        if (state.failConnect) throw new Error('refused');
        return c;
      },
      subscribe(filter) { c.subscriptions.push(filter); },
      disconnect() { c.disconnects += 1; return Promise.resolve(); },
      on_reconnect() { c.reconnects += 1; },
      deliver(payload) {
        const pkt = { json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) };
        for (const r of c.routes) r.fn(pkt);
      },
    };
    state.clients.push(c);
    return c;
  }
  return { state, makeClient };
});

vi.mock('u8-mqtt/esm/web/index.js', () => ({ default: () => mqtt.makeClient() }));

const FILTER = 'pskr/filter/v2/+/+/+/+/+/JO91/#';

async function connected(session, statuses, n = 1) {
  await waitFor(() => expect(statuses.filter(s => s === 'live')).toHaveLength(n));
  return mqtt.state.clients.at(-1);
}

beforeEach(() => {
  mqtt.state.clients = [];
  mqtt.state.connectGate = null;
  mqtt.state.failConnect = false;
});
afterEach(() => {
  // Spies first: a setInterval spy taken under fake timers would otherwise be
  // restored to the fake after useRealTimers().
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('connectPskLive', () => {
  it('connects to the broker and subscribes to reports heard in the grid (upper case)', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    const session = connectPskLive({ grid4: 'jo91', onSpots: () => {}, onStatus: s => statuses.push(s), reconnectMs: 1234 });
    const c = await connected(session, statuses);
    expect(c.url).toBe('wss://mqtt.pskreporter.info:1886');
    expect(c.reconnectMs).toBe(1234);
    expect(c.subscriptions).toEqual([FILTER]);
    expect(c.routes.map(r => r.topic)).toEqual(['pskr/filter/v2/*']);
    expect(typeof c.log_conn).toBe('function');
    session.close();
  });

  it('defaults the reconnect delay to config.spots.pskReconnectMs', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    const session = connectPskLive({ grid4: 'JO91', onSpots: () => {}, onStatus: s => statuses.push(s) });
    const c = await connected(session, statuses);
    expect(c.reconnectMs).toBe(config.spots.pskReconnectMs);
    session.close();
  });

  it('passes on only spots at or below config.spots.maxFreqHz, and skips malformed ones', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    const got = [];
    const session = connectPskLive({ grid4: 'JO91', onSpots: list => got.push(...list), onStatus: s => statuses.push(s) });
    const c = await connected(session, statuses);
    c.deliver({ sq: 1, f: 14_074_000 });
    c.deliver({ sq: 2, f: config.spots.maxFreqHz });
    c.deliver({ sq: 3, f: config.spots.maxFreqHz + 1 });
    c.deliver({ sq: 4, f: '7074000' });
    c.deliver('{not json');
    expect(got.map(s => s.sq)).toEqual([1, 2]);
    session.close();
  });

  it('maxFreqHz: a given cap replaces the ATS one; without it the ATS cap holds', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    const got = [];
    const session = connectPskLive({ grid4: 'JO91', maxFreqHz: 1_766_000_000, onSpots: list => got.push(...list), onStatus: s => statuses.push(s) });
    const c = await connected(session, statuses);
    c.deliver({ sq: 1, f: 50_313_000 }); // 6 m FT8
    c.deliver({ sq: 2, f: 144_174_000 }); // 2 m FT8
    c.deliver({ sq: 3, f: 432_174_000 }); // 70 cm FT8
    c.deliver({ sq: 4, f: 1_766_000_001 });
    expect(got.map(s => s.sq)).toEqual([1, 2, 3]);
    session.close();
    // An invalid cap falls back to the ATS one.
    const got2 = [];
    const statuses2 = [];
    const session2 = connectPskLive({ grid4: 'JO91', maxFreqHz: undefined, onSpots: list => got2.push(...list), onStatus: s => statuses2.push(s) });
    const c2 = await connected(session2, statuses2);
    c2.deliver({ sq: 5, f: 50_313_000 });
    c2.deliver({ sq: 6, f: 14_074_000 });
    expect(got2.map(s => s.sq)).toEqual([6]);
    session2.close();
  });

  it('says connecting on an unplanned drop and asks u8-mqtt to reconnect; a planned one stays quiet', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    const session = connectPskLive({ grid4: 'JO91', onSpots: () => {}, onStatus: s => statuses.push(s) });
    const c = await connected(session, statuses);
    c.on_disconnect(c, false);
    expect(statuses.at(-1)).toBe('connecting');
    expect(c.reconnects).toBe(1);
    c.on_disconnect(c, true);
    expect(c.reconnects).toBe(1);
    expect(statuses.at(-1)).toBe('connecting');
    session.close();
  });

  it('re-subscribes after a reconnect (the broker keeps clean sessions) and says live again', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    const session = connectPskLive({ grid4: 'JO91', onSpots: () => {}, onStatus: s => statuses.push(s) });
    const c = await connected(session, statuses);
    await c.on_live(c, false); // the first connection: nothing extra
    expect(c.subscriptions).toEqual([FILTER]);
    await c.on_live(c, true);
    expect(c.connects).toBe(2);
    expect(c.subscriptions).toEqual([FILTER, FILTER]);
    expect(statuses).toEqual(['live', 'live']);
    session.close();
  });

  it('close() is idempotent and disconnects once', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    const session = connectPskLive({ grid4: 'JO91', onSpots: () => {}, onStatus: s => statuses.push(s) });
    const c = await connected(session, statuses);
    session.close();
    session.close();
    expect(c.disconnects).toBe(1);
  });

  it('close() while the connect is pending: no subscribe, no live, no spots after it', async () => {
    const { connectPskLive } = await import('@/services/pskLiveClient');
    let open;
    mqtt.state.connectGate = new Promise(r => { open = r; });
    const statuses = [];
    const got = [];
    const session = connectPskLive({ grid4: 'JO91', onSpots: list => got.push(...list), onStatus: s => statuses.push(s) });
    await waitFor(() => expect(mqtt.state.clients).toHaveLength(1));
    const c = mqtt.state.clients[0];
    session.close();
    open();
    await new Promise(r => setTimeout(r, 0));
    expect(c.subscriptions).toEqual([]);
    expect(statuses).toEqual([]);
    c.deliver({ sq: 9, f: 7_074_000 });
    c.on_disconnect(c, false);
    expect(got).toEqual([]);
    expect(statuses).toEqual([]);
  });

  it('reports error when the connection fails', async () => {
    mqtt.state.failConnect = true;
    const { connectPskLive } = await import('@/services/pskLiveClient');
    const statuses = [];
    connectPskLive({ grid4: 'JO91', onSpots: () => {}, onStatus: s => statuses.push(s) });
    await waitFor(() => expect(statuses).toEqual(['error']));
  });
});

// Every non-test file under src/, comments stripped.
function sourceFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(m?js|jsx|ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}
const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const macrotask = (ms = 30) => new Promise(r => setTimeout(r, ms));
// waitFor polls on setInterval, which the flush tests fake: let real macrotasks run instead.
const settle = () => act(() => macrotask());
const FLUSH = { toFake: ['setInterval', 'clearInterval'] };

describe('usePskLive (delegating to the lazy client)', () => {
  it('src/ reaches the client only through import(), and u8-mqtt only from the client', () => {
    const root = path.resolve(process.cwd(), 'src');
    const clientFile = path.join(root, 'services/pskLiveClient.js');
    const bad = [];
    let lazySites = 0;
    for (const file of sourceFiles(root)) {
      if (file === clientFile) continue;
      const src = stripComments(readFileSync(file, 'utf8'));
      const refs = src.match(/['"`][^'"`\n]*pskLiveClient(\.js)?['"`]/g) ?? [];
      const lazy = src.match(/import\(\s*['"]@\/services\/pskLiveClient['"]\s*\)/g) ?? [];
      lazySites += lazy.length;
      if (refs.length !== lazy.length) bad.push(path.relative(root, file));
      if (/(from\s*|import\(\s*)['"]u8-mqtt/.test(src)) bad.push(`${path.relative(root, file)} (u8-mqtt)`);
    }
    expect(bad).toEqual([]);
    expect(lazySites).toBeGreaterThanOrEqual(1);
    // The hook has exactly one site.
    const hook = stripComments(readFileSync(path.join(root, 'hooks/usePskLive.js'), 'utf8'));
    expect(hook.match(/import\(\s*['"]@\/services\/pskLiveClient['"]\s*\)/g)).toHaveLength(1);
  });

  it('idle without a grid or while disabled, and makes no client', async () => {
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const { result, rerender } = renderHook(({ g, on }) => usePskLive(g, on), { initialProps: { g: null, on: true } });
    expect(result.current).toEqual({ spots: [], status: 'idle' });
    rerender({ g: 'JO91', on: false });
    expect(result.current).toEqual({ spots: [], status: 'idle' });
    await macrotask();
    expect(mqtt.state.clients).toHaveLength(0);
  });

  it('unmounted before the client chunk resolves: no MQTT client is ever made', async () => {
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const { unmount } = renderHook(() => usePskLive('JO91', true));
    unmount();
    await macrotask(60);
    expect(mqtt.state.clients).toHaveLength(0);
  });

  it('StrictMode (mount, clean up, mount): exactly one client, and it is live and open', async () => {
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const { result, unmount } = renderHook(() => usePskLive('JO91', true), { reactStrictMode: true });
    await waitFor(() => expect(result.current.status).toBe('live'));
    await macrotask(60);
    expect(mqtt.state.clients).toHaveLength(1);
    expect(mqtt.state.clients[0].disconnects).toBe(0);
    unmount();
    expect(mqtt.state.clients[0].disconnects).toBe(1);
  });

  it('connecting → live; buffers spots and flushes newest first, deduped by sq, capped', async () => {
    vi.useFakeTimers(FLUSH);
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const { result, unmount } = renderHook(() => usePskLive('JO91', true));
    expect(result.current.status).toBe('connecting');
    await settle();
    expect(result.current.status).toBe('live');
    const c = mqtt.state.clients.at(-1);
    expect(c.subscriptions).toEqual([FILTER]);
    c.deliver({ sq: 1, f: 7_074_000 });
    c.deliver({ sq: 2, f: 14_074_000 });
    c.deliver({ sq: 2, f: 14_074_000 });
    c.deliver({ sq: 3, f: 50_313_000 }); // above maxFreqHz
    act(() => vi.advanceTimersByTime(config.spots.pskFlushMs - 1));
    expect(result.current.spots).toEqual([]); // nothing until the flush interval
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.spots.map(s => s.sq)).toEqual([2, 1]);
    for (let i = 10; i < 10 + config.spots.pskMaxRows + 20; i += 1) c.deliver({ sq: i, f: 7_074_000 });
    act(() => vi.advanceTimersByTime(config.spots.pskFlushMs));
    expect(result.current.spots).toHaveLength(config.spots.pskMaxRows);
    expect(result.current.spots[0].sq).toBe(10 + config.spots.pskMaxRows + 19);
    unmount();
    expect(c.disconnects).toBe(1);
  });

  it('a drop and reconnect: connecting → live, one flush interval, each spot once', async () => {
    vi.useFakeTimers(FLUSH);
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const { result, unmount } = renderHook(() => usePskLive('JO91', true));
    await settle();
    expect(result.current.status).toBe('live');
    const c = mqtt.state.clients.at(-1);
    act(() => c.on_disconnect(c, false));
    expect(result.current.status).toBe('connecting');
    await act(() => c.on_live(c, true));
    expect(result.current.status).toBe('live');
    expect(intervals.mock.calls.filter(([, ms]) => ms === config.spots.pskFlushMs)).toHaveLength(1);
    c.deliver({ sq: 1, f: 7_074_000 });
    c.deliver({ sq: 2, f: 7_074_000 });
    act(() => vi.advanceTimersByTime(config.spots.pskFlushMs * 3));
    expect(result.current.spots.map(s => s.sq)).toEqual([2, 1]);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a retry key or a new grid makes a fresh connection and closes the old one', async () => {
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const { result, rerender, unmount } = renderHook(({ g, k }) => usePskLive(g, true, k), { initialProps: { g: 'JO91', k: 0 } });
    await waitFor(() => expect(result.current.status).toBe('live'));
    const first = mqtt.state.clients.at(-1);
    rerender({ g: 'JO91', k: 1 });
    expect(result.current.status).toBe('connecting');
    await waitFor(() => expect(result.current.status).toBe('live'));
    expect(first.disconnects).toBe(1);
    rerender({ g: 'KO02', k: 1 });
    await waitFor(() => expect(mqtt.state.clients.at(-1).subscriptions).toEqual(['pskr/filter/v2/+/+/+/+/+/KO02/#']));
    unmount();
  });

  it('spots from a closed session never show up after a retry-key rerender', async () => {
    vi.useFakeTimers(FLUSH);
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const { result, rerender, unmount } = renderHook(({ k }) => usePskLive('JO91', true, k), { initialProps: { k: 0 } });
    await settle();
    expect(result.current.status).toBe('live');
    const old = mqtt.state.clients.at(-1);
    rerender({ k: 1 });
    await settle();
    expect(mqtt.state.clients).toHaveLength(2);
    await settle();
    expect(result.current.status).toBe('live');
    const fresh = mqtt.state.clients.at(-1);
    old.deliver({ sq: 100, f: 7_074_000 });
    fresh.deliver({ sq: 200, f: 7_074_000 });
    old.deliver({ sq: 101, f: 7_074_000 });
    act(() => vi.advanceTimersByTime(config.spots.pskFlushMs * 2));
    expect(result.current.spots.map(s => s.sq)).toEqual([200]);
    unmount();
  });

  it('error when the connection fails', async () => {
    mqtt.state.failConnect = true;
    const usePskLive = (await import('@/hooks/usePskLive')).default;
    const { result } = renderHook(() => usePskLive('JO91', true));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.spots).toEqual([]);
  });
});
