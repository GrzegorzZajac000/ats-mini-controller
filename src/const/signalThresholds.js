// Minimum RSSI/SNR for "this is a real reception, not noise". ONE definition,
// on purpose — the same reasoning as src/const/heardRetention.js.
//
// These numbers are the thresholds the ATS Mini itself seeks with:
//   FM:  RSSI 5,  SNR 2
//   AM:  RSSI 10, SNR 3
// The chip-level hardware seek requires BOTH criteria, so the software copies
// below require both too, which is why `meetsSignalThreshold` lives here with
// the table instead of only the numbers: the comparison direction and the
// mode-to-table mapping are as driftable as the values, and splitting them
// would leave two of the three parts still duplicated.
//
// FOUR modules import it, and two of them sit on opposite sides of a network
// boundary:
//   - src/functions/seekStation.js — software seek stop condition, and the
//     default for the user-adjustable thresholds in the Seek panel.
//   - src/hooks/useScanner.js — spectrum-scan station detection (it takes
//     meetsSignalThreshold via seekStation.js's re-export).
//   - src/functions/heardValidation.js — the SERVER's gate on POST /api/heard.
//   - src/functions/heardPublish.js — the CLIENT's pre-flight gate for that
//     same POST.
//
// That last pair is why this module exists. Until it did, seekStation.js held
// the table and heardValidation.js held a hand-copied duplicate (it could not
// import seekStation.js: that module pulls in the EventBus and the serial
// service, neither of which exists in a Workers bundle). The drift that
// created is not symmetric:
//   - client gate LOOSER than the server's: the client POSTs entries the
//     server answers 400 to. Visible, but only as an unexplained publish
//     failure on a reception the user watched succeed locally.
//   - client gate STRICTER than the server's: entries the feed would have
//     accepted are silently never sent. Nothing fails, nothing is logged, and
//     the only symptom is a feed that is quieter than it should be — which is
//     indistinguishable from a quiet band.
//
// The firmware is a fourth copy and cannot be imported from JavaScript. If the
// firmware's thresholds change, this file is the one place to follow it.
//
// Imported BOTH ways by design, exactly like heardRetention.js:
// `@/const/signalThresholds` from the app, and `../const/signalThresholds.js`
// (relative, explicit extension) from heardValidation.js and heardPublish.js,
// which are loaded directly by node in scripts/test-logbook.mjs, where the
// jsconfig `@/` alias does not resolve. Keep this module a leaf with no
// imports of its own so both resolutions stay trivial.
export const SEEK_THRESHOLDS = {
  FM: { rssi: 5, snr: 2 },
  AM: { rssi: 10, snr: 3 },
};

// Both RSSI and SNR must pass, matching the firmware Seek behavior. AM's
// thresholds also cover LSB/USB (SSB has no separate firmware seek threshold),
// which is what the `mode === 'FM' ? FM : AM` mapping encodes — anything that
// is not FM is measured against the AM row.
export function meetsSignalThreshold(mode, rssi, snr) {
  const limit = mode === 'FM' ? SEEK_THRESHOLDS.FM : SEEK_THRESHOLDS.AM;
  return rssi >= limit.rssi && snr >= limit.snr;
}
