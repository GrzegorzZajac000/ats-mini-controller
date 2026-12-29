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
import { getDevice, DEFAULT_DEVICE_ID } from '../../devices/registry.js';
import { t } from '../../i18n/t.js';
import { readPersistedFirmwareChoice } from '../firmwareProfileStorage.js';
import { lacksUsbId } from '../../functions/serialPortId.js';
import { findPortHolder, holdPortLock } from '../portLock.js';
import WireDecoder from './WireDecoder.js';
import { createWritePacer, createPacedRefusal, PACED_MAX_PENDING, effectiveGapMs } from './writePacer.js';

const encoder = new TextEncoder();

/**
 * Which rate a port actually opens at.
 *
 * A confirmed profile's registry rate wins ONLY where it actually differs
 * from the app default. Every registered device declares the app default
 * today, so a plain `profileRate || requestedRate` lets the mere existence
 * of a confirmed profile override the ConnectionPanel selector on every
 * connect — and the 9600 option exists precisely so a UART-bridge board can
 * be driven by hand. A deliberate pick must never be discarded in silence;
 * a genuinely non-default profile rate still overrides it.
 *
 * Exported so this decision has a real test rather than a source scan.
 * @param {{profileRate: number|null, requestedRate: number, appDefault: number}} args
 * @returns {number}
 */
export function resolveBaudRate({ profileRate, requestedRate, appDefault }) {
  if (profileRate && profileRate !== appDefault) return profileRate;
  return requestedRate;
}

// Chrome reports a physically unplugged device as a NetworkError whose
// message mentions the device / loss (wording varies between operations
// and Chromium versions, hence the loose match).
const isDeviceLostError = err =>
  err?.name === 'NetworkError' && /device|lost/i.test(err.message || '');

// The error name a failed open reports when another page of this app holds
// the port (src/services/portLock.js): fixed words, so the Connect card can
// name the holder and analytics can count it without a new parameter.
const BUSY_NAMES = { controller: 'busy-tab', installer: 'busy-installer' };

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * USB Serial transport — wraps the Web Serial API.
 *
 * Exposes the same shape as BleTransport: `connect`, `disconnect`,
 * `sendCommand`, `writeRaw`, `screenshotMode`, `connected`, and `writer`.
 * The `writer` getter returns the underlying `WritableStreamDefaultWriter`
 * so legacy helpers (`tuneToFrequency`, `uploadMemorySlots`,
 * `sendThemeCommand`) that build their own `{ writer }` proxy keep working.
 */
class UsbSerialTransport {
  constructor() {
    this.port = null;
    this.reader = null;
    this._writer = null;
    this.decoder = null;
    this.wireDecoder = new WireDecoder(config.serial.screenshotTimeout);
    this._connected = false;
    this._screenshotMode = false;
    this._byob = false;
    // Active firmware profile — see ConnectionService.setProfile. Defaults
    // to official so a transport used before any explicit setProfile() call
    // (e.g. a fresh page load) behaves exactly as when this file hard-coded
    // the official command map.
    this.profile = getDevice(DEFAULT_DEVICE_ID);
    // Optional raw-byte observation point set via setRawTap() — see
    // ConnectionService.setRawTap for why this exists. null in the common
    // case, checked once per read with no other cost.
    this._rawTap = null;
    // Write spacing for a profile that declares commandGapMs — one pacer per
    // transport, never shared (see writePacer.js).
    this._pacer = createWritePacer();
    // A minimum spacing imposed from OUTSIDE the profile — see
    // setPacingFloorMs below. 0 in every ordinary session.
    this._pacingFloorMs = 0;
    // The rate the port is actually OPEN at, which is not always the one the
    // UI asked for (a persisted profile picks its own). null while closed.
    this._baudRate = null;
    // Releases this page's "port open" beacon (src/services/portLock.js).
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

  // Forwarded to the shared WireDecoder — see WireDecoder.setDetector and
  // ConnectionService, which owns the one detector instance shared by both
  // transports for the lifetime of a connection.
  setDetector(detector, opts) {
    this.wireDecoder.setDetector(detector, opts);
  }

  // A stable per-physical-device key for the firmware-profile persistence
  // in ConnectionService — `getInfo()` is available on a SerialPort as soon
  // as `requestPort()` resolves, before `open()` is ever called. Returns
  // null before a port is chosen, or if the browser's SerialPort somehow
  // lacks vendor/product ids (virtual/loopback ports).
  getDeviceKey() {
    if (!this.port || typeof this.port.getInfo !== 'function') return null;
    try {
      const info = this.port.getInfo() || {};
      if (info.usbVendorId == null || info.usbProductId == null) return null;
      return `usb:${info.usbVendorId}:${info.usbProductId}`;
    } catch {
      return null;
    }
  }

  // The open port says it is not a USB device, so it is probably not the
  // radio: the no-reply banner then says so (src/functions/serialPortId.js).
  get portLacksUsbId() {
    return this._connected && lacksUsbId(this.port);
  }

  get connected() {
    return this._connected;
  }

  // The rate the port is open at right now — the one the UI must display,
  // since it is derived here rather than passed in.
  get baudRate() {
    return this._baudRate;
  }

  get screenshotMode() {
    return this._screenshotMode;
  }

  set screenshotMode(value) {
    this._screenshotMode = value;
  }

  get writer() {
    return this._writer;
  }

  async connect({ baudRate = config.serial.defaultBaudRate } = {}) {
    if (typeof navigator === 'undefined' || !navigator.serial) {
      eventBus.emit('addLog', { message: t('connection.webSerialNotSupported') });
      // An error, not a cancel: the press must not end in silence, and the
      // Connect card says this browser has no USB serial (stage 'api').
      eventBus.emit('usbConnectError', { name: 'NotSupportedError', stage: 'api' });
      return false;
    }

    try {
      this.port = await navigator.serial.requestPort();
    } catch (err) {
      if (err && (err.name === 'NotFoundError' || err.name === 'AbortError')) {
        eventBus.emit('addLog', { message: t('connection.usbPortCancelled') });
      } else {
        eventBus.emit('addLog', { message: t('connection.connectionFailed', { error: err?.message }) });
        // The list of ports never opened (Chromium: SecurityError or
        // NotSupportedError). The cable is not the question here: an empty
        // list is closed by the person and arrives above as a cancel.
        eventBus.emit('usbConnectError', { name: err?.name, stage: 'picker' });
      }
      this.port = null;
      return false;
    }

    // A port was chosen: from here the attempt is opening it.
    eventBus.emit('connectPicked', { transport: 'usb' });

    // A previously-confirmed profile for this EXACT device may declare a
    // different baud rate than the generic UI default. getInfo() is available
    // now, before open(), so a returning device opens at its profile's rate
    // from the first byte instead of needing a reopen every connection.
    //
    // The rate is read from the REGISTRY, never from the persisted record:
    // a stored rate would outlive every deploy and keep a device pinned to a
    // value the device module has since corrected.
    //
    // See resolveBaudRate above for why a profile rate equal to the app
    // default must not override the rate the user picked.
    const persisted = readPersistedFirmwareChoice(this.getDeviceKey());
    const profileRate = persisted ? getDevice(persisted.profileId).defaultBaudRate : null;
    const effectiveBaudRate = resolveBaudRate({
      profileRate,
      requestedRate: baudRate,
      appDefault: config.serial.defaultBaudRate,
    });

    const deviceKey = this.getDeviceKey();
    try {
      await this._openPort(effectiveBaudRate, deviceKey);
      this._releasePortLock = holdPortLock({ family: 'ats', role: 'controller', device: deviceKey ?? 'usb' });

      // BYOB needs the stream to be a byte stream — a feature of newer
      // Chromium releases. Older ones throw TypeError here, so fall back to
      // a default reader rather than failing the whole connection.
      try {
        this.reader = this.port.readable.getReader({ mode: 'byob' });
        this._byob = true;
      } catch {
        this.reader = this.port.readable.getReader();
        this._byob = false;
      }
      this.decoder = new TextDecoder();
      this._writer = this.port.writable.getWriter();
      this.wireDecoder.reset();
      this.wireDecoder.setScreenshotTimeoutMs(config.serial.screenshotTimeout);

      this._connected = true;
      this._baudRate = effectiveBaudRate;

      eventBus.emit('addLog', { message: t('connection.connectedUsb') });
      eventBus.emit('baudRateChange', effectiveBaudRate);
      eventBus.emit('connectionChange', true);

      this._startReadLoop();

      return true;
    } catch (err) {
      eventBus.emit('addLog', { message: t('connection.connectionFailed', { error: err?.message }) });
      // The user picked a port but opening it failed — a real failure. The
      // device key names which receiver (still known: the port is nulled below).
      // `stage: 'open'` tells the UI the cable is fine: the radio was listed.
      // The name is `busy-tab` / `busy-installer` when another page of this
      // app holds the port (_openPort found its beacon).
      // `no-usb-id`: the port that would not open is not a USB device (COM1,
      // ttyS0, a Bluetooth serial port), so it is the wrong port, not a busy one.
      const name = err?.name === 'NetworkError' && lacksUsbId(this.port) ? 'no-usb-id' : err?.name;
      eventBus.emit('usbConnectError', { name, deviceKey, stage: 'open' });
      this._dropPortLock();
      try { if (this.port) await this.port.close(); } catch {}
      this.port = null;
      return false;
    }
  }

  // Opens the chosen port, once more after a short wait when the first open
  // fails with NetworkError and no other page of this app holds the port: a
  // holder that lets go quickly (a program closing, a port still settling
  // after a replug) then costs no second press. Nothing is closed in between,
  // so this page moves no DTR/RTS line. Never a third try, never for any
  // other error (InvalidStateError means this page already holds it). When
  // this app holds the port in another tab, the error is named after the
  // holder and nothing is retried: that tab will not let go by itself.
  //
  // A time-boxed measurement: if the retry rarely saves
  // a connect, remove it. The connection log shows each one: a "Connection
  // failed" line followed by "Connected".
  async _openPort(baudRate, deviceKey) {
    const options = {
      baudRate,
      dataBits: 8,
      stopBits: 1,
      flowControl: 'none',
      parity: 'none',
      bufferSize: config.serial.bufferSize,
    };
    try {
      await this.port.open(options);
    } catch (err) {
      if (err?.name !== 'NetworkError') throw err;
      const holder = await findPortHolder({ family: 'ats', device: deviceKey ?? 'usb' });
      if (holder) {
        const busy = new Error(err.message);
        busy.name = BUSY_NAMES[holder];
        throw busy;
      }
      eventBus.emit('addLog', { message: t('connection.connectionFailed', { error: err.message }) });
      await wait(config.serial.openRetryDelayMs);
      await this.port.open(options);
    }
  }

  _dropPortLock() {
    const release = this._releasePortLock;
    this._releasePortLock = null;
    if (release) release();
  }

  // Shared teardown for disconnect() and releasePort() — cancel the reader,
  // release both locks, close the port, and reset every piece of connection
  // state. The two public methods differ only in what they do with the
  // SerialPort reference afterwards (drop it vs. hand it to the caller), so
  // that difference is the ONE thing left outside this method: everything
  // else lives here exactly once, so the two can never drift apart.
  //
  // Captures `this.port` up front, before any of the teardown below can
  // null it out, so the caller (releasePort) still has something to return
  // even though `this.port` itself ends up null either way.
  //
  // Device-lost errors (isDeviceLostError) are swallowed here exactly as
  // the original disconnect() sequence always swallowed them — a physically
  // unplugged device must not make teardown throw. When either the reader
  // cancel or the port close reveals the device is gone, the captured port
  // is worthless to hand to a caller (there is nothing left to flash), so
  // the return value collapses to null in that case too.
  //
  // The SAME collapse-to-null must also apply to a close()
  // failure isDeviceLostError does NOT recognise (a still-locked stream, an
  // unfamiliar NetworkError) — that lands in the outer catch below, not the
  // inner one, and disconnect() never read this method's return value so
  // this outer path went unnoticed. Without it, releasePort() would hand a
  // caller a port that never actually closed; esptool-js's subsequent
  // port.open() would then fail with `InvalidStateError: The port is
  // already open`, indistinguishable to the user from a bad cable.
  async _teardown() {
    const port = this.port;
    let deviceLost = false;

    try {
      if (this.reader) {
        try {
          await this.reader.cancel();
        } catch (err) {
          if (!isDeviceLostError(err)) throw err;
          deviceLost = true;
        }
        this.reader.releaseLock();
        this.reader = null;
      }
    } catch (_err) {
      this.reader = null;
    }

    try {
      if (this._writer) {
        this._writer.releaseLock();
        this._writer = null;
      }
    } catch (_err) {
      this._writer = null;
    }

    try {
      if (this.port) {
        try {
          await this.port.close();
        } catch (err) {
          if (!isDeviceLostError(err)) throw err;
          deviceLost = true;
        }
        this.port = null;
      }
    } catch (_err) {
      this.port = null;
      deviceLost = true; // teardown failed: never hand out a port in an unknown state
    }

    this.decoder = null;
    this.wireDecoder.reset();
    this._connected = false;
    this._screenshotMode = false;
    this._baudRate = null;
    // After the close: until then this page still holds the port.
    this._dropPortLock();

    commandQueue.clear();
    this._pacer.reset();

    eventBus.emit('addLog', { message: t('connection.disconnectedUsb') });
    eventBus.emit('connectionChange', false);

    return deviceLost ? null : port;
  }

  async disconnect() {
    await this._teardown();
  }

  /** Tears down reader/writer and closes the port, but returns the
   *  SerialPort instead of dropping the reference.
   *  @returns {Promise<SerialPort|null>} null when nothing was connected. */
  async releasePort() {
    return this._teardown();
  }

  // Claims a write slot according to the active profile's `commandGapMs`,
  // and reports when that slot falls due. A profile with no gap (every
  // device but Berndt) reserves nothing and reads no clock at all, so its
  // timing is unchanged.
  //
  // Called at the moment the write is REQUESTED — ahead of the shared
  // CommandQueue, never inside it (see PACED_MAX_PENDING). That is also
  // what makes the wait this emits truthful: the countdown a user sees
  // starts when they click, not when the queue eventually reaches them.
  //
  // Covers sendCommand AND writeRaw: on a gated firmware it is unknown
  // whether input the dispatch ignores still restarts the window, and the
  // conservative reading costs latency while the optimistic one silently
  // drops commands.
  //
  // Returns null when the write is REFUSED — a deeper backlog is tens of
  // seconds the user can neither see nor cancel.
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

  // Waits out a slot claimed by _reserveWrite, then runs the write. The
  // remaining wait is recomputed from the absolute due time, so time the
  // write already spent sitting in CommandQueue counts towards the gap
  // instead of being added to it.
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

    if (!this._writer) {
      eventBus.emit('addLog', { message: t('connection.cannotSendCommand') });
      return;
    }

    // Reserved BEFORE the queue, so a burst of clicks is capped where it
    // actually accumulates. Inside the enqueue callback the cap is dead:
    // CommandQueue runs one task at a time, so the count never exceeds 1
    // however long the real backlog grows.
    const slot = this._reserveWrite();
    if (slot === null) return false;

    await commandQueue.enqueue(async () =>
      this._runReserved(slot, async () => {
        try {
          await this._writer.write(encoder.encode(payload));
          eventBus.emit('addLog', { message: t('connection.commandSent', { commandName }) });
        } catch (err) {
          eventBus.emit('addLog', { message: t('connection.commandFailed', { commandName, error: err.message }) });
        }
      }),
    );
    return true;
  }

  // `paced: false` is the diagnostic opt-out (ProtocolProbe): it deliberately
  // ignores the gate so the gate itself can be measured.
  //
  // A refusal THROWS rather than resolving: a caller that cannot tell a
  // refused write from a completed one records bytes that never left.
  async writeRaw(char, { paced = true } = {}) {
    if (!this._writer) {
      throw new Error(t('connection.cannotWrite'));
    }
    if (!paced) {
      await this._writer.write(encoder.encode(char));
      return;
    }
    const slot = this._reserveWrite();
    if (slot === null) throw this._pacedRefusalError();
    await this._runReserved(slot, async () => {
      await this._writer.write(encoder.encode(char));
    });
  }

  // Re-open the SAME already-permitted port at a different baud rate,
  // without calling requestPort() again — used when a confirmed profile
  // declares a rate other than the one the port is open at. Per the Web
  // Serial spec (https://wicg.github.io/serial/, "Obtaining access to a
  // device"), transient user activation is required ONLY for requestPort();
  // open() and close() operate on access already granted and impose no such
  // requirement. This throws on failure (device physically gone, or a
  // browser that turns out to disagree with the spec here) so the caller
  // (FirmwareBanner's confirm handler) can fall back to a "please
  // reconnect" prompt instead of leaving a half-open port.
  //
  // A request for the rate the port is ALREADY open at is a no-op on the
  // wire: a close/open cycle is the one moment RTS/DTR move, and that
  // resets an ESP32-S3. The decoder is reset (the caller is switching
  // profiles, so anything half-assembled belongs to the old one) and the
  // live port is kept.
  async reopenAt(baudRate) {
    if (!this.port) {
      throw new Error(t('connection.cannotWrite'));
    }

    if (this._baudRate === baudRate) {
      this.wireDecoder.reset();
      this.wireDecoder.setScreenshotTimeoutMs(config.serial.screenshotTimeout);
      eventBus.emit('baudRateChange', baudRate);
      return;
    }

    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch (err) {
        if (!isDeviceLostError(err)) throw err;
      }
      try { this.reader.releaseLock(); } catch {}
      this.reader = null;
    }
    if (this._writer) {
      try { this._writer.releaseLock(); } catch {}
      this._writer = null;
    }

    await this.port.close();

    await this.port.open({
      baudRate,
      dataBits: 8,
      stopBits: 1,
      flowControl: 'none',
      parity: 'none',
      bufferSize: config.serial.bufferSize,
    });

    try {
      this.reader = this.port.readable.getReader({ mode: 'byob' });
      this._byob = true;
    } catch {
      this.reader = this.port.readable.getReader();
      this._byob = false;
    }
    this.decoder = new TextDecoder();
    this._writer = this.port.writable.getWriter();
    this.wireDecoder.reset();
    this.wireDecoder.setScreenshotTimeoutMs(config.serial.screenshotTimeout);

    this._baudRate = baudRate;

    eventBus.emit('addLog', { message: t('connection.reopenedAt', { baudRate }) });
    eventBus.emit('baudRateChange', baudRate);

    this._startReadLoop();
  }

  async _startReadLoop() {
    // BYOB ("bring your own buffer") works by recycling one buffer: read()
    // detaches the ArrayBuffer and hands it back via result.value.buffer.
    // Allocating a fresh 2 MB view per iteration would generate tens of MB/s
    // of GC garbage during a screenshot transfer.
    let buffer = this._byob ? new ArrayBuffer(config.serial.bufferSize) : null;

    while (true) {
      let result;
      try {
        result = this._byob
          ? await this.reader.read(new Uint8Array(buffer))
          : await this.reader.read();
      } catch (err) {
        if (isDeviceLostError(err)) {
          eventBus.emit('deviceLost');
        } else {
          eventBus.emit('addLog', { message: t('connection.readError', { error: err.message }) });
        }
        break;
      }

      const { value, done } = result;

      if (value) {
        if (value.length > 0) {
          // Tap fires with a *copy* of the chunk, taken before BYOB reclaims
          // `value.buffer` on the next iteration (see below) — without the
          // copy, a consumer that doesn't process synchronously would see
          // the bytes mutated out from under it. Only allocated when a tap
          // is actually set: the no-tap path is one falsy check. Runs on
          // every read regardless of screenshot mode — a diagnostic tool
          // must see raw bytes the binary path below never turns into text.
          if (this._rawTap) this._rawTap(value.slice());
          if (this._screenshotMode === 'binary') {
            // Berndt's raw BMP transfer: fed directly as bytes, never
            // through TextDecoder — arbitrary pixel bytes are not
            // valid UTF-8, and stream-decoding would corrupt them
            // irreversibly. Copied for the same BYOB-reclaim reason as the
            // tap above: WireDecoder retains this chunk across many reads
            // until the transfer completes.
            this.wireDecoder.ingestBytes(value.slice());
          } else {
            const text = this.decoder.decode(value, { stream: true });
            this.wireDecoder.ingest(text, this._screenshotMode);
          }
        }
        if (this._byob) buffer = value.buffer; // ♻️ reclaim for the next read
      }

      if (done) {
        eventBus.emit('addLog', { message: t('connection.streamClosed') });
        break;
      }
    }
  }
}

export default UsbSerialTransport;
