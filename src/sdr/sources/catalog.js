// App code, written for ATS Mini Controller (2026).
//
// The driver catalog: one entry per kind of IQ source, light data and an import()
// closure each. The connect path finds the driver of the device the user
// picked (driverForUsb), sanitises the profile with its static capabilities
// and loads the driver only then (load()); the picker shows every USB
// driver's devices (usbFilters). Imported by SdrService and the SDR UI, both
// lazy; NEVER by the shell, the layout or a route (sdrLazyService.test.js).
//
// Light on purpose: the RTL entry's capabilities are literals in
// rtlsdrCapabilities.js, its USB ids are written out below, and the driver
// (the session shell, the RTL2832U, the tuner drivers, ~27 KB raw) arrives
// through load()'s import(), the one way in
// (tests/unit/sdrDriverBoundary.test.js).

import { RTLSDR_DRIVER_ID, RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from './rtlsdr/rtlsdrCapabilities.js';
import { isV4LiteStrings, isV4Strings } from './rtlsdr/rtlsdrPaths.js';
import { IQFILE_DRIVER_ID, IQFILE_STATIC_CAPABILITIES, iqFileCapabilities } from './file/iqFileCapabilities.js';

/**
 * @typedef {Object} DriverEntry
 * @property {string} id                          'rtlsdr' | 'iqfile'
 * @property {'webusb'|'webhid+audio'|'websocket'|'file'} transport
 * @property {{ vendorId: number, productId: number }[]} [usbFilters]
 * @property {string[]} worksWith                 proper nouns for the connect card
 * @property {string[]} worksWithBasic            the same, for hardware it supports only in part ("fewer options": basic mode, or a board whose extras wait)
 * @property {import('./capabilities.js').SourceCapabilities} staticCapabilities
 * @property {(deviceInfo: Object|null, settings: Object|null) => import('./capabilities.js').SourceCapabilities} capabilitiesFor
 *   the live descriptor of a device the service knows (its deviceInfo) under a
 *   profile, display-domain ranges included; frozen, the same object for the
 *   same inputs; the static one with no device info
 * @property {(usbDevice: Object) => { v4: boolean, v4l?: boolean }} [preStart] what the USB
 *   strings tell before the device opens (the connect's first centre and HF branch)
 * @property {() => Promise<{ createSource: (options: Object) => Object, requestDevice?: () => Promise<*>, probeIqFile?: Function }>} load
 */

const freezeAll = list => Object.freeze(list.map(item => Object.freeze(item)));

/** @type {DriverEntry} */
const RTLSDR_ENTRY = Object.freeze({
  id: RTLSDR_DRIVER_ID,
  transport: 'webusb',
  // Realtek's RTL2832U ids (usb/constants.js USB_DEVICE_FILTERS, pinned
  // equal by tests/unit/sdrSourceCatalog.test.js). No ids from librtlsdr's
  // or the Linux driver's tables: a new one comes from a device in hand or
  // the vendor's documentation.
  usbFilters: freezeAll([
    { vendorId: 0x0bda, productId: 0x2832 },
    { vendorId: 0x0bda, productId: 0x2838 },
  ]),
  // Proper nouns, identical in every locale.
  worksWith: Object.freeze(['RTL-SDR Blog V3', 'RTL-SDR Blog V4', 'Nooelec NESDR', 'Any RTL2832U + R820T/R828D']),
  // The Blog V4L is basic support: its tuner path from
  // 24 MHz, no HF yet, so it is listed with "(fewer options)".
  worksWithBasic: Object.freeze(['RTL-SDR Blog V4L', 'E4000 · FC0012/13 · FC2580']),
  staticCapabilities: RTLSDR_STATIC_CAPABILITIES,
  // The descriptor and the pre-open hints are the driver's
  // rules (light: rtlsdrCapabilities.js and rtlsdrPaths.js), so the service
  // asks the driver it connected through instead of naming RTL rules.
  capabilitiesFor: rtlsdrCapabilities,
  // Before the open the tuner is unknown, so a Blog V4 (or V4L) is told by its strings.
  preStart: usbDevice => Object.freeze({ v4: isV4Strings(usbDevice), v4l: isV4LiteStrings(usbDevice) }),
  load: () => import('./rtlsdr/load.js'),
});

// A recorded IQ capture: no USB ids, nothing for the connect card's
// "Works with" list, no pre-open hints. Its descriptor is built from the
// file the service opened (deviceInfo.file); the parsers and the source
// (./file/load.js) arrive through load() only.
/** @type {DriverEntry} */
const IQFILE_ENTRY = Object.freeze({
  id: IQFILE_DRIVER_ID,
  transport: 'file',
  usbFilters: freezeAll([]),
  worksWith: Object.freeze([]),
  worksWithBasic: Object.freeze([]),
  staticCapabilities: IQFILE_STATIC_CAPABILITIES,
  capabilitiesFor: deviceInfo => iqFileCapabilities(deviceInfo),
  load: () => import('./file/load.js'),
});

/** @type {ReadonlyArray<DriverEntry>} */
export const DRIVERS = Object.freeze([RTLSDR_ENTRY, IQFILE_ENTRY]);

const matches = (filter, device) => (filter.vendorId === undefined || filter.vendorId === device.vendorId)
  && (filter.productId === undefined || filter.productId === device.productId);

/** The driver with this id, or null. */
export function driverById(id) {
  return DRIVERS.find(d => d.id === id) ?? null;
}

/** The driver for a granted USBDevice, by vid:pid; null when none claims it. */
export function driverForUsb(usbDevice) {
  if (!usbDevice) return null;
  return DRIVERS.find(d => d.transport === 'webusb' && (d.usbFilters ?? []).some(f => matches(f, usbDevice))) ?? null;
}

// One picker over every WebUSB driver: the union of their filters, in
// catalog order, each vid:pid once.
const USB_FILTERS = (() => {
  const seen = new Set();
  const out = [];
  for (const d of DRIVERS) {
    if (d.transport !== 'webusb') continue;
    for (const f of d.usbFilters ?? []) {
      const key = `${f.vendorId}:${f.productId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
  }
  return Object.freeze(out);
})();

/** The filters for navigator.usb.requestDevice (frozen, the same array every call). */
export function usbFilters() {
  return USB_FILTERS;
}
