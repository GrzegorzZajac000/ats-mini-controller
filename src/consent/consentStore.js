// Plain module (no hooks), like sponsorCardStore.js. The hook and the banner
// build on it.
//
// One record in localStorage, no cookie. A consent never expires; a refusal is
// remembered for 6 calendar months and then asked again. A vendor added later
// (vendors.js `since`) is off until the person allows it, and only people with
// analytics on are asked (update banner). GPC is not treated as a refusal.
import { CONSENT_VERSION, VENDORS } from './vendors';

export const CONSENT_KEY = 'ats-mini-cookie-consent';
const CHANGE = 'ats:cookie-consent-change';
const REFUSAL_MONTHS = 6;

// Also kept in memory: with storage blocked the choice still holds for this page.
let memoryState = null;

// Newest registry version this build knows, so a dismissed vendor stays quiet.
const registryVersion = () => Math.max(CONSENT_VERSION, ...VENDORS.map(v => v.since));

function parse(raw) {
  try {
    const s = JSON.parse(raw);
    const ok = s && typeof s === 'object'
      && typeof s.analytics === 'boolean'
      && Array.isArray(s.vendors) && s.vendors.every(v => typeof v === 'string')
      && (s.consentId === null || typeof s.consentId === 'string')
      && Number.isFinite(s.version) && Number.isFinite(s.decidedAt) && Number.isFinite(s.seenVersion);
    return ok ? s : null;
  } catch {
    return null;
  }
}

export function readConsent() {
  // Set only while the last write failed, so it is newer than whatever storage holds.
  if (memoryState) return memoryState;
  try {
    const raw = window.localStorage.getItem(CONSENT_KEY);
    return raw === null ? null : parse(raw);
  } catch {
    return null;
  }
}

export function subscribeConsent(listener) {
  const onStorage = event => {
    if (event.key !== CONSENT_KEY && event.key !== null) return;
    // Another tab wrote to storage, so it is newer than a failed local write.
    memoryState = null;
    listener();
  };
  // A page restored from bfcache missed every storage event while frozen.
  const onPageShow = event => {
    if (event.persisted) listener();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener(CHANGE, listener);
  };
}

function write(state) {
  try {
    window.localStorage.setItem(CONSENT_KEY, JSON.stringify(state));
    memoryState = null;
  } catch {
    memoryState = state;
    // Held in memory only, so the old consent would come back on reload. No
    // record means the banner asks again, which sends nothing.
    if (!state.analytics) {
      try {
        window.localStorage.removeItem(CONSENT_KEY);
      } catch {
        /* storage fully blocked: nothing stored can be read back either */
      }
    }
  }
  window.dispatchEvent(new Event(CHANGE));
  return state;
}

export function saveChoice({ analytics }, now = Date.now()) {
  const prev = readConsent();
  let action = null;
  if (analytics) action = prev?.analytics ? 'update' : 'grant';
  else if (prev?.analytics) action = 'withdraw';

  // The id is made at the first grant and survives later withdrawals.
  const consentId = prev?.consentId ?? (analytics ? crypto.randomUUID() : null);
  const state = write({
    analytics: Boolean(analytics),
    vendors: analytics ? VENDORS.map(v => v.id) : [],
    consentId,
    version: CONSENT_VERSION,
    decidedAt: now,
    seenVersion: registryVersion(),
  });
  return { state, action };
}

export function newVendors() {
  const s = readConsent();
  if (!s?.analytics) return [];
  return VENDORS.filter(v => !s.vendors.includes(v.id) && v.since > s.seenVersion);
}

export function allowNewVendors(now = Date.now()) {
  const s = readConsent();
  if (!s?.analytics) return { state: s, action: null };
  const vendors = [...new Set([...s.vendors, ...VENDORS.map(v => v.id)])];
  const state = write({ ...s, vendors, version: CONSENT_VERSION, decidedAt: now, seenVersion: registryVersion() });
  return { state, action: 'allow_new' };
}

// "Don't allow" in the update banner: remembered locally, never logged.
export function dismissNewVendors() {
  const s = readConsent();
  if (s) write({ ...s, seenVersion: registryVersion() });
}

export function isVendorAllowed(vendorId) {
  const s = readConsent();
  return Boolean(s?.analytics && s.vendors.includes(vendorId));
}

// Calendar months in UTC. The day is clamped: 31 Aug + 6 months is 28 Feb.
function refusalExpired(decidedAt, now) {
  const d = new Date(decidedAt);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + REFUSAL_MONTHS + 1, 0)).getUTCDate();
  const due = new Date(decidedAt);
  due.setUTCMonth(d.getUTCMonth() + REFUSAL_MONTHS, Math.min(d.getUTCDate(), lastDay));
  return now >= due.getTime();
}

export function bannerMode(now = Date.now()) {
  const s = readConsent();
  if (!s) return 'first';
  if (!s.analytics) return refusalExpired(s.decidedAt, now) ? 'first' : 'none';
  return newVendors().length > 0 ? 'update' : 'none';
}

/** Unit tests only. */
export function resetConsentForTests() {
  memoryState = null;
}
