'use client';
import { useState, useRef, useEffect, useCallback } from 'react';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import awaitQueueIdle from '@/functions/awaitQueueIdle';
import tuneToFrequency from '@/functions/tuneToFrequency';
import { bandHasMode, findBandForFrequency, formatFrequencyForMode, getValidRangeMessage, toDeviceBandName } from '@/const/bands';
import { t } from '@/i18n/t';

export default function useTuning(connected, deviceStatus, showToast, firmwareType = null, profile = null) {
  const [tuneInput, setTuneInput] = useState('');
  const [tuneUnit, setTuneUnit] = useState('MHz');
  const [tuningInProgress, setTuningInProgress] = useState(false);
  const [tuningStatus, setTuningStatus] = useState('');
  const tuneAbortRef = useRef(false);
  // The live "a tune is running" flag. tuneToFreqHz reads this, not the
  // tuningInProgress state: a caller holding the callback from an earlier
  // render (the remote bridge's tune queue runs a guest's next tune the
  // moment the previous one resolves, before React re-renders) was refused
  // as busy by a tune that had already ended.
  const tuningRef = useRef(false);

  // Latest device status, read (not subscribed) at call time so the tune
  // callbacks keep a stable identity across ~2 Hz status frames — page.js
  // hands them (via onPlaySlot/onTuneStation) to memoized children.
  const deviceStatusRef = useRef(deviceStatus);
  useEffect(() => { deviceStatusRef.current = deviceStatus; }, [deviceStatus]);

  // Shared tuning engine for both public entry points (manual input vs
  // memory/EiBi recall) — they only differ in how freqHz is obtained and
  // whether a mode is forced. Returns an outcome object: UI callers report
  // through toasts and ignore it, but programmatic callers (WebMCP tools)
  // have no other way to learn whether the tune actually ran.
  // `notify: false` keeps the outcome out of the toasts (and the host's live
  // region): a tune a remote-bridge guest asked for is reported back to that
  // guest through the returned outcome instead.
  const runTune = useCallback(async (freqHz, targetMode = null, { screenshot = true, notify = true } = {}) => {
    const toast = notify ? showToast : () => {};
    const status = deviceStatusRef.current;
    if (!status) {
      toast(t('tuning.noDeviceStatus'), 'error');
      return { ok: false, reason: 'no-status' };
    }
    const modeForBand = targetMode || status.mode;
    // A sparse-status profile (Berndt) never reports a mode in its
    // unsolicited output (createStatusAggregator's `mode` field is
    // permanently null), so a manual "Tune to frequency" — which
    // supplies no `targetMode` — has no mode to fall back on. This is the
    // ORDINARY case for this firmware, not a rare edge. Refuse here, before
    // tuneToFrequency ever runs (which would otherwise send a band-switch
    // command before its OWN guard could catch this — see that file), and
    // say why through the same toast mechanism every other refusal in this
    // function already uses. Memory/EiBi recall supply `targetMode`
    // explicitly and are unaffected — this only blocks the case that
    // cannot be expressed.
    if (profile?.capabilities?.statusStream === 'sparse' && !modeForBand) {
      toast(t('tuning.modeRequiredSparse'), 'error', 8000);
      return { ok: false, reason: 'mode-unknown' };
    }
    const bandInfo = findBandForFrequency(freqHz, status.bandName, modeForBand, firmwareType);
    if (!bandInfo) {
      const message = t('tuning.outOfRangeToast', {
        freq: formatFrequencyForMode(freqHz, modeForBand),
        mode: modeForBand,
        rangeMessage: getValidRangeMessage(modeForBand),
      });
      toast(message, 'error', 8000);
      return { ok: false, reason: 'out-of-range', message };
    }
    // Only warn about an implicit auto-switch when we are NOT forcing a mode
    // (memory/EiBi recall sets the mode itself, so the warning would mislead).
    if (!targetMode && !bandHasMode(bandInfo, status.mode)) {
      toast(
        t('tuning.modeAutoSwitchToast', { mode: status.mode, band: toDeviceBandName(bandInfo.name), defaultMode: bandInfo.defaultMode }),
        'warning', 6000
      );
    }
    // The tune is really starting: the phone sheets (and the dock's sheet)
    // close now, while the radio retunes; a refusal above keeps them open.
    // The ref first: a listener of the event below may start a tune of its
    // own. The emit sits inside the try, so a listener that throws cannot
    // leave the flag set for good.
    tuningRef.current = true;
    try {
      eventBus.emit('radio:tuneStarted', { freqHz });
      setTuningInProgress(true);
      setTuningStatus(t('tuning.tuningStarting'));
      tuneAbortRef.current = false;
      // F goes straight to the writer, past CommandQueue: a press still
      // waiting there (a guest's Next band, the volume guard's restore
      // presses) would land after it and leave the radio elsewhere while the
      // tune reports success. Let them out first; the frame read above may
      // then be stale, which the engine's re-plan from the radio's own frame
      // already handles.
      await awaitQueueIdle();
      const startFreqHz = status.frequencyHz;
      // `screenshotMode` is read live: a running capture silences the status
      // frames, and the engine must not take that silence for F having landed.
      const serialProxy = { writer: serialService.writer, get screenshotMode() { return serialService.screenshotMode; } };
      const result = await tuneToFrequency(freqHz, serialProxy, {
        currentBand: status.bandName,
        currentFreqHz: status.frequencyHz,
        currentMode: status.mode,
        targetMode,
        firmwareType,
        // The active firmware profile plus the version it last reported —
        // together these are what let tuneToFrequency ask the PROFILE
        // (not the version-tag heuristic) whether fast tuning applies, and
        // what let it build the wire payload in the profile's own format.
        profile,
        currentVersion: status.version,
        abortRef: tuneAbortRef,
        onStep: step => setTuningStatus(step.message),
        onProgress: (cmdsSent, currentFreqHz, targetFreqHz) => {
          const totalDist = Math.abs(targetFreqHz - startFreqHz);
          const remaining = Math.abs(targetFreqHz - currentFreqHz);
          const pct = totalDist > 0 ? Math.min(99, Math.round((1 - remaining / totalDist) * 100)) : 99;
          setTuningStatus(t('tuning.tuningProgress', { freq: formatFrequencyForMode(currentFreqHz, modeForBand), pct, count: cmdsSent }));
        },
      });
      const tm = result.tunedMode || modeForBand;
      if (result.success) {
        toast(t('tuning.tunedSuccessToast', {
          freq: formatFrequencyForMode(result.finalFreqHz, tm),
          snapped: result.snapped ? 'yes' : 'no',
          mode: result.tunedMode,
          grid: result.tunedMode === 'FM' ? '10 kHz' : '1 kHz',
        }), 'success', result.snapped ? 7000 : 4000);
      } else if (result.error) {
        toast(result.error, 'error', 8000);
      } else if (result.frequencyUnverifiable) {
        // `result.finalFreqHz` is `null` here — this firmware structurally
        // cannot report frequency (sparse status stream), not "reached
        // some other frequency". The shared branch below feeds a null
        // through `formatFrequencyForMode` and would render "Reached 0.00
        // MHz" — a fabricated reading a user with no knowledge of
        // null-coerces-to-zero arithmetic reads as "the radio landed on
        // zero". The command WAS sent (trust it, same as every
        // other "cannot verify" case in this engine); only confirmation is
        // impossible, so this keeps the real target value and drops
        // "Reached" entirely. `info`, not `warning`: nothing went wrong —
        // this is this firmware's ordinary behavior on every explicit-mode
        // (memory/EiBi) tune while fragments are arriving, not an
        // exceptional condition worth an alert-role toast.
        toast(
          t('tuning.sentUnverifiableToast', { target: formatFrequencyForMode(freqHz, tm) }),
          'info', 6000
        );
      } else if (result.stopReason === 'band') {
        toast(t('tuning.wrongBandToast', { band: result.stopBand, target: formatFrequencyForMode(freqHz, tm) }), 'warning', 8000);
      } else if (result.stopReason === 'mode') {
        toast(t('tuning.wrongModeToast', { mode: result.stopMode, wanted: result.wantedMode }), 'warning', 8000);
      } else if (result.stopReason === 'capped') {
        toast(t('tuning.cascadeCappedToast', {
          count: result.commandsSent,
          freq: formatFrequencyForMode(result.finalFreqHz, tm),
          target: formatFrequencyForMode(freqHz, tm),
        }), 'warning', 8000);
      } else {
        toast(
          t('tuning.reachedPartialToast', {
            freq: formatFrequencyForMode(result.finalFreqHz, tm),
            target: formatFrequencyForMode(freqHz, tm),
          }),
          'warning', 8000
        );
      }
      // The radio is somewhere new (exactly, nearly, or unverifiably): one
      // auto-capture for the whole tune, as emitAndWait does for a press
      // cascade. Tune writes bypass the `command` event, so without this the
      // display card kept the previous screenshot. A caller that captures on
      // its own terms, or would be slowed by a capture per step, opts out.
      if (screenshot && !result.error) eventBus.emit('autoScreenshotRequest');
      return {
        ok: !!result.success,
        reason: result.success ? null : (result.frequencyUnverifiable ? 'unverifiable' : 'partial'),
        stopReason: result.stopReason || null,
        error: result.error || null,
        finalFreqHz: result.finalFreqHz,
        tunedMode: tm,
        snapped: !!result.snapped,
      };
    } catch (err) {
      toast(err.message, 'error');
      return { ok: false, reason: 'error', error: err.message };
    } finally {
      tuningRef.current = false;
      setTuningInProgress(false);
      setTuningStatus('');
    }
  }, [showToast, firmwareType, profile]);

  const handleTuneToFrequency = useCallback(async () => {
    if (!connected || tuningRef.current) return;
    const inputValue = parseFloat(tuneInput);
    if (!tuneInput || isNaN(inputValue) || inputValue <= 0) {
      showToast(t('tuning.invalidFrequency'), 'error');
      return;
    }
    const freqHz = Math.round(tuneUnit === 'MHz' ? inputValue * 1000000 : inputValue * 1000);
    if (freqHz <= 0) {
      showToast(t('tuning.frequencyMustBePositive'), 'error');
      return;
    }
    await runTune(freqHz);
  }, [connected, tuneInput, tuneUnit, showToast, runTune]);

  // Tune to an exact Hz, optionally forcing a mode (AM/LSB/USB/FM). The
  // optional mode is what makes "Play memory slot" and "Tune EiBi station"
  // restore the stored modulation, not just the frequency (G8PTN #5).
  // `options.screenshot: false` skips the auto-capture after the tune;
  // `options.notify: false` skips the toasts (the outcome is still returned).
  const tuneToFreqHz = useCallback(async (freqHz, targetMode = null, options) => {
    if (!connected || tuningRef.current || !freqHz || freqHz <= 0) {
      return { ok: false, reason: tuningRef.current ? 'busy' : 'not-ready' };
    }
    return runTune(freqHz, targetMode, options);
  }, [connected, runTune]);

  const cancelTuning = useCallback(() => { tuneAbortRef.current = true; }, []);

  const switchUnit = useCallback(newUnit => {
    if (tuneInput) {
      const val = parseFloat(tuneInput);
      if (!isNaN(val)) {
        if (tuneUnit === 'MHz' && newUnit === 'kHz') setTuneInput((val * 1000).toString());
        else if (tuneUnit === 'kHz' && newUnit === 'MHz') setTuneInput((val / 1000).toString());
      }
    }
    setTuneUnit(newUnit);
  }, [tuneInput, tuneUnit]);

  return {
    tuneInput, setTuneInput, tuneUnit,
    tuningInProgress, tuningStatus,
    handleTuneToFrequency, tuneToFreqHz, cancelTuning, switchUnit,
  };
}
