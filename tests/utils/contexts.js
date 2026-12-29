import { vi } from 'vitest';
import { DeviceControlContext } from '@/context/DeviceControlContext';
import { DeviceStatusContext } from '@/context/DeviceStatusContext';
import { formatFirmwareVersion, getFirmwareType } from '@/const/firmware';
import { DEFAULT_DEVICE_ID, getDevice } from '@/devices/registry';
import { DETECTOR_STATUS } from '@/services/FirmwareDetector';
import { renderWithIntl } from './render';

// Doubles for the two device contexts, so a component test can put the app in
// any connection/firmware state without a serial port behind it.
//
// Device identity and capabilities come from the REAL registry
// (getDevice().resolveCapabilities), so a test for "2.38 official" sees exactly
// what the app would. Every callback is a vi.fn(). The key sets are pinned to
// the real providers by tests/contract/deviceContexts.test.js: adding a field
// to a provider fails that test until it is added here too.

/**
 * @param {object} [o]
 * @param {string} [o.deviceId]     registry id, default official
 * @param {number|null} [o.version] firmware version as reported (e.g. 238)
 * @param {object|null} [o.deviceStatus] a parsed status frame
 * @param {string|null} [o.detectorStatus] a DETECTOR_STATUS value
 */
export function makeDeviceStatus({ deviceId = DEFAULT_DEVICE_ID, version = null, deviceStatus = null, detectorStatus = null, detection = {}, ...rest } = {}) {
  const device = getDevice(deviceId);
  return {
    deviceStatus,
    device,
    capabilities: device.resolveCapabilities(version),
    version,
    versionLabel: formatFirmwareVersion(version),
    firmwareType: getFirmwareType(version),
    detection: {
      decision: null,
      reconnectNeeded: false,
      status: detectorStatus,
      identityConfirmed: detectorStatus === DETECTOR_STATUS.CONFIRMED,
      dismiss: vi.fn(),
      dismissReconnect: vi.fn(),
      confirmBerndt: vi.fn(),
      resetFirmwareChoice: vi.fn(),
      keepFirmwareChoice: vi.fn(),
      redetectFirmware: vi.fn(),
      berndtInfo: getDevice('berndt'),
      ...detection,
    },
    ...rest,
  };
}

const ref = () => ({ current: null });

/** Control-context domains with idle defaults; `overrides` merge per domain. */
export function makeDeviceControl(overrides = {}) {
  const domains = {
    serial: {
      connected: false, baudRate: 115200, setBaudRate: vi.fn(), transport: 'usb', setTransport: vi.fn(),
      bleAvailable: true, usbAvailable: true, connect: vi.fn(), disconnect: vi.fn(),
    },
    tuning: {
      tuneInput: '', setTuneInput: vi.fn(), tuneUnit: 'kHz',
      tuningInProgress: false, tuningStatus: null,
      handleTuneToFrequency: vi.fn(), tuneToFreqHz: vi.fn(), cancelTuning: vi.fn(), switchUnit: vi.fn(),
    },
    memory: {
      memorySlots: [], setMemorySlots: vi.fn(), editingSlot: null, setEditingSlot: vi.fn(),
      deleteSlotIndex: null, setDeleteSlotIndex: vi.fn(), uploadResult: null, setUploadResult: vi.fn(),
      isUploading: false, uploadProgress: null,
      frequencyUnit: 'kHz', selectedBand: '', setSelectedBand: vi.fn(),
      selectedMode: '', setSelectedMode: vi.fn(),
      frequencyValue: '', setFrequencyValue: vi.fn(), validationError: '',
      slotName: '', setSlotName: vi.fn(), nameError: '',
      clearSlots: vi.fn(), refreshMemorySlots: vi.fn(), handleEditSlot: vi.fn(), handleSaveSlot: vi.fn(),
      handleDeleteSlot: vi.fn(), handleUnitChange: vi.fn(), validateAndSave: vi.fn(),
      handleUpload: vi.fn(), handleSave: vi.fn(), handleLoad: vi.fn(), addNewSlot: vi.fn(),
      saveStationToSlot: vi.fn(), recallSlot: vi.fn(),
    },
    screenshot: {
      screenshot: null, screenshotLoading: false, screenshotProgress: 0, screenshotTotalBytes: 0, screenshotGallery: [],
      screenshotAnnouncement: '', screenshotSeq: 0,
      autoScreenshot: false, setAutoScreenshot: vi.fn(),
      takeScreenshot: vi.fn(), cancelScreenshot: vi.fn(), handleCommandWithAutoScreenshot: vi.fn(),
      saveCurrentScreenshot: vi.fn(), clearGallery: vi.fn(), removeFromGallery: vi.fn(), clearScreenshot: vi.fn(),
    },
    toast: { toasts: [], showToast: vi.fn(), dismissToast: vi.fn(), pauseToast: vi.fn(), resumeToast: vi.fn() },
    audio: {
      showSoundPopup: false, micError: null, audioRef: ref(), audioStreamRef: ref(), audioActive: false,
      inputDevices: [], outputDevices: [], inputId: '', outputId: '', outputSupported: false,
      openSoundPopup: vi.fn(), closeSoundPopup: vi.fn(), handleSoundContinue: vi.fn(),
      selectInput: vi.fn(), selectOutput: vi.fn(), stopAudio: vi.fn(),
    },
    pip: { supported: false, container: null, isOpen: false, toggle: vi.fn() },
    share: {
      pendingConfig: null, pendingSummary: null, applying: false, applyStatus: null,
      applyPending: vi.fn(), cancelApply: vi.fn(), dismissPending: vi.fn(), shareCurrentConfig: vi.fn(),
    },
  };
  for (const [domain, values] of Object.entries(overrides)) {
    if (!(domain in domains)) throw new Error(`makeDeviceControl: unknown domain "${domain}"`);
    domains[domain] = { ...domains[domain], ...values };
  }
  return domains;
}

export function DeviceContexts({ status = makeDeviceStatus(), control = makeDeviceControl(), children }) {
  return (
    <DeviceStatusContext.Provider value={status}>
      <DeviceControlContext.Provider value={control}>{children}</DeviceControlContext.Provider>
    </DeviceStatusContext.Provider>
  );
}

/**
 * renderWithIntl inside both device contexts. Returns the values used, so a
 * test can assert on the vi.fn() callbacks and `rerender` with new ones.
 */
export function renderWithDevice(ui, { status = makeDeviceStatus(), control = makeDeviceControl(), wrapper: Extra, ...options } = {}) {
  // An extra wrapper (a PanelsProvider, say) goes INSIDE the device contexts.
  const Wrapper = ({ children }) => (
    <DeviceContexts status={status} control={control}>{Extra ? <Extra>{children}</Extra> : children}</DeviceContexts>
  );
  return { status, control, ...renderWithIntl(ui, { wrapper: Wrapper, ...options }) };
}
