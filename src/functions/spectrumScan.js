import eventBus from '@/class/EventBus';
import config from '@/const/config';
import serialService from '@/services/SerialService';
import { getDevice, DEFAULT_DEVICE_ID } from '@/devices/registry';
import { t } from '@/i18n/t';
import tuneToFrequency, { switchBandByIndex } from './tuneToFrequency';
import { modeRoute } from '@/const/modes';
import { getStepTable, getBandwidthTable } from '@/const/scanParams';
import {
  BAND_ORDER,
  findBandOrderIndex,
  formatFrequency,
} from '@/const/bands';

/**
 * Abort-aware wait for a serialLog event.
 */
const createWaitForLog = abortRef => (timeoutMs = 5000) =>
  new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      eventBus.off('serialLog', handler);
    };
    const poll = setInterval(() => {
      if (abortRef?.current && !done) { cleanup(); reject(new Error('Scan cancelled')); }
    }, 100);
    const timer = setTimeout(() => {
      if (!done) { cleanup(); reject(new Error(t('spectrum.timeoutWaitingForData'))); }
    }, timeoutMs);
    const handler = data => {
      if (!done) { cleanup(); resolve(data); }
    };
    eventBus.on('serialLog', handler);
  });

const sendAndConfirm = async (char, abortRef, waitForLog) => {
  await serialService.writeRaw(char);
  try {
    return await waitForLog(3000);
  } catch (e) {
    if (e.message === 'Scan cancelled') throw e;
    return null;
  }
};

const navigateStepLabel = async (table, currentLabel, targetLabel, abortRef, waitForLog, profile) => {
  const currentIdx = table.findIndex(s => s.label === currentLabel);
  const targetIdx = table.findIndex(s => s.label === targetLabel);
  if (currentIdx === targetIdx || currentIdx < 0 || targetIdx < 0) return;

  const n = table.length;
  const fwd = (targetIdx - currentIdx + n) % n;
  const bwd = (currentIdx - targetIdx + n) % n;
  const useFwd = fwd <= bwd;
  const count = useFwd ? fwd : bwd;
  const char = useFwd ? profile.commands.nextStep : profile.commands.previousStep;

  for (let i = 0; i < count; i++) {
    if (abortRef?.current) throw new Error('Scan cancelled');
    await sendAndConfirm(char, abortRef, waitForLog);
  }
};

const navigateBandwidth = async (bwTableLength, currentIdx, targetIdx, abortRef, waitForLog, profile) => {
  if (currentIdx === targetIdx || bwTableLength <= 1) return;

  const n = bwTableLength;
  const fwd = (targetIdx - currentIdx + n) % n;
  const bwd = (currentIdx - targetIdx + n) % n;
  const useFwd = fwd <= bwd;
  const count = useFwd ? fwd : bwd;
  const char = useFwd ? profile.commands.nextBandwidth : profile.commands.previousBandwidth;

  for (let i = 0; i < count; i++) {
    if (abortRef?.current) throw new Error('Scan cancelled');
    await sendAndConfirm(char, abortRef, waitForLog);
  }
};

/**
 * Navigate to a target mode using M/m commands (modeRoute, src/const/modes.js).
 */
const navigateMode = async (currentMode, targetMode, abortRef, waitForLog, profile) => {
  if (currentMode === targetMode) return;
  if (targetMode === 'FM' || currentMode === 'FM') return;

  const { dir, count } = modeRoute(currentMode, targetMode);
  const char = dir === 'next' ? profile.commands.nextMode : profile.commands.previousMode;

  for (let i = 0; i < count; i++) {
    if (abortRef?.current) throw new Error('Scan cancelled');
    await sendAndConfirm(char, abortRef, waitForLog);
  }
};

/**
 * Spectrum scan — strict command order, every command confirmed via serialLog.
 *
 *   1. Verify serial logging
 *   2. Switch to user-selected band
 *   3. Set mode
 *   4. Navigate to start frequency via tuneToFrequency (cascading)
 *   5. Set scan step size
 *   6. Set bandwidth
 *   7. Sweep loop — each step confirmed, return via tuneToFrequency
 */
export default async function spectrumScan({
  startFreqHz, endFreqHz, stepHz, stepLabel,
  targetBandKey, targetMode,
  targetBwIdx,
  initialStatus,
  firmwareType,
  // The active firmware profile. Defaults to official so a caller that
  // hasn't been updated to pass it degrades to today's behaviour rather
  // than throwing. Threaded through to
  // tuneToFrequency (so the return-to-start tune is profile-aware, not
  // version-tag-based) and into every band/mode/step/bandwidth/sweep-step
  // navigation helper below (navigateStepLabel, navigateBandwidth,
  // navigateMode, the band-switch block, and the sweep loop) — none of them
  // read the static `commands` map anymore. Official and Monster happen to
  // agree on every character this file sends today, which is exactly why a
  // half-converted version of this file would have looked correct while
  // being wrong for the next firmware that disagrees.
  profile = getDevice(DEFAULT_DEVICE_ID),
  abortRef,
  onDataPoint, onStatus, onSweepStart,
}) {
  const waitForLog = createWaitForLog(abortRef);
  const serialProxy = { writer: serialService.writer };

  const checkAbort = () => {
    if (abortRef?.current) throw new Error('Scan cancelled');
  };

  // ── 1. Use passed device status + verify serial logging ───────────
  let status = initialStatus;
  if (!status) {
    throw new Error(t('spectrum.deviceStatusNotAvailable'));
  }

  onStatus(t('spectrum.verifyingSerialLogging'));
  try {
    status = await waitForLog(3000);
  } catch (e) {
    if (e.message === 'Scan cancelled') throw e;
    onStatus(t('spectrum.enablingSerialLogging'));
    await serialService.sendCommand('toggleLog');
    try {
      status = await waitForLog(5000);
    } catch (e2) {
      if (e2.message === 'Scan cancelled') throw e2;
      throw new Error(t('spectrum.cannotReceiveSerialData'));
    }
  }

  // ── 2. Switch to USER-SELECTED band ───────────────────────────────
  const targetEntry = BAND_ORDER.find(
    b => b.key === targetBandKey && startFreqHz >= b.minHz && startFreqHz <= b.maxHz,
  ) || BAND_ORDER.find(b => b.key === targetBandKey);

  if (!targetEntry) throw new Error(t('spectrum.unknownBand', { band: targetBandKey }));

  const targetBandName = targetEntry.name;

  if (status.bandName !== targetBandName) {
    onStatus(t('spectrum.switchingBand', { band: targetBandName }));
    const fromIdx = findBandOrderIndex(status.bandName, status.frequencyHz);
    const toIdx = BAND_ORDER.indexOf(targetEntry);

    checkAbort();
    try {
      status = (await switchBandByIndex(fromIdx, toIdx, serialProxy, abortRef, () => {}, profile)) || status;
    } catch (e) {
      checkAbort();
      throw e;
    }
    try { status = await waitForLog(3000); } catch (e) {
      if (e.message === 'Scan cancelled') throw e;
    }
    onStatus(t('spectrum.bandModeStatus', { band: status.bandName, mode: status.mode }));
  }

  // ── 3. Set mode ───────────────────────────────────────────────────
  if (targetMode && status.mode !== targetMode) {
    onStatus(t('spectrum.settingMode', { mode: targetMode }));
    await navigateMode(status.mode, targetMode, abortRef, waitForLog, profile);
    try { status = await waitForLog(2000); } catch (e) {
      if (e.message === 'Scan cancelled') throw e;
    }
  }

  // ── 4. Navigate to start frequency via tuneToFrequency ────────────
  onStatus(t('spectrum.tuningTo', { freq: formatFrequency(startFreqHz) }));
  const tuneResult = await tuneToFrequency(startFreqHz, serialProxy, {
    currentBand: status.bandName,
    currentFreqHz: status.frequencyHz,
    currentMode: status.mode,
    firmwareType,
    profile,
    currentVersion: status.version,
    abortRef,
    onStep: step => onStatus(step.message),
  });

  if (tuneResult.error && !tuneResult.success) {
    throw new Error(tuneResult.error);
  }

  // ── 5. Set scan step size ─────────────────────────────────────────
  onStatus(t('spectrum.settingScanStep'));
  try { status = await waitForLog(3000); } catch (e) {
    if (e.message === 'Scan cancelled') throw e;
  }
  const stepTable = getStepTable(status.mode);
  await navigateStepLabel(stepTable, status.stepIdx, stepLabel, abortRef, waitForLog, profile);
  try { status = await waitForLog(2000); } catch (e) {
    if (e.message === 'Scan cancelled') throw e;
  }

  // ── 6. Set bandwidth ──────────────────────────────────────────────
  if (status.mode !== 'FM') {
    onStatus(t('spectrum.settingBandwidth'));
    // The frame's bandwidth field is the firmware's descriptive string
    // (getCurrentBandwidth()->desc, e.g. "2.5k"), NOT an index \u2014 match it
    // against the table (whose order mirrors the firmware W/w cycle) to find
    // the current position before counting the shortest path to the target.
    const bwTable = getBandwidthTable(status.mode);
    const currentBwIdx = bwTable.findIndex(bw => bw.desc === status.bandwidthIdx);
    if (currentBwIdx >= 0 && currentBwIdx !== targetBwIdx) {
      await navigateBandwidth(bwTable.length, currentBwIdx, targetBwIdx, abortRef, waitForLog, profile);
    }
    try { status = await waitForLog(2000); } catch (e) {
      if (e.message === 'Scan cancelled') throw e;
    }
  }

  // ── 7. Sweep loop ─────────────────────────────────────────────────
  const numSteps = Math.floor((endFreqHz - startFreqHz) / stepHz);
  let sweepNum = 0;

  while (!abortRef.current) {
    sweepNum++;
    onSweepStart(sweepNum);
    onStatus(t('spectrum.sweepInProgress', { num: sweepNum }));

    // Record first data point
    try {
      status = await waitForLog(5000);
      onDataPoint({ frequency: status.frequencyHz, rssi: status.rssi, snr: status.snr, index: 0 });
    } catch (e) {
      if (e.message === 'Scan cancelled') throw e;
    }

    // Step through frequencies — send the profile's own "tune up" character
    // (NOT the static official `commands.right`: a firmware whose map
    // disagrees with official's would otherwise scan with the wrong key),
    // wait for serialLog, record.
    for (let i = 1; i <= numSteps; i++) {
      checkAbort();
      await serialService.writeRaw(profile.commands.right);
      try {
        status = await waitForLog(5000);
        onDataPoint({ frequency: status.frequencyHz, rssi: status.rssi, snr: status.snr, index: i });
      } catch (e) {
        if (e.message === 'Scan cancelled') throw e;
      }
    }

    if (abortRef.current) break;

    // ── Return to start via tuneToFrequency (F command on 2.34+, else cascade) ─
    onStatus(t('spectrum.sweepComplete', { num: sweepNum }));
    try { status = await waitForLog(3000); } catch (e) {
      if (e.message === 'Scan cancelled') throw e;
    }

    const returnResult = await tuneToFrequency(startFreqHz, serialProxy, {
      currentBand: status.bandName,
      currentFreqHz: status.frequencyHz,
      currentMode: status.mode,
      firmwareType,
      profile,
      currentVersion: status.version,
      abortRef,
      onStep: step => onStatus(step.message),
    });

    if (abortRef.current) break;

    // Re-set scan step (tuneToFrequency may have changed it during cascading)
    try { status = await waitForLog(3000); } catch (e) {
      if (e.message === 'Scan cancelled') throw e;
    }
    await navigateStepLabel(stepTable, status.stepIdx, stepLabel, abortRef, waitForLog, profile);
    try { status = await waitForLog(2000); } catch (e) {
      if (e.message === 'Scan cancelled') throw e;
    }
  }
}
