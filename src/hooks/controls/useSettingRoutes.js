'use client';

import config from '@/const/config';
import { BAND_ORDER, findBandOrderIndex, getBandRoute } from '@/const/bands';
import { hasExtraBands } from '@/const/radioTraits';
import { getStepTable } from '@/const/scanParams';

// Generic circular shortest-path calculation
export const getCircularRoute = (length, fromIdx, toIdx) => {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || length <= 1) return { dir: 'next', count: 0 };
  const fwd = (toIdx - fromIdx + length) % length;
  const bwd = (fromIdx - toIdx + length) % length;
  return fwd <= bwd ? { dir: 'next', count: fwd } : { dir: 'prev', count: bwd };
};

/**
 * Jumping straight to a band, mode or step the radio can only cycle
 * through: the shortest press cascade (or one direct-set write where the
 * firmware declares it), busy until the radio reports the target state.
 */
export default function useSettingRoutes({ deviceStatus, capabilities, profile, emitAndWait, emitDirectSetAndWait }) {
  // ── Band ────────────────────────────────────────────────────────────
  const currentBandIdx = deviceStatus
    ? findBandOrderIndex(deviceStatus.bandName, deviceStatus.frequencyHz)
    : -1;

  const handleBandChange = targetIdx => {
    if (!deviceStatus?.bandName || targetIdx === currentBandIdx) return;
    const target = BAND_ORDER[targetIdx];
    const predicate = status =>
      status.bandName === target.name &&
      status.frequencyHz >= target.minHz &&
      status.frequencyHz <= target.maxHz;

    // One `=B,<band>` write on firmwares that declare it, instead of the
    // official cascade of nextBand/previousBand presses. Both paths must
    // keep working — the cascade is still the only option on official.
    if (capabilities.directSet && profile?.buildDirectSet) {
      emitDirectSetAndWait('B', target.name, predicate);
      return;
    }

    const presses = (fromIdx, direct) => {
      const route = getBandRoute(fromIdx, targetIdx, { direct });
      return { command: route.dir === 'next' ? 'nextBand' : 'previousBand', count: route.count };
    };
    const first = presses(currentBandIdx, hasExtraBands());
    // Landed elsewhere (a fork with more bands): on from there, never wrapping.
    emitAndWait(first.command, first.count, predicate,
      status => presses(findBandOrderIndex(status.bandName, status.frequencyHz), true));
  };

  // ── Mode ────────────────────────────────────────────────────────────
  const isVhfBand = deviceStatus?.bandName === 'VHF';
  const modeList = isVhfBand ? ['FM'] : config.device.nonFmModes;
  const currentModeIdx = modeList.indexOf(deviceStatus?.mode);

  const handleModeChange = targetMode => {
    if (targetMode === deviceStatus?.mode) return;
    const predicate = status => status.mode === targetMode;

    // One `=M,<mode>` write on firmwares that declare directSet, instead of
    // the official cascade of nextMode/previousMode presses.
    if (capabilities.directSet && profile?.buildDirectSet) {
      emitDirectSetAndWait('M', targetMode, predicate);
      return;
    }

    const targetIdx = modeList.indexOf(targetMode);
    const route = getCircularRoute(modeList.length, currentModeIdx, targetIdx);
    const cmd = route.dir === 'next' ? 'nextMode' : 'previousMode';
    emitAndWait(cmd, route.count, predicate);
  };

  // ── Step ────────────────────────────────────────────────────────────
  const stepTable = deviceStatus ? getStepTable(deviceStatus.mode) : [];
  const currentStepIdx = stepTable.findIndex(s => s.label === deviceStatus?.stepIdx);

  const handleStepChange = label => {
    if (label === deviceStatus?.stepIdx) return;
    const targetIdx = stepTable.findIndex(s => s.label === label);
    const route = getCircularRoute(stepTable.length, currentStepIdx, targetIdx);
    const cmd = route.dir === 'next' ? 'nextStep' : 'previousStep';
    emitAndWait(cmd, route.count, status => status.stepIdx === label);
  };

  return {
    currentBandIdx, handleBandChange,
    isVhfBand, modeList, currentModeIdx, handleModeChange,
    stepTable, currentStepIdx, handleStepChange,
  };
}
