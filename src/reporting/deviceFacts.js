// What the app knows about the receiver, kept for the manual report even when
// nobody agreed to analytics: transport, VID/PID (USB only), firmware family
// and version, and for an RTL-SDR the stick's vid/pid, tuner and chip
// (sdrFacts.js). NOT a serial number, NOT a device name, NOT a Bluetooth id:
// Web Serial gives none of those here and none may be added. Fed by the same
// EventBus events connectionTracker.js reads; nothing leaves the page from here.
import eventBus from '@/class/EventBus';
import { formatFirmwareVersion } from '@/const/firmware';
import { isDemo } from '@/demo/demoState';
import { familyOfProfile } from '@/devices/families';
import { readDeviceFamily } from '@/shell/deviceFamilyStore';
import { sdrDevice } from './sdrFacts';

const VID_PID = /^usb:\d{1,6}:\d{1,6}$/;
const PLAIN_ID = /^[a-z0-9_-]{1,20}$/i;

const EMPTY = { transport: null, vidPid: null, profileId: null, version: null };
let facts = { ...EMPTY };
// The RTL-SDR's side: { kind, vid_pid, tuner, chip } from sdrFacts.js, nothing else.
let sdr = {};
// One family is active at a time. A switch drops what the other one knew:
// a failure on one must never carry the other's receiver (a report reads
// only the selected family's facts, and the old ones are gone as well).
let lastFamily = readDeviceFamily();
const familyListeners = new Set();

function switchTo(family) {
  if (family === lastFamily) return;
  lastFamily = family;
  facts = { ...EMPTY };
  sdr = {};
  for (const listener of [...familyListeners]) listener(family);
}

/** Calls `listener(family)` after a switch of receiver family; returns the function that stops. */
export function onFamilyChange(listener) {
  familyListeners.add(listener);
  return () => familyListeners.delete(listener);
}

const handlers = {
  connectStart: ({ transport } = {}) => {
    facts = { ...EMPTY, transport: transport === 'ble' ? 'ble' : 'usb' };
  },
  connectDone: ({ ok, deviceKey } = {}) => {
    if (ok && VID_PID.test(deviceKey ?? '')) facts.vidPid = deviceKey;
  },
  // The port is chosen before open(), so a failed open still knows the receiver.
  usbConnectError: ({ deviceKey } = {}) => {
    if (VID_PID.test(deviceKey ?? '')) facts.vidPid = deviceKey;
  },
  serialLog: data => {
    if (typeof data?.version === 'number' && !Number.isNaN(data.version)) facts.version = data.version;
    if (typeof data?.profileId === 'string' && PLAIN_ID.test(data.profileId)) facts.profileId = data.profileId;
  },
  profileChanged: data => {
    const family = familyOfProfile(data?.profileId)?.id ?? 'ats';
    switchTo(family);
    // 'rtlsdr' is a profile id too, but not an ATS firmware.
    if (family === 'ats' && typeof data?.profileId === 'string' && PLAIN_ID.test(data.profileId)) facts.profileId = data.profileId;
  },
  // Only what sdrFacts.js picks. A new attempt starts from nothing.
  sdrStatus: ({ status, facts: sdrFacts } = {}) => {
    if (status === 'starting') sdr = {};
    const { kind, ...ids } = sdrDevice(sdrFacts);
    if (kind) sdr = { kind, ...ids };
  },
  connectionChange: connected => {
    if (!connected) facts = { ...facts, profileId: null, version: null };
  },
};
const safe = fn => (...args) => { try { fn(...args); } catch { /* never break the app for a report */ } };
const bound = Object.fromEntries(Object.entries(handlers).map(([name, fn]) => [name, safe(fn)]));

/** Idempotent. Runs at load; tests call it again after the bus is cleared. */
export function attachDeviceFacts() {
  for (const [name, fn] of Object.entries(bound)) {
    eventBus.off(name, fn);
    eventBus.on(name, fn);
  }
}

/** { family, transport?, vid_pid?, tuner?, chip?, firmware? }: only what is known, of the selected family. */
export function deviceFacts() {
  if (readDeviceFamily() === 'rtlsdr') {
    const out = { family: 'rtlsdr' };
    if (sdr.kind === 'usb') out.transport = 'usb';
    for (const key of ['vid_pid', 'tuner', 'chip']) if (sdr[key]) out[key] = sdr[key];
    return out;
  }
  if (isDemo()) return { family: 'ats', firmware: 'demo' };
  const out = { family: 'ats' };
  if (facts.transport) out.transport = facts.transport;
  if (facts.vidPid) out.vid_pid = facts.vidPid;
  const version = formatFirmwareVersion(facts.version);
  if (facts.profileId || version) out.firmware = `${facts.profileId ?? 'unknown'}${version ? ` ${version}` : ''}`;
  return out;
}

/** Unit tests only. */
export function resetDeviceFactsForTests() {
  facts = { ...EMPTY };
  sdr = {};
  lastFamily = readDeviceFamily();
}

attachDeviceFacts();
