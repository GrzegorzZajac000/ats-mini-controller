// The SDR session as the layout sees it, without the engine.
//
// SdrProvider lives in the locale layout (the session outlives the page, like
// the ATS port), so whatever it imports lands in every page's initial JS and
// in the Worker. SdrService statically pulls in the whole DSP chain
// (recording, VFO channels and every demodulator, the spectrum, the master
// bus), so the provider reads this store instead, and the service arrives
// later in a lazy chunk: SdrSessionHost (rendered once the RTL-SDR family is
// selected), the SDR status strip or the workspace, whichever loads first.
// SdrService registers itself here when its module runs.
//
// Snapshots split by rate like the provider's two contexts: the session
// (status, error, device info, VFOs, settings, ready) changes on user action
// or connect events; the levels (10 Hz) and the stream health (2 Hz: the
// transfer stats and the drop verdict SdrService polls) wake only the meters.
//
// The store follows the service's EventBus events while anyone subscribes
// (the provider, always mounted in the app). Nothing listens while nobody
// does, so the snapshot may be behind the service then (the language switch
// remounts the layout; tests seed the service between renders). Two re-reads
// close that gap: the first read while nobody listens takes the service's
// state, so a freshly mounted provider renders the live session, never a
// stale one (DeviceInfoDialog snapshots its stick at mount), and the next
// first subscriber reads it again, catching anything that changed between
// that render and its subscription. React's useSyncExternalStore checks the
// snapshot right after subscribing and re-renders when that changed it.
//
// Relative `.js` imports and no React: SdrService imports this module. Not
// even ./tuning.js: Turbopack keeps that module whole wherever one constant
// of it is imported, and it cost every page ~2.9 KB gzip (measured
// 2026-10-14) for the one step value below.
import eventBus from '../class/EventBus.js';
import { SDR_STATUS } from './status.js';

// The receiver before the engine loads: the design's first-run VFO (2 m calling,
// NFM, the 12.5 kHz DEFAULT_STEP_HZ of tuning.js), the fields every consumer
// reads. The full factory state (Radio section fields, settings) belongs to
// SdrService, whose first VFO must match this one (pinned in
// tests/unit/sdrLazyService.test.js); nothing renders SDR UI before `ready`
// (the workspace shows its loading status, the strip waits).
const IDLE_VFO = Object.freeze({
  id: 'A',
  freqHz: 145500000,
  mode: 'nfm',
  bandwidth: 12500,
  stepHz: 12500,
  // The factory squelch: off, at −60 dBFS / 10 dB SNR.
  squelchEnabled: false,
  squelchDbfs: -60,
  squelchSnrDb: 10,
  muted: false,
});

const IDLE = Object.freeze({
  status: SDR_STATUS.IDLE,
  error: null,
  deviceInfo: null,
  vfos: Object.freeze([IDLE_VFO]),
  activeVfoId: IDLE_VFO.id,
  settings: Object.freeze({}),
  ready: false,
});

const NO_LEVELS = Object.freeze({});
const IDLE_HEALTH = Object.freeze({
  stats: null,
  streamHealth: Object.freeze({ dropping: false, dropped: 0, pct: 0, lostPerSec: 0 }),
});

let service = null;
let session = IDLE;
let levels = NO_LEVELS;
let health = IDLE_HEALTH;
const sessionListeners = new Set();
const levelListeners = new Set();
// EventBus forwarding is on (someone subscribes).
let attached = false;
// Nobody has listened since the last read: the next read re-reads the service.
let stale = false;

function notify(listeners) {
  for (const listener of [...listeners]) listener();
}

function readService(from) {
  const { status, error, deviceInfo } = from.snapshotStatus();
  return {
    status,
    error,
    deviceInfo,
    vfos: from.getVfos(),
    activeVfoId: from.getActiveVfo().id,
    settings: from.snapshotSettings(),
    ready: true,
  };
}

function update(patch) {
  session = { ...session, ...patch };
  notify(sessionListeners);
}

const onStatus = ({ status, error, deviceInfo }) => update({ status, error, deviceInfo });
const onVfos = ({ vfos, activeVfoId }) => update({ vfos, activeVfoId });
const onSettings = settings => update({ settings });
const onLevels = next => {
  levels = next;
  notify(levelListeners);
};
const onHealth = next => {
  health = next ?? IDLE_HEALTH;
  notify(levelListeners);
};

function attach() {
  eventBus.on('sdrStatus', onStatus);
  eventBus.on('sdrVfos', onVfos);
  eventBus.on('sdrSettings', onSettings);
  eventBus.on('sdrLevels', onLevels);
  eventBus.on('sdrHealth', onHealth);
  attached = true;
  stale = false;
  if (service) {
    session = readService(service);
    // The health published while nobody listened (a stream that ended
    // meanwhile must not stay "dropping" here).
    health = service.lastHealth ?? IDLE_HEALTH;
  }
}

function detach() {
  eventBus.off('sdrStatus', onStatus);
  eventBus.off('sdrVfos', onVfos);
  eventBus.off('sdrSettings', onSettings);
  eventBus.off('sdrLevels', onLevels);
  eventBus.off('sdrHealth', onHealth);
  attached = false;
  stale = true;
}

function listenOn(listeners, listener) {
  if (sessionListeners.size + levelListeners.size === 0) attach();
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener)) return;
    if (sessionListeners.size + levelListeners.size === 0) detach();
  };
}

/** The SdrService singleton, or null until its module has loaded. */
export function getService() {
  return service;
}

/**
 * Called by SdrService when its module runs (and by SdrSessionHost; a
 * second call with the same service is a no-op). From here on the session
 * is `ready` for the rest of the page's life: the service is a module
 * singleton and never unloads.
 */
export function registerService(next) {
  if (!next || next === service) return;
  service = next;
  session = readService(next);
  stale = !attached;
  notify(sessionListeners);
}

/** Session snapshot: { status, error, deviceInfo, vfos, activeVfoId, settings, ready }. */
export function getSnapshot() {
  // Once per quiet spell, not on every read: React needs the same object
  // from consecutive reads (a fresh one each time loops).
  if (stale && service) session = readService(service);
  stale = false;
  return session;
}

/** What the server rendered (it never loads the engine). */
export function getServerSnapshot() {
  return IDLE;
}

export function subscribe(listener) {
  return listenOn(sessionListeners, listener);
}

/** Per-VFO levels (10 Hz while streaming); `{}` until the first tick. */
export function getLevelsSnapshot() {
  return levels;
}

export function getServerLevelsSnapshot() {
  return NO_LEVELS;
}

export function subscribeLevels(listener) {
  return listenOn(levelListeners, listener);
}

/** { stats, streamHealth }: the transfer stats and the drop verdict (2 Hz while streaming; idle otherwise). Same listeners as the levels. */
export function getHealthSnapshot() {
  return health;
}

export function getServerHealthSnapshot() {
  return IDLE_HEALTH;
}
