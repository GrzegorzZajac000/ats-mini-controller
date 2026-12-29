// How long the FirmwareBanner waits before showing the detector's SILENCE
// ask — and only that one.
//
// The silence verdict ('ask' naming official, evidence 'silence') and the
// 't' nudge it permits land on the same detector tick (see
// shouldSendLogToggleOnConnect.js). On a healthy official radio the nudge
// goes out within one 200 ms poll, the first status frame follows about
// 75 ms later (measured on hardware, 2026-09-15), and the detector's 'auto'
// confirmation withdraws the ask. Rendered immediately, the banner was on
// screen for exactly that window: a role="status" region, announced by
// every screen reader, gone before a sighted user could read it. Waiting
// this long costs a genuinely silent radio (Ad hoc off) a second and a half
// without its banner, and costs a healthy one nothing.
//
// Only the silence ask waits. A Berndt fingerprint ask and an unidentified
// verdict rest on output the radio actually sent; no frame is on its way to
// withdraw them, so they show at once, as before.
//
// Import-free and pure, in the style of shouldSendLogToggleOnConnect.js, so
// the plain-Node suite (scripts/test-devices.mjs) can pin it.
export const SILENCE_ASK_GRACE_MS = 1500;

/**
 * Milliseconds the banner should wait before rendering `decision`.
 * @param {{type: string, evidence?: string}|null|undefined} decision
 * @returns {number} 0 for every decision but the silence ask
 */
export function askBannerDelayMs(decision) {
  if (!decision || decision.type !== 'ask' || decision.evidence !== 'silence') return 0;
  return SILENCE_ASK_GRACE_MS;
}
