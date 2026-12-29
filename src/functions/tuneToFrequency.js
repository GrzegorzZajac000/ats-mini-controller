// Relative imports with an explicit `.js` extension, not the `@/` alias:
// this module (and everything it imports) must resolve under plain Node, so
// that a real, observable-wire-output test for sparse-status profiles'
// fallback cascade can exercise it from a plain-Node test script
// (scripts/test-devices.mjs), which has no resolver for `@/` — see
// src/devices/registry.js for the established pattern. `@/` still works
// fine for every OTHER (bundled) caller of this file — only THIS file's own
// import statements are affected.
import eventBus from '../class/EventBus.js';
import config from '../const/config.js';
import { isRingMode, modeRoute } from '../const/modes.js';
import { hasCwMode, hasExtraBands } from '../const/radioTraits.js';
import { getStepTable } from '../const/scanParams.js';
import { BAND_ORDER, bandHasMode, findBandForFrequency, findBandOrderIndex, getBandRange, getBandRoute, formatFrequency, formatFrequencyForMode, quantizeFreqForMode, getValidRangeMessage, MAX_BAND_HOPS, toDeviceBandName } from '../const/bands.js';
import { getDevice, DEFAULT_DEVICE_ID } from '../devices/registry.js';
import { t } from '../i18n/t.js';

const { cmdDelayMs: CMD_DELAY_MS, bandSwitchDelayMs: BAND_SWITCH_DELAY_MS, modeSwitchDelayMs: MODE_SWITCH_DELAY_MS, statusTimeoutMs: STATUS_TIMEOUT_MS, stepNavDelayMs: STEP_NAV_DELAY_MS, stepNavSettleMs: STEP_NAV_SETTLE_MS, fineTuneDelayMs: FINE_TUNE_DELAY_MS, maxFineSteps: MAX_FINE_STEPS, stabilizeTimeoutMs: STABILIZE_TIMEOUT_MS, stabilizeStatusTimeoutMs: STABILIZE_STATUS_TIMEOUT_MS } = config.tuning;

const encoder = new TextEncoder();

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Whether the band a status frame shows can hold `targetHz`. On the radio
 * F<hz> is current-band-only (the radio answers "Frequency is
 * out of range for the current band") and the encoder wraps at the band's
 * edges, so from a band that cannot
 * hold the target only a band change gets there. No band in the frame (a
 * sparse firmware) or one this table does not know: true, nothing to go on.
 */
const bandHolds = (status, targetHz, firmwareType) => {
  if (!status?.bandName) return true;
  const idx = findBandOrderIndex(status.bandName, status.frequencyHz);
  const range = idx < 0 ? null : getBandRange(BAND_ORDER[idx].key, firmwareType);
  return !range || (targetHz >= range.min && targetHz <= range.max);
};

const sendChar = async (char, serial) => {
  if (!serial.writer) throw new Error(t('tuning.writerUnavailable'));
  await serial.writer.write(encoder.encode(char));
};

/**
 * Wait for a status frame matching the target frequency, or fall through
 * after timeoutMs returning the last observed status. Used by the v2.34+
 * `F<hz>\r` fast path which lands in one shot rather than 3-stable-reads.
 */
const waitForFrequencyMatch = async (targetFreqHz, timeoutMs, canLand = () => true, wrongMode = () => false, capturing = () => false) => {
  const start = Date.now();
  let lastStatus = null;
  let modeMisses = 0;
  let sawCapture = false;
  // A screenshot capture silences the status frames (a hex or BLE capture for
  // seconds): silence during one says nothing about F, so the wait runs on
  // until the capture ends, up to its own watchdog.
  const limit = () => (capturing() ? Math.max(timeoutMs, config.screenshot.watchdogMs) : timeoutMs);
  while (Date.now() - start < limit()) {
    if (capturing()) sawCapture = true;
    const remaining = limit() - (Date.now() - start);
    try {
      const status = await waitForStatus(Math.min(2000, remaining));
      lastStatus = status;
      // F never changes the band: on one that cannot hold the target the
      // radio refused it ("out of range for the current band"), and waiting
      // longer only delays the re-plan.
      if (status.frequencyHz === targetFreqHz || !canLand(status)) return status;
      // A mode that is not the wanted one while F has not landed: F went in
      // the other mode's units, or a mode press was lost. Two frames in a row,
      // so one in flight from before the last mode press cannot end the wait.
      modeMisses = wrongMode(status) ? modeMisses + 1 : 0;
      if (modeMisses >= 2) return status;
    } catch {
      if (capturing()) { sawCapture = true; continue; }
      break;
    }
  }
  if (lastStatus) return lastStatus;
  const err = new Error(t('tuning.noStatusAfterFastTune'));
  err.duringCapture = sawCapture || capturing();
  throw err;
};

const waitForStatus = (timeoutMs = STATUS_TIMEOUT_MS) => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      eventBus.off('serialLog', handler);
      reject(new Error('Timeout waiting for device status'));
    }, timeoutMs);
    const handler = data => {
      clearTimeout(timer);
      eventBus.off('serialLog', handler);
      resolve(data);
    };
    eventBus.on('serialLog', handler);
  });
};

const findStepIndex = (table, label) => {
  const idx = table.findIndex(s => s.label === label);
  return idx >= 0 ? idx : 0;
};

// ── Helpers ────────────────────────────────────────────────────────

/**
 * Wait until device frequency stabilizes (3 consecutive identical readings).
 */
const waitForStabilize = async (timeoutMs = STABILIZE_TIMEOUT_MS) => {
  let lastFreq = null;
  let stableCount = 0;
  let lastStatus = null;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    try {
      const status = await waitForStatus(STABILIZE_STATUS_TIMEOUT_MS);
      lastStatus = status;
      if (lastFreq !== null && status.frequencyHz === lastFreq) {
        stableCount++;
        if (stableCount >= 2) return status;
      } else {
        stableCount = 0;
      }
      lastFreq = status.frequencyHz;
    } catch {
      if (stableCount > 0 && lastStatus) return lastStatus;
      break;
    }
  }
  if (lastStatus) return lastStatus;
  throw new Error(t('tuning.noStatusStabilize'));
};

/**
 * Navigate from one step index to another using shortest path through the
 * circular step list. Deterministic — no status reads needed.
 */
const navigateStep = async (tableLen, currentIdx, targetIdx, serial, abortRef, profile) => {
  if (currentIdx === targetIdx) return;

  const n = tableLen;
  const fwd = (targetIdx - currentIdx + n) % n;
  const bwd = (currentIdx - targetIdx + n) % n;
  const useFwd = fwd <= bwd;
  const count = useFwd ? fwd : bwd;
  const cmd = useFwd ? profile.commands.nextStep : profile.commands.previousStep;

  for (let i = 0; i < count; i++) {
    if (abortRef?.current) throw new Error(t('tuning.tuningCancelled'));
    await sendChar(cmd, serial);
    await delay(STEP_NAV_DELAY_MS);
  }
  // Wait for last step change to register
  await delay(STEP_NAV_SETTLE_MS);
};

/**
 * Send exactly N tune commands with abort check between each.
 */
const sendTuneCommands = async (count, char, serial, abortRef) => {
  let sent = 0;
  for (let i = 0; i < count; i++) {
    if (abortRef?.current) throw new Error(t('tuning.tuningCancelled'));
    await sendChar(char, serial);
    sent++;
    await delay(CMD_DELAY_MS);
  }
  return sent;
};

/**
 * Fine-tune one step at a time with status feedback after each.
 * Zero buffering, instant cancel.
 */
const fineTuneWithFeedback = async (targetFreqHz, serial, abortRef, onLog, profile, maxSteps = MAX_FINE_STEPS) => {
  let sent = 0;

  for (let i = 0; i < Math.min(MAX_FINE_STEPS, maxSteps); i++) {
    if (abortRef?.current) throw new Error(t('tuning.tuningCancelled'));

    let status;
    try { status = await waitForStatus(2000); } catch { continue; }
    const currentHz = status.frequencyHz;

    if (currentHz === targetFreqHz) return { frequencyHz: currentHz, sent };

    const dir = targetFreqHz > currentHz ? profile.commands.right : profile.commands.left;
    await sendChar(dir, serial);
    sent++;
    await delay(FINE_TUNE_DELAY_MS);

    try {
      status = await waitForStatus(2000);
      const newHz = status.frequencyHz;
      if (newHz === targetFreqHz) return { frequencyHz: newHz, sent };
      // Overshot — step too large for the remaining gap
      if (dir === profile.commands.right && newHz > targetFreqHz) {
        onLog(t('tuning.logOvershoot', { freq: formatFrequency(newHz) }));
        return { frequencyHz: newHz, sent };
      }
      if (dir === profile.commands.left && newHz < targetFreqHz) {
        onLog(t('tuning.logOvershoot', { freq: formatFrequency(newHz) }));
        return { frequencyHz: newHz, sent };
      }
    } catch { /* continue */ }
  }

  try {
    const status = await waitForStatus(2000);
    return { frequencyHz: status.frequencyHz, sent };
  } catch {
    return { frequencyHz: null, sent };
  }
};

/**
 * Switch bands using deterministic shortest-path routing.
 * @param {number} fromBandIdx - Index of current band in BAND_ORDER
 * @param {number} toBandIdx - Index of target band in BAND_ORDER
 */
export const switchBandByIndex = async (fromBandIdx, toBandIdx, serial, abortRef, onLog, profile) => {
  let at = fromBandIdx;
  let status;
  for (let hop = 0; hop < MAX_BAND_HOPS; hop++) {
    // The short way round first, unless this radio is known to have bands past
    // the end of the official list; a correction never wraps.
    const route = getBandRoute(at, toBandIdx, { direct: hop > 0 || hasExtraBands() });
    if (route.count === 0) return status;

    const cmd = route.dir === 'next' ? profile.commands.nextBand : profile.commands.previousBand;
    const arrow = route.dir === 'next' ? '→' : '←';
    onLog(t('tuning.logBandSteps', { count: route.count, arrow }));

    for (let i = 0; i < route.count; i++) {
      if (abortRef?.current) throw new Error(t('tuning.tuningCancelled'));
      await sendChar(cmd, serial);
      await delay(BAND_SWITCH_DELAY_MS);
    }

    // Verify we landed on the right band
    const before = status?.bandName;
    status = await waitForStabilize(5000);
    onLog(t('tuning.logSwitchedToBand', { band: status.bandName }));
    if (!status.bandName) return status;
    const landed = findBandOrderIndex(status.bandName, status.frequencyHz);
    // The presses moved nothing: more of them will not either.
    if (landed === at && (landed >= 0 || status.bandName === before)) return status;
    at = landed;
  }
  return status;
};

/**
 * Drive the device mode to `targetMode` using the relative M/m commands.
 *
 * The firmware has no absolute "set mode" command, and recalling a memory
 * slot over the remote protocol therefore does NOT restore its stored mode
 * (G8PTN observation #5). We replicate the device's own memory recall by
 * cycling doMode() along modeRoute() (src/const/modes.js). FM is
 * skipped: on the FM band the mode is locked, and a non-FM band can never
 * reach FM via M/m — so any FM target (or FM start) is a no-op here.
 *
 * Must run AFTER the band switch (which resets mode to the band's stored
 * mode) and BEFORE the F command (doMode resets the step default and would
 * round away the SSB sub-kHz/BFO digits otherwise).
 *
 * @returns {boolean} true if any M/m command was actually sent.
 */
const setModeByCycling = async (currentMode, targetMode, serial, abortRef, onLog, profile) => {
  if (!targetMode || targetMode === currentMode) return false;
  const { dir, count } = modeRoute(currentMode, targetMode);
  // Either side is FM (or unknown) → cannot/needn't cycle.
  if (!count) return false;
  const useFwd = dir === 'next';
  const cmd = useFwd ? profile.commands.nextMode : profile.commands.previousMode;

  onLog(t('tuning.logModeCycle', { from: currentMode, to: targetMode, count, cmd: useFwd ? 'M' : 'm' }));
  for (let i = 0; i < count; i++) {
    if (abortRef?.current) throw new Error(t('tuning.tuningCancelled'));
    await sendChar(cmd, serial);
    await delay(MODE_SWITCH_DELAY_MS);
  }
  return true;
};

// ── Fast tuning engine (firmware 2.34+) ────────────────────────────

/**
 * Set the radio to an exact Hz value in one wire transaction using the
 * active profile's absolute-frequency command (official's `F<hz>\r` from
 * firmware 2.34, or a different firmware's own format — see
 * `profile.buildTune`). Requires the device to be on a band that contains
 * targetFreqHz already — the caller handles band switching before invoking
 * this. In SSB modes the firmware lifts the sub-kHz digits into the BFO
 * automatically, so our combined `freqHz = kHz*1000 + bfo` representation
 * round-trips cleanly.
 *
 * `currentFreqHz` is supplied by the caller (already known from React
 * state) so we skip the initial `waitForStabilize` — that would block
 * for seconds whenever remote logging happens to be off, defeating the
 * whole point of the fast path.
 *
 * The wire payload comes verbatim from `profile.buildTune(freqHz, mode)` —
 * never append or strip a terminator here. Official's return value already
 * carries its own `\r`; a different profile's may deliberately carry none
 * (e.g. Monster reads the integer directly with no terminator at all).
 */
const fastTuneFrequency = async (targetFreqHz, currentFreqHz, serial, abortRef, onLog, profile, mode, canLand = () => true, wrongMode = () => false) => {
  const capturing = () => !!serial?.screenshotMode;
  // "Already there" by the caller's status is a claim about a frame that can
  // predate a press the app has already written (Next band just before this
  // tune), or that is missing altogether (an auto-capture silences the
  // frames), so F is sent anyway: a radio that is there takes it as a no-op,
  // one that is not lands or refuses it, and a refusal leads into the re-plan.
  const claimedThere = currentFreqHz === targetFreqHz;
  if (abortRef?.current) throw new Error(t('tuning.tuningCancelled'));

  const payload = profile.buildTune(targetFreqHz, mode);
  if (!payload) {
    // A profile refuses to build a payload for this (freq, mode) pair —
    // e.g. berndt.js's buildTune returns null for an unresolved mode
    // rather than guessing a divisor (see its own header comment).
    // tuneToFrequency's main function already refuses BEFORE reaching here
    // for the ordinary case this covers (a sparse-status profile with no
    // known mode) — this is the backstop for any other path that still
    // reaches this point with a mode the active profile cannot express.
    // Without this check, `payload` is `null` and the very next line's
    // `.replace('\r', ...)` throws a raw `Cannot read properties of null`
    // — a real crash, not a clean refusal, and the caller's error message
    // would be that TypeError text instead of something the user can act
    // on.
    throw new Error(t('tuning.cannotBuildTune'));
  }
  // Every terminator the payload carries, not just a CR: a profile may end
  // its tune payload with LF, and a raw newline in the terminal log breaks
  // the line in two.
  onLog(t('tuning.logFastTune', { payload: payload.replace(/[\r\n]/g, '⏎') }));
  await sendChar(payload, serial);

  // Best-effort verification. If status frames are streaming we'll see the
  // new frequency within a couple of seconds; if not (remote logging off),
  // trust the F command — the firmware rejects out-of-band/invalid values
  // before they can land, so silence here means it took.
  try {
    let status = await waitForFrequencyMatch(targetFreqHz, 4000, canLand, wrongMode, capturing);
    // The frame that matched can be one the radio printed before it carried
    // out the presses that came ahead of this F (the firmware prints the
    // status before it reads the pass's commands): when the plan claimed the
    // radio was already there, one more frame confirms.
    if (claimedThere && status.frequencyHz === targetFreqHz && canLand(status)) {
      try { status = await waitForStatus(1500); } catch { /* no further frame: keep it */ }
    }
    onLog(t('tuning.logFastTuneDone', { freq: formatFrequency(status.frequencyHz) }));
    return { frequencyHz: status.frequencyHz, commandsSent: 1, status };
  } catch (err) {
    // No frame at all. Without a capture that is the ordinary "remote
    // logging is off": trust F. Silence that lasted through a capture is not
    // that (frames were streaming): nothing says where the radio is.
    if (err.duringCapture) {
      onLog(t('tuning.logFastTuneNoFeedback', { freq: targetFreqHz }));
      return { frequencyHz: null, commandsSent: 1, status: null, unverifiable: true };
    }
    onLog(t('tuning.logFastTuneNoFeedback', { freq: targetFreqHz }));
    return { frequencyHz: targetFreqHz, commandsSent: 1, status: null };
  }
};

// ── Main tuning engine ─────────────────────────────────────────────

/**
 * Cascading frequency tuning — walks through step sizes from largest to
 * smallest using Math.round at each level. Any overshoot is corrected by
 * the next smaller step. Finishes with one-by-one feedback on the smallest.
 *
 * Example: 89.0 → 88.1 MHz with FM steps [10k, 50k, 100k, 200k, 1M]
 *   1M:   round(0.9/1)   = 1 step ↓  → 88.0 MHz
 *   200k: round(0.1/0.2) = 1 step ↑  → 88.2 MHz
 *   100k: round(0.1/0.1) = 1 step ↓  → 88.1 MHz ✓  (3 commands total)
 */
const tuneFrequency = async (targetFreqHz, serial, abortRef, onLog, onProgress, profile, planOk = () => true) => {
  // Read current state
  let status = await waitForStabilize(5000);
  let currentHz = status.frequencyHz;
  const mode = status.mode;
  let totalSent = 0;

  // The radio is not where the plan assumed (another band that cannot hold the
  // target, or another mode): the encoder cascade would wrap at the band's
  // edges and never arrive. Hand the frame back so the caller can re-plan.
  if (!planOk(status)) return { frequencyHz: currentHz, commandsSent: 0, status, replan: true };

  if (currentHz === targetFreqHz) return { frequencyHz: currentHz, commandsSent: 0, status };

  // Get step table for current mode
  const table = getStepTable(mode);

  // Hard cap on encoder presses for this whole cascade, from the planned
  // distance. Pressing only the smallest step would take |delta| / smallest
  // presses, and every larger level covers more ground per press, so a
  // cascade that converges stays well under 1x that; 2x plus a 20-press
  // margin can never cut one short. A cascade that does not converge (the
  // encoder wraps at the band's edges, a press is dropped, the radio is
  // somewhere the plan did not expect) hits the cap and ends as a failure
  // instead of turning the dial for minutes (3000 presses were measured).
  const pressCap = Math.ceil(Math.abs(targetFreqHz - currentHz) / table[0].hz) * 2 + 20;
  let capped = false;
  let stepIdx = findStepIndex(table, status.stepIdx);

  onLog(t('tuning.logModeSteps', { mode, steps: table.map(s => s.label).join(', ') }));

  // Cascade from largest to smallest step
  const stepsDesc = [...table].reverse(); // largest first

  for (const step of stepsDesc) {
    if (abortRef?.current) throw new Error(t('tuning.tuningCancelled'));
    if (currentHz === targetFreqHz) break;

    const signedDist = targetFreqHz - currentHz;
    const numSteps = Math.round(Math.abs(signedDist) / step.hz);
    if (numSteps === 0) continue;
    if (totalSent + numSteps > pressCap) { capped = true; break; }

    // Navigate to this step size
    const targetStepIdx = table.indexOf(step);
    await navigateStep(table.length, stepIdx, targetStepIdx, serial, abortRef, profile);
    stepIdx = targetStepIdx;

    const dir = signedDist > 0 ? profile.commands.right : profile.commands.left;
    onLog(t('tuning.logStepMove', { label: step.label, count: numSteps, arrow: signedDist > 0 ? '↑' : '↓' }));

    totalSent += await sendTuneCommands(numSteps, dir, serial, abortRef);

    // Wait for device to process all commands
    status = await waitForStabilize(Math.max(5000, numSteps * 500));
    currentHz = status.frequencyHz;
    onProgress?.(totalSent, currentHz, targetFreqHz);
    onLog(t('tuning.logStepArrived', { freq: formatFrequency(currentHz) }));
  }

  // Final fallback — one-by-one with smallest step
  if (currentHz !== targetFreqHz && !capped && totalSent < pressCap) {
    const smallestIdx = 0; // table is ascending, 0 = smallest
    await navigateStep(table.length, stepIdx, smallestIdx, serial, abortRef, profile);

    onLog(t('tuning.logFinalAdjust', { label: table[0].label }));
    const fine = await fineTuneWithFeedback(targetFreqHz, serial, abortRef, onLog, profile, pressCap - totalSent);
    totalSent += fine.sent;
    capped = totalSent >= pressCap && fine.frequencyHz !== targetFreqHz;
    currentHz = fine.frequencyHz || currentHz;
    onProgress?.(totalSent, currentHz, targetFreqHz);
  }

  if (capped || (currentHz !== targetFreqHz && totalSent >= pressCap)) {
    onLog(t('tuning.logCascadeCapped', { count: totalSent, freq: formatFrequency(currentHz) }));
    return { frequencyHz: currentHz, commandsSent: totalSent, status, capped: true };
  }
  onLog(t('tuning.logTuneDone', { freq: formatFrequency(currentHz), count: totalSent }));
  return { frequencyHz: currentHz, commandsSent: totalSent, status };
};

/**
 * Main entry point. Validates, switches band if needed, then tunes.
 */
const tuneToFrequency = async (targetFreqHz, serial, options = {}) => {
  const {
    currentBand, currentFreqHz, currentMode, targetMode: requestedMode = null,
    // `firmwareType` is still used below (findBandForFrequency/getBandRange
    // gate a handful of official-only band ranges on it) but MUST NOT decide
    // the fast-path anymore — see `profile` below.
    firmwareType,
    // The active firmware profile and the version it last reported. The
    // fast-path decision comes from THIS profile's resolved capabilities,
    // not from the version-tag heuristic in src/const/firmware.js: Monster
    // reports version 233 (which that heuristic calls pre-2.34) yet always
    // supports fast tuning, while official's fast tuning genuinely does
    // depend on its own reported version. `profile.resolveCapabilities`
    // already encodes each firmware's own rule — asking it, rather than a
    // shared version threshold, is what makes both true at once.
    profile = getDevice(DEFAULT_DEVICE_ID),
    currentVersion,
    abortRef, onStep, onProgress,
  } = options;
  // A CW target (a logbook entry) on a radio that has not shown the mode:
  // tune it in the mode the radio is in, as for any other mode it lacks.
  const targetMode = requestedMode === 'CW' && !hasCwMode() ? null : requestedMode;
  const capabilities = profile.resolveCapabilities(currentVersion);
  const useFastPath = !!capabilities.fastTune;
  // A sparse-status profile (Berndt) never reports a frequency in its
  // unsolicited output either (createStatusAggregator's `frequencyHz`
  // field is permanently null — its fragments are RSSI/SNR pairs and
  // RadioText, nothing else). "Did the F command land on the grid target"
  // can therefore never be PROVEN for it, no matter how the mode was
  // resolved. See the fallback-skip guard below for why that matters —
  // this flag names the reason once, at the top.
  const canVerifyFrequency = capabilities.statusStream !== 'sparse';
  const steps = [];
  let modeWarning = null;

  // Refuse BEFORE the band-switch logic below sends its first wire
  // command, when this firmware can never report a mode (sparse status
  // stream) and the caller didn't supply one explicitly. A manual "Tune to
  // frequency" on Berndt is the ORDINARY case this guards, not a rare
  // edge: without it, buildTune(98500000, null) would silently return
  // 'F98500' (ten times the correct FM value 'F9850') because the missing
  // mode falls through to the AM/default divisor. profile.buildTune itself
  // also refuses an unknown mode now (see berndt.js), but that check alone
  // would only fire AFTER this function had already sent a band-switch
  // command for the very same tune — this is the shared engine's own
  // backstop, so every caller gets it (memory/EiBi recall supply
  // `targetMode` explicitly and are unaffected).
  if (capabilities.statusStream === 'sparse' && !(targetMode || currentMode)) {
    const msg = t('tuning.modeRequiredSparse');
    return {
      success: false,
      error: msg,
      steps: [{ type: 'error', message: msg, time: Date.now() }],
      modeWarning: null,
    };
  }

  // Refuse the cascade itself on a firmware that accepts one command per
  // gate window and cannot fast-tune. The guard above only covers a tune
  // with no mode at all; memory and EiBi recall supply `targetMode`
  // explicitly and would otherwise walk straight into the encoder cascade
  // below, where a band cross alone is over a minute of writes, each one
  // uncancellable and leaving the radio in an unknown state.
  //
  // Absence of a command name is NOT enough on its own here: this engine
  // reads `profile.commands.*` directly and hands the result to sendChar,
  // which would encode the literal string 'undefined' onto the wire.
  if (!capabilities.fastTune && capabilities.burstCommands === false) {
    const msg = t('tuning.cascadeRefusedGated');
    return {
      success: false,
      error: msg,
      steps: [{ type: 'error', message: msg, time: Date.now() }],
      modeWarning: null,
    };
  }

  // Prefer the desired mode (memory/EiBi recall) for display + band choice.
  const fmt = hz => formatFrequencyForMode(hz, targetMode || currentMode);

  const addStep = (type, message) => {
    const step = { type, message, time: Date.now() };
    steps.push(step);
    onStep?.(step);
    eventBus.emit('addLog', { message: `[Tune] ${message}` });
  };
  const logMsg = msg => eventBus.emit('addLog', { message: `[Tune] ${msg}` });

  // When a specific mode is requested, bias band selection toward a band
  // that supports it; otherwise keep the current mode preference.
  const targetBandInfo = findBandForFrequency(targetFreqHz, currentBand, targetMode || currentMode, firmwareType);
  if (!targetBandInfo) {
    const msg = t('tuning.logOutOfBandRange', { freq: fmt(targetFreqHz), rangeMessage: getValidRangeMessage(targetMode || currentMode) });
    addStep('error', msg);
    return { success: false, error: msg, steps };
  }

  // BAND_ORDER and the device both speak device names, so the '15M_SW' key
  // must never travel past this point (it would route to band index -1).
  const targetBand = toDeviceBandName(targetBandInfo.name);

  // Only warn about an implicit auto-switch when the caller is NOT going to
  // set the mode explicitly (plain "Tune to frequency"). For memory/EiBi
  // recall we drive the mode ourselves below, so the warning is misleading.
  if (!targetMode && !bandHasMode(targetBandInfo, currentMode)) {
    modeWarning = t('tuning.logModeAutoSwitch', { mode: currentMode, band: targetBand, defaultMode: targetBandInfo.defaultMode });
    addStep('warning', modeWarning);
  }

  addStep('info', t('tuning.logTarget', { freq: fmt(targetFreqHz), band: targetBand, hasMode: targetMode ? 'yes' : 'no', mode: targetMode || '' }));

  // Resolve band indices for shortest-path routing
  const fromBandIdx = findBandOrderIndex(currentBand, currentFreqHz);
  const toBandIdx = findBandOrderIndex(targetBand, targetFreqHz);

  // Track frequency + mode through band switching so the fast path can skip
  // its own status read at the start and the mode delta is computed from the
  // band's freshly-restored mode (a band switch resets mode on the device).
  let postBandSwitchFreqHz = currentFreqHz;
  let modeNow = currentMode;

  if (fromBandIdx !== toBandIdx) {
    const route = getBandRoute(fromBandIdx, toBandIdx, { direct: hasExtraBands() });
    addStep('bandSwitch', t('tuning.logSwitchingBand', { from: currentBand, to: targetBand, count: route.count, arrow: route.dir === 'next' ? '→' : '←' }));
    try {
      const switched = await switchBandByIndex(fromBandIdx, toBandIdx, serial, abortRef, logMsg, profile);
      if (switched?.frequencyHz != null) postBandSwitchFreqHz = switched.frequencyHz;
      if (switched?.mode) modeNow = switched.mode;
      addStep('bandSwitchDone', t('tuning.logBandSwitched', { band: targetBand }));
    } catch (err) {
      addStep('error', err.message);
      return { success: false, error: err.message, steps, modeWarning };
    }
  } else {
    addStep('info', t('tuning.logAlreadyOnBand', { band: targetBand }));
  }

  // Set the requested mode (memory/EiBi recall) before tuning. doMode keeps
  // the current frequency but resets the step default and the SSB BFO, so we
  // null the freq hint when the mode actually changed to force the F command.
  let modeChanged = false;
  if (targetMode) {
    try {
      modeChanged = await setModeByCycling(modeNow, targetMode, serial, abortRef, logMsg, profile);
      if (modeChanged) addStep('mode', t('tuning.logModeSet', { mode: targetMode }));
    } catch (err) {
      addStep('error', err.message);
      return { success: false, error: err.message, steps, modeWarning };
    }
  }
  if (modeChanged) postBandSwitchFreqHz = null;

  // Snap to the active mode's representable grid (FM 10 kHz, AM 1 kHz, SSB
  // 1 Hz). The radio cannot land between grid points, so an off-grid request
  // would otherwise be silently truncated by the firmware (e.g. AM 7038.5 kHz
  // → 7038 on the device while the label rounds to 7039). Snapping keeps
  // request == sent == shown == device.
  let effectiveMode = targetMode || modeNow;
  let tuneFreqHz = quantizeFreqForMode(targetFreqHz, effectiveMode);
  const fmtEff = hz => formatFrequencyForMode(hz, effectiveMode);
  let snapped = tuneFreqHz !== targetFreqHz;
  const logGridSnap = () => {
    const grid = effectiveMode === 'FM' ? '10 kHz' : '1 kHz';
    const requested = effectiveMode === 'FM'
      ? `${(targetFreqHz / 1e6).toFixed(3).replace(/\.?0+$/, '')} MHz`
      : `${(targetFreqHz / 1000).toFixed(3).replace(/\.?0+$/, '')} kHz`;
    addStep('info', t('tuning.logGridSnap', {
      mode: effectiveMode, grid, requested, freq: fmtEff(tuneFreqHz),
      isAM: effectiveMode === 'AM' ? 'yes' : 'no',
    }));
  };
  if (snapped) logGridSnap();

  addStep('tuning', t('tuning.logTuningTo', { freq: fmtEff(tuneFreqHz), fast: useFastPath ? 'yes' : 'no' }));
  const canLand = status => bandHolds(status, tuneFreqHz, firmwareType);
  const wrongMode = status => !!(targetMode && status && isRingMode(targetMode) && isRingMode(status.mode) && status.mode !== targetMode);
  const planOk = status => canLand(status) && !wrongMode(status);
  try {
    const attempt = () => (useFastPath
      ? fastTuneFrequency(tuneFreqHz, postBandSwitchFreqHz, serial, abortRef, logMsg, profile, effectiveMode, canLand, wrongMode)
      : tuneFrequency(tuneFreqHz, serial, abortRef, logMsg, onProgress, profile, planOk));
    let result = await attempt();

    // The plan came from the caller's status, which can predate a press the
    // radio has already carried out (Next band or a mode change sent just
    // before this tune: two quick taps on the controller, a remote-bridge
    // guest, a WebMCP agent). Then the radio is on another band than the plan
    // thinks (F was refused, a band walk counted from the wrong band landed
    // elsewhere, or the cascade found it there) or in another mode. Plan once
    // more, from the radio's own frame: walk from the band it is really on,
    // set the mode, then tune again. The units follow the mode the radio is
    // really in after that (a walk can change FM <-> AM).
    const seen = result.status;
    const needsReplan = useFastPath ? (!!seen && planOk(seen) === false) : !!result.replan;
    if (canVerifyFrequency && seen && needsReplan && !abortRef?.current) {
      let modeAfter = seen.mode;
      if (!canLand(seen)) {
        const fromIdx = findBandOrderIndex(seen.bandName, seen.frequencyHz);
        const route = getBandRoute(fromIdx, toBandIdx, { direct: hasExtraBands() });
        addStep('bandSwitch', t('tuning.logSwitchingBand', { from: seen.bandName, to: targetBand, count: route.count, arrow: route.dir === 'next' ? '→' : '←' }));
        const switched = await switchBandByIndex(fromIdx, toBandIdx, serial, abortRef, logMsg, profile);
        if (switched?.mode) modeAfter = switched.mode;
        addStep('bandSwitchDone', t('tuning.logBandSwitched', { band: targetBand }));
      }
      if (targetMode && await setModeByCycling(modeAfter, targetMode, serial, abortRef, logMsg, profile)) {
        addStep('mode', t('tuning.logModeSet', { mode: targetMode }));
      }
      const modeBefore = effectiveMode;
      effectiveMode = targetMode || modeAfter;
      tuneFreqHz = quantizeFreqForMode(targetFreqHz, effectiveMode);
      // The grid follows the mode the radio is really in after the walk.
      snapped = tuneFreqHz !== targetFreqHz;
      if (snapped && effectiveMode !== modeBefore) logGridSnap();
      postBandSwitchFreqHz = null;
      const again = await attempt();
      result = { ...again, commandsSent: result.commandsSent + again.commandsSent };
    }

    // Fallback finisher: if the fast `F` command did not actually land on the
    // grid target (firmware rejected it, BLE hiccup, …) and we have status
    // feedback proving the miss, close the gap with the legacy step-cascade —
    // the same engine pre-2.34 firmware uses. (It cannot beat the mode grid
    // above: an AM target is already an integer kHz, so this only recovers
    // genuine F failures, never sub-kHz.)
    //
    // `frequencyUnverifiable` distinguishes "this firmware structurally
    // cannot ever report frequency" from an ordinary partial miss on a
    // firmware that can — the two cases must never share a message. Set
    // only in the branch below and read once, at the very bottom of this
    // function.
    let frequencyUnverifiable = false;
    if (useFastPath && result.frequencyHz !== tuneFreqHz && !abortRef?.current) {
      if (result.unverifiable) {
        // F went out and the frames stayed silent through a capture: the
        // radio's state is unknown, so no cascade and no claim of success.
        frequencyUnverifiable = true;
      } else if (!canVerifyFrequency) {
        // `result.frequencyHz !== tuneFreqHz` is true here for EVERY
        // sparse-profile tune, always — not because the F command failed,
        // but because this firmware's status stream can never carry a
        // frequency to compare against (see `canVerifyFrequency` above).
        // Running the cascade below would call `tuneFrequency()`, whose
        // very first read (`waitForStabilize`) returns a status with
        // `frequencyHz: null`; every subsequent `targetFreqHz - currentHz`
        // there coerces that null to zero, so `signedDist` is always
        // positive and `dir` always resolves to "tune up" — real
        // frequency-nudge commands sent blind, with no idea where the
        // radio actually sits. Abort the cascade attempt outright instead
        // of guessing, with a clear log line explaining why no further
        // correction is even attempted.
        logMsg(t('tuning.logFallbackSkippedSparse', { freq: fmtEff(tuneFreqHz) }));
        frequencyUnverifiable = true;
      } else if (!canLand(result.status)) {
        // Still on a band that cannot hold the target. The cascade below
        // turns the encoder, which wraps at the band's edges: it never
        // arrives, and it used to run for minutes (3000 'R' presses).
        logMsg(t('tuning.logFallbackSkippedBand', { band: result.status.bandName, freq: fmtEff(tuneFreqHz) }));
      } else {
        addStep('tuning', t('tuning.logFastTuneFallback', { freq: fmtEff(result.frequencyHz) }));
        try {
          const fine = await tuneFrequency(tuneFreqHz, serial, abortRef, logMsg, onProgress, profile, canLand);
          result = { frequencyHz: fine.frequencyHz, commandsSent: result.commandsSent + fine.commandsSent, status: fine.status || result.status, capped: fine.capped };
        } catch (fallbackErr) {
          logMsg(t('tuning.logManualFinisherFailed', { error: fallbackErr.message }));
        }
      }
    }

    onProgress?.(result.commandsSent, result.frequencyHz, tuneFreqHz);
    const success = result.frequencyHz === tuneFreqHz;

    // `result.frequencyHz` is `null` in the
    // `frequencyUnverifiable` case (never coerced to a fabricated number),
    // so `fmtEff(result.frequencyHz)` below would render "0.00 MHz"/"0
    // kHz"/"0.000 kHz" — a reading that looks real but is pure
    // `null`-coerced-to-zero arithmetic. A reader with no knowledge of that
    // coercion reads it as "the radio landed on zero", which is
    // misinformation on a path that is ORDINARY (any explicit-mode tune —
    // memory/EiBi recall — on a sparse-status firmware while fragments are
    // arriving, i.e. whenever remote logging is on). The command WAS sent;
    // only the confirmation is impossible, so the target frequency (a real
    // value) is what this message keeps, never a "reached" figure.
    // Why a failed tune stopped, when the engine knows (the toast says it
    // instead of the generic "exact frequency may not be reachable"): still on
    // a band that cannot hold the target, or the cascade hit its press cap.
    let stopReason = null;
    if (!success && !frequencyUnverifiable && canVerifyFrequency) {
      if (result.capped) stopReason = 'capped';
      else if (result.status && !canLand(result.status)) stopReason = 'band';
      else if (wrongMode(result.status)) stopReason = 'mode';
    }
    const stopBand = result.status?.bandName ?? null;
    if (success) {
      addStep('complete', t('tuning.logTunedSuccess', { freq: fmtEff(tuneFreqHz) }));
    } else if (stopReason === 'band') {
      addStep('complete', t('tuning.wrongBandToast', { band: stopBand, target: fmtEff(tuneFreqHz) }));
    } else if (stopReason === 'mode') {
      addStep('complete', t('tuning.wrongModeToast', { mode: result.status.mode, wanted: targetMode }));
    } else if (stopReason === 'capped') {
      addStep('complete', t('tuning.cascadeCappedToast', { count: result.commandsSent, freq: fmtEff(result.frequencyHz), target: fmtEff(tuneFreqHz) }));
    } else if (frequencyUnverifiable) {
      addStep('complete', t('tuning.logSentUnverifiable', { freq: fmtEff(tuneFreqHz) }));
    } else {
      addStep('complete', t('tuning.logReachedPartial', { freq: fmtEff(result.frequencyHz), target: fmtEff(tuneFreqHz) }));
    }
    return {
      success,
      finalFreqHz: result.frequencyHz,
      requestedFreqHz: targetFreqHz,
      tunedMode: effectiveMode,
      snapped,
      steps,
      modeWarning,
      commandsSent: result.commandsSent,
      // The ONLY reliable way for a caller (useTuning.js) to tell
      // "genuinely couldn't confirm" apart from "confirmed a partial
      // miss" — both currently look identical as `success: false` with no
      // `error`. See useTuning.js's own toast branch for the other sink
      // this same distinction fixes.
      frequencyUnverifiable,
      stopReason,
      stopBand,
      stopMode: result.status?.mode ?? null,
      wantedMode: targetMode,
    };
  } catch (err) {
    addStep('error', err.message);
    return { success: false, error: err.message, steps, modeWarning };
  }
};

export default tuneToFrequency;
