// App code (not a port).
//
// A beacon that says "this page has a radio's port open", visible to every
// other tab and window of this app in the same browser profile. Chrome opens
// a serial port exclusively, so a second page that tries to open it gets a
// nameless "Failed to open serial port." (NetworkError). With the beacon, that
// page can say WHO holds it: this app in another tab, or the firmware
// installer.
//
// It is a Web Lock (navigator.locks) in SHARED mode: never waited for, never
// blocking anyone. Exclusive access stays the operating system's job; the
// lock only carries a name. The browser drops it when the page goes away.
// Without navigator.locks (jsdom, an old browser) every call is a no-op and
// every query answers null.
//
// API (plain functions, relative imports only: the USB transport reaches this
// file from the plain-Node suite):
//
//   holdPortLock({ family, role, device }) -> release()
//     Take the beacon when a port has OPENED (or, for the installer, just
//     before its tool opens the port) and call release() when it closes, on
//     every path. release() is idempotent and never throws.
//       family  'ats' | 'rtlsdr'
//       role    'controller' (this app's radio connection) | 'installer'
//               (the /firmware installer, which holds the port through
//               esptool-js)
//       device  'usb:<vendorId>:<productId>' (a serial port's ids), 'usb' (a
//               port without ids), 'ble', or null when unknown
//
//   findPortHolder({ family, device, timeoutMs }) -> Promise<'installer' | 'controller' | null>
//     Another page's beacon for the same family and (when `device` is given)
//     the same device. The installer wins when both are held: its
//     instruction ("finish it there") is the more specific one. This page's
//     own beacons never count. Gives up after `timeoutMs` (300 ms) and
//     answers null; never rejects.
//     Device matching: equal keys match, and a key matches the keys it is a
//     prefix of at a ':' ('usb' matches 'usb:12346:4097'), so a holder whose
//     port had no ids still counts. 'ble' never matches a USB key.
//
//   portLocksAvailable() -> boolean  (navigator.locks exists)
//
// The installer side (src/services/FlasherService.js): take
// holdPortLock({ family: 'ats', role: 'installer', device }) right before
// esptool-js opens the port (loader.main()), release it wherever the
// transport is disconnected, and on its own failed open ask
// findPortHolder({ family: 'ats', device }) to tell "this app in another tab"
// from "another program".
//
// Never sent anywhere: the lock name is local to the browser, and only the
// fixed role word ever reaches analytics (as 'busy-tab' / 'busy-installer').

export const PORT_LOCK_PREFIX = 'ats-mini-port';
const SEP = '|';
const FAMILIES = new Set(['ats', 'rtlsdr']);
const ROLES = new Set(['controller', 'installer']);
const DEFAULT_TIMEOUT_MS = 300;

// One id per page (per module instance): this page's own beacons are left out
// of every query. Not a secret and never sent.
const PAGE_ID = (() => {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fall through */ }
  return `p${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
})();

const lockManager = () => {
  try {
    const locks = typeof navigator === 'undefined' ? null : navigator.locks;
    return locks && typeof locks.request === 'function' && typeof locks.query === 'function' ? locks : null;
  } catch {
    return null;
  }
};

const cleanDevice = device => (typeof device === 'string' && device && !device.includes(SEP) ? device : '-');

/** Whether this browser has Web Locks, so a beacon can be held and found. */
export function portLocksAvailable() {
  return lockManager() !== null;
}

/** The lock name of a beacon (exported for tests). */
export function portLockName({ family, role, device = null, pageId = PAGE_ID }) {
  return [PORT_LOCK_PREFIX, family, role, cleanDevice(device), pageId].join(SEP);
}

/** A beacon's parts, or null for any other lock. */
export function parsePortLockName(name) {
  if (typeof name !== 'string') return null;
  const parts = name.split(SEP);
  if (parts.length !== 5 || parts[0] !== PORT_LOCK_PREFIX) return null;
  const [, family, role, device, pageId] = parts;
  if (!FAMILIES.has(family) || !ROLES.has(role) || !pageId) return null;
  return { family, role, device: device === '-' ? null : device, pageId };
}

const prefixMatch = (a, b) => a === b || a.startsWith(`${b}:`) || b.startsWith(`${a}:`);

// A holder whose device is unknown might be the same port: it counts.
function sameDevice(held, wanted) {
  if (!wanted || !held) return true;
  return prefixMatch(held, wanted);
}

/**
 * Holds the beacon until release() is called. Never throws and never waits:
 * shared mode is granted at once.
 * @returns {() => void} release, idempotent
 */
export function holdPortLock({ family, role, device = null } = {}) {
  const locks = lockManager();
  if (!locks || !FAMILIES.has(family) || !ROLES.has(role)) return () => {};
  let open;
  const held = new Promise(resolve => { open = resolve; });
  try {
    const granted = locks.request(portLockName({ family, role, device }), { mode: 'shared' }, () => held);
    if (granted && typeof granted.catch === 'function') granted.catch(() => {});
  } catch {
    return () => {};
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    open();
  };
}

/**
 * Which role, if any, another page of this app holds the port in.
 * @returns {Promise<'installer'|'controller'|null>}
 */
export async function findPortHolder({ family = 'ats', device = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const locks = lockManager();
  if (!locks) return null;
  let timer;
  try {
    const snapshot = await Promise.race([
      Promise.resolve(locks.query()),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    const roles = new Set();
    for (const lock of snapshot?.held ?? []) {
      const beacon = parsePortLockName(lock?.name);
      if (!beacon || beacon.pageId === PAGE_ID || beacon.family !== family) continue;
      if (sameDevice(beacon.device, device)) roles.add(beacon.role);
    }
    if (roles.has('installer')) return 'installer';
    if (roles.has('controller')) return 'controller';
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
