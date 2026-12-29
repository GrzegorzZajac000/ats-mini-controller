// Firmware detector — a pure state machine that decides which firmware
// profile is on the other end of the cable, and whether the app may switch
// to it silently or must ask first.
//
// FOUR OUTCOMES, and the fourth one names nobody:
//   - `auto`         — a status frame, the official memory dump (`$` reply)
//                      or Monster's option dump proved it.
//   - `ask`          — a named suspicion the user must confirm (Berndt).
//   - `ask` official — SILENCE. Nothing came back at all, which on this
//                      hardware overwhelmingly means the official firmware
//                      with its status log off — the state it is in after
//                      EVERY boot (never
//                      persisted, never switched on by Ad hoc alone), so it
//                      is the ordinary case, not a misconfiguration — or,
//                      less often, with Settings → USB Port → Ad hoc still
//                      off. Both are answered by the same 't' nudge
//                      (shouldSendLogToggleOnConnect), which is why this
//                      outcome stays named: it is what permits that send.
//   - `unidentified` — something ANSWERED and no registered fingerprint
//                      matched. A residual bucket with `profileId: null`.
//
// Silence is deliberately NOT folded into `unidentified`. It is the
// factory-default case and the only one the toggleLog nudge exists to
// rescue (see shouldSendLogToggleOnConnect); collapsing the two would make
// every stock radio unidentifiable forever. The two situations are
// distinguished by the decision's `evidence` field — 'silence' versus
// 'unrecognised-reply' — so a consumer never has to infer it.
//
// What `unidentified` replaced was worse than a missing state: an
// unrecognised probe reply used to be asserted as BERNDT, because that was
// the else-branch of a two-way fork. A radio that answers in a format
// nobody knows is now told so, and is paced like the most restrictive
// registered firmware while it stays that way (see firmwareIdentityPacing.js).
//
// PURE BY DESIGN: no timers, no EventBus, no DOM, no React. Every method
// that needs the current time takes it as an explicit argument (`nowMs`).
// The caller (ConnectionService / WireDecoder) owns the clock, decides when
// to call `tick`, and is the only place a real timer exists. This is what
// makes the state machine testable with plain, deterministic numbers — see
// scripts/test-devices.mjs.
//
// `nowMs` is MILLISECONDS ELAPSED SINCE THE CONNECTION STARTED, not a
// wall-clock timestamp — the caller computes `Date.now() - connectedAtMs`
// before calling in. AMBIGUITY_TIMEOUT_MS is compared against this elapsed
// value directly.
//
// official and Monster share a command vocabulary (Monster is a strict
// superset), so switching between them is always safe and silent. Berndt
// shares many of the same characters with meanings that are NOT known
// ('t', 'e', 'o' are tokens in its BLE build's dispatch ladder and nothing
// establishes what their handlers do), so a false positive there does not degrade
// gracefully — it silently remaps the user's keyboard. Berndt is therefore
// NEVER auto-selected; every route to it goes through an explicit
// `confirm()` call from the UI (or a persisted prior confirmation supplied
// at construction).
//
// Relative imports with an explicit `.js` extension: this module is
// reachable from a plain-Node test script (scripts/test-devices.mjs),
// which has no resolver for the `@/` alias. See src/devices/registry.js
// for the established pattern.
import { getDevice, DEVICE_IDS } from '../devices/registry.js';
import {
  BERNDT_MEMORY_ROW_RE,
  BERNDT_ETM_HEADER_RE,
  BERNDT_ETM_ROW_RE,
} from '../devices/atsMini/berndtBuild.js';
import {
  MONSTER_OPTION_DUMP_MARKERS,
  MONSTER_OPTION_DUMP_RES,
} from '../devices/atsMini/AtsMiniMonster.js';

export const DETECTOR_STATUS = Object.freeze({
  UNKNOWN: 'unknown',
  AMBIGUOUS: 'ambiguous',
  CANDIDATE: 'candidate',
  CONFIRMED: 'confirmed',
  // Something answered and nothing matched. Names no profile — see this
  // file's header for why silence is a separate, named outcome instead.
  UNIDENTIFIED: 'unidentified',
});

// Two missed frames of the official firmware's ~2 Hz status stream. Silence
// shorter than this proves nothing — the official firmware's remote control
// is off by default (Settings → USB Port → Ad hoc is not the factory
// setting), so a device that simply hasn't started talking yet must not be
// mistaken for one that never will.
export const AMBIGUITY_TIMEOUT_MS = 4000;

// Two clocks decide when buffered, unmatched output becomes a verdict.
//
// QUIET: a firmware that answers the probe answers in a burst and then stops.
// Once a line has gone this long without a follow-up, the reply is over and
// there is nothing more to match against.
//
// MAX_WAIT: a firmware that chatters continuously in an unknown format never
// goes quiet, so the quiet window alone would never fire. Measured from the
// start of the exchange, never from the LAST line, which is what makes it a
// cap rather than a second quiet window.
export const PROBE_REPLY_QUIET_MS = 1500;
export const PROBE_REPLY_MAX_WAIT_MS = 6000;

// How much of the unmatched output travels with the decision, for the banner
// to show the user. Enough to recognise a format, far too little to be a
// log: the terminal already has all of it.
export const UNIDENTIFIED_SAMPLE_MAX_LINES = 5;
export const UNIDENTIFIED_SAMPLE_MAX_CHARS = 120;

// Re-check of a remembered choice the app cannot re-derive (Berndt). Such a
// choice outlives a firmware change: the official firmware stays silent until
// it gets 't', and 't' is never sent under the Berndt profile (Waldemar,
// 2026-12-03: Berndt confirmed, official 2.35 installed, and the app kept
// talking Berndt). A choice due for a re-check (never checked, or last
// checked more than RECHECK_AFTER_MS ago) on a radio that sends nothing for
// RECHECK_SILENCE_MS yields one 'recheck' decision; the person answers it,
// nothing goes on the wire. A genuine Berndt radio is silent too, so its owner
// answers about once a month (2026-12-03).
//
// A choice made from the silence or unidentified banner ("Actually, this is
// Berndt firmware") is stored WITHOUT a check time, so it is due at once: the
// next silent connection asks again. That banner is the one a stock radio
// with USB Port → Off shows, and the device key is shared by every ATS Mini
// in the browser, so a firm 30-day choice from it locked official radios into
// silence. A choice from a Berndt FINGERPRINT ask
// rests on the radio's own output and keeps its check time.
export const RECHECK_SILENCE_MS = 5000;
export const RECHECK_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * @param {number|undefined} checkedAt - epoch ms of the last check, if any
 * @param {number} nowMs - epoch ms
 * @returns {boolean} true when the remembered choice should be re-checked.
 *   A check time in the future (a clock set back) counts as due.
 */
export function isRecheckDue(checkedAt, nowMs) {
  if (!Number.isFinite(checkedAt)) return true;
  const age = nowMs - checkedAt;
  return age < 0 || age > RECHECK_AFTER_MS;
}

// The only profiles a status frame may confirm AUTOMATICALLY, with no user
// interaction. Deliberately NOT `listDevices()`: once Berndt's own profile
// module is registered (a later task), its `parseStatusLine` must still
// never be able to auto-select it through this path — the whole point of
// this file is that Berndt is confirmed by a human, never by a parser
// matching a line. Hard-coding the safe set here means that stays true
// regardless of what a future berndt.js implements.
const AUTO_SAFE_PROFILE_IDS = [DEVICE_IDS.ATS_MINI_OFFICIAL, DEVICE_IDS.ATS_MINI_MONSTER];

// Passive fingerprints for Berndt output, verified against real capture
// examples:
//   - `RSSI\tSNR` in AM, e.g. "28\t12"
//   - a memory-dump row, e.g. "09,05195,19,2,-977" (slot,freq,band,mode,bfo),
//     whose shape is BERNDT_MEMORY_ROW_RE in berndtBuild.js — imported, not
//     restated here, so the fingerprint and the dump's own spec cannot drift.
// Neither shape can be produced by the official 15-field CSV frame or
// Monster's 18-field one, so there is no ambiguity with rule 2 below.
const BERNDT_RSSI_SNR_RE = /^-?\d+\t-?\d+$/;

// Exported (not just used internally) so WireDecoder can recognise the same
// shape for its own, unrelated purpose — letting a Berndt-fingerprint line
// through its hex-suppression heuristic BEFORE any profile is confirmed, so
// the evidence a user needs to answer "is this a Berndt radio?" is actually
// visible in the terminal when the banner asks (see WireDecoder._ingestText's
// `isHexData` check). Both call sites must agree on what counts as a
// fingerprint, so this is the one definition, not two.
//
// The ETM pair (header and row, both in berndtBuild.js) comes from a real
// byte capture: `?` is that build's "input not recognised" reply, so the ETM
// listing is what the probe reliably draws from it. Without a positive
// fingerprint here a genuine Berndt owner would land in the residual bucket
// instead of on a named ask — and the hex-suppression exemption above is the
// second half of the same fix, since an ETM row is nothing but digits and
// spaces and was being swallowed as hex exactly when the user needed to read
// it.
export function isBerndtFingerprint(line) {
  return BERNDT_RSSI_SNR_RE.test(line)
    || BERNDT_MEMORY_ROW_RE.test(line)
    || BERNDT_ETM_HEADER_RE.test(line)
    || BERNDT_ETM_ROW_RE.test(line);
}

// Monster answers the `?` probe with an options dump; the official firmware
// ignores `?` entirely (its command handler ends in a default branch that
// returns without acting); Berndt answers with its ETM listing — three
// distinguishable outcomes, no side effects on any of them.
//
// The dump's shapes are facts about the Monster build, so they live beside
// it (AtsMiniMonster.js), the same way BERNDT_MEMORY_ROW_RE lives in
// berndtBuild.js. Matching the WHOLE dump and not only its first line is
// what fixes the observed failure: the marker arriving second — or as a
// reply to a later bootstrap write — used to be invisible, and the radio was
// then named Berndt.
export function isMonsterOptionDump(line) {
  if (!line) return false;
  for (const marker of MONSTER_OPTION_DUMP_MARKERS) {
    if (line.includes(marker)) return true;
  }
  for (const re of MONSTER_OPTION_DUMP_RES) {
    if (re.test(line)) return true;
  }
  return false;
}

/**
 * The identity a decision is ABOUT, for de-duplicating repeated decisions.
 * `profileId` is null on an unidentified decision, so a consumer keying on
 * it alone would read "no profile" as "the profile I already dismissed".
 * @param {{type: string, profileId?: string|null}} decision
 * @returns {string}
 */
export function decisionKey(decision) {
  if (decision.type === 'recheck') return 'recheck';
  // The CAT verdict is about the same radio as the silence ask it follows,
  // but it says something new: a user who dismissed "no reply" must still
  // be told the radio is in CAT mode.
  if (decision.profileId && decision.evidence === 'cat') return `${decision.profileId}:cat`;
  return decision.profileId || decision.type;
}

// THE CAT PROBE. Official firmware 2.47 added "CAT TS-2000" (2.47 called it
// TS-480) and "FM-DX" to Settings → USB Port and Bluetooth. In CAT mode the
// radio frames input as Kenwood commands ending in `;` and never sends the
// Ad hoc status stream, so it looks exactly like a radio with the port off.
// After the silence verdict ConnectionService sends CAT_PROBE once:
//   - Ad hoc, every official version: `?` and `;` are unknown commands and
//     draw no reply at all.
//   - CAT: the bytes complete a malformed Kenwood frame
//     (`?;` alone is too short; anything buffered before it is no command
//     name) and the radio answers its error reply `?;`, with no line ending.
// Only a radio that already stayed silent through the probe gets it, so
// Monster (which answers `?`) and Berndt (whose `?` reply is its ETM
// listing) never do.
export const CAT_PROBE = '?;';
// One or more Kenwood error replies and nothing else, as a whole partial
// line (they carry no CR/LF).
export const CAT_ERROR_REPLY_RE = /^(?:\?;)+$/;

/**
 * Create a fresh detector.
 * @param {{persistedProfileId?: string|null, recheck?: boolean}} [opts] - A profile id
 *   confirmed for this exact device on a previous connection (see
 *   ConnectionService's per-device localStorage key). When present, the
 *   detector starts CONFIRMED and every subsequent ingest is a no-op unless
 *   a real status frame from a different safe profile arrives — the banner
 *   is shown once per device, not once per connection. `recheck` (with a
 *   persisted id only) arms the one 'recheck' decision described at
 *   RECHECK_SILENCE_MS.
 * @returns {{
 *   state: {status: string, profileId: string|null},
 *   ingestLine: (line: string, nowMs: number) => (object|null),
 *   ingestProbeReply: (line: string, nowMs: number) => (object|null),
 *   ingestCatReply: () => (object|null),
 *   tick: (nowMs: number) => (object|null),
 *   confirm: (profileId: string) => void,
 *   reset: () => void,
 * }}
 */
export function createFirmwareDetector({ persistedProfileId = null, recheck = false } = {}) {
  let state = persistedProfileId
    ? { status: DETECTOR_STATUS.CONFIRMED, profileId: persistedProfileId }
    : { status: DETECTOR_STATUS.UNKNOWN, profileId: null };

  // When the probe went out, in the same elapsed-ms units as every `nowMs`
  // argument. Null until `tick` sends it. This is the origin of
  // PROBE_REPLY_MAX_WAIT_MS.
  let probeSentAtMs = null;
  // See RECHECK_SILENCE_MS: armed only for a remembered choice, dropped the
  // moment the radio says anything or the question has been asked.
  // Only a choice the app cannot re-derive: an official or Monster radio
  // corrects a stale choice with its first status frame.
  let recheckPending = Boolean(persistedProfileId && recheck && !AUTO_SAFE_PROFILE_IDS.includes(persistedProfileId));
  // The same due choice, still waiting for the radio's own Berndt-shaped
  // output to answer it ('kept', see ingestLine). Outlives recheckPending,
  // which any line at all ends: a stray line first must not lose the answer.
  // Ends with the 'recheck' question, a confirmation or a reset.
  let keptDue = recheckPending;
  // Non-blank lines that matched nothing, capped at
  // UNIDENTIFIED_SAMPLE_MAX_LINES — the evidence a verdict of
  // 'unidentified' rests on, and the sample it ships to the banner.
  let unmatched = [];
  let firstUnmatchedAtMs = null;
  let lastUnmatchedAtMs = null;

  function clearEvidence() {
    probeSentAtMs = null;
    unmatched = [];
    firstUnmatchedAtMs = null;
    lastUnmatchedAtMs = null;
  }

  // Rule 2: a line accepted by any SAFE profile's parseStatusLine — or
  // recognised as Monster's option dump — confirms that profile with type
  // 'auto'. Applied first in every state (including CONFIRMED, which is what
  // lets Monster and official swap back and forth silently — see
  // WireDecoder's integration comment) — deciding evidence always wins over a
  // lingering suspicion, and over a residual verdict.
  //
  // The option dump used to be checked only against the FIRST line of a
  // probe reply. Checking it here instead means it is recognised wherever it
  // turns up: second line of the reply, an answer to a later bootstrap
  // write, or after the detector had already given up. That is the whole fix
  // for the radio that dumped its options and was called Berndt.
  function tryConfirmAuto(line) {
    for (const id of AUTO_SAFE_PROFILE_IDS) {
      const device = getDevice(id);
      if (device.parseStatusLine(line)) {
        state = { status: DETECTOR_STATUS.CONFIRMED, profileId: device.id };
        clearEvidence();
        return { type: 'auto', profileId: device.id, reason: `${device.id} status frame observed` };
      }
    }
    if (isMonsterOptionDump(line)) {
      state = { status: DETECTOR_STATUS.CONFIRMED, profileId: DEVICE_IDS.ATS_MINI_MONSTER };
      clearEvidence();
      return {
        type: 'auto',
        profileId: DEVICE_IDS.ATS_MINI_MONSTER,
        reason: 'output contained the Monster options dump',
      };
    }
    // The memory dump (`#NN,BAND,hz,MODE`, the reply to `$`) is the one
    // line an official radio reliably sends BEFORE its status log is on —
    // and the log is off after every boot. Reproduced on hardware
    // (2026-09-15, stock 2.35): the connect-time `$` drew this dump, nothing
    // here matched it, and two ticks later a stock radio was declared
    // 'unidentified' and paced like Berndt. It is positive evidence for the
    // official/Monster family (Berndt's own dump has no '#' and a different
    // column layout — BERNDT_MEMORY_ROW_RE), so it confirms like a frame.
    //
    // Only the FAMILY, though: official and Monster share the format, so
    // the line is read through the safe profiles' own classifyLine and
    // names the first one that claims it (official), and it is skipped
    // entirely while a safe profile is already CONFIRMED — otherwise a
    // Monster session, proved by its 18-field frame, would flip to official
    // on its own `$` reply and back on the next frame, forever. Under a
    // safe confirmation the dump is consistent evidence and no decision.
    if (!isConfirmedSafe()) {
      for (const id of AUTO_SAFE_PROFILE_IDS) {
        const device = getDevice(id);
        if (device.classifyLine(line)?.kind === 'memory') {
          state = { status: DETECTOR_STATUS.CONFIRMED, profileId: device.id };
          clearEvidence();
          return { type: 'auto', profileId: device.id, reason: `${device.id} memory dump line observed` };
        }
      }
    }
    return null;
  }

  function isConfirmedSafe() {
    return state.status === DETECTOR_STATUS.CONFIRMED
      && AUTO_SAFE_PROFILE_IDS.includes(state.profileId);
  }

  // Buffer one line of output that matched nothing. Returns null: an
  // unmatched line is never a decision by itself — only the two clocks in
  // `tick` turn a buffer into a verdict, which is what keeps a single stray
  // line from accusing the radio of being unidentifiable.
  //
  // Blank lines never get here (both callers filter them), so silence keeps
  // meaning silence — Berndt's `?` reply opens with one.
  function recordUnmatched(line, nowMs) {
    if (firstUnmatchedAtMs === null) firstUnmatchedAtMs = nowMs;
    lastUnmatchedAtMs = nowMs;
    if (unmatched.length < UNIDENTIFIED_SAMPLE_MAX_LINES) {
      unmatched.push(line.trim().slice(0, UNIDENTIFIED_SAMPLE_MAX_CHARS));
    }
    return null;
  }

  // Which states may collect evidence at all. CONFIRMED never does — an
  // identity that was proved, confirmed by a human or persisted must not be
  // downgradeable to "unknown" by unrecognised noise; its only re-arm stays
  // the Berndt-fingerprint mismatch, which produces an ask. A Berndt
  // CANDIDATE never does either: the user already has a named question on
  // screen, and burying it under a residual verdict would lose the answer.
  function collectsEvidence() {
    if (state.status === DETECTOR_STATUS.UNKNOWN) return true;
    if (state.status === DETECTOR_STATUS.AMBIGUOUS) return true;
    return state.status === DETECTOR_STATUS.CANDIDATE
      && state.profileId === DEVICE_IDS.ATS_MINI_OFFICIAL;
  }

  function ingestLine(line, nowMs) {
    if (line && line.trim()) recheckPending = false;
    // Rule 1: once CONFIRMED on official or Monster, a matching frame from
    // the safe set is checked FIRST and always wins — this is what lets
    // official and Monster swap back and forth silently forever, with no
    // re-arming needed in that direction.
    //
    // CONFIRMED must not be a one-way door past this point — silence and a
    // Berndt fingerprint must not both be ignored for good. Treating
    // CONFIRMED as permanent is only safe under the assumption that
    // "confirmed" identifies a physical device, which Web Serial cannot
    // provide (see UsbSerialTransport.getDeviceKey's own comment: the key is
    // vendor+product id, shared by every board of the same revision).
    // Failure mode otherwise: radio A (official) is detected and confirmed;
    // radio B (Berndt) is connected later; the app sends official's
    // characters (t/e/o) to B forever, because CONFIRMED never looks at
    // Berndt's fingerprint again. Checking it here — still only ever producing an
    // 'ask', never an automatic switch — lets a mismatched radio correct
    // itself instead of being locked out. Ordinary official/Monster traffic
    // is unaffected: the design's own claim (see BERNDT_RSSI_SNR_RE /
    // BERNDT_MEMORY_DUMP_RE above) is that neither shape can be produced by
    // either frame format, so this never fires for a genuine confirmed
    // session behaving normally.
    if (state.status === DETECTOR_STATUS.CONFIRMED) {
      const confirmed = tryConfirmAuto(line);
      if (confirmed) return confirmed;
      // Only a MISMATCH re-arms: a session already confirmed as Berndt
      // seeing more Berndt-shaped traffic is consistent, ordinary evidence,
      // not a reason to ask again.
      if (state.profileId !== DEVICE_IDS.ATS_MINI_BERNDT && isBerndtFingerprint(line)) {
        state = { status: DETECTOR_STATUS.CANDIDATE, profileId: DEVICE_IDS.ATS_MINI_BERNDT };
        return {
          type: 'ask',
          profileId: DEVICE_IDS.ATS_MINI_BERNDT,
          evidence: 'fingerprint',
          reason: 'a confirmed profile\'s traffic now matches a Berndt fingerprint — re-confirm before continuing',
        };
      }
      // A remembered Berndt choice due for a re-check, answered by the
      // radio itself: Berndt-shaped output is the evidence the re-check asks
      // for, so no question follows. Reported once ('kept'), so the app can
      // tell "still Berndt" from "said nothing yet" (the analytics wait for
      // one or the other, ConnectionService.connect). Nothing is stored.
      if (keptDue && state.profileId === DEVICE_IDS.ATS_MINI_BERNDT && isBerndtFingerprint(line)) {
        keptDue = false;
        return {
          type: 'kept',
          profileId: state.profileId,
          evidence: 'fingerprint',
          reason: 'the remembered firmware\'s own output answered the re-check',
        };
      }
      return null;
    }

    const confirmed = tryConfirmAuto(line);
    if (confirmed) return confirmed;

    // Rule 3: give the official stream a chance to simply not have arrived
    // yet (remote control may still be off, or the frame is a beat late).
    if (nowMs < AMBIGUITY_TIMEOUT_MS) return null;

    // Rule 4: past the timeout, a recognizable Berndt fingerprint asks the
    // user — it never confirms on its own.
    if (isBerndtFingerprint(line)) {
      state = { status: DETECTOR_STATUS.CANDIDATE, profileId: DEVICE_IDS.ATS_MINI_BERNDT };
      clearEvidence();
      return {
        type: 'ask',
        profileId: DEVICE_IDS.ATS_MINI_BERNDT,
        evidence: 'fingerprint',
        reason: 'line matches a Berndt fingerprint (RSSI/SNR pair, memory-slot dump or ETM listing)',
      };
    }

    // Rule 7: the radio is talking and nothing here knows the format. Not a
    // decision yet — `tick` turns a buffer into a verdict.
    if (collectsEvidence() && line.trim()) return recordUnmatched(line, nowMs);

    return null;
  }

  // Rule 6 (reply half): only meaningful while AMBIGUOUS, i.e. after a
  // probe was actually sent (see `tick`). A blank/whitespace-only reply is
  // not a reply at all — that case is `tick`'s "still no reply" path below,
  // not this one.
  //
  // The AMBIGUOUS/probe-reply slot is a WIRE-TIMING heuristic the caller
  // uses to decide which detector method to call next — it is not a
  // guarantee that the next line really is the probe's reply. An ordinary
  // user finishing a settings-menu change (e.g. enabling Ad hoc) routinely
  // takes longer than AMBIGUITY_TIMEOUT_MS, so a genuine official/Monster
  // status frame can perfectly well land in this slot. Rule 2 is tried
  // FIRST here too — exactly as `ingestLine` already does — so a real
  // status frame is recognised for what it is rather than judged against
  // fingerprints it was never going to match.
  function ingestProbeReply(line, nowMs) {
    if (state.status !== DETECTOR_STATUS.AMBIGUOUS) return null;
    if (!line || !line.trim()) return null;

    const confirmed = tryConfirmAuto(line);
    if (confirmed) return confirmed;

    if (isBerndtFingerprint(line)) {
      state = { status: DETECTOR_STATUS.CANDIDATE, profileId: DEVICE_IDS.ATS_MINI_BERNDT };
      clearEvidence();
      return {
        type: 'ask',
        profileId: DEVICE_IDS.ATS_MINI_BERNDT,
        evidence: 'fingerprint',
        reason: 'probe reply matches a Berndt fingerprint (ETM listing, memory-slot dump or RSSI/SNR pair)',
      };
    }

    // What used to be `else -> Berndt`. A reply nobody recognises is now
    // evidence toward a verdict that names nobody: this branch is reached by
    // every firmware the app has never seen, and asserting the one obscure
    // build it happens to know about was a guess dressed as a finding.
    return recordUnmatched(line, nowMs);
  }

  // The CAT probe's answer (see CAT_PROBE). Only meaningful after the silence
  // verdict: anywhere else a stray `?;` proves nothing. The state stays a
  // CANDIDATE official — CAT mode IS the official firmware — so everything
  // keyed on that (the 't' nudge, pacing) is unchanged; only the banner's
  // message gets sharper. Reported once per connection.
  let catReported = false;
  function ingestCatReply() {
    recheckPending = false;
    if (catReported) return null;
    if (state.status !== DETECTOR_STATUS.CANDIDATE || state.profileId !== DEVICE_IDS.ATS_MINI_OFFICIAL) return null;
    catReported = true;
    return {
      type: 'ask',
      profileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
      evidence: 'cat',
      reason: 'the radio answered the CAT probe with a Kenwood error reply: its port is set to CAT TS-2000, not Ad hoc',
    };
  }

  // Rule 5 / rule 6 (silence half). No line argument: this is what the
  // caller invokes on its own timer when nothing has arrived at all.
  function tick(nowMs) {
    if (recheckPending && state.status === DETECTOR_STATUS.CONFIRMED) {
      if (nowMs < RECHECK_SILENCE_MS) return null;
      recheckPending = false;
      keptDue = false;
      return {
        type: 'recheck',
        profileId: state.profileId,
        reason: 'a remembered choice due for a re-check, and the radio has sent nothing — it may run other firmware now',
      };
    }
    if (state.status === DETECTOR_STATUS.UNKNOWN) {
      if (nowMs < AMBIGUITY_TIMEOUT_MS) return null;
      state = { status: DETECTOR_STATUS.AMBIGUOUS, profileId: null };
      probeSentAtMs = nowMs;
      return {
        type: 'probe',
        reason: 'no status frame observed within the ambiguity window; sending the probe character',
      };
    }

    // The verdict for output that arrived and matched nothing. Placed AFTER
    // the probe branch on purpose: a probe costs nothing and may still draw
    // the Monster dump, so an UNKNOWN state with evidence already buffered
    // still probes first and settles on the next tick.
    //
    // Whichever clock comes first ends it. Quiet means the burst is over;
    // the cap means a firmware that never stops talking still gets an
    // answer.
    //
    // The cap runs from whichever came LAST — the probe going out, or the
    // first unmatched line. Anchoring it to the probe alone would expire
    // before output that starts well after the probe (a line arriving after
    // the silence verdict, say) has finished its first burst, cutting the
    // sample down to one line on the next tick.
    if (unmatched.length > 0 && collectsEvidence()) {
      const capOriginMs = Math.max(probeSentAtMs ?? firstUnmatchedAtMs, firstUnmatchedAtMs);
      const quietDueMs = lastUnmatchedAtMs + PROBE_REPLY_QUIET_MS;
      const capDueMs = capOriginMs + PROBE_REPLY_MAX_WAIT_MS;
      if (nowMs < Math.min(quietDueMs, capDueMs)) return null;
      state = { status: DETECTOR_STATUS.UNIDENTIFIED, profileId: null };
      const sample = unmatched;
      clearEvidence();
      return {
        type: 'unidentified',
        profileId: null,
        evidence: 'unrecognised-reply',
        sample,
        reason: 'reply matched no registered fingerprint',
      };
    }

    if (state.status === DETECTOR_STATUS.AMBIGUOUS) {
      // The only way to be AMBIGUOUS is that a probe was already sent (the
      // branch above). A second tick reaching this state — rather than a
      // reply via ingestProbeReply — means nothing came back at all. Per
      // the design's ambiguity rule, silence is far likelier to mean the
      // OFFICIAL firmware — with its status log off (the state after every
      // boot) or with remote control still switched off — than Berndt.
      // Telling a stock-firmware user they are running an obscure German
      // firmware is the worse failure, so this names official, not Berndt.
      state = { status: DETECTOR_STATUS.CANDIDATE, profileId: DEVICE_IDS.ATS_MINI_OFFICIAL };
      return {
        type: 'ask',
        profileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
        evidence: 'silence',
        reason: 'no reply to the probe — the official firmware stays silent while its status log is off (the default after every boot) or until Settings → USB Port → Ad hoc is enabled',
      };
    }

    // CANDIDATE / CONFIRMED / UNIDENTIFIED: nothing left for a bare tick to
    // decide. Each already produced its decision once; repeating it on every
    // tick would just spam the banner, and UNIDENTIFIED in particular must
    // not re-probe — the probe was already answered, just not in a language
    // anyone here reads. The user's action (confirm) or a genuine status
    // frame / option dump (via ingestLine) is what moves state next.
    return null;
  }

  function confirm(profileId) {
    state = { status: DETECTOR_STATUS.CONFIRMED, profileId };
    recheckPending = false;
    keptDue = false;
    clearEvidence();
  }

  function reset() {
    state = { status: DETECTOR_STATUS.UNKNOWN, profileId: null };
    recheckPending = false;
    keptDue = false;
    catReported = false;
    clearEvidence();
  }

  return {
    get state() {
      return state;
    },
    get recheckPending() {
      return recheckPending;
    },
    ingestLine,
    ingestProbeReply,
    ingestCatReply,
    tick,
    confirm,
    reset,
  };
}
