// App code, written for ATS Mini Controller (2026).
//
// Display (antenna) Hz ↔ the frequency the device tunes, for a receiver
// behind an external converter. Generic: any driver, not only an RTL stick, can sit behind a Ham It
// Up. The offset is stored per profile as `converterOffsetMhz`: the shift
// from the device's frequency to the antenna's (Ham It Up: −125 MHz, the
// device hears RF at RF + 125 MHz). The service keeps captureCenterHz in the
// display domain; only this mapping and the engine see device Hz.
//
// A built-in converter (the Blog V4's 28.8 MHz upconverter) is not this: the
// tuner layer applies it itself and reports RF.
//
// The arithmetic is SdrService#stickHzFor's own, so a fractional offset lands
// on the same Hz (pinned in tests/unit/sdrRtlsdrPaths.test.js). No imports.

/** A stored converter offset, MHz: anything that is not a finite number is none. */
export function sanitizeConverterOffsetMhz(value) {
  return Number.isFinite(value) ? value : 0;
}

/** The offset in Hz (an unset or zero offset is 0). */
export function offsetHzFromMhz(offsetMhz) {
  return (offsetMhz || 0) * 1e6;
}

/** Display (antenna) Hz → the frequency the device tunes. */
export function displayToDevice(displayHz, offsetMhz) {
  return displayHz - offsetHzFromMhz(offsetMhz);
}

/** The device's frequency → display (antenna) Hz. */
export function deviceToDisplay(deviceHz, offsetMhz) {
  return deviceHz + offsetHzFromMhz(offsetMhz);
}
