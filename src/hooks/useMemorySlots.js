'use client';
import { useState, useEffect, useRef, useCallback } from 'react';
import eventBus from '@/class/EventBus';
import { t } from '@/i18n/t';
import serialService from '@/services/SerialService';
import awaitQueueIdle from '@/functions/awaitQueueIdle';
import saveMemorySlots from '@/functions/saveMemorySlots';
import loadMemorySlots from '@/functions/loadMemorySlots';
import uploadMemorySlots from '@/functions/uploadMemorySlots';
import { MEMORY_NAME_MAX, memoryNameError, toMemoryName } from '@/functions/memoryNames';
import { bandHasMode, findBandForFrequency, bandKeyFromDevice, getBandRange, toDeviceBandName } from '@/const/bands';

// The slots outlive a remount of the provider that owns this hook. A language
// switch remounts the [locale] layout (DeviceSession) while the port stays
// open, and only the controller page reads the memory at connect, so on a
// content page the dock, and the guests of a running share, were left with
// none until the next connect.
let lastSlots = [];

export default function useMemorySlots(connected, deviceStatus, firmwareType = null, profile = null, capabilities = null) {
  const [memorySlots, setMemorySlots] = useState(() => (connected && serialService.connected ? lastSlots : []));
  useEffect(() => { lastSlots = memorySlots; }, [memorySlots]);
  useEffect(() => () => { if (!serialService.connected) lastSlots = []; }, []);
  const [editingSlot, setEditingSlot] = useState(null);
  const [deleteSlotIndex, setDeleteSlotIndex] = useState(null);
  const [uploadResult, setUploadResult] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);

  // Editing form state
  const [frequencyUnit, setFrequencyUnit] = useState('Hz');
  const [selectedBand, setSelectedBand] = useState('');
  const [selectedMode, setSelectedMode] = useState('');
  const [frequencyValue, setFrequencyValue] = useState('');
  const [validationError, setValidationError] = useState('');
  const [slotName, setSlotName] = useState('');
  const [nameError, setNameError] = useState('');

  // Latest device status, read (not subscribed) by handleEditSlot so it can
  // pre-fill the editor with the radio's live values without re-creating the
  // callback — and re-rendering every memory slot — on each status frame.
  const deviceStatusRef = useRef(null);
  useEffect(() => { deviceStatusRef.current = deviceStatus; }, [deviceStatus]);

  // The active device's memory-slot count — 0 when it has no memory
  // capability at all (Berndt, until its index tables exist). Read from the
  // version-RESOLVED `capabilities` (see useFirmware.js's own doc comment:
  // consumers must never read a device's static `capabilities` field —
  // a module-level frozen object can't know a runtime version), reused by
  // every consumer below instead of each one re-deriving it or restating a
  // literal count of its own (official/Monster: 99; a future device may
  // differ, e.g. Berndt's eventual 64).
  const slotCount = capabilities?.memory?.slots ?? 0;
  // Slot names: official 2.42+ only (see src/functions/memoryNames.js). Below
  // that a name is never stored, shown in the editor or sent.
  const names = Boolean(capabilities?.memory?.names);

  useEffect(() => {
    const handleMemorySlot = ({ index, band, frequency, mode, name = '' }) => {
      if (index == null) return;
      setMemorySlots(prev => {
        const newSlots = [...prev];
        newSlots[index - 1] = { slotNumber: index, band, frequency, mode, name };
        return newSlots;
      });
    };
    eventBus.on('memorySlot', handleMemorySlot);
    return () => eventBus.off('memorySlot', handleMemorySlot);
  }, []);

  const clearSlots = useCallback(() => setMemorySlots([]), []);

  // Disconnect cleanup: this hook already takes `connected` as an
  // argument, so it owns clearing its own slot list when the connection
  // drops instead of an external effect reaching in to call
  // `clearSlots()`. Reset in response to an external event (serial
  // disconnect) — not derived render state, same as Overlays.js's
  // identical suppression for `setShowThemeEditor(false)`.
  useEffect(() => {
    if (!connected) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      clearSlots();
    }
  }, [connected, clearSlots]);

  const refreshMemorySlots = useCallback(async () => {
    if (!connected) return;
    setMemorySlots([]);
    await serialService.sendCommand('showMemorySlots');
    eventBus.emit('addLog', { message: t('memorySlots.refreshed') });
  }, [connected]);

  // Recall a slot with the active profile's one-command form (Monster's
  // `*<n>`, via profile.buildSlotRecall) when it exists. Returns whether it
  // was handled here so the caller (page.js's onPlaySlot) falls back to the
  // existing tuneToFreqHz-driven recall — the only option on the official
  // firmware, which has no absolute recall command — when it isn't.
  const recallSlot = useCallback(async slot => {
    if (!connected || !profile?.buildSlotRecall || slot?.slotNumber == null) return false;
    // `*N` goes past CommandQueue: a press still queued (a guest's Next band)
    // would land after it and move the radio off the slot.
    await awaitQueueIdle();
    await serialService.writeRaw(profile.buildSlotRecall(slot.slotNumber));
    // A recall bypasses useTuning, but it is a tune all the same (MobileSheet).
    eventBus.emit('radio:tuneStarted', { freqHz: slot.frequency });
    return true;
  }, [connected, profile]);

  const handleEditSlot = useCallback(index => {
    const slot = memorySlots[index];
    const ds = deviceStatusRef.current;

    // "Edit" captures the radio's live frequency/band/mode into the slot
    // (classic VFO → Memory). Fall back to the slot's stored values when the
    // device isn't connected or hasn't sent a status frame yet.
    let mode = slot?.mode || '';
    let freq = slot?.frequency || 0;
    // The <select> is keyed by BAND_FREQUENCY_RANGES keys, the slot stores the
    // device name — '15M' has to resolve to '15M_SW' or '15M' by frequency.
    let band = bandKeyFromDevice(slot?.band || '', freq);

    if (ds && ds.frequencyHz > 0) {
      freq = ds.frequencyHz;
      mode = ds.mode || mode;
      const bandInfo = findBandForFrequency(ds.frequencyHz, ds.bandName, ds.mode, firmwareType);
      band = bandInfo?.name || band;
    }

    let unit = 'Hz';
    let value = freq;
    if (freq >= 1000000) {
      unit = 'MHz';
      value = (freq / 1000000).toFixed(6);
    } else if (freq >= 1000) {
      unit = 'kHz';
      value = (freq / 1000).toFixed(3);
    }
    setFrequencyUnit(unit);
    setSelectedBand(band);
    setSelectedMode(mode);
    setFrequencyValue(value.toString());
    setValidationError('');
    // The name is the slot's own: capturing the live radio does not change it.
    setSlotName(slot?.name ?? '');
    setNameError('');
    setEditingSlot(index);
  }, [memorySlots, firmwareType]);

  // Save an EiBi station into the first empty memory slot as a staged local
  // entry; the user writes it to the device with the Upload button. Band is
  // derived the same way the EiBi card labels it (findBandForFrequency) —
  // seeded with the radio's live band so a station inside it keeps that band
  // instead of being re-labelled (MW1 vs MW2 are indistinguishable by Hz).
  // The slot count comes from the active device's own capability, not a
  // number restated here — different firmwares disagree (99 vs Berndt's 64).
  const saveStationToSlot = useCallback(station => {
    const freqHz = station?.freqHz;
    if (!freqHz || freqHz <= 0) {
      return { ok: false, error: t('memorySlots.saveStation.noFrequency') };
    }
    const mode = station.mode || 'AM';
    const bandInfo = findBandForFrequency(freqHz, deviceStatusRef.current?.bandName || '', mode, firmwareType);
    if (!bandInfo) {
      const name = station.station || t('memorySlots.saveStation.defaultName');
      return { ok: false, error: t('memorySlots.saveStation.outsideBand', { name }) };
    }

    let slotNumber = null;
    for (let n = 1; n <= slotCount; n++) {
      const existing = memorySlots.find(s => s?.slotNumber === n);
      const empty = !existing || !existing.band || !existing.mode || !existing.frequency || existing.frequency <= 0;
      if (empty) { slotNumber = n; break; }
    }
    if (slotNumber === null) {
      return { ok: false, error: t('memorySlots.saveStation.allSlotsFull', { count: slotCount }) };
    }

    setMemorySlots(prev => {
      const newSlots = [...prev];
      // Slots go on the wire as `#NN,BAND,…`, so store the device name
      // On 2.42+ the station's name comes along, made to fit the firmware.
      const slotData = { slotNumber, band: toDeviceBandName(bandInfo.name), frequency: freqHz, mode, name: names ? toMemoryName(station.station) : '', modified: true };
      const idx = newSlots.findIndex(s => s?.slotNumber === slotNumber);
      if (idx >= 0) newSlots[idx] = slotData;
      else newSlots.push(slotData);
      return newSlots;
    });
    return { ok: true, slotNumber };
  }, [memorySlots, firmwareType, slotCount, names]);

  const handleSaveSlot = useCallback(data => {
    setMemorySlots(prev => {
      const newSlots = [...prev];
      newSlots[editingSlot] = { ...prev[editingSlot], ...data, modified: true };
      return newSlots;
    });
    setEditingSlot(null);
  }, [editingSlot]);

  const handleDeleteSlot = useCallback(() => {
    setMemorySlots(prev => {
      const newSlots = [...prev];
      const slot = newSlots[deleteSlotIndex];
      if (slot) {
        newSlots[deleteSlotIndex] = { ...slot, frequency: 0, band: '', mode: '', name: '', modified: true };
      }
      return newSlots;
    });
    setDeleteSlotIndex(null);
  }, [deleteSlotIndex]);

  // Both updates run at the callback level — nesting setFrequencyValue inside
  // the setFrequencyUnit updater made the conversion run twice in dev
  // StrictMode (updaters must stay pure).
  const handleUnitChange = useCallback(newUnit => {
    setFrequencyValue(prevValue => {
      if (!prevValue || prevValue === '') return prevValue;
      const currentValue = parseFloat(prevValue);
      if (isNaN(currentValue)) return prevValue;
      let valueInHz = currentValue;
      if (frequencyUnit === 'kHz') valueInHz = currentValue * 1000;
      else if (frequencyUnit === 'MHz') valueInHz = currentValue * 1000000;
      let newValue = valueInHz;
      if (newUnit === 'kHz') newValue = (valueInHz / 1000).toFixed(3);
      else if (newUnit === 'MHz') newValue = (valueInHz / 1000000).toFixed(6);
      else newValue = Math.round(valueInHz);
      return newValue.toString();
    });
    setFrequencyUnit(newUnit);
  }, [frequencyUnit]);

  const validateAndSave = useCallback(formData => {
    setValidationError('');
    setNameError('');
    // Trimmed: the read-back drops trailing spaces (WireDecoder trims lines),
    // and a name that could never verify is not worth storing.
    const name = names ? String(formData.name ?? '').trim() : '';
    const nameProblem = names ? memoryNameError(name) : null;
    if (nameProblem) {
      setNameError(nameProblem === 'tooLong'
        ? t('memorySlots.validation.nameTooLong', { max: MEMORY_NAME_MAX })
        : t('memorySlots.validation.nameNotAscii'));
      return false;
    }
    let freqInput = String(formData.frequency).trim().replace(/\s+/g, '').replace(/[^0-9.]/g, '');
    freqInput = freqInput.replace(/^0+(?=\d)/, '');
    const freqValue = parseFloat(freqInput);
    if (!freqInput || isNaN(freqValue) || freqValue <= 0) {
      setValidationError(t('memorySlots.validation.invalidNumber'));
      return false;
    }
    let frequencyInHz = freqValue;
    if (formData.unit === 'kHz') frequencyInHz = freqValue * 1000;
    else if (formData.unit === 'MHz') frequencyInHz = freqValue * 1000000;
    const finalFrequency = Math.round(frequencyInHz);
    if (finalFrequency <= 0) {
      setValidationError(t('memorySlots.validation.mustBePositive'));
      return false;
    }
    const bandRange = getBandRange(formData.band, firmwareType);
    if (!bandRange) {
      setValidationError(t('memorySlots.validation.unknownBand', { band: formData.band }));
      return false;
    }
    if (finalFrequency < bandRange.min || finalFrequency > bandRange.max) {
      const minMHz = (bandRange.min / 1000000).toFixed(3);
      const maxMHz = (bandRange.max / 1000000).toFixed(3);
      setValidationError(t('memorySlots.validation.outOfRange', {
        freq: (finalFrequency / 1000000).toFixed(3),
        band: formData.band,
        min: minMHz,
        max: maxMHz,
      }));
      return false;
    }
    if (!bandHasMode(bandRange, formData.mode)) {
      setValidationError(t('memorySlots.validation.modeIncompatible', {
        mode: formData.mode,
        band: formData.band,
        modes: bandRange.modes.join(', '),
      }));
      return false;
    }
    // formData.band is a table key; the slot (and the upload) needs the device
    // name, otherwise '15M_SW' would reach the firmware as "No such band".
    handleSaveSlot({ band: toDeviceBandName(formData.band), frequency: finalFrequency, mode: formData.mode, ...(names ? { name } : {}) });
    return true;
  }, [handleSaveSlot, firmwareType, names]);

  const handleUpload = useCallback(async () => {
    if (!connected) return;
    setIsUploading(true);
    setUploadResult(null);

    // Snapshot what we're uploading for post-upload verification
    const uploadedSlots = memorySlots
      .filter(s => s && s.frequency > 0 && s.band && s.mode)
      .map(s => ({ slotNumber: s.slotNumber, band: s.band, frequency: s.frequency, mode: s.mode, name: s.name ?? '' }));

    try {
      const serialProxy = { writer: serialService.writer };
      const result = await uploadMemorySlots(memorySlots, serialProxy, (current, total) => {
        setUploadProgress({ current, total });
      }, { names });
      setUploadProgress(null);

      // Verify by reading back from device
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Collect device slots directly via EventBus during refresh
      const deviceSlots = new Map();
      const verifyHandler = ({ index, band, frequency, mode, name = '' }) => {
        deviceSlots.set(index, { slotNumber: index, band, frequency, mode, name });
      };
      eventBus.on('memorySlot', verifyHandler);

      setMemorySlots([]);
      await serialService.sendCommand('showMemorySlots');
      await new Promise(resolve => setTimeout(resolve, 2000));

      eventBus.off('memorySlot', verifyHandler);

      // Compare device state to what we uploaded
      let verifiedCount = 0;
      const mismatches = [];

      for (const uploaded of uploadedSlots) {
        const deviceSlot = deviceSlots.get(uploaded.slotNumber);
        if (
          deviceSlot &&
          deviceSlot.band === uploaded.band &&
          deviceSlot.frequency === uploaded.frequency &&
          deviceSlot.mode === uploaded.mode &&
          (!names || deviceSlot.name === uploaded.name)
        ) {
          verifiedCount++;
        } else {
          mismatches.push(uploaded.slotNumber);
        }
      }

      if (mismatches.length > 0) {
        eventBus.emit('addLog', {
          message: t('memorySlots.verify.mismatch', {
            verified: verifiedCount,
            total: uploadedSlots.length,
            slots: mismatches.join(', '),
          })
        });
      } else {
        eventBus.emit('addLog', {
          message: t('memorySlots.verify.allConfirmed', { count: verifiedCount })
        });
      }

      setUploadResult({
        ...result,
        verifiedCount,
        totalExpected: uploadedSlots.length,
        success: result.errorCount === 0 && mismatches.length === 0,
      });
    } catch {
      setUploadProgress(null);
      setUploadResult({ success: false, uploadedCount: 0, errorCount: 1 });
      await new Promise(resolve => setTimeout(resolve, 1000));
      await refreshMemorySlots();
    } finally {
      setIsUploading(false);
    }
  }, [connected, memorySlots, refreshMemorySlots, names]);

  const handleSave = useCallback(() => saveMemorySlots(memorySlots, slotCount), [memorySlots, slotCount]);

  const handleLoad = useCallback((file) => {
    loadMemorySlots(file, setMemorySlots, false, slotCount, { names });
  }, [slotCount, names]);

  const addNewSlot = useCallback((slotNumber) => {
    const newSlot = { slotNumber, band: '', frequency: 0, mode: '', name: '' };
    // The new slot is appended at the end, so its index is the current length.
    // Scheduling the edit outside the updater keeps the updater pure
    // (StrictMode runs updaters twice in dev).
    const newIndex = memorySlots.length;
    setMemorySlots(prev => [...prev, newSlot]);
    handleEditSlot(newIndex);
  }, [memorySlots, handleEditSlot]);

  return {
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
  };
}
