import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeD1 } from '../../tests/utils/fakeD1';
import { CONSENT_DAILY_CAP, CONSENT_RETENTION_MS, purgeConsentLog } from '@/functions/consentLogStore';

// The whole path of the consent log: the real client, the real route and the
// real SQL. A fresh import of the client is a new visit, or another tab; both
// share localStorage, as the real ones do.

const env = vi.hoisted(() => ({ current: {} }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: () => ({ env: env.current }) }));

const { POST } = await import('@/app/api/consent/route');

const ID = '7c3e9a41-5b2d-4f8e-9a1c-0d6e2b7fa91f';
const QUEUE = 'ats-mini-consent-queue';
const state = analytics => ({ consentId: ID, version: 1, analytics });
const grant = { action: 'grant', source: 'banner', state: state(true), locale: 'en', text: 'consent text' };
const withdraw = { action: 'withdraw', source: 'dialog', state: state(false), locale: 'en', text: 'consent text' };

const openTab = async () => {
  vi.resetModules();
  return import('./consentLog');
};
const stored = () => db.sqlite.prepare('SELECT action, analytics, created_at FROM consent_log ORDER BY created_at, id').all();
const newest = () => db.sqlite.prepare('SELECT action, analytics FROM consent_log ORDER BY created_at DESC, id DESC LIMIT 1').get();
const queued = () => JSON.parse(localStorage.getItem(QUEUE) ?? '[]').map(item => item.body.action);

let db;
let fails;
let requests;
const fetchMock = async (url, init) => {
  const body = JSON.parse(init.body);
  requests.push(body.action);
  if (fails(body)) throw new TypeError('Failed to fetch');
  return POST(new Request(`https://site.test${url}`, init));
};

beforeEach(() => {
  localStorage.clear();
  db = createFakeD1('migrations/consent/0001_consent_log.sql');
  env.current = { CONSENT_DB: db };
  fails = () => false;
  requests = [];
  vi.stubGlobal('fetch', vi.fn(fetchMock));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 4, 10));
});
afterEach(() => {
  vi.useRealTimers();
  delete navigator.locks;
});

// A first-in-first-out stand-in for the Web Locks API, shared by every "tab".
function installLocks() {
  let tail = Promise.resolve();
  const request = vi.fn((_name, callback) => {
    const result = tail.then(() => callback());
    tail = result.catch(() => {});
    return result;
  });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  return request;
}

describe('a late delivery cannot make a withdrawn consent look current', () => {
  it('grant lost, withdraw reachable: on real SQL the withdrawal stays newest, and the purge treats it as withdrawn', async () => {
    fails = body => body.action === 'grant';
    const tab = await openTab();
    await tab.sendConsentLog(grant);
    vi.setSystemTime(Date.UTC(2026, 10, 4, 11));
    await tab.sendConsentLog(withdraw);

    // Next visit: the network is back.
    fails = () => false;
    vi.setSystemTime(Date.UTC(2026, 10, 4, 12));
    const next = await openTab();
    await next.flushConsentQueue();

    expect(stored().map(row => row.action)).toEqual(['grant', 'withdraw']);
    expect(newest()).toEqual(expect.objectContaining({ action: 'withdraw', analytics: 0 }));
    expect(queued()).toEqual([]);
    // Policy 3.12: everything goes 3 years after the withdrawal.
    await purgeConsentLog({ db, now: Date.now() + CONSENT_RETENTION_MS + 1000 });
    expect(stored()).toEqual([]);
  });

  it('nothing overtakes an entry that failed: the later change waits behind it', async () => {
    fails = body => body.action === 'grant';
    const tab = await openTab();
    await tab.sendConsentLog(grant);
    await tab.sendConsentLog(withdraw);
    expect(stored()).toEqual([]);
    expect(queued()).toEqual(['grant', 'withdraw']);
    expect(requests.includes('withdraw')).toBe(false);
  });

  it('keeps the order of the choices even when the second hash finishes first', async () => {
    const releases = [];
    vi.stubGlobal('crypto', {
      subtle: { digest: () => new Promise(resolve => { releases.push(() => resolve(new ArrayBuffer(32))); }) },
    });
    const tab = await openTab();
    const first = tab.sendConsentLog(grant);
    const second = tab.sendConsentLog(withdraw);
    await vi.waitFor(() => expect(releases.length).toBeGreaterThan(0));
    // Finish whatever is waiting, newest first, until both are done.
    let done = false;
    const all = Promise.all([first, second]).then(() => { done = true; });
    while (!done) {
      releases.pop()?.();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    await all;
    expect(stored().map(row => row.action)).toEqual(['grant', 'withdraw']);
  });

  it('a refused entry (4xx) does not block the entries after it', async () => {
    const tab = await openTab();
    localStorage.setItem(QUEUE, JSON.stringify([{ qid: 'a', body: { nonsense: true } }]));
    await tab.sendConsentLog(withdraw);
    expect(requests).toHaveLength(2);
    expect(stored().map(row => row.action)).toEqual(['withdraw']);
    expect(queued()).toEqual([]);
  });
});

describe('one drain at a time', () => {
  it('in one page, never two requests in flight, in queue order, each entry once', async () => {
    let inFlight = 0;
    let most = 0;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      const res = await fetchMock(url, init);
      inFlight -= 1;
      return res;
    }));
    const tab = await openTab();
    await Promise.all([tab.sendConsentLog(grant), tab.sendConsentLog(withdraw), tab.flushConsentQueue(), tab.flushConsentQueue()]);
    await vi.waitFor(() => expect(queued()).toEqual([]));
    expect(most).toBe(1);
    expect(requests).toEqual(['grant', 'withdraw']);
  });

  it('a change made while a drain is under way is delivered without another start', async () => {
    let release;
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      calls += 1;
      if (calls === 1) await new Promise(resolve => { release = resolve; });
      return fetchMock(url, init);
    }));
    const tab = await openTab();
    const first = tab.sendConsentLog(grant);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const second = tab.sendConsentLog(withdraw);
    await vi.waitFor(() => expect(queued()).toEqual(['grant', 'withdraw']));
    release();
    await Promise.all([first, second]);
    expect(stored().map(row => row.action)).toEqual(['grant', 'withdraw']);
    expect(queued()).toEqual([]);
  });

  it('a change made after the drain looked at the queue for the last time is not left behind', async () => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let finished = false;
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (_name, callback) => {
          const result = await callback();
          finished = true;
          await gate; // the lock is released some time after the last read
          return result;
        },
      },
    });
    const tab = await openTab();
    const first = tab.sendConsentLog(grant);
    await vi.waitFor(() => expect(finished).toBe(true));
    const second = tab.sendConsentLog(withdraw);
    await vi.waitFor(() => expect(queued()).toEqual(['withdraw']));
    release();
    await Promise.all([first, second]);
    expect(stored().map(row => row.action)).toEqual(['grant', 'withdraw']);
    expect(queued()).toEqual([]);
  });

  it('two tabs starting together send a waiting entry once, through the Web Lock', async () => {
    const request = installLocks();
    localStorage.setItem(QUEUE, JSON.stringify([
      { qid: 'a', body: { consent_id: ID, version: 1, locale: 'en', action: 'grant', source: 'banner', analytics: true, build: 'b', text_sha256: 'a'.repeat(64) } },
    ]));
    const one = await openTab();
    const two = await openTab();
    await Promise.all([one.flushConsentQueue(), two.flushConsentQueue()]);
    expect(requests).toEqual(['grant']);
    expect(stored()).toHaveLength(1);
    expect(request).toHaveBeenCalled();
  });

  it('still drains when the Web Lock cannot be taken, and when the API is missing', async () => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: () => Promise.reject(new DOMException('no', 'SecurityError')) },
    });
    const tab = await openTab();
    await tab.sendConsentLog(grant);
    expect(stored().map(row => row.action)).toEqual(['grant']);

    delete navigator.locks;
    await tab.sendConsentLog(withdraw);
    expect(stored().map(row => row.action)).toEqual(['grant', 'withdraw']);
  });

  it('with storage blocked the entries still go out once, in order', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    const tab = await openTab();
    await tab.sendConsentLog(grant);
    await tab.sendConsentLog(withdraw);
    expect(requests).toEqual(['grant', 'withdraw']);
    expect(tab.pendingConsentLogs()).toBe(0);
  });
});

describe('at the daily cap', () => {
  it('a 503 leaves the entry queued, and the next day it goes out', async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 4, 23, 59));
    const { insertConsentLog } = await import('@/functions/consentLogStore');
    const value = { consentId: ID, version: 1, locale: 'en', action: 'update', source: 'dialog', analytics: true, build: 'b' };
    db.sqlite.exec('BEGIN');
    for (let i = 0; i < CONSENT_DAILY_CAP; i += 1) await insertConsentLog({ db, value });
    db.sqlite.exec('COMMIT');

    const tab = await openTab();
    await tab.sendConsentLog(grant);
    expect(queued()).toEqual(['grant']);

    vi.setSystemTime(Date.UTC(2026, 10, 5, 0, 1));
    await (await openTab()).flushConsentQueue();
    expect(queued()).toEqual([]);
    expect(newest().action).toBe('grant');
  });
});
