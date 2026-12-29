import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// The registry is injected so the update-banner tests can add a vendor that is
// newer than the stored decision.
const registry = vi.hoisted(() => ({
  CONSENT_VERSION: 1,
  GA_VENDOR_ID: 'ga4',
  VENDORS: [{ id: 'ga4', purpose: 'analytics', since: 1 }],
  analyticsAvailable: () => true,
}));
vi.mock('./vendors', () => registry);

import * as C from './consentStore';

const DAY = 86_400_000;
const GA_ONLY = [{ id: 'ga4', purpose: 'analytics', since: 1 }];
const withNewVendor = () => {
  registry.CONSENT_VERSION = 2;
  registry.VENDORS = [...GA_ONLY, { id: 'newco', purpose: 'analytics', since: 2 }];
};

beforeEach(() => {
  window.localStorage.clear();
  registry.CONSENT_VERSION = 1;
  registry.VENDORS = GA_ONLY;
  C.resetConsentForTests();
});
afterEach(() => vi.restoreAllMocks());

describe('first decision', () => {
  it('asks on first visit, nothing is allowed by default', () => {
    expect(C.bannerMode()).toBe('first');
    expect(C.isVendorAllowed('ga4')).toBe(false);
  });
  it('first reject is not a loggable action', () => {
    expect(C.saveChoice({ analytics: false }).action).toBeNull();
    expect(C.readConsent().consentId).toBeNull();
  });
  it('grant makes a UUID once and keeps it', () => {
    const a = C.saveChoice({ analytics: true });
    expect(a.action).toBe('grant');
    expect(a.state.consentId).toMatch(/^[0-9a-f-]{36}$/);
    C.saveChoice({ analytics: false });
    expect(C.saveChoice({ analytics: true }).state.consentId).toBe(a.state.consentId);
  });
  it('reject after a grant is a withdraw and revokes vendors at once', () => {
    C.saveChoice({ analytics: true });
    expect(C.saveChoice({ analytics: false }).action).toBe('withdraw');
    expect(C.isVendorAllowed('ga4')).toBe(false);
  });
  it('saving analytics again while granted is an update', () => {
    C.saveChoice({ analytics: true });
    expect(C.saveChoice({ analytics: true }).action).toBe('update');
  });
  it('notifies subscribers on a change and stops after unsubscribe', () => {
    const listener = vi.fn();
    const off = C.subscribeConsent(listener);
    C.saveChoice({ analytics: true });
    expect(listener).toHaveBeenCalled();
    off();
    listener.mockClear();
    C.saveChoice({ analytics: false });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('a page restored from bfcache', () => {
  const show = persisted => {
    const event = new Event('pageshow');
    event.persisted = persisted;
    window.dispatchEvent(event);
  };
  it('tells subscribers to read the choice again, since it missed any storage event', () => {
    const listener = vi.fn();
    const off = C.subscribeConsent(listener);
    show(true);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    show(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
  it('an ordinary page load tells nobody', () => {
    const listener = vi.fn();
    const off = C.subscribeConsent(listener);
    show(false);
    expect(listener).not.toHaveBeenCalled();
    off();
  });
});

describe('a withdrawal that cannot be written', () => {
  const failWrites = () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  it('does not let the old consent come back after a reload', () => {
    C.saveChoice({ analytics: true });
    failWrites();
    C.saveChoice({ analytics: false });
    expect(C.isVendorAllowed('ga4')).toBe(false);
    C.resetConsentForTests(); // what a reload does to the memory copy
    expect(C.isVendorAllowed('ga4')).toBe(false);
    expect(C.readConsent()?.analytics ?? false).toBe(false);
  });
  it('holds in memory, and does not throw, when removing fails as well', () => {
    C.saveChoice({ analytics: true });
    failWrites();
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => C.saveChoice({ analytics: false })).not.toThrow();
    expect(C.isVendorAllowed('ga4')).toBe(false);
  });
  it('a grant that cannot be written leaves what is stored', () => {
    C.saveChoice({ analytics: false });
    const before = window.localStorage.getItem(C.CONSENT_KEY);
    failWrites();
    C.saveChoice({ analytics: true });
    expect(window.localStorage.getItem(C.CONSENT_KEY)).toBe(before);
  });
});

describe('how long a choice lasts', () => {
  it('a consent never expires', () => {
    C.saveChoice({ analytics: true }, 0);
    expect(C.bannerMode(3650 * DAY)).toBe('none');
  });
  it('a refusal holds under 6 months and asks after', () => {
    C.saveChoice({ analytics: false }, 0);
    expect(C.bannerMode(170 * DAY)).toBe('none');
    expect(C.bannerMode(190 * DAY)).toBe('first');
  });
  it('6 months are calendar months, not 180 days', () => {
    const jan31 = Date.UTC(2026, 0, 31);
    C.saveChoice({ analytics: false }, jan31);
    // 2026-07-30 is 180 days after 2026-01-31 yet one day short of 6 months.
    expect(C.bannerMode(Date.UTC(2026, 6, 30))).toBe('none');
    expect(C.bannerMode(Date.UTC(2026, 6, 31))).toBe('first');
  });
  it('a withdrawal starts the 6 months from the withdrawal', () => {
    C.saveChoice({ analytics: true }, 0);
    C.saveChoice({ analytics: false }, 400 * DAY);
    expect(C.bannerMode(500 * DAY)).toBe('none');
    expect(C.bannerMode(400 * DAY + 190 * DAY)).toBe('first');
  });
});

describe('new vendor (update banner)', () => {
  it('shows only to someone with analytics on, and keeps the new vendor off', () => {
    C.saveChoice({ analytics: true });
    withNewVendor();
    expect(C.bannerMode()).toBe('update');
    expect(C.newVendors().map(v => v.id)).toEqual(['newco']);
    expect(C.isVendorAllowed('newco')).toBe(false);
    expect(C.isVendorAllowed('ga4')).toBe(true);
  });
  it('allowNewVendors enables it, logs allow_new and ends the banner', () => {
    C.saveChoice({ analytics: true });
    withNewVendor();
    const { action, state } = C.allowNewVendors();
    expect(action).toBe('allow_new');
    expect(state.vendors).toEqual(expect.arrayContaining(['ga4', 'newco']));
    expect(C.isVendorAllowed('newco')).toBe(true);
    expect(C.bannerMode()).toBe('none');
    expect(C.newVendors()).toEqual([]);
  });
  it('dismissNewVendors ends the banner for this version and leaves the vendor off', () => {
    C.saveChoice({ analytics: true });
    withNewVendor();
    C.dismissNewVendors();
    expect(C.bannerMode()).toBe('none');
    expect(C.isVendorAllowed('newco')).toBe(false);
  });
  it('asks again for a later version', () => {
    C.saveChoice({ analytics: true });
    withNewVendor();
    C.dismissNewVendors();
    registry.CONSENT_VERSION = 3;
    registry.VENDORS = [...registry.VENDORS, { id: 'third', purpose: 'analytics', since: 3 }];
    expect(C.bannerMode()).toBe('update');
    expect(C.newVendors().map(v => v.id)).toEqual(['third']);
  });
  it('shows nothing to a full refusal before 6 months', () => {
    C.saveChoice({ analytics: false }, 0);
    withNewVendor();
    expect(C.bannerMode(10 * DAY)).toBe('none');
    expect(C.newVendors()).toEqual([]);
    expect(C.bannerMode(190 * DAY)).toBe('first');
  });
  it('a vendor present at the time of the choice is not new', () => {
    withNewVendor();
    C.saveChoice({ analytics: true });
    expect(C.bannerMode()).toBe('none');
    expect(C.isVendorAllowed('newco')).toBe(true);
  });
});

describe('storage blocked', () => {
  it('keeps the choice in memory and still grants nothing by default', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(C.isVendorAllowed('ga4')).toBe(false);
    C.saveChoice({ analytics: true });
    expect(C.isVendorAllowed('ga4')).toBe(true);
  });
  it('a withdrawal holds when only writing fails and the old grant is still stored', () => {
    C.saveChoice({ analytics: true });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(C.saveChoice({ analytics: false }).action).toBe('withdraw');
    expect(C.isVendorAllowed('ga4')).toBe(false);
    expect(C.readConsent().analytics).toBe(false);
  });
  it('a change from another tab still wins after a failed write', () => {
    C.saveChoice({ analytics: true });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    C.saveChoice({ analytics: false });
    set.mockRestore();
    const other = { analytics: true, vendors: ['ga4'], consentId: 'x', version: 1, decidedAt: 1, seenVersion: 1 };
    window.localStorage.setItem(C.CONSENT_KEY, JSON.stringify(other));
    const listener = vi.fn();
    const off = C.subscribeConsent(listener);
    window.dispatchEvent(new StorageEvent('storage', { key: C.CONSENT_KEY }));
    off();
    expect(listener).toHaveBeenCalled();
    expect(C.isVendorAllowed('ga4')).toBe(true);
  });
  it('treats garbage in storage as no decision', () => {
    window.localStorage.setItem(C.CONSENT_KEY, '{not json');
    expect(C.bannerMode()).toBe('first');
    expect(C.isVendorAllowed('ga4')).toBe(false);
  });
  it('treats well-formed JSON of the wrong shape as no decision', () => {
    window.localStorage.setItem(C.CONSENT_KEY, JSON.stringify({ analytics: 'yes', vendors: 'ga4' }));
    expect(C.readConsent()).toBeNull();
    expect(C.isVendorAllowed('ga4')).toBe(false);
  });
});
