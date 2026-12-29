// Relative imports with an explicit `.js` extension, not the `@/` alias:
// this module resolves under plain Node's own ESM resolution (reached from
// the plain-Node test suite, scripts/test-devices.mjs, via
// ConnectionService.js), without relying on
// scripts/firmware-test-loader.mjs — the loader hook that suite registers
// to reach every OTHER `@/`-aliased module. See src/devices/registry.js
// for the established pattern. `@/` still works fine for every OTHER
// (bundled) caller of this file.
import eventBus from '../../class/EventBus.js';
import commandQueue from '../../class/CommandQueue.js';
import config from '../../const/config.js';
import ble from '../../const/ble.js';
import { getDevice, DEFAULT_DEVICE_ID } from '../../devices/registry.js';
import { t } from '../../i18n/t.js';
import { holdPortLock } from '../portLock.js';
import WireDecoder from './WireDecoder.js';
import { createWritePacer, createPacedRefusal, PACED_MAX_PENDING, effectiveGapMs } from './writePacer.js';

const encoder = new TextEncoder();

// Rejects with a TimeoutError naming the step when `promise` has not settled
// within `ms`. The step's own promise is left behind: Web Bluetooth has no way
// to cancel it, and gatt.disconnect() before a retry is what ends it.
function withTimeout(promise, ms, step) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException(t('connection.bleStepTimedOut', { step, seconds: Math.round(ms / 1000) }), 'TimeoutError')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// requestDevice() rejects with NotFoundError for a closed chooser AND for
// cases where no chooser could open (Chromium bluetooth_error.cc). These are
// the second kind, matched on short pieces of Chromium's fixed English
// messages and named with fixed words (the message itself is never shown or
// sent). Fail-safe: any other NotFoundError, a reworded one included, stays
// a cancel, so a person who closed the chooser never gets an error.
const PICKER_FAILURES = [
  [/adapter not available/i, 'bt-no-adapter'],
  [/permission to scan/i, 'bt-permission'],
  [/globally disabled|disabled web bluetooth/i, 'bt-disabled'],
  [/not supported on this platform|low energy not available/i, 'bt-unsupported'],
  [/exist anymore/i, 'bt-vanished'],
];

/** The fixed word for a requestDevice() NotFoundError that is not a closed chooser, else null (a cancel). */
export function blePickerFailure(err) {
  if (err?.name !== 'NotFoundError') return null;
  const message = String(err.message ?? '');
  for (const [pattern, word] of PICKER_FAILURES) if (pattern.test(message)) return word;
  return null;
}

// Chromium: the adapter has dropped the device object. Every later call on it
// fails the same way until a new requestDevice(), so it is never retried.
const OUT_OF_RANGE = /no longer in range/i;
// startNotifications(): the computer sees no notify property or no CCCD on
// the radio's TX characteristic. Structural (usually a stale service list),
// so final. Other NotSupportedErrors at that step ("GATT operation failed for
// unknown reason.", "GATT Error Unknown.") are a CCCD write that did not go
// through, worth one more attempt.
const NOTIFY_UNSUPPORTED = /GATT Error: Not supported/i;
const NOTIFY_TRANSIENT = /failed for unknown reason|GATT Error Unknown/i;

/** Whether a failed GATT step is worth another attempt (_openGatt). */
export function bleRetryable(err, step) {
  const message = String(err?.message ?? '');
  if (err?.name === 'TimeoutError') return true;
  if (err?.name === 'NetworkError') return !OUT_OF_RANGE.test(message);
  if (err?.name === 'NotSupportedError' && step === 'notify') return NOTIFY_TRANSIENT.test(message);
  return false;
}

/**
 * The name a failed GATT set-up reports: the DOMException class, or a fixed
 * word where the class alone would hide what to do ('ServiceNotFound',
 * 'bt-out-of-range', 'bt-notify-unsupported'). Never the message.
 */
export function bleGattFailure(err) {
  const message = String(err?.message ?? (err ? err : ''));
  // 'not found' as well: a non-Chromium Web Bluetooth (Bluefy, WebBLE on iOS)
  // words a missing service its own way.
  if (message.includes('No Services matching UUID') || message.includes('not found')) return 'ServiceNotFound';
  if (err?.name === 'NetworkError' && OUT_OF_RANGE.test(message)) return 'bt-out-of-range';
  if (err?.name === 'NotSupportedError' && NOTIFY_UNSUPPORTED.test(message)) return 'bt-notify-unsupported';
  return err?.name;
}

/**
 * Bluetooth LE transport — Web Bluetooth client for the firmware's
 * Nordic UART Service (NUS). Same shape as UsbSerialTransport:
 * `connect`, `disconnect`, `sendCommand`, `writeRaw`, `screenshotMode`,
 * `connected`, and `writer`.
 *
 * The `writer` getter returns a thin proxy with the same `.write(bytes)`
 * surface as a `WritableStreamDefaultWriter`, so legacy helpers
 * (`tuneToFrequency`, `uploadMemorySlots`, `sendThemeCommand`) that build
 * their own `{ writer }` object keep working without modification.
 * Outbound payloads are chunked to stay well under typical ATT MTUs.
 */
class BleTransport {
  constructor() {
    this.device = null;
    this.server = null;
    this.service = null;
    this.rxCh = null;
    this.txCh = null;
    this.decoder = null;
    this.wireDecoder = new WireDecoder(config.ble.screenshotTimeout);
    this._connected = false;
    this._screenshotMode = false;
    // 'without-response' until the link proves it can't take our chunk size
    // (MTU too small) — then 'with-response' for the rest of the session.
    this._writeMode = 'without-response';
    this._writer = this._buildWriter();
    this._onDisconnect = this._onDisconnect.bind(this);
    this._onNotify = this._onNotify.bind(this);
    // Active firmware profile — see ConnectionService.setProfile. Defaults
    // to official so a transport used before any explicit setProfile() call
    // (e.g. a fresh page load) behaves exactly as when this file hard-coded
    // the official command map.
    this.profile = getDevice(DEFAULT_DEVICE_ID);
    // Optional raw-byte observation point set via setRawTap() — see
    // ConnectionService.setRawTap for why this exists. null in the common
    // case, checked once per notification with no other cost.
    this._rawTap = null;
    // Write spacing for a profile that declares commandGapMs — one pacer per
    // transport, never shared (see writePacer.js).
    this._pacer = createWritePacer();
    // A minimum spacing imposed from OUTSIDE the profile — see
    // setPacingFloorMs below. 0 in every ordinary session.
    this._pacingFloorMs = 0;
    // Releases this page's "radio connected" beacon (src/services/portLock.js).
    this._releasePortLock = null;
  }

  setRawTap(fn) {
    this._rawTap = fn;
  }

  setProfile(profile) {
    const prevGapMs = this._effectiveGapMs();
    this.profile = profile;
    this.wireDecoder.setProfile(profile);
    this._seedPacerIfNowPaced(prevGapMs);
  }

  // Minimum write spacing imposed from outside the profile, pushed in by
  // ConnectionService when the firmware detector gives up on identifying
  // the radio. Separate from setProfile because it is NOT an identity claim:
  // no profile is switched to, the command map does not change, only the
  // pace does. `_reserveWrite` takes whichever of the two is longer.
  setPacingFloorMs(ms) {
    const prevGapMs = this._effectiveGapMs();
    this._pacingFloorMs = ms > 0 ? ms : 0;
    this._seedPacerIfNowPaced(prevGapMs);
  }

  _effectiveGapMs() {
    return effectiveGapMs({ profileGapMs: this.profile?.commandGapMs, floorMs: this._pacingFloorMs });
  }

  // An unpaced stretch stamps nothing, so a gap that RISES from zero would
  // otherwise hand its first write an open window the radio does not have —
  // the device gates on what it received, not on what the app believed it
  // was. See writePacer.seed.
  _seedPacerIfNowPaced(prevGapMs) {
    if (prevGapMs === 0 && this._effectiveGapMs() > 0) this._pacer.seed(Date.now());
  }

  // Forwarded to the shared WireDecoder — see UsbSerialTransport.setDetector.
  setDetector(detector, opts) {
    this.wireDecoder.setDetector(detector, opts);
  }

  // A stable per-physical-device key for firmware-profile persistence.
  // Unlike USB there is no separate baud rate to remember for BLE (GATT has
  // no line rate), only the profile id.
  getDeviceKey() {
    if (!this.device || !this.device.id) return null;
    return `ble:${this.device.id}`;
  }

  get connected() {
    return this._connected;
  }

  // GATT has no line rate. Present so ConnectionService can read one getter
  // whichever transport is active.
  get baudRate() {
    return null;
  }

  get screenshotMode() {
    return this._screenshotMode;
  }

  set screenshotMode(value) {
    this._screenshotMode = value;
  }

  get writer() {
    return this._connected ? this._writer : null;
  }

  _buildWriter() {
    return {
      write: async bytes => this._writeBytes(bytes),
    };
  }

  async connect() {
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      eventBus.emit('addLog', { message: t('connection.webBluetoothNotSupported') });
      // An error, not a cancel: the Connect card says why (stage 'api').
      eventBus.emit('bleConnectError', { name: 'NotSupportedError', stage: 'api' });
      return false;
    }

    try {
      this.device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [ble.serviceUuid] }],
      });
    } catch (err) {
      const failure = blePickerFailure(err);
      if (!failure && err && (err.name === 'NotFoundError' || err.name === 'AbortError')) {
        eventBus.emit('addLog', { message: t('connection.blePairingCancelled') });
      } else {
        eventBus.emit('addLog', { message: t('connection.blePairingFailed', { error: err?.message }) });
        eventBus.emit('bleConnectError', { name: failure ?? err?.name, stage: 'picker' });
      }
      this.device = null;
      return false;
    }

    // A radio was chosen: from here the attempt is opening the link.
    eventBus.emit('connectPicked', { transport: 'ble' });

    try {
      await this._openGatt();
      // Only now: a failed attempt above also fires this event, and that is
      // not a lost radio.
      this.device.addEventListener('gattserverdisconnected', this._onDisconnect);

      this.decoder = new TextDecoder();
      this.wireDecoder.reset();
      this.wireDecoder.setScreenshotTimeoutMs(config.ble.screenshotTimeout);
      this._writeMode = 'without-response';

      this.txCh.addEventListener('characteristicvaluechanged', this._onNotify);

      this._connected = true;
      // The radio takes one Bluetooth link: other tabs of this app can say a
      // radio is connected here. No device id in the name, only 'ble'.
      this._releasePortLock = holdPortLock({ family: 'ats', role: 'controller', device: 'ble' });
      const label = (this.device && this.device.name) || 'ATS Mini';
      eventBus.emit('addLog', { message: t('connection.connectedBle', { label }) });
      eventBus.emit('connectionChange', true);
      return true;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (msg.includes('No Services matching UUID') || msg.includes('not found')) {
        eventBus.emit('addLog', {
          message: t('connection.nusServiceNotFound'),
        });
      } else {
        eventBus.emit('addLog', { message: t('connection.bleConnectFailed', { error: msg }) });
      }
      // After pairing, a NotFoundError means the service is missing, not that
      // the person closed the picker.
      eventBus.emit('bleConnectError', { name: bleGattFailure(err), stage: 'gatt' });
      await this._teardown(false);
      return false;
    }
  }

  // GATT connection, the UART service and its notifications, retried on a
  // GATT network failure, a step that does not answer in time
  // (ble.connectRetryDelaysMs, ble.gattTimeoutsMs) or a notify set-up that did
  // not go through (bleRetryable). A missing service, a device the browser no
  // longer has ("no longer in range") and a TX characteristic without notify
  // are final: another attempt cannot change them.
  async _openGatt() {
    const delays = ble.connectRetryDelaysMs ?? [];
    const { connect: connectMs, step: stepMs } = ble.gattTimeoutsMs;
    for (let attempt = 0; ; attempt += 1) {
      let step = 'connect';
      try {
        this.server = await withTimeout(this.device.gatt.connect(), connectMs, 'gatt.connect');
        step = 'service';
        this.service = await withTimeout(this.server.getPrimaryService(ble.serviceUuid), stepMs, 'getPrimaryService');
        step = 'characteristic';
        this.rxCh = await withTimeout(this.service.getCharacteristic(ble.rxUuid), stepMs, 'getCharacteristic');
        this.txCh = await withTimeout(this.service.getCharacteristic(ble.txUuid), stepMs, 'getCharacteristic');
        step = 'notify';
        await withTimeout(this.txCh.startNotifications(), stepMs, 'startNotifications');
        return;
      } catch (err) {
        if (!bleRetryable(err, step) || attempt >= delays.length) throw err;
        eventBus.emit('addLog', { message: t('connection.bleRetrying', { attempt: attempt + 2, error: err.message }) });
        // Unconditional: a connect() still pending reads `connected` false,
        // and disconnect() is what cancels it.
        try { this.device.gatt.disconnect(); } catch {}
        await new Promise(resolve => setTimeout(resolve, delays[attempt]));
      }
    }
  }

  async disconnect() {
    await this._teardown(true);
  }

  async _teardown(emitChange) {
    try {
      if (this.txCh) {
        this.txCh.removeEventListener('characteristicvaluechanged', this._onNotify);
        // A link that is gone cannot answer, and one that does not answer
        // must not hold the disconnect: until it ends, the page still shows
        // the radio as connected.
        if (this.device?.gatt?.connected) {
          try { await withTimeout(this.txCh.stopNotifications(), ble.stopNotificationsTimeoutMs, 'stopNotifications'); } catch {}
        }
      }
    } catch {}

    try {
      if (this.device) {
        this.device.removeEventListener('gattserverdisconnected', this._onDisconnect);
        // Unconditional: a connect() that never settled reads `connected`
        // false yet holds the radio's link; disconnect() cancels it.
        if (this.device.gatt) this.device.gatt.disconnect();
      }
    } catch {}

    this.device = null;
    this.server = null;
    this.service = null;
    this.rxCh = null;
    this.txCh = null;
    this.decoder = null;
    this.wireDecoder.reset();
    this._connected = false;
    this._screenshotMode = false;
    const releaseLock = this._releasePortLock;
    this._releasePortLock = null;
    if (releaseLock) releaseLock();

    commandQueue.clear();
    this._pacer.reset();

    if (emitChange) {
      eventBus.emit('addLog', { message: t('connection.disconnectedBle') });
      eventBus.emit('connectionChange', false);
    }
  }

  _onDisconnect() {
    // GATT dropped (radio off, out of range, etc). Let useSerial's
    // deviceLost handler call disconnect() to tear down state.
    eventBus.emit('addLog', { message: t('connection.bleDeviceDisconnected') });
    eventBus.emit('deviceLost');
  }

  _onNotify(event) {
    const value = event.target.value;
    if (!value) return;
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    // Copy before handing to the tap: defensive, matching UsbSerialTransport
    // — Web Bluetooth does not document whether a DataView's backing buffer
    // may be reused across notifications, so this makes no assumption either
    // way. Only allocated when a tap is actually set. Runs on every
    // notification regardless of screenshot mode, same as UsbSerialTransport.
    if (this._rawTap) this._rawTap(bytes.slice());
    if (this._screenshotMode === 'binary') {
      // Berndt's raw BMP transfer — see UsbSerialTransport's own comment
      // for why this bypasses TextDecoder entirely.
      this.wireDecoder.ingestBytes(bytes.slice());
    } else {
      const text = this.decoder ? this.decoder.decode(bytes, { stream: true }) : '';
      this.wireDecoder.ingest(text, this._screenshotMode);
    }
  }

  // Write spacing for a gated firmware — see UsbSerialTransport._reserveWrite
  // for why the slot is claimed ahead of the shared queue, why every write
  // goes through it, and why a gapless profile pays nothing.
  _reserveWrite() {
    const gapMs = effectiveGapMs({ profileGapMs: this.profile.commandGapMs, floorMs: this._pacingFloorMs });
    if (!gapMs) return { gapMs: 0, dueAt: 0 };

    if (this._pacer.reserve() > PACED_MAX_PENDING) {
      this._pacer.release();
      eventBus.emit('commandPacing', { refused: true, gapMs, pending: this._pacer.pendingCount });
      eventBus.emit('addLog', { message: t('connection.pacedWriteRefused', { seconds: Math.round(gapMs / 1000) }) });
      return null;
    }

    const now = Date.now();
    const waitMs = this._pacer.reserveSlot(now, gapMs);
    eventBus.emit('commandPacing', { waitMs, gapMs, pending: this._pacer.pendingCount });
    return { gapMs, dueAt: now + waitMs };
  }

  async _runReserved(slot, fn) {
    if (!slot.gapMs) return fn();
    try {
      const waitMs = slot.dueAt - Date.now();
      if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
      return await fn();
    } finally {
      this._pacer.release();
      eventBus.emit('commandPacing', { waitMs: 0, gapMs: slot.gapMs, pending: this._pacer.pendingCount });
    }
  }

  _pacedRefusalError() {
    const gapMs = effectiveGapMs({ profileGapMs: this.profile.commandGapMs, floorMs: this._pacingFloorMs });
    return createPacedRefusal(t('connection.pacedWriteRefused', { seconds: Math.round(gapMs / 1000) }));
  }

  async sendCommand(commandName) {
    // null, never the string 'undefined', is how the device says it has no
    // such command — see Device.buildCommand.
    const payload = this.profile.buildCommand(commandName);
    if (payload === null) {
      eventBus.emit('addLog', { message: t('connection.unknownCommand', { commandName }) });
      return;
    }

    if (!this.rxCh) {
      eventBus.emit('addLog', { message: t('connection.cannotSendCommand') });
      return;
    }

    // Reserved BEFORE the queue — see UsbSerialTransport.sendCommand.
    const slot = this._reserveWrite();
    if (slot === null) return false;

    await commandQueue.enqueue(async () =>
      this._runReserved(slot, async () => {
        try {
          await this._writeBytes(encoder.encode(payload));
          eventBus.emit('addLog', { message: t('connection.commandSent', { commandName }) });
        } catch (err) {
          eventBus.emit('addLog', { message: t('connection.commandFailed', { commandName, error: err.message }) });
        }
      }),
    );
    return true;
  }

  // `paced: false` is the diagnostic opt-out (ProtocolProbe), and a refusal
  // throws — see UsbSerialTransport.writeRaw.
  async writeRaw(char, { paced = true } = {}) {
    if (!this.rxCh) {
      throw new Error(t('connection.cannotWrite'));
    }
    if (!paced) {
      await this._writeBytes(encoder.encode(char));
      return;
    }
    const slot = this._reserveWrite();
    if (slot === null) throw this._pacedRefusalError();
    await this._runReserved(slot, async () => {
      await this._writeBytes(encoder.encode(char));
    });
  }

  /**
   * Chunked GATT write. writeValueWithoutResponse rejects payloads larger
   * than `MTU - 3` (as little as 20 bytes on default-MTU links) and Web
   * Bluetooth doesn't expose the negotiated MTU, so the strategy is
   * adaptive: try without-response first, and after the first rejection
   * switch permanently to writeValue (write-with-response) — slower
   * (~1 round-trip per packet) but with no payload ceiling. Remembering
   * the mode avoids paying an exception on every single chunk.
   */
  async _writeBytes(bytes) {
    if (!this.rxCh) {
      throw new Error(t('connection.cannotWrite'));
    }
    const chunkSize = ble.maxWriteChunk;
    let offset = 0;
    while (offset < bytes.length) {
      const end = Math.min(offset + chunkSize, bytes.length);
      const chunk = bytes.subarray(offset, end);
      if (this._writeMode === 'without-response') {
        try {
          await this.rxCh.writeValueWithoutResponse(chunk);
        } catch (_err) {
          this._writeMode = 'with-response';
          await this.rxCh.writeValue(chunk);
        }
      } else {
        await this.rxCh.writeValue(chunk);
      }
      offset = end;
    }
  }
}

export default BleTransport;
