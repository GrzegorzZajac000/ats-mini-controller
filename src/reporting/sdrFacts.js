// What the report and the analytics may say about an RTL-SDR receiver, read
// from the `facts` SdrService puts on 'sdrStatus' (ids only: kind, driver,
// vendor/product, tuner). No serial number, no product string, no file name,
// no error detail: this file is the one place that picks fields, and it
// reads nothing but those. Light: imports only the model lists (@/const/sdrModels), so the shell may load it.

import { knownChip, knownTuner } from '@/const/sdrModels';

// The chip each driver's USB devices carry. A driver not listed gives no chip
// rather than a guess; a second USB driver adds its row here (and in
// src/const/sdrModels.js).
const CHIP_BY_DRIVER = Object.freeze({ rtlsdr: 'RTL2832U' });
const ID_16 = value => Number.isInteger(value) && value >= 0 && value <= 0xffff;

// What SdrConnectErrors can show, and the stream loss: the only codes sent.
export const SDR_ERROR_CODES = Object.freeze(['no-usb', 'winusb', 'linux-busy', 'unknown-tuner', 'transfer', 'lost']);

// The source codes (src/sdr/sources/sourceErrors.js SOURCE_ERROR_CODES) the
// card's generic `transfer` state can hide: what `sourceCode` may say.
export const SDR_TRANSFER_SOURCE_CODES = Object.freeze([
  'not-found', 'tuner', 'busy', 'invalid', 'closed', 'unsupported', 'out-of-range', 'unknown',
]);

/** A listed source code under a `transfer`, or null. Never a message. */
export const sdrTransferSource = value => (SDR_TRANSFER_SOURCE_CODES.includes(value) ? value : null);

/** The code as the connect card knows it, or 'other'. Never a message. */
export const sdrErrorCode = code => (SDR_ERROR_CODES.includes(code) ? code : 'other');

/**
 * `{ kind: 'usb'|'file', vid_pid?, tuner?, chip? }`. A file (and anything
 * unrecognised) has no device: only its kind.
 */
export function sdrDevice(facts) {
  if (facts?.kind !== 'usb') return { kind: facts?.kind === 'file' ? 'file' : null };
  const out = { kind: 'usb' };
  if (ID_16(facts.vendorId) && ID_16(facts.productId)) out.vid_pid = `usb:${facts.vendorId}:${facts.productId}`;
  if (typeof facts.tuner === 'string') out.tuner = knownTuner(facts.tuner);
  const chip = CHIP_BY_DRIVER[facts.driverId];
  if (chip) out.chip = knownChip(chip);
  return out;
}

/**
 * An ERROR that is a failed connect attempt although no 'starting' came before
 * it: connectOnce sets 'no-usb' straight away, before any status change. It
 * needs the attempt's own facts (a USB attempt) and a code other than the
 * stream loss. Callers also remember the error object they handled, because
 * the service re-publishes the same one (setStatus(status, error)).
 */
export const isUnstartedFailure = (error, facts) => Boolean(error) && error.code !== 'lost' && facts?.kind === 'usb';
