// App code, written for ATS Mini Controller (2026).
//
// Who an RTL stick is: the device info connect builds before and after start, the
// stick a SMArTee's hard-wired bias-T makes read-only, the paired-list entry
// recordPaired stores and the row getPairedDevices shows. Moved out of
// SdrService as pure functions over the USBDevice's strings and the tuner's
// name; tests/unit/sdrRtlsdrSettings.test.js runs them against the live
// service, which keeps its method names and delegates.
//
// The stored paired entry keeps exactly its fields { vendorId, productId,
// serialNumber, label, tuner, lastUsed }: the privacy policy lists them one
// by one, so a new stored field would be a policy change.

import { BLOG_V4L_TUNER_NAME, isBlogV4LiteStrings } from '../../tuner/blogV4.js';
import { RTLSDR_FALLBACK_LABEL } from './rtlsdrCapabilities.js';

export { RTLSDR_FALLBACK_LABEL };

/**
 * The profile and paired-list key of a USB device: vendor, product and
 * serial number (none: empty). Unique across USB drivers.
 */
export function usbDeviceKey({ vendorId, productId, serialNumber }) {
  return `${vendorId}:${productId}:${serialNumber ?? ''}`;
}

// Bias-T the software must not touch:
// the Nooelec SMArTee wires it on with no GPIO behind it, so a
// GPIO write would be a silent no-op; the Source switch goes read-only with
// the reason instead. The EEPROM "forced on" sibling waits on a
// hardware-verified dump (the flag layout is unconfirmed).
export function detectBiasTForced(manufacturer, product) {
  if (/nooelec/i.test(manufacturer ?? '') && /smartee/i.test(product ?? '')) return 'hardwired';
  return null;
}

/**
 * The tuner's own name as its driver class describes itself ('R820T',
 * 'R828D'), or null: no radio, no device, no tuner, or a tuner that fails to
 * self-describe (it still streams). Duck-typed over the running radio, so
 * this file imports nothing of the driver.
 */
export function tunerNameOf(radio) {
  const tuner = radio?.getDevice()?.getTuner();
  try {
    return tuner?.constructor?.getInfo()?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * The tuner name a stick's identity shows: the probe's, except on a Blog
 * V4L, whose R828S answers like an R820T at 0x34 (the probe finds the
 * R820T driver): there it is named R828S, so the strip, Device info and the
 * paired list say what the board carries. The driver itself (and the
 * filter table keyed on it) keeps the R820T name it was probed as.
 */
export function tunerLabelFor(usbDevice, tuner) {
  if (tuner === 'R820T' && isBlogV4LiteStrings(usbDevice ?? {})) return BLOG_V4L_TUNER_NAME;
  return tuner;
}

/**
 * The device info for the strip and the media title while the stick opens:
 * its USB strings, the tuner not known yet.
 */
export function preStartDeviceInfo(usbDevice) {
  return describeDevice(usbDevice, { tuner: null, basicMode: false });
}

/**
 * The open stick's device info (SdrService#deviceInfo; memory only, in the
 * store snapshot).
 * @param {USBDevice} usbDevice
 * @param {{ tuner?: string|null, basicMode?: boolean }} [opened] the tuner's name, and whether it opened in basic mode
 */
export function describeDevice(usbDevice, { tuner = null, basicMode = false } = {}) {
  return {
    label: usbDevice.productName || RTLSDR_FALLBACK_LABEL,
    manufacturer: usbDevice.manufacturerName || null,
    serialNumber: usbDevice.serialNumber ?? null,
    vendorId: usbDevice.vendorId,
    productId: usbDevice.productId,
    tuner: tunerLabelFor(usbDevice, tuner),
    basicMode,
    biasTForced: detectBiasTForced(usbDevice.manufacturerName, usbDevice.productName),
  };
}

/** The entry ats-mini-sdr-paired keeps for a stick that connected (newest first, at most 8). */
export function pairedEntry(usbDevice, tuner, now = new Date()) {
  return {
    vendorId: usbDevice.vendorId,
    productId: usbDevice.productId,
    serialNumber: usbDevice.serialNumber ?? null,
    label: usbDevice.productName || RTLSDR_FALLBACK_LABEL,
    tuner: tunerLabelFor(usbDevice, tuner),
    lastUsed: now.toISOString().slice(0, 10),
  };
}

/**
 * A granted stick as the connect card lists it: the browser's product
 * string first, then the label stored when it last connected, then the
 * fallback; the tuner and the last use from the stored entry.
 * @param {USBDevice} device
 * @param {Object} [known] its stored paired entry
 */
export function pairedRow(device, known) {
  return {
    key: usbDeviceKey(device),
    vendorId: device.vendorId,
    productId: device.productId,
    serialNumber: device.serialNumber ?? null,
    label: device.productName || known?.label || RTLSDR_FALLBACK_LABEL,
    tuner: known?.tuner ?? null,
    lastUsed: known?.lastUsed ?? null,
    pluggedIn: true,
    device,
  };
}
