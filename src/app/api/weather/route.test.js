// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UPSTREAM_PER_MINUTE, createUpstreamBudget } from '@/functions/metNorway';

const forecast = () => Response.json({ properties: { timeseries: [{ time: '2026-12-29T12:00:00Z', data: { instant: { details: { air_temperature: 3, relative_humidity: 80, wind_speed: 2 } } } }] } });
const ask = (GET, lat, headers = {}) => GET(new Request(`https://site.test/api/weather?lat=${lat}&lon=21`, { headers }));

let GET;
let upstream;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 29, 12) });
  upstream = vi.fn(async () => forecast());
  vi.stubGlobal('fetch', upstream);
  ({ GET } = await import('./route'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('createUpstreamBudget', () => {
  it('lets a minute take its share and no more, then starts over', () => {
    const budget = createUpstreamBudget({ perMinute: 3 });
    expect([0, 1, 2, 3, 59_999].map(t => budget.take(t))).toEqual([true, true, true, false, false]);
    expect(budget.take(60_000)).toBe(true);
  });
});

describe('GET /api/weather', () => {
  it('answers a place with the forecast', async () => {
    const res = await ask(GET, 52.23);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ temperature: 3 });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('stops asking MET once the minute is spent, and asks again in the next', async () => {
    for (let i = 0; i < UPSTREAM_PER_MINUTE; i += 1) expect((await ask(GET, i)).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(UPSTREAM_PER_MINUTE);

    const refused = await ask(GET, 80);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(refused.headers.get('cache-control')).toBe('private, no-store');
    expect(upstream).toHaveBeenCalledTimes(UPSTREAM_PER_MINUTE);

    vi.advanceTimersByTime(60_000);
    expect((await ask(GET, 81)).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(UPSTREAM_PER_MINUTE + 1);
  });

  it('refuses another site\'s page before anything is fetched', async () => {
    expect((await ask(GET, 52.23, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await ask(GET, 52.23, { 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('spends nothing on a request without coordinates', async () => {
    expect((await GET(new Request('https://site.test/api/weather'))).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});
