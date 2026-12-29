import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeLocks } from './helpers/fakeLocks';

// src/services/portLock.js: the "port open" beacon other tabs of this app can
// see. Each page is its own module instance (its own page id) over one shared
// LockManager, as two tabs of one origin share the browser's.

let fake;

function useLocks(manager) {
  Object.defineProperty(navigator, 'locks', { value: manager, configurable: true });
}

async function page() {
  vi.resetModules();
  return import('@/services/portLock');
}

// Let the fake grant and release (microtasks).
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const beacons = () => fake.held.filter(lock => lock.name.startsWith('ats-mini-port|'));

beforeEach(() => {
  fake = createFakeLocks();
  useLocks(fake.manager);
});

afterEach(() => {
  delete navigator.locks;
  vi.useRealTimers();
});

describe('port beacon across pages', () => {
  it('a page never counts its own beacon, another page does', async () => {
    const a = await page();
    const b = await page();
    const release = a.holdPortLock({ family: 'ats', role: 'controller', device: 'usb:12346:4097' });
    await settle();
    expect(await a.findPortHolder({ family: 'ats', device: 'usb:12346:4097' })).toBeNull();
    expect(await b.findPortHolder({ family: 'ats', device: 'usb:12346:4097' })).toBe('controller');
    release();
    await settle();
    expect(await b.findPortHolder({ family: 'ats', device: 'usb:12346:4097' })).toBeNull();
    expect(beacons()).toEqual([]);
  });

  it('release is idempotent, and works before the lock was even granted', async () => {
    const a = await page();
    const b = await page();
    const release = a.holdPortLock({ family: 'ats', role: 'controller', device: 'usb' });
    release();
    release();
    await settle();
    expect(beacons()).toEqual([]);
    expect(await b.findPortHolder({ family: 'ats' })).toBeNull();
  });

  it('the installer is named before a controller when both hold the port', async () => {
    const a = await page();
    const b = await page();
    const c = await page();
    a.holdPortLock({ family: 'ats', role: 'controller', device: 'usb:1:2' });
    b.holdPortLock({ family: 'ats', role: 'installer', device: 'usb:1:2' });
    await settle();
    expect(await c.findPortHolder({ family: 'ats', device: 'usb:1:2' })).toBe('installer');
  });

  it('matches the device: same ids, a port without ids, never another port or Bluetooth', async () => {
    const a = await page();
    const b = await page();
    a.holdPortLock({ family: 'ats', role: 'controller', device: 'usb:1:2' });
    await settle();
    expect(await b.findPortHolder({ family: 'ats', device: 'usb:3:4' })).toBeNull();
    expect(await b.findPortHolder({ family: 'ats', device: 'usb' })).toBe('controller');
    expect(await b.findPortHolder({ family: 'ats', device: 'ble' })).toBeNull();
    expect(await b.findPortHolder({ family: 'ats' })).toBe('controller');
    expect(await b.findPortHolder({ family: 'rtlsdr' })).toBeNull();

    const c = await page();
    c.holdPortLock({ family: 'ats', role: 'controller', device: null });
    await settle();
    // An unknown device might be this one.
    expect(await b.findPortHolder({ family: 'ats', device: 'usb:3:4' })).toBe('controller');
  });

  it('Bluetooth beacons count for Bluetooth and for "any radio", never for a USB port', async () => {
    const a = await page();
    const b = await page();
    a.holdPortLock({ family: 'ats', role: 'controller', device: 'ble' });
    await settle();
    expect(await b.findPortHolder({ family: 'ats', device: 'usb:12346:4097' })).toBeNull();
    expect(await b.findPortHolder({ family: 'ats', device: 'usb' })).toBeNull();
    expect(await b.findPortHolder({ family: 'ats', device: 'ble' })).toBe('controller');
    expect(await b.findPortHolder({ family: 'ats' })).toBe('controller');
  });

  it('other locks of the origin are ignored, and a malformed beacon name is not a holder', async () => {
    const b = await page();
    fake.manager.request('ats-mini-consent-log', { mode: 'exclusive' }, () => new Promise(() => {}));
    fake.manager.request('ats-mini-port|ats|owner|usb:1:2|x', { mode: 'shared' }, () => new Promise(() => {}));
    fake.manager.request('ats-mini-port|ats|controller|usb:1:2', { mode: 'shared' }, () => new Promise(() => {}));
    await settle();
    expect(await b.findPortHolder({ family: 'ats' })).toBeNull();
  });

  it('a device string cannot inject a field into the name', async () => {
    const { portLockName, parsePortLockName } = await page();
    const name = portLockName({ family: 'ats', role: 'controller', device: 'usb|installer|x' });
    expect(parsePortLockName(name)).toMatchObject({ family: 'ats', role: 'controller', device: null });
  });

  it('an unknown family or role holds nothing', async () => {
    const a = await page();
    a.holdPortLock({ family: 'other', role: 'controller' });
    a.holdPortLock({ family: 'ats', role: 'admin' });
    await settle();
    expect(beacons()).toEqual([]);
  });

  it('every answer is one of the three words, whatever is held (seeded fuzz)', async () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
    const pick = list => list[Math.floor(rnd() * list.length)];
    const families = ['ats', 'rtlsdr', 'x', ''];
    const roles = ['controller', 'installer', 'nope', ''];
    const devices = ['usb:1:2', 'usb', 'ble', null, 'usb:1', '|', 'a|b|c', 'usb:1:2:3'];
    const pages = [];
    for (let i = 0; i < 6; i += 1) pages.push(await page());
    for (let i = 0; i < 40; i += 1) {
      const holder = pick(pages);
      holder.holdPortLock({ family: pick(families), role: pick(roles), device: pick(devices) });
      if (rnd() < 0.3) fake.manager.request(`ats-mini-port|${pick(families)}|${pick(roles)}|${pick(devices)}|${i}`, { mode: 'shared' }, () => new Promise(() => {}));
    }
    await settle();
    for (const asker of pages) {
      for (const device of devices) {
        expect(['installer', 'controller', null]).toContain(await asker.findPortHolder({ family: pick(families), device }));
      }
    }
  });
});

describe('without a usable LockManager', () => {
  it('no navigator.locks: holding is a no-op and nobody holds the port', async () => {
    delete navigator.locks;
    const a = await page();
    expect(a.portLocksAvailable()).toBe(false);
    const release = a.holdPortLock({ family: 'ats', role: 'controller', device: 'usb' });
    expect(() => release()).not.toThrow();
    expect(await a.findPortHolder({ family: 'ats' })).toBeNull();
  });

  it('a query that never answers gives up after its timeout with null', async () => {
    fake = createFakeLocks({ hang: true });
    useLocks(fake.manager);
    const a = await page();
    vi.useFakeTimers();
    const answer = a.findPortHolder({ family: 'ats', timeoutMs: 300 });
    await vi.advanceTimersByTimeAsync(299);
    let settled = false;
    answer.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a query that rejects answers null, never throws', async () => {
    fake = createFakeLocks({ fail: true });
    useLocks(fake.manager);
    const a = await page();
    await expect(a.findPortHolder({ family: 'ats' })).resolves.toBeNull();
  });

  it('a request that throws leaves a release that does nothing', async () => {
    useLocks({ request: () => { throw new Error('no'); }, query: async () => ({ held: [] }) });
    const a = await page();
    const release = a.holdPortLock({ family: 'ats', role: 'controller' });
    expect(() => release()).not.toThrow();
  });
});
