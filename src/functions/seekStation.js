import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import { t } from '@/i18n/t';
import { isSsbMode } from '@/const/modes';
import { SEEK_THRESHOLDS, meetsSignalThreshold } from '@/const/signalThresholds';
import { getDevice, DEFAULT_DEVICE_ID } from '@/devices/registry';

// Re-exported, not declared: the table and the predicate moved to
// src/const/signalThresholds.js so the /api/heard server validator and the
// client's pre-flight gate could share them with this file (that module's
// comment explains why the duplicate was dangerous). Existing importers —
// useScanner.js takes meetsSignalThreshold from here — keep working unchanged.
// Do NOT reintroduce a literal table in this file; scripts/test-logbook.mjs
// asserts against it, because this module cannot be imported by a plain-node
// test (it pulls in the EventBus and the serial service) and so is the one
// consumer a behavioural cross-check cannot reach.
export { SEEK_THRESHOLDS, meetsSignalThreshold };

// Safety cap so a misbehaving firmware never spins the loop forever.
// FM band at 10 kHz step over 64-108 MHz = 4400 steps; this allows ~2x.
const MAX_SEEK_STEPS = 10000;

// Wait for a serialLog status frame where the frequency differs from
// `prevFreqHz`. This is more robust than "next frame" because the firmware
// emits background status frames roughly every 200 ms — a stale frame
// could otherwise be mistaken for the step's result.
const waitForFreqChange = (prevFreqHz, abortRef, timeoutMs = 5000) =>
  new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      eventBus.off('serialLog', handler);
    };
    const poll = setInterval(() => {
      if (abortRef?.current && !done) {
        cleanup();
        reject(new Error('Seek cancelled'));
      }
    }, 100);
    const timer = setTimeout(() => {
      if (!done) {
        cleanup();
        reject(new Error(t('seek.timeoutWaitingForFrequencyChange')));
      }
    }, timeoutMs);
    const handler = data => {
      if (!done && data.frequencyHz !== prevFreqHz) {
        cleanup();
        resolve(data);
      }
    };
    eventBus.on('serialLog', handler);
  });

/**
 * Software-side equivalent of the ats-mini firmware Seek function.
 *
 * The firmware uses the SI4735 chip's hardware seek (`seekStationProgress`),
 * which is NOT exposed via the serial command interface. We mirror its
 * behavior by stepping with R/r and watching RSSI/SNR from status frames,
 * stopping when both thresholds are met (per-mode, same as firmware).
 *
 * SSB modes (LSB/USB) are not supported — matches firmware behavior, which
 * falls back to BFO stepping in SSB instead of true station seek.
 */
export default async function seekStation({
  direction,
  initialStatus,
  abortRef,
  onProgress,
  rssiThreshold,
  snrThreshold,
  // The step characters below come from `profile`, not a static import of
  // the official command map — correct today only because all three
  // registered profiles happen to agree on left/right. Defaults to official
  // so a caller that never passed a profile keeps behaving exactly as
  // before.
  profile = getDevice(DEFAULT_DEVICE_ID),
}) {
  if (!initialStatus) throw new Error(t('seek.deviceStatusUnavailable'));

  const mode = initialStatus.mode;
  if (isSsbMode(mode)) {
    throw new Error(t('seek.ssbNotSupported'));
  }

  const defaults = SEEK_THRESHOLDS[mode] || SEEK_THRESHOLDS.AM;
  const rssiMin = Number.isFinite(rssiThreshold) ? rssiThreshold : defaults.rssi;
  const snrMin = Number.isFinite(snrThreshold) ? snrThreshold : defaults.snr;

  const stepCmd = direction === 'prev' ? profile.commands.left : profile.commands.right;
  const startFreqHz = initialStatus.frequencyHz;

  let prevFreqHz = startFreqHz;
  let status = initialStatus;
  let steps = 0;
  let crossedStart = false;

  while (steps < MAX_SEEK_STEPS) {
    if (abortRef?.current) throw new Error('Seek cancelled');

    await serialService.writeRaw(stepCmd);
    status = await waitForFreqChange(prevFreqHz, abortRef);
    steps++;

    onProgress?.({
      frequency: status.frequencyHz,
      rssi: status.rssi,
      snr: status.snr,
      mode: status.mode,
      band: status.bandName,
      steps,
    });

    // Detect a full band wrap: once we've taken at least one step, returning
    // to the original frequency means we've cycled the entire band.
    if (steps > 1 && status.frequencyHz === startFreqHz) {
      crossedStart = true;
    }

    if (status.rssi >= rssiMin && status.snr >= snrMin) {
      return {
        found: true,
        frequencyHz: status.frequencyHz,
        rssi: status.rssi,
        snr: status.snr,
        steps,
        mode: status.mode,
        band: status.bandName,
      };
    }

    if (crossedStart) {
      return {
        found: false,
        frequencyHz: status.frequencyHz,
        rssi: status.rssi,
        snr: status.snr,
        steps,
        mode: status.mode,
        band: status.bandName,
        reason: t('seek.noStationAboveThreshold'),
      };
    }

    prevFreqHz = status.frequencyHz;
  }

  return {
    found: false,
    frequencyHz: status.frequencyHz,
    rssi: status.rssi,
    snr: status.snr,
    steps,
    mode: status.mode,
    band: status.bandName,
    reason: t('seek.stepLimitReached', { limit: MAX_SEEK_STEPS }),
  };
}
