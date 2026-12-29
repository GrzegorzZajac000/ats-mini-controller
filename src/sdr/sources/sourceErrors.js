// App code, written for ATS Mini Controller (2026).
//
// The errors a source reports, in one vocabulary. Drivers may throw SourceError,
// or RadioError (the Apache-derived src/sdr/errors.js stays as it is; only
// its `type` strings are read here, so nothing of it is imported):
// toSourceError maps both. The platform advice (WinUSB on Windows, a kernel
// driver holding the device on Linux) is a property of the transport and the
// driver, not of the error, so it is its own function.
//
// connectErrorFor() is the whole connect-time mapping to the error states of
// the not-connected card, `{ code, detail, cause? }`, with the codes and message
// keys the UI already has: with driverId 'rtlsdr' it gives exactly what
// SdrService's normalizeError gives for every RadioError type and platform (pinned row by row against
// the live service in tests/unit/sdrSourceCapabilities.test.js).
//
// No imports: the service, the drivers and the UI read it.

/**
 * - no-transport      the browser has no WebUSB (WebHID, …); the card's `no-usb`
 * - cancelled         the picker was dismissed
 * - not-found         nothing matching is connected
 * - unknown-hardware  opened, but its front end is unknown; the card's `unknown-tuner`
 * - transfer          a USB (or socket, file) transfer failed
 * - tuner             the front end refused a register write
 * - busy              another driver or tab holds the device
 * - invalid           a parameter the device refuses
 * - closed            used after close
 * - unsupported       the source has no such feature
 * - out-of-range      a frequency outside every range
 * - unknown           anything else
 */
export const SOURCE_ERROR_CODES = Object.freeze([
  'no-transport', 'cancelled', 'not-found', 'unknown-hardware', 'transfer', 'tuner',
  'busy', 'invalid', 'closed', 'unsupported', 'out-of-range', 'unknown',
]);

export class SourceError extends Error {
  /**
   * @param {string} code one of SOURCE_ERROR_CODES
   * @param {string} [message]
   * @param {{ cause?: * }} [options]
   */
  constructor(code, message = code, { cause } = {}) {
    if (!SOURCE_ERROR_CODES.includes(code)) throw new TypeError(`Unknown source error code: ${String(code)}`);
    super(message);
    this.name = 'SourceError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

// RadioErrorType → source code.
const RADIO_TYPES = Object.freeze({
  NoUsbSupport: 'no-transport',
  NoDeviceSelected: 'cancelled',
  DeviceNotFound: 'not-found',
  UnsupportedDevice: 'unknown-hardware',
  UsbTransferError: 'transfer',
  TunerError: 'tuner',
  InvalidParameter: 'invalid',
  DeviceBusy: 'busy',
  DeviceClosed: 'closed',
});

const codeOf = e => (e instanceof SourceError ? e.code : RADIO_TYPES[e?.type] ?? 'unknown');

/** A SourceError for anything a driver threw (a SourceError comes back as it is). */
export function toSourceError(e) {
  if (e instanceof SourceError) return e;
  return new SourceError(codeOf(e), e?.message ?? String(e), { cause: e });
}

/**
 * A picker the user dismissed, or a connect cancelled under it: the connect
 * goes back to idle, silently, never to an error state (Chromium's own
 * NotFoundError when nothing is chosen included).
 *
 * For a file source: an AbortError is NOT a cancel here (it is not one in connectOnce
 * either). A file source read through an AbortController, or the File System
 * Access picker (which rejects a dismissal with AbortError), must decide
 * whether to add it, with a test, rather than inherit this list.
 */
export function isPickerCancel(e) {
  return e?.type === 'NoDeviceSelected' || e?.name === 'NotFoundError' || e?.type === 'Cancelled'
    || (e instanceof SourceError && e.code === 'cancelled');
}

// The busy-device copy names dvb_usb_rtl28xxu, the RTL kernel driver: a
// driver whose devices another kernel driver claims brings its own advice.
const LINUX_BUSY_DRIVERS = new Set(['rtlsdr']);

/**
 * Advice for a device that failed to OPEN (never for a stream that died
 * after start): vendor-class WebUSB devices on Windows need WinUSB (Zadig);
 * on Linux a kernel driver may hold them. Documented heuristics, so the copy
 * says "likely" and offers "Try again".
 * @param {string} transport capabilities.transport
 * @param {'windows'|'linux'|'mac'|'android'|'other'} platform
 * @param {{ duringConnect?: boolean, code?: string, driverId: string }} context
 *   driverId has no default: a caller that names no driver gets no
 *   driver-specific advice (the RTL kernel driver's busy-device copy)
 * @returns {'winusb'|'linux-busy'|null}
 */
export function transportAdvice(transport, platform, { duringConnect = false, code = 'transfer', driverId } = {}) {
  if (transport !== 'webusb' || !duringConnect) return null;
  if (code !== 'transfer' && code !== 'busy') return null;
  if (platform === 'windows') return 'winusb';
  if (platform === 'linux' && LINUX_BUSY_DRIVERS.has(driverId)) return 'linux-busy';
  return null;
}

// Source code → the not-connected card's error state; everything not named
// here is the generic 'transfer' state with its technical detail.
const UI_CODES = Object.freeze({
  'no-transport': 'no-usb',
  cancelled: 'cancelled',
  'unknown-hardware': 'unknown-tuner',
});

// The browser's own error classes a USB failure can carry: the ones that tell
// the causes one UI code covers apart (the WinUSB advice is "any open, claim
// or init failure on Windows": a TV driver, another program holding the
// stick, a handle gone stale after a replug).
export const CAUSE_CLASSES = Object.freeze([
  'SecurityError', 'NetworkError', 'NotFoundError', 'InvalidStateError',
  'AbortError', 'NotSupportedError', 'TimeoutError',
]);

/**
 * The browser error class under what a connect or a picker threw: the first
 * name on the error and its `cause` chain that is one of CAUSE_CLASSES (a
 * RadioError wraps the DOMException, Radio.start may wrap that again);
 * 'other' when the chain holds causes but none of those; null when the
 * error carries no cause at all. A fixed word, never a message: what
 * analytics may send.
 */
export function causeClass(e) {
  let node = e;
  for (let depth = 0; node && typeof node === 'object' && depth < 5; depth += 1) {
    if (CAUSE_CLASSES.includes(node.name)) return node.name;
    node = node.cause;
  }
  return e && typeof e === 'object' && e.cause != null ? 'other' : null;
}

/**
 * A failed connect, as the card shows it: `{ code, detail, cause?, sourceCode? }`.
 * `detail` is the engine's message for the expandable technical row; the
 * headline always comes from the messages. `cause` is causeClass(e), left
 * out when the error carries none: the class the one UI code hides (a
 * `winusb` from a SecurityError and one from a NetworkError are different
 * problems), for the analytics and "Copy details". `sourceCode` is the
 * source code under a generic `transfer` that is not a transfer failure
 * itself (`tuner`, `invalid`, `unknown`, …), for the analytics.
 * @param {*} e what the connect threw
 * @param {{ duringConnect?: boolean, platform?: string, transport?: string, driverId: string }} context
 *   duringConnect: the device never started (open, claim, init); after start
 *   a failure is a stream that died, and no driver advice applies
 */
export function connectErrorFor(e, { duringConnect = false, platform = 'other', transport = 'webusb', driverId } = {}) {
  const code = codeOf(e);
  const ui = UI_CODES[code];
  const cause = causeClass(e);
  const withCause = error => (cause ? { ...error, cause } : error);
  // The three named states carry the error's own message as it is.
  if (ui) return withCause({ code: ui, detail: e.message });
  const detail = e?.message ?? String(e);
  const advice = transportAdvice(transport, platform, { duringConnect, code, driverId });
  if (advice) return withCause({ code: advice, detail });
  // The generic state hides every other source code (a tuner whose PLL never
  // locked, a refused parameter, an error of the app's own): `sourceCode`
  // names it, a fixed word, so the analytics tell them apart (production
  // reports said only `transfer`, with no class under it).
  return withCause(code === 'transfer' ? { code: 'transfer', detail } : { code: 'transfer', detail, sourceCode: code });
}
