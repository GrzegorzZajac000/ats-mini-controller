// How fast the app may write while it does not know which firmware is
// listening.
//
// Two related numbers live here, and they answer different questions:
//   - `unpromptedWriteGapMs` — may the app write of its OWN accord right
//     now? (the connect-time memory dump, the toggleLog nudge)
//   - `pacingFloorMs` — how far apart must writes the USER asked for be?
//
// Both used to be unreachable from the plain-Node suite: they sat in
// useConnectionBootstrap.js, a `'use client'` React hook full of `@/`
// aliases. ConnectionService cannot import a hook either, and the transports
// need the same floor, so the arithmetic moved here — relative imports with
// an explicit `.js` extension, no React, no EventBus — and the hook
// re-exports it so no call site changed. Same reason and same style as
// writePacer.js and cancelScreenshot.js.
import { listDevices } from '../devices/registry.js';
import { DETECTOR_STATUS } from './FirmwareDetector.js';

// The longest gap any registered firmware declares — derived from the
// registry, never restated, so a new paced device raises it by being
// registered. This is the gap that applies while nobody knows who is on the
// other end.
export const UNIDENTIFIED_COMMAND_GAP_MS = Math.max(
  0,
  ...listDevices().map(device => device.commandGapMs || 0),
);

/**
 * The command gap that actually applies to an unprompted write right now.
 *
 * NOT the active profile's, which is the whole defect this replaces: the
 * active profile is official (gap 0) for the entire detection window, and a
 * radio that really is Berndt is unidentified for exactly that window — so
 * reading the active gap meant the paced-device protection never once
 * engaged for the only paced device there is.
 *
 * Until the detector has an answer, the most restrictive gap any registered
 * firmware declares is the one to respect. That is berndtBuild.js's inverse
 * rule applied to writes: unknown is the ordinary case, so it must be
 * treated as the dangerous one.
 *
 * Two detector answers count as an answer:
 *   - CONFIRMED — a status frame proved the profile, or the user confirmed
 *     it, or it was persisted for this exact device. The active profile is
 *     that profile, so its own gap is the real one.
 *   - CANDIDATE naming OFFICIAL — the "nothing replied" case. The active
 *     profile has not moved and will not unless a frame proves otherwise;
 *     this is the same answer shouldSendLogToggleOnConnect already acts on,
 *     and '$' is a strictly weaker act than that 't'.
 * CANDIDATE naming anything else (only Berndt today) is an unconfirmed
 * suspicion pointing AWAY from the active profile — the case the active-gap
 * read got backwards.
 *
 * UNIDENTIFIED needs no rule of its own: it is not CONFIRMED and it names no
 * profile at all, so it falls through to the restrictive branch below. That
 * is the point of making it a residual state rather than an identity claim —
 * a new outcome inherits every existing refusal instead of needing a new
 * one written for it.
 *
 * Pure and parameterised rather than reading the service, so the suite can
 * drive it with plain values.
 * @param {{detectorStatus: string|null|undefined, detectorProfileId: string|null|undefined,
 *   officialProfileId: string, activeGapMs: number|null|undefined,
 *   unidentifiedGapMs: number}} args
 * @returns {number}
 */
export function unpromptedWriteGapMs({
  detectorStatus,
  detectorProfileId,
  officialProfileId,
  activeGapMs,
  unidentifiedGapMs,
}) {
  if (detectorStatus === DETECTOR_STATUS.CONFIRMED) return activeGapMs || 0;
  if (detectorStatus === DETECTOR_STATUS.CANDIDATE && detectorProfileId === officialProfileId) {
    return activeGapMs || 0;
  }
  return unidentifiedGapMs || 0;
}

/**
 * The minimum spacing a write must respect REGARDLESS of the active
 * profile's own gap.
 *
 * The gate above only covers writes the app starts by itself. A user's click
 * goes through the transport's `_reserveWrite`, which reads
 * `this.profile.commandGapMs` — official's 0 — because no profile is ever
 * switched to on an unidentified radio. So without a floor, "paced like the
 * most restrictive registered firmware" was true of the bootstrap dump and
 * false of every button on screen.
 *
 * Only UNIDENTIFIED raises it. The earlier states are not a verdict: UNKNOWN
 * and AMBIGUOUS last a few seconds on every ordinary connection, and slowing
 * the first click of every stock radio to Berndt's pace to cover a window
 * that usually resolves on its own would be a cost paid by everyone for a
 * case that has already been ruled out by the time it matters. UNIDENTIFIED
 * is the state that says the window closed with an answer nobody recognised.
 *
 * @param {{detectorStatus: string|null|undefined, unidentifiedGapMs: number}} args
 * @returns {number} 0 when no floor applies
 */
export function pacingFloorMs({ detectorStatus, unidentifiedGapMs }) {
  if (detectorStatus !== DETECTOR_STATUS.UNIDENTIFIED) return 0;
  return unidentifiedGapMs || 0;
}
