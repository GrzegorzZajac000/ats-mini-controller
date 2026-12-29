// Drives esptool-js against the ATS Mini's ESP32-S3. This is the ONLY
// module in the app that imports esptool-js — every detail of its API
// (Transport, ESPLoader, FlashOptions, the ROM's eFuse getters) lives here
// so the rest of the installer only ever deals with plain data: a
// SerialPort handed over by ConnectionService.releasePortForHandoff(), a
// flash plan built by buildFlashPlan (flashPlan.js), and EventBus events.
//
// Keeping esptool-js confined to this file is also what keeps it out of
// the app's startup bundle: this module is only ever reached through
// src/components/FirmwareWizard, which is loaded via next/dynamic.
//
// Its error-handling paths ARE unit-tested, in scripts/test-flasher.mjs —
// via scripts/flasher-test-loader.mjs, which substitutes a configurable
// fake (scripts/fake-esptool-js.mjs) for the real esptool-js package, so
// every connect()/backup()/write() failure mode can be driven under plain
// Node without real hardware or a real Web Serial port. What that harness
// CANNOT cover — actually talking to a real ESP32-S3 over a real
// SerialPort — still gets a runtime pass against actual hardware where
// available.
import { ESPLoader, Transport } from 'esptool-js';
import eventBus from '../class/EventBus.js';
import config from '../const/config.js';
import { detectVariantFromEfuse } from '../functions/firmwareVariant.js';
import { findPortHolder, holdPortLock } from './portLock.js';

// The chip family this installer supports. Any OTHER detected description
// (a different ESP32 variant, or nothing recognisable at all) means the
// connected board is not an ATS Mini, full stop — see connect()'s
// WRONG_CHIP guard.
const SUPPORTED_CHIP_MARKER = 'ESP32-S3';

// Whole-flash size read back by backup() — the ATS Mini's ESP32-S3 module
// ships with 8 MB of flash, and a merged image (flashPlan.js's 'merged'
// mode) spans exactly this range starting at 0x0.
const BACKUP_SIZE_BYTES = 0x800000;

// The backup is read in pieces of this size, one readFlash each. esptool-js
// lets the stub keep 1024 blocks (4 MB) unacknowledged, twice the serial
// buffer connect() asks for, so one busy or throttled moment of the page could
// lose bytes and stall the read (27 people in December 2026). A piece no
// larger than half the buffer cannot overrun it, whatever the page does.
const BACKUP_PIECE_BYTES = 0x100000;

// The baud rate the actual flash transfer runs at — upstream esptool.py's
// own documented invocation uses `--baud 921600` (quoted in this feature's
// domain-constants section), and a three-file write (~1.7 MB) is roughly
// 20 seconds at this rate against roughly 2.5 minutes at 115200. That is
// not just UX: the write window is exactly the window in which an
// unplugged cable or a sleeping laptop leaves the radio half-flashed, so
// keeping it short is a safety property, not a nicety.
//
// This is UNRELATED to config.serial.defaultBaudRate (115200) — that
// constant is the ATS Mini's own remote-control protocol speed, a
// different link with different constraints. Conflating the two would be
// a bug, not a simplification.
//
// ESPLoader always syncs its *initial* handshake at its own hardcoded ROM
// baud rate (115200) no matter what this is — see connect()'s IS_STUB
// check below, which depends on that fact to isolate a failure to switch
// UP to this rate from a failure to talk to the chip at all.
const FLASH_BAUD_RATE = 921600;

// Every code a FlasherError / `flash:error` can carry, each with what the
// user should actually do about it. The installer renders one message per code
// in four locales, so these need to be discoverable from one place rather
// than string literals scattered through this file.
export const FLASH_ERROR_CODES = Object.freeze({
  // The detected chip's description doesn't contain "ESP32-S3": wrong
  // board, or nothing recognisable at all. Tell the user this isn't an
  // ATS Mini and to check they picked the right port/device.
  WRONG_CHIP: 'WRONG_CHIP',
  // esptool-js couldn't complete its initial sync with the chip at the
  // ROM baud rate (115200) at all — before or during stub upload. Tell
  // the user to check the cable and port, and that the radio is powered
  // on and not asleep.
  CONNECT_FAILED: 'CONNECT_FAILED',
  // The port never opened: esptool-js's very first `port.open()` failed,
  // before a single byte reached the chip. Chrome opens a serial port
  // exclusively, so this is almost always something else holding it: this
  // app in another tab (the FlasherError then carries `holder`, read from
  // the beacons in portLock.js), a serial monitor, a CAT or logging program.
  // A DIFFERENT remedy from CONNECT_FAILED: nothing is wrong with the cable;
  // close whatever has the port, then read the chip again.
  PORT_BUSY: 'PORT_BUSY',
  // The stub uploaded and ran fine at 115200, but switching up to
  // FLASH_BAUD_RATE (921600) for the actual transfer failed. A DIFFERENT
  // remedy from CONNECT_FAILED: the chip and cable talked to each other
  // fine, the adapter just cannot sustain the higher rate. Tell the user
  // their USB-serial adapter or cable may not support 921600 — a hardware
  // swap suggestion, not "your radio is broken".
  BAUD_CHANGE_FAILED: 'BAUD_CHANGE_FAILED',
  // The stub came up and the baud switch (if any) succeeded, but
  // esptool-js could not talk to the SPI flash chip itself afterward —
  // esptool-js's own "Unable to verify flash chip connection" probe.
  // A DIFFERENT remedy again from BAUD_CHANGE_FAILED: the serial link to
  // the ESP32-S3 is fine, but the flash chip behind it isn't answering.
  // Tell the user this looks like a hardware fault on the radio itself,
  // not a cable/adapter problem.
  FLASH_VERIFY_FAILED: 'FLASH_VERIFY_FAILED',
  // esptool-js reported the eFuse PSRAM capacity as something other than
  // a number — a contract violation this app refuses to guess past (see
  // firmwareVariant.js's detectVariantFromEfuse). Tell the user to retry
  // the connection; if it recurs, this needs a bug report, not a
  // hardware fix.
  INVALID_PSRAM_READING: 'INVALID_PSRAM_READING',
  // The chip identified fine (WRONG_CHIP already passed), but reading
  // back its PSRAM/feature eFuses afterward threw — e.g. a `readReg`
  // timeout from a flaky cable mid-handshake. Tell the user the
  // connection dropped partway through detection; safe to just retry
  // Connect (the port has already been released, not left open).
  CHIP_READ_FAILED: 'CHIP_READ_FAILED',
  // backup() or write() was called before a successful connect(), OR
  // connect() itself was given no usable port (BLE is active, or nothing
  // is connected at all — see ConnectionService.releasePortForHandoff).
  // The first case is a programmer error in the caller and should never
  // reach the UI; the second is user-facing — tell them to connect the
  // radio over USB first.
  NOT_CONNECTED: 'NOT_CONNECTED',
  // Reading back the current flash contents failed. backup() has already
  // hard-reset the chip (the stub may still have been streaming) and closed
  // the session. Tell the user nothing has been written and to read the
  // chip again before retrying.
  BACKUP_FAILED: 'BACKUP_FAILED',
  // writeFlash() itself failed partway through. Tell the user the write
  // may be incomplete, and point them at the backup they made (if any)
  // and the recovery guide — this is the one failure mode that can
  // leave the radio in a bad state.
  WRITE_FAILED: 'WRITE_FAILED',
  // writeFlash() completed successfully and ONLY the post-write
  // `after('hard_reset')` call failed. Not the same state as WRITE_FAILED
  // and must never be worded like it: the firmware IS correctly on the
  // flash; the chip simply didn't restart itself. Tell the user to
  // power-cycle the radio by hand — never suggest re-flashing, which
  // would be the more dangerous action against a radio that is already
  // fine.
  RESET_FAILED: 'RESET_FAILED',
});

// The port's ids in the beacon's form (portLock.js): 'usb:<vid>:<pid>', or
// 'usb' for a port that reports none. Never sent anywhere.
function portDeviceKey(port) {
  try {
    const info = typeof port?.getInfo === 'function' ? port.getInfo() || {} : {};
    if (info.usbVendorId != null && info.usbProductId != null) return `usb:${info.usbVendorId}:${info.usbProductId}`;
  } catch { /* no ids */ }
  return 'usb';
}

export class FlasherError extends Error {
  /** @param {string} message @param {string} code @param {{ cause?: unknown }} [options] */
  constructor(message, code, options) {
    super(message, options);
    this.name = 'FlasherError';
    this.code = code;
  }
}

// esptool-js writes every info/debug/error line through this terminal
// rather than a fixed console.log, which is what makes its own connection
// and flashing narration ("Connecting...", "Chip is ESP32-S3...",
// "Writing at 0x00010000... (42 %)") available to the UI at all — see the
// EventBus contract in the module header. `clean()` has nothing to clear
// here; there is no persistent on-page terminal buffer for esptool-js to
// own, unlike an actual console.
const terminal = {
  clean() {},
  writeLine(line) {
    eventBus.emit('flash:log', { line });
  },
  write(line) {
    eventBus.emit('flash:log', { line });
  },
};

/**
 * Thin wrapper around esptool-js: connect to a handed-off port, read back
 * the chip's identity, back up its current flash, and write a flash plan.
 * One instance is meant to cover exactly one connect()...disconnect()
 * session — call disconnect() (or a fresh connect()) before reusing it.
 */
export class FlasherService {
  constructor() {
    this._transport = null;
    this._loader = null;
    // Releases this page's "installer holds the port" beacon (portLock.js).
    this._releasePortLock = null;
  }

  _fail(code, message, cause, holder) {
    eventBus.emit('flash:error', holder !== undefined ? { code, message, holder } : { code, message });
    const error = new FlasherError(message, code, cause !== undefined ? { cause } : undefined);
    if (holder !== undefined) error.holder = holder;
    return error;
  }

  _dropPortLock() {
    const release = this._releasePortLock;
    this._releasePortLock = null;
    if (release) release();
  }

  /**
   * Opens the handed-off port, detects the chip and (on an ESP32-S3) reads
   * the PSRAM eFuse. Rejects with a FlasherError whose `code` is
   * `WRONG_CHIP` when the detected chip is not an ESP32-S3 — a different
   * chip is not an ATS Mini, and nothing past this point (PSRAM eFuse
   * layout, flash offsets) is meaningful for it.
   *
   * `psramCap`/`psramVendor` are returned exactly as esptool-js reports
   * them — this method reads them off `loader.chip`, the ROM object
   * esptool-js itself resolved, and does not re-derive or interpret the
   * capacity-to-variant mapping (see firmwareVariant.js, the sole owner of
   * that mapping): it only uses that function here to log a human-
   * readable PSRAM line, exactly as the module doc explains.
   * @param {SerialPort} port a port already closed by
   *   ConnectionService.releasePortForHandoff() — this method opens it.
   * @returns {Promise<{ chip: string, psramCap: number|null,
   *                      psramVendor: string|null, features: string[] }>}
   */
  async connect(port) {
    if (!port) {
      // releasePortForHandoff() returns null when USB isn't the active
      // transport (BLE is active, which cannot be flashed) or nothing is
      // connected at all — a flow problem, not a device one. Without this
      // guard `new Transport(null)` succeeds and the real failure surfaces
      // deep inside `loader.main()` as a raw `Cannot read properties of
      // null (reading 'open')`, which would render as a generic connect
      // failure instead of "connect the radio over USB first".
      throw this._fail(FLASH_ERROR_CODES.NOT_CONNECTED, 'No serial port is available to flash — connect the radio over USB first.');
    }

    if (this._transport) {
      await this.disconnect();
    }

    const transport = new Transport(port);
    const loader = new ESPLoader({
      transport,
      baudrate: FLASH_BAUD_RATE,
      terminal,
      // Without this, esptool-js opens the port with `bufferSize: undefined`
      // and Web Serial falls back to its 255-byte default. That is survivable
      // for the short register reads that chip detection does, and fatal for
      // a backup: readFlash asks the stub for 1024 blocks in flight (4 MB) and
      // the stub then streams continuously at 921600 baud. Any main-thread
      // pause — a React render, a GC — overruns a 255-byte buffer, and
      // esptool-js's readLoop treats `BufferOverrunError` as NON-FATAL and
      // continues, so the lost bytes are never reported. Losing bytes mid-SLIP
      // frame leaves the reader waiting for an END marker that was dropped,
      // and it spins for FLASH_READ_TIMEOUT (100 s) before surfacing anything.
      // Observed on real hardware: detection fine, backup stalls partway with
      // no error. The app's own transport has always opened at 2 MB for the
      // same reason (`config.serial.bufferSize`, sized for screenshot dumps);
      // the flasher simply never inherited it.
      serialOptions: { bufferSize: config.serial.bufferSize },
    });

    // The beacon goes up BEFORE esptool-js opens the port (main() opens it
    // first thing), so another tab that fails to open the same port while
    // this one is mid-handshake can already say "the installer has it". It
    // comes down wherever the transport is disconnected, on every path.
    const device = portDeviceKey(port);
    this._releasePortLock = holdPortLock({ family: 'ats', role: 'installer', device });

    let chipDescription;
    try {
      chipDescription = await loader.main('default_reset');
    } catch (err) {
      await transport.disconnect().catch(() => {});
      this._dropPortLock();
      const message = err?.message ?? '';
      // esptool-js wraps a failed post-stub SPI-flash probe in this exact,
      // stable string (see esploader.js's `main()`: `catch (error) { throw
      // new ESPError("Unable to verify flash chip connection " + error); }`).
      // That probe runs AFTER any baud switch, so it is checked first —
      // otherwise it would be misreported as a baud-switch problem below.
      if (/Unable to verify flash chip connection/.test(message)) {
        throw this._fail(FLASH_ERROR_CODES.FLASH_VERIFY_FAILED, `Could not verify the SPI flash chip is connected: ${message}`, err);
      }
      // The port never opened at all. esptool-js's Transport starts with
      // `baudrate = 0` (webserial.js constructor) and sets it only AFTER
      // `device.open()` resolves (webserial.js connect()); main() opens the
      // port before anything else (esploader.js connect(), unwrapped). So a
      // transport still at 0 means the very first open failed, whatever the
      // error's name. Deliberately NOT keyed on the name: changeBaud()'s
      // close-and-reopen also throws NetworkError, after the first open set
      // 115200, and a device lost mid-reset can too; both stay with the
      // checks below. Rests on esptool-js internals, like IS_STUB: the
      // version tripwire in scripts/test-flasher.mjs guards both.
      if (transport.baudrate === 0) {
        const holder = await findPortHolder({ family: 'ats', device });
        throw this._fail(FLASH_ERROR_CODES.PORT_BUSY, `The serial port could not be opened: ${message}`, err, holder);
      }
      // IS_STUB flips true as the very last step of runStub() succeeding
      // and never resets to false afterward on THIS loader instance (a
      // fresh one per connect()) — see esptool-js's esploader.js. That
      // makes it a decent, but not perfect, signal that the failure came
      // from switching up to FLASH_BAUD_RATE rather than from reaching the
      // chip at all: on the `syncStubDetected` path (the chip already had
      // a stub running from a previous session that never reset it —
      // exactly the failure mode fixed by resetting after write() below),
      // `runStub()` returns early WITHOUT setting IS_STUB, so it can still
      // read false while `changeBaud()` is the thing that actually failed.
      // Good enough for the common case; not a clean discriminator in
      // that one corner.
      if (loader.IS_STUB) {
        throw this._fail(FLASH_ERROR_CODES.BAUD_CHANGE_FAILED, `Switching to ${FLASH_BAUD_RATE} baud failed: ${message}`, err);
      }
      throw this._fail(FLASH_ERROR_CODES.CONNECT_FAILED, `Failed to connect to the device: ${message}`, err);
    }

    if (typeof chipDescription !== 'string' || !chipDescription.includes(SUPPORTED_CHIP_MARKER)) {
      await transport.disconnect().catch(() => {});
      this._dropPortLock();
      throw this._fail(FLASH_ERROR_CODES.WRONG_CHIP, `Detected "${chipDescription}", which is not an ${SUPPORTED_CHIP_MARKER} — this is not an ATS Mini.`);
    }

    // getPsramCap/getPsramVendor/getChipFeatures exist on the ESP32-S3 ROM
    // class specifically (see esptool-js's targets/esp32s3.d.ts) — safe to
    // call unconditionally now that the WRONG_CHIP guard above has already
    // confirmed this chip is one. Wrapped together: any of the three can
    // throw (e.g. a `readReg` timeout from a flaky cable mid-handshake),
    // and an unwrapped throw here would skip past `this._transport =
    // transport` below, leaving the port open and locked with no
    // `flash:error` emitted and no way for ConnectionService to reclaim it.
    let psramCap;
    let psramVendorRaw;
    let features;
    try {
      psramCap = await loader.chip.getPsramCap(loader);
      psramVendorRaw = await loader.chip.getPsramVendor(loader);
      features = await loader.chip.getChipFeatures(loader);
    } catch (err) {
      await transport.disconnect().catch(() => {});
      this._dropPortLock();
      throw this._fail(FLASH_ERROR_CODES.CHIP_READ_FAILED, `Reading the chip's eFuse/feature data failed: ${err?.message || err}`, err);
    }

    if (typeof psramCap !== 'number') {
      // esptool-js's own typings promise a number here, but this method is
      // the first real caller to feed a live eFuse reading into
      // detectVariantFromEfuse, whose `in` check would otherwise silently
      // accept a stringified capacity — refuse instead of coercing.
      await transport.disconnect().catch(() => {});
      this._dropPortLock();
      throw this._fail(FLASH_ERROR_CODES.INVALID_PSRAM_READING, `eFuse PSRAM capacity reading was a ${typeof psramCap}, not a number; refusing to guess the hardware variant.`);
    }
    const psramVendor = typeof psramVendorRaw === 'string' ? psramVendorRaw : null;

    const { psramLabel } = detectVariantFromEfuse({ psramCap, psramVendor });
    eventBus.emit('flash:log', { line: `PSRAM: ${psramLabel || 'not detected'}` });

    this._transport = transport;
    this._loader = loader;

    return {
      chip: chipDescription, psramCap, psramVendor, features,
    };
  }

  /**
   * Reads back the whole flash (BACKUP_SIZE_BYTES from 0x0) so the caller
   * can offer it as a download before any write.
   * @param {(written: number, total: number) => void} [onProgress]
   * @returns {Promise<Uint8Array>}
   */
  async backup(onProgress) {
    if (!this._loader) {
      throw this._fail(FLASH_ERROR_CODES.NOT_CONNECTED, 'backup() was called before a successful connect().');
    }
    try {
      const flash = new Uint8Array(BACKUP_SIZE_BYTES);
      for (let at = 0; at < BACKUP_SIZE_BYTES; at += BACKUP_PIECE_BYTES) {
        const piece = await this._loader.readFlash(at, BACKUP_PIECE_BYTES, (_packet, read) => {
          const written = at + read;
          eventBus.emit('flash:progress', { phase: 'backup', written, total: BACKUP_SIZE_BYTES });
          if (typeof onProgress === 'function') onProgress(written, BACKUP_SIZE_BYTES);
        });
        // A backup with a hole in it must never be offered as one.
        if (piece?.length !== BACKUP_PIECE_BYTES) {
          throw new Error(`Read ${piece?.length ?? 0} of ${BACKUP_PIECE_BYTES} bytes at 0x${at.toString(16)}`);
        }
        flash.set(piece, at);
      }
      return flash;
    } catch (err) {
      // A failed readFlash leaves the stub mid-stream (up to 4 MB in flight,
      // acks unanswered), so no later command on this session can be trusted:
      // a second backup reads stale packets, and a write after turning the
      // backup off would run on it. Hard-reset the chip first (RTS, a control
      // signal, so it reaches the chip while data is still streaming): a stub
      // left running makes the next connect() take the syncStubDetected path
      // and that session's writeFlash fail (see write() below). Best effort:
      // on a port that is gone the reset fails too, and the read failure
      // stays the reported one. Then close the session.
      await this._loader.after('hard_reset').catch(() => {});
      await this.disconnect();
      throw this._fail(FLASH_ERROR_CODES.BACKUP_FAILED, `Reading back the current flash contents failed: ${err?.message || err}`, err);
    }
  }

  /**
   * Writes a flash plan built by buildFlashPlan (flashPlan.js), then hard-
   * resets the chip so it boots what was just written. Mirrors upstream
   * esptool.py's own defaults: keep the existing flash mode, frequency and
   * size, never erase everything first, compress the transfer (this is
   * what makes a merged image's multi-MB run of 0xFF padding cheap on the
   * wire), and finish with `--after hard-reset`. `calculateMD5Hash` is
   * deliberately left unset — Web Crypto has no MD5, and the stub already
   * checksums every block it writes.
   *
   * The reset is not optional polish: skipping it leaves the flasher stub
   * running, and a stub still running when the NEXT connect() happens
   * makes esptool-js's `sync()` set `syncStubDetected`, which makes THAT
   * session's `runStub()` return early without ever setting `IS_STUB` —
   * so the following writeFlash takes ROM-only code paths and fails
   * entering compressed flash mode. Resetting here is what keeps every
   * later connect()/write() cycle starting from a clean chip.
   *
   * A `writeFlash` failure and an `after('hard_reset')` failure are kept
   * in SEPARATE try/catch blocks on purpose, with different codes
   * (`WRITE_FAILED` vs `RESET_FAILED`): the two states could not be more
   * different for the user. `WRITE_FAILED` means the image did not
   * finish landing on flash and the radio may be unbootable.
   * `RESET_FAILED` can only happen once `writeFlash` has already
   * resolved — the firmware IS correctly written, and the chip simply
   * did not restart itself. Reporting the second as the first would push
   * a user into re-flashing a radio that is already fine, which is the
   * more dangerous of the two operations.
   * @param {{ data: Uint8Array, address: number }[]} plan
   */
  async write(plan) {
    if (!this._loader) {
      throw this._fail(FLASH_ERROR_CODES.NOT_CONNECTED, 'write() was called before a successful connect().');
    }
    const fileCount = plan.length;
    try {
      await this._loader.writeFlash({
        fileArray: plan,
        flashMode: 'keep',
        flashFreq: 'keep',
        flashSize: 'keep',
        eraseAll: false,
        compress: true,
        reportProgress: (fileIndex, written, total) => {
          // `total` is the CURRENT file's own byte count — and since
          // compress:true is set above, its COMPRESSED size, not what
          // lands on flash — never a whole-plan percentage. A three-file
          // plan drives this callback once per file, each restarting at
          // 0; fileIndex/fileCount are included so a consumer can render
          // "file 2 of 3" honestly instead of reading three 0->100 runs
          // as one steadily advancing bar.
          eventBus.emit('flash:progress', {
            phase: 'write', written, total, fileIndex, fileCount,
          });
        },
      });
    } catch (err) {
      throw this._fail(FLASH_ERROR_CODES.WRITE_FAILED, `Writing to the device failed: ${err?.message || err}`, err);
    }
    try {
      await this._loader.after('hard_reset');
    } catch (err) {
      throw this._fail(FLASH_ERROR_CODES.RESET_FAILED, `The firmware was written successfully, but resetting the device failed: ${err?.message || err}`, err);
    }
    eventBus.emit('flash:done');
  }

  /**
   * Tears down the esptool-js transport, releasing the SerialPort. Safe to
   * call more than once, and safe to call without ever having connected.
   */
  async disconnect() {
    const transport = this._transport;
    this._transport = null;
    this._loader = null;
    if (transport) {
      await transport.disconnect().catch(() => {});
    }
    this._dropPortLock();
  }
}

const flasherService = new FlasherService();
export default flasherService;
