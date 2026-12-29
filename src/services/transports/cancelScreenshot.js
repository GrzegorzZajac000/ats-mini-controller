// Cancels a live screenshot capture on one transport.
//
// Extracted out of ConnectionService.cancelScreenshot() into its own,
// import-free module so the ATOMIC part (both halves happening together)
// is directly reachable from the plain-Node test suite
// (scripts/test-devices.mjs) — at the time, ConnectionService.js used the
// `@/` alias throughout and could not be imported there at all.
//
// That gap is now closed from the other side too: ConnectionService.js was
// converted to relative `.js` imports and the suite loads it directly (via
// scripts/firmware-test-loader.mjs for its remaining aliased dependencies).
// This module stays split out regardless, and the reason it was split out
// is still the reason it earns its coverage: a hand-edit that removes just
// the `screenshotMode` half from ConnectionService leaves the rest of the
// suite green, because nothing else exercises this function's
// two-halves-together contract.
//
// Both halves matter, and must happen together:
//   1. `transport.screenshotMode = false` stops FUTURE bytes from being fed
//      to the decoder as image data. Without this, every subsequent byte
//      from the radio keeps being swallowed by the binary/hex accumulator
//      instead of the ordinary line path — the app "goes deaf" with no
//      error, because nothing else ever calls out that screenshot mode is
//      stuck on.
//   2. `transport.wireDecoder.cancelScreenshot()` discards whatever the
//      decoder had already accumulated and clears its own in-flight
//      timers. Without this, a binary transfer's long safety-net timeout
//      (deliberately long, so it never mistakes a live slow transfer for a
//      stall) stays armed and fires minutes later with a stale, partial
//      `screenshotEnd` for a capture the user (or the stuck-capture
//      watchdog) already dismissed.
//
// `transport` is duck-typed — anything with a writable `screenshotMode`
// and a `wireDecoder.cancelScreenshot()` — so a test can pass a minimal
// stand-in without constructing a real UsbSerialTransport/BleTransport.
// No-op when `transport` is falsy (nothing connected).
export function cancelScreenshotOnTransport(transport) {
  if (!transport) return;
  transport.screenshotMode = false;
  transport.wireDecoder.cancelScreenshot();
}
