// Whether the app-boot "ensure remote logging is on" effect (page.js's
// on-first-connect effect) may send the toggleLog command.
//
// Extracted into its own pure, import-free function — same reasoning as
// shouldAutoScreenshot.js: page.js is a 'use client' component with no path
// into the plain-Node suite (scripts/test-devices.mjs), so this
// decision needs its own home to get real automated coverage.
//
// THE HAZARD THIS CLOSES: 't' toggles the status log on official/Monster.
// On Berndt it is a token in the BLE build's dispatch ladder whose effect
// nobody has established, and absent entirely from the SSTV build — so what
// it does there is unknown, not known-harmless. (A hardware test found no
// tuning, which refutes the old documentation table's claim that it tunes;
// it does not establish that the character is safe.) Before this
// function existed, the boot effect sent toggleLog 1.5 s after connecting
// whenever no status frame had arrived by then —
// which is ALWAYS true for a live Berndt radio (its fragments never parse
// as a frame under the official profile the app assumes before detection
// finishes), while the detector's own ambiguity window is 4 s and its
// candidate/confirmed decision lands closer to 5 s. The blind send always
// raced ahead of the answer: reproduced ordering was `$` at 503 ms, `t` at
// 2006 ms, the probe at 4011 ms, the decision at 4215 ms.
//
// Safe to send when:
//   - the detector is CANDIDATE naming the OFFICIAL profile — the silence
//     verdict, and the case this effect exists for. The official firmware's
//     status log is off after EVERY boot
//     (never persisted, never switched on by Ad hoc alone), so a
//     stock radio in perfect working order says nothing until it receives
//     't'. The active profile has not moved (still official) and never
//     will unless a real frame proves otherwise, so official's own
//     toggleLog character is exactly what belongs on the wire here — and
//     it goes out EVEN WHILE THE SILENCE BANNER IS UP. That banner is the
//     app asking "is this an official radio that has nothing to say yet?";
//     this byte is the only thing that can answer it. Reproduced on
//     hardware (2026-09-15, stock 2.35, Ad hoc on): with askPending vetoing
//     this branch the app never sent 't', the radio never spoke, and the
//     status panel stayed empty for the life of the connection.
//   - the detector is CONFIRMED (whichever profile that turns out to be —
//     the caller must then use THAT profile's own toggleLog character, not
//     assume official's; serialService.sendCommand already reads the
//     active profile's command map, so this just has to decide WHEN, not
//     WHICH character) — unless a banner is still on screen, see below.
// NEVER safe when CANDIDATE names Berndt — an unconfirmed suspicion, and
// the one case where a wrong guess retunes the radio instead of toggling a
// log — or while still UNKNOWN/AMBIGUOUS (identity not yet decided at all).
//
// `logToggleSupported` is the active profile's own `capabilities.logToggle`
// — a firmware that declares no log-toggle concept at all must not get a
// guess either, independent of detector state.
//
// `askPending` is true while a firmware-confirmation banner is on screen.
// It refuses the CONFIRMED branch only: a banner still rendered when a
// frame or option dump has just confirmed the profile — React clears it one
// render behind the service — must not fire the nudge into a radio the
// user is still reading a question about; the next poll, 200 ms later, sees
// the banner gone and sends. It does NOT veto the candidate-official
// branch, for the reason given there. The Berndt ask needs no veto here at
// all: CANDIDATE Berndt is refused outright above.
//
// `officialProfileId` is passed in (rather than imported) to keep this file
// import-free, matching shouldAutoScreenshot.js's duck-typed style — a
// caller (including this file's own tests) supplies whatever value its own
// DEVICE_IDS.ATS_MINI_OFFICIAL happens to be.
//
// @param {{
//   detectorStatus: string|null|undefined,
//   detectorProfileId: string|null|undefined,
//   officialProfileId: string,
//   logToggleSupported: boolean|string|null|undefined,
//   askPending: boolean|null|undefined,
// }} args
// @returns {boolean}
export function shouldSendLogToggleOnConnect({
  detectorStatus,
  detectorProfileId,
  officialProfileId,
  logToggleSupported,
  askPending,
}) {
  if (!logToggleSupported) return false;
  if (detectorStatus === 'candidate' && detectorProfileId === officialProfileId) return true;
  if (askPending) return false;
  return detectorStatus === 'confirmed';
}

// How long the boot effect keeps waiting for the detector to settle,
// recomputed on every poll. Pure and import-free for the same reason as the
// decision above.
//
// THE HAZARD THIS CLOSES, and it is the mirror image of `askPending`. The
// detector transition that PERMITS the send is the same one that raises the
// banner and sets `askPending`, so on an official radio with Ad hoc off the
// nudge is refused for exactly as long as the question is on screen. If the
// wait for a human also ate the send window, that radio would get no help
// at all: the loop would expire at the hard cap having never sent. Hence
// two different rules:
//   - while asking, the window is pushed out but CLIPPED to `hardDeadline`
//     — an unanswered banner must not keep a poll loop alive forever;
//   - the moment the banner clears, a FULL window starts, UNCLIPPED. The
//     hard cap bounds how long the app waits for an answer, never how long
//     it has to act on one.
// The no-reply banner's "Check again" is the way through for a radio that
// only starts listening after the person switches its port to Ad hoc
// (official 2.47+ discards what it was sent while the port was off). It is
// not this nudge, though it sends the same bytes in the same state: '$'
// first, then 't', in pairs unless a status frame answers the first, so a
// press that finds nothing never flips the log this nudge left queued on
// 2.34–2.46 — see ConnectionService.checkSilentRadio.
//
// @param {{
//   nowMs: number,
//   deadline: number,
//   hardDeadline: number,
//   windowMs: number,
//   asking: boolean,
//   wasAsking: boolean,
// }} args
// @returns {number} the deadline to use for this poll
export function nextNudgeDeadline({ nowMs, deadline, hardDeadline, windowMs, asking, wasAsking }) {
  if (asking) return Math.min(hardDeadline, nowMs + windowMs);
  if (wasAsking) return nowMs + windowMs;
  return deadline;
}
