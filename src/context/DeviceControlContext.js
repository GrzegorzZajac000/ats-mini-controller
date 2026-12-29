'use client';

import { createContext, useContext, useMemo } from 'react';
import useSerial from '@/hooks/useSerial';
import useToast from '@/hooks/useToast';
import useScreenshot from '@/hooks/useScreenshot';
import useMemorySlots from '@/hooks/useMemorySlots';
import useTuning from '@/hooks/useTuning';
import useAudio from '@/hooks/useAudio';
import useDocumentPip from '@/hooks/useDocumentPip';
import useShareConfig from '@/hooks/useShareConfig';
import { t as translate } from '@/i18n/t';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';

// Exported for the unit tests' context doubles (tests/utils/contexts.js), which
// provide a value without the serial/firmware hooks behind the real provider.
// Components read it through useDeviceControlContext(), never directly.
export const DeviceControlContext = createContext(null);

/**
 * Stable services/callbacks — everything here is unaffected by the ~2 Hz
 * status stream (see DeviceStatusContext.js for the fast-changing half).
 *
 * `terminal` (useTerminal()) does not live here. The wire decoder mirrors
 * ordinary status lines into the terminal log (see WireDecoder.js's
 * `_logReceived`, called from `_ingestText` before the memory/status/theme
 * classification even runs — a comma-separated status line matches neither
 * the hex-only nor the theme-dump exclusion), so `logs` changes at roughly
 * the same rate `deviceStatus` does whenever the device is actively
 * streaming. Bundling that into this shared value would mean ANY consumer
 * of useDeviceControlContext() re-rendered at ~2 Hz too, via plain
 * Context's whole-value invalidation. A value that changes at the stream's
 * rate does not belong in a context billed as stable, no matter how well
 * everything else here is memoized — memoizing harder cannot fix a value
 * that legitimately changes that often. useTerminal() has exactly one real
 * consumer, Terminal.js, which calls the hook itself instead of receiving
 * it through this shared value. See that file's own comment.
 *
 * Why every value below is rebuilt with an explicit useMemo, one per hook,
 * rather than just re-exporting each hook's own return value: none of
 * useSerial/useToast/useScreenshot/useMemorySlots/useTuning memoizes its own
 * returned object — each returns a fresh `{ ... }` literal on every call.
 * That is harmless when a component calls one of them directly and only
 * re-renders when something meaningful changes, but this provider is
 * FORCED to re-render at ~2 Hz regardless: useTuning and useMemorySlots
 * both need the LATEST `deviceStatus` on every call so their own internal
 * ref stays current (see useTuning's deviceStatusRef comment) - that status
 * value comes from DeviceStatusContext, which updates on every status frame
 * by design. So every hook call below produces a brand-new object every
 * ~500 ms even when none of its own fields changed. Without re-memoizing
 * each one here, on its own actual leaf values, the context `value` handed
 * to <DeviceControlContext.Provider> would get a new reference every
 * ~500 ms too, and EVERY consumer of this context would re-render at 2 Hz
 * regardless of what it reads from it.
 *
 * Each useMemo's dependency list is that hook's own state values (stable
 * unless actually changed by the user/device) and useCallback-derived
 * functions (stable unless firmwareType/profile/connected/local-state
 * change — never `deviceStatus` itself, which none of these callbacks
 * depend on directly; see each hook's own deviceStatusRef comment). None of
 * these dependencies changes merely because a status frame arrived. Also
 * checked against the broader question — does anything
 * here change at the STREAM's rate, from any source, not just via
 * `deviceStatus` identity: `serial` only reacts to real connect/disconnect/
 * transport-choice events; `toast` only changes on an explicit showToast()
 * call (all gated behind user actions, tune/seek/save outcomes, or
 * minutes-scale timers — see useFavoriteAlerts.js — never a raw serialLog
 * frame); `memory` only changes on an explicit memory-slot request/response
 * or user edits, not the continuous status stream; `screenshot`'s
 * screenshotProgress/screenshotLoading DO change rapidly, but only during
 * an active capture, and WireDecoder's screenshotMode gate means status
 * frames and a capture are mutually exclusive by construction — a capture
 * cannot be in progress while "a radio streams" in the sense this task
 * means, and progress resets once the capture ends and streaming resumes.
 *
 * `audio`, `pip`, `share`: three more independent hooks bundled in here for
 * the same reason `screenshot`/`memory`/`tuning` already are, not because
 * this provider needs their values itself. Each is consumed by a component
 * that renders through the dashboard walker (AudioPanel needs `audio`;
 * DisplayPanel needs `pip`; ControlButtons needs `share`'s trigger) AND by a
 * component Overlays.js mounts independently (SoundPopup/DecoderPanel need
 * `audio`; PipControls needs `pip`; ShareConfigBanner — rendered by
 * Dashboard.js, not a "section", but still a component this provider does
 * not otherwise reach — needs `share`) — two disconnected parts of the
 * render tree that both need the SAME instance (the same MediaStream ref,
 * the same PiP window, the same pending-share state), not two independent
 * copies. A context is the right tool for exactly that; calling each hook a
 * second time in whichever component needed it would create a second,
 * out-of-sync copy of state that must be singular (two `useDocumentPip()`
 * calls would try to open two different PiP windows).
 *
 * `recording` (useAudioRecording()) does not live here: it has no second
 * consumer (AudioPanel is the only reader), so unlike audio/pip/share there
 * is no cross-tree sharing requirement to justify a context — and it would
 * be actively harmful here, since useAudioRecording runs a 500 ms interval
 * updating `recordElapsedSec`/`recordBytes` while a recording is in
 * progress, which would give this provider's whole `value` a new identity
 * twice a second and wake every one of the nine consumers (all zero-prop, so
 * `memo()` cannot bail them out) — the same class of defect `terminal` above
 * describes. `useAudioRecording()` is called directly inside `AudioPanel.js`
 * instead, using the same `audio.audioStreamRef` object this context still
 * hands out (a ref's identity never changes, so sharing the ref between this
 * context's `audio` domain and AudioPanel's own recording call is safe) —
 * see that file's own comment.
 */
export function DeviceControlProvider({ children }) {
  // Fast-changing values this provider needs as ARGUMENTS to the hooks
  // below — reading them is exactly why this provider re-renders at 2 Hz.
  const { deviceStatus, device, capabilities, firmwareType } = useDeviceStatusContext();

  const { toasts, showToast, dismissToast, pauseToast, resumeToast } = useToast();
  const toastValue = useMemo(
    () => ({ toasts, showToast, dismissToast, pauseToast, resumeToast }),
    [toasts, showToast, dismissToast, pauseToast, resumeToast],
  );

  const {
    connected, baudRate, setBaudRate, transport, setTransport,
    bleAvailable, usbAvailable, connect, disconnect,
  } = useSerial();
  const serial = useMemo(() => ({
    connected, baudRate, setBaudRate, transport, setTransport,
    bleAvailable, usbAvailable, connect, disconnect,
  }), [connected, baudRate, setBaudRate, transport, setTransport, bleAvailable, usbAvailable, connect, disconnect]);

  // screenshotAnnouncement is the capture's transition text (started /
  // finished / failed) for the display's one live region. It was once left
  // out of this domain, so DisplayPanel's region stayed silent for every
  // capture; tests/contract/deviceContexts.test.js now pins the field.
  const {
    screenshot, screenshotLoading, screenshotProgress, screenshotTotalBytes, screenshotGallery,
    screenshotAnnouncement, screenshotSeq,
    autoScreenshot, setAutoScreenshot,
    takeScreenshot, cancelScreenshot, handleCommandWithAutoScreenshot,
    saveCurrentScreenshot, clearGallery, removeFromGallery, clearScreenshot,
  } = useScreenshot(connected, showToast, capabilities);
  const screenshotValue = useMemo(() => ({
    screenshot, screenshotLoading, screenshotProgress, screenshotTotalBytes, screenshotGallery,
    screenshotAnnouncement, screenshotSeq,
    autoScreenshot, setAutoScreenshot,
    takeScreenshot, cancelScreenshot, handleCommandWithAutoScreenshot,
    saveCurrentScreenshot, clearGallery, removeFromGallery, clearScreenshot,
  }), [
    screenshot, screenshotLoading, screenshotProgress, screenshotTotalBytes, screenshotGallery,
    screenshotAnnouncement, screenshotSeq,
    autoScreenshot, setAutoScreenshot,
    takeScreenshot, cancelScreenshot, handleCommandWithAutoScreenshot,
    saveCurrentScreenshot, clearGallery, removeFromGallery, clearScreenshot,
  ]);

  const {
    memorySlots, setMemorySlots, editingSlot, setEditingSlot,
    deleteSlotIndex, setDeleteSlotIndex, uploadResult, setUploadResult,
    isUploading, uploadProgress,
    frequencyUnit, selectedBand, setSelectedBand,
    selectedMode, setSelectedMode,
    frequencyValue, setFrequencyValue, validationError,
    slotName, setSlotName, nameError,
    clearSlots, refreshMemorySlots, handleEditSlot, handleSaveSlot,
    handleDeleteSlot, handleUnitChange, validateAndSave,
    handleUpload, handleSave, handleLoad, addNewSlot,
    saveStationToSlot, recallSlot,
  } = useMemorySlots(connected, deviceStatus, firmwareType, device, capabilities);
  const memory = useMemo(() => ({
    memorySlots, setMemorySlots, editingSlot, setEditingSlot,
    deleteSlotIndex, setDeleteSlotIndex, uploadResult, setUploadResult,
    isUploading, uploadProgress,
    frequencyUnit, selectedBand, setSelectedBand,
    selectedMode, setSelectedMode,
    frequencyValue, setFrequencyValue, validationError,
    slotName, setSlotName, nameError,
    clearSlots, refreshMemorySlots, handleEditSlot, handleSaveSlot,
    handleDeleteSlot, handleUnitChange, validateAndSave,
    handleUpload, handleSave, handleLoad, addNewSlot,
    saveStationToSlot, recallSlot,
  }), [
    memorySlots, setMemorySlots, editingSlot, setEditingSlot,
    deleteSlotIndex, setDeleteSlotIndex, uploadResult, setUploadResult,
    isUploading, uploadProgress,
    frequencyUnit, selectedBand, setSelectedBand,
    selectedMode, setSelectedMode,
    frequencyValue, setFrequencyValue, validationError,
    slotName, setSlotName, nameError,
    clearSlots, refreshMemorySlots, handleEditSlot, handleSaveSlot,
    handleDeleteSlot, handleUnitChange, validateAndSave,
    handleUpload, handleSave, handleLoad, addNewSlot,
    saveStationToSlot, recallSlot,
  ]);

  const {
    tuneInput, setTuneInput, tuneUnit,
    tuningInProgress, tuningStatus,
    handleTuneToFrequency, tuneToFreqHz, cancelTuning, switchUnit,
  } = useTuning(connected, deviceStatus, showToast, firmwareType, device);
  const tuning = useMemo(() => ({
    tuneInput, setTuneInput, tuneUnit,
    tuningInProgress, tuningStatus,
    handleTuneToFrequency, tuneToFreqHz, cancelTuning, switchUnit,
  }), [tuneInput, setTuneInput, tuneUnit, tuningInProgress, tuningStatus, handleTuneToFrequency, tuneToFreqHz, cancelTuning, switchUnit]);

  const {
    showSoundPopup, micError, audioRef, audioStreamRef, audioActive,
    inputDevices, outputDevices, inputId, outputId, outputSupported,
    openSoundPopup, closeSoundPopup, handleSoundContinue,
    selectInput, selectOutput, stopAudio,
  } = useAudio();
  const audio = useMemo(() => ({
    showSoundPopup, micError, audioRef, audioStreamRef, audioActive,
    inputDevices, outputDevices, inputId, outputId, outputSupported,
    openSoundPopup, closeSoundPopup, handleSoundContinue,
    selectInput, selectOutput, stopAudio,
  }), [
    showSoundPopup, micError, audioRef, audioStreamRef, audioActive,
    inputDevices, outputDevices, inputId, outputId, outputSupported,
    openSoundPopup, closeSoundPopup, handleSoundContinue,
    selectInput, selectOutput, stopAudio,
  ]);

  // Sized for the three control rows in PipControls (tune+band / mode+step /
  // volume) — same sizing page.js used before this call moved here.
  const { supported: pipSupported, container: pipContainer, isOpen: pipOpen, toggle: pipToggle } =
    useDocumentPip({ width: 380, height: 280, title: translate('home.pipWindowTitle') });
  const pip = useMemo(() => ({
    supported: pipSupported, container: pipContainer, isOpen: pipOpen, toggle: pipToggle,
  }), [pipSupported, pipContainer, pipOpen, pipToggle]);

  const {
    pendingConfig, pendingSummary, applying, applyStatus,
    applyPending, cancelApply, dismissPending, shareCurrentConfig,
  } = useShareConfig({ connected, deviceStatus, tuneToFreqHz, cancelTuning, showToast, profile: device });
  const share = useMemo(() => ({
    pendingConfig, pendingSummary, applying, applyStatus,
    applyPending, cancelApply, dismissPending, shareCurrentConfig,
  }), [pendingConfig, pendingSummary, applying, applyStatus, applyPending, cancelApply, dismissPending, shareCurrentConfig]);

  const value = useMemo(
    () => ({
      serial, tuning, memory, screenshot: screenshotValue, toast: toastValue,
      audio, pip, share,
    }),
    [serial, tuning, memory, screenshotValue, toastValue, audio, pip, share]
  );

  return (
    <DeviceControlContext.Provider value={value}>
      {children}
    </DeviceControlContext.Provider>
  );
}

export function useDeviceControlContext() {
  const ctx = useContext(DeviceControlContext);
  if (!ctx) {
    throw new Error('useDeviceControlContext must be used within a DeviceControlProvider');
  }
  return ctx;
}
