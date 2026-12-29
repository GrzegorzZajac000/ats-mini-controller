// The single gate every AUTOMATIC (non-per-command-button) screenshot
// capture must pass before it is allowed to fire.
//
// Extracted out of useScreenshot.js — a React hook ('use client', uses
// useState/useEffect/useCallback) with no test harness in this repo and no
// path into the plain-Node suite (scripts/test-devices.mjs) — into
// its own pure, import-free function, so this decision has real automated
// coverage instead of being re-derived inline at each call site.
//
// A trigger site deciding this for itself — e.g. a local ref mirroring
// `autoScreenshot`, with no reference to the firmware's screenshot
// capability at all — reopens exactly the gap that lets auto-screenshot,
// left on from an earlier hex-capable connection (or even set while
// disconnected), start an unwarned Berndt binary capture 500 ms after
// connecting, unattended. That capture is 163254 bytes of raw BMP: about
// 6 s at 115200 (measured on hardware),
// and ~170 s only at 9600, a rate this firmware was wrongly believed to
// use. Duration is not what the ban rests on — an unrequested binary
// transfer occupies the wire and the decoder's byte accumulator for its
// whole length, and a Berndt command window is one command per ~5 s, so
// the capture the user did not ask for spends the window the one they
// did ask for needs. Every trigger site must call this function
// directly, or emit the `autoScreenshotRequest` event (whose handler in
// useScreenshot.js calls it), instead of re-deriving the condition — see
// that file's own comment on the `autoScreenshotRequest` listener.
//
// The ban keys off `screenshotSlow`, not off the binary wire format: official
// firmware 2.41+ also sends a raw BMP (`c`), in about a second over USB and
// with no command gate, so auto-capture stays on there.
//
// `capabilities` is duck-typed (anything with a `screenshotSlow` field), so
// a caller — including this file's own tests — can pass a plain object
// without constructing a real firmware profile.
//
// @param {{autoScreenshot: boolean, connected: boolean, capabilities: {screenshotSlow?: boolean}|null|undefined}} args
// @returns {boolean}
export function shouldAutoScreenshot({ autoScreenshot, connected, capabilities }) {
  return Boolean(autoScreenshot) && Boolean(connected) && capabilities?.screenshotSlow !== true;
}

// Whether a connection starts with auto-capture ON: a fast binary capture
// (official firmware 2.41+, `c`) over USB, where a capture takes about a
// second. Over Bluetooth the wireless link keeps even the compact capture
// slow, and older firmware sends the twice-as-long hex dump, so there the
// preference stays whatever it was. Only switches it on, never off: useScreenshot owns
// when the default applies and undoes it on disconnect.
//
// `transportType` is ConnectionService's active transport ('usb' | 'ble' |
// null); `capabilities` the resolved ones, as above.
//
// @param {{transportType: string|null|undefined, capabilities: {screenshot?: string, screenshotSlow?: boolean}|null|undefined}} args
// @returns {boolean}
export function shouldEnableAutoScreenshotByDefault({ transportType, capabilities }) {
  return transportType === 'usb' && hasFastBinaryCapture(capabilities);
}

// A binary capture that is not slow: official firmware 2.41+ (`c`). Berndt's
// binary capture is slow; everything else sends hex.
//
// @param {{screenshot?: string, screenshotSlow?: boolean}|null|undefined} capabilities
// @returns {boolean}
export function hasFastBinaryCapture(capabilities) {
  return capabilities?.screenshot === 'binary-bmp' && capabilities?.screenshotSlow !== true;
}
