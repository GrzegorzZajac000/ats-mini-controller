import eventBus from '@/class/EventBus';

// What the site chrome shows about the radio (device switcher, connection
// chip) on EVERY page, without the controller's providers and without
// importing the serial stack into content-page bundles: fed only by EventBus.
//
//   serialLog        a status frame: firmware version + profile id
//   profileChanged   the active firmware profile was applied/switched
//   connectionChange connected / disconnected (from the transports)
//   deviceLost       the cable or BLE link dropped
//   deviceIdentity   the controller publishing what only it knows (transport,
//                    baud rate, whether the firmware is confirmed)
//
// The connection itself lives in a module singleton (ConnectionService), so
// it survives client-side navigation; this store survives with it, and a
// content page keeps showing the radio that is still connected.

const EMPTY = Object.freeze({
  connected: false,
  transport: null,
  baudRate: null,
  profileId: null,
  version: null,
  identityConfirmed: false,
  // The phone sheets this radio's controller has ('tune', 'memory',
  // 'stations'), published by ControllerView; null until it says (all
  // allowed). Berndt has no memory list, so no Memory or Stations sheet.
  sheets: null,
});

let state = EMPTY;
const listeners = new Set();
let wired = false;

function set(patch) {
  const next = { ...state, ...patch };
  if (Object.keys(next).every(k => next[k] === state[k])) return;
  state = Object.freeze(next);
  for (const listener of listeners) listener();
}

const handlers = {
  serialLog: frame => {
    const patch = {};
    if (typeof frame?.version === 'number') patch.version = frame.version;
    if (typeof frame?.profileId === 'string') patch.profileId = frame.profileId;
    set(patch);
  },
  profileChanged: data => {
    if (typeof data?.profileId === 'string') set({ profileId: data.profileId });
  },
  connectionChange: connected => {
    set(connected ? { connected: true } : EMPTY);
  },
  deviceLost: () => set(EMPTY),
  deviceIdentity: patch => set(patch ?? {}),
};

function wire() {
  if (wired) return;
  wired = true;
  for (const [event, handler] of Object.entries(handlers)) eventBus.on(event, handler);
}

export function subscribeDeviceIdentity(listener) {
  wire();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDeviceIdentity() {
  return state;
}

export function getServerDeviceIdentity() {
  return EMPTY;
}

/** Called by the controller with what the chrome cannot observe itself. */
export function publishDeviceIdentity(patch) {
  eventBus.emit('deviceIdentity', patch);
}

/** Unit tests only. */
export function resetDeviceIdentity() {
  for (const [event, handler] of Object.entries(handlers)) eventBus.off(event, handler);
  wired = false;
  state = EMPTY;
  listeners.clear();
}
