// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

// The same beacon against a real LockManager: Node's navigator.locks follows
// the Web Locks spec (shared grants, query() snapshots), so this checks
// src/services/portLock.js against an implementation that is not ours.
// Two module instances are two pages.

const realLocks = typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.query === 'function';

async function page() {
  vi.resetModules();
  return import('@/services/portLock');
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const beaconsHeld = async () => (await navigator.locks.query()).held.filter(lock => lock.name.startsWith('ats-mini-port|'));

describe.runIf(realLocks)('port beacon on a real LockManager', () => {
  it('held while open, seen by another page, gone after release', async () => {
    const a = await page();
    const b = await page();
    const release = a.holdPortLock({ family: 'ats', role: 'controller', device: 'usb:12346:4097' });
    await settle();
    expect(await beaconsHeld()).toHaveLength(1);
    expect((await beaconsHeld())[0].mode).toBe('shared');
    expect(await a.findPortHolder({ family: 'ats', device: 'usb:12346:4097' })).toBeNull();
    expect(await b.findPortHolder({ family: 'ats', device: 'usb:12346:4097' })).toBe('controller');
    release();
    await settle();
    expect(await beaconsHeld()).toEqual([]);
    expect(await b.findPortHolder({ family: 'ats', device: 'usb:12346:4097' })).toBeNull();
  });

  it('two holders of one name never wait for each other (shared mode)', async () => {
    const a = await page();
    const b = await page();
    const ra = a.holdPortLock({ family: 'ats', role: 'installer', device: 'usb' });
    const rb = b.holdPortLock({ family: 'ats', role: 'installer', device: 'usb' });
    await settle();
    const { held, pending } = await navigator.locks.query();
    expect(pending.filter(lock => lock.name.startsWith('ats-mini-port|'))).toEqual([]);
    expect(held.filter(lock => lock.name.startsWith('ats-mini-port|'))).toHaveLength(2);
    ra();
    rb();
    await settle();
    expect(await beaconsHeld()).toEqual([]);
  });
});
