// Configurable fake of the `esptool-js` npm package's public surface —
// substituted for the real package under plain Node by
// flasher-test-loader.mjs, so scripts/test-flasher.mjs can drive
// src/services/FlasherService.js's error-handling paths (a throwing chip
// getter, a `main()` rejection before/after the flasher stub is running,
// esptool-js's own "Unable to verify flash chip connection" wrapper, a
// `writeFlash`/`after` rejection) without any real hardware, real
// browser, or real Web Serial port.
//
// Exports exactly what FlasherService.js imports from 'esptool-js':
// `Transport` and `ESPLoader`. Both read `scenario` (mutated by each test,
// via `resetScenario()` + direct assignment, immediately before
// constructing a fresh `FlasherService`) so the whole failure matrix is
// one shared, reconfigurable fake rather than one file per scenario.
//
// FlasherService.js itself stays completely free of any awareness that
// this substitution exists — the swap happens entirely in
// flasher-test-loader.mjs's resolve hook.

export const scenario = {
  // Controls what ESPLoader#main() does:
  //  'ok'             — succeeds, IS_STUB ends true, returns chipDescription.
  //  'connect-fail'   — rejects before the stub ever runs; IS_STUB stays false.
  //  'baud-fail'      — the stub runs fine (IS_STUB -> true), then the
  //                     simulated baud switch rejects.
  //  'flash-verify-fail' — the stub runs fine (IS_STUB -> true), then
  //                     rejects with esptool-js's own real wrapper string
  //                     for a failed post-stub SPI-flash probe.
  //  'open-fail'      — the very first port.open() rejects (another tab or
  //                     program holds the port): transport.baudrate stays 0.
  //  Every other scenario opens the port first, as the real main() does,
  //  so transport.baudrate is the ROM rate before anything can fail.
  main: 'ok',
  // The DOMException name the failing step throws with ('Error' = a plain
  // Error). Lets a test throw NetworkError AFTER the open, as changeBaud()'s
  // reopen or a device lost mid-reset really do.
  errorName: 'Error',
  // Set by the fake main(): the Web Locks snapshot taken while main() runs,
  // when the runtime has navigator.locks (null otherwise).
  locksDuringMain: null,
  chipDescription: 'ESP32-S3 (QFN56) (revision v0.1)',

  // getPsramCap/getPsramVendor/getChipFeatures — only consulted when
  // `main` above is 'ok'.
  psramCap: 1,
  psramCapThrows: false,
  psramVendor: 'AP_3v3',
  features: ['Wi-Fi', 'BLE'],

  // writeFlash / after('hard_reset') control, for write() scenarios.
  writeFlashThrows: false,
  afterThrows: false,
  afterCalls: [],

  // The most recently constructed fake Transport — lets a test reach in
  // and confirm `.disconnected` without FlasherService exposing its own
  // internals for the purpose.
  lastTransport: null,
};

export function resetScenario() {
  scenario.main = 'ok';
  scenario.errorName = 'Error';
  scenario.locksDuringMain = null;
  scenario.chipDescription = 'ESP32-S3 (QFN56) (revision v0.1)';
  scenario.psramCap = 1;
  scenario.psramCapThrows = false;
  scenario.psramVendor = 'AP_3v3';
  scenario.features = ['Wi-Fi', 'BLE'];
  scenario.writeFlashThrows = false;
  scenario.readFlashThrows = false;
  scenario.afterThrows = false;
  scenario.afterCalls = [];
  scenario.lastTransport = null;
}

export class Transport {
  constructor(device) {
    this.device = device;
    // As the real Transport (webserial.js): 0 until device.open() resolves.
    this.baudrate = 0;
    this.disconnected = false;
    scenario.lastTransport = this;
  }

  async disconnect() {
    this.disconnected = true;
  }
}

export class ESPLoader {
  constructor(options) {
    this.transport = options.transport;
    // Recorded so a test can pin what FlasherService asks for. The serial
    // buffer size in particular is invisible in every other observable: a
    // wrong one still connects and still detects a chip, and only fails
    // partway through a sustained read.
    scenario.lastLoaderOptions = options;
    this.IS_STUB = false;
    this.chip = {
      getPsramCap: async () => {
        if (scenario.psramCapThrows) throw new Error('eFuse readReg timed out');
        return scenario.psramCap;
      },
      getPsramVendor: async () => scenario.psramVendor,
      getChipFeatures: async () => scenario.features,
    };
  }

  async main() {
    const named = message => {
      const err = new Error(message);
      err.name = scenario.errorName;
      return err;
    };
    if (typeof navigator !== 'undefined' && navigator.locks?.query) {
      scenario.locksDuringMain = await navigator.locks.query();
    }
    if (scenario.main === 'open-fail') {
      const err = new Error('Failed to open serial port.');
      err.name = 'NetworkError';
      throw err;
    }
    this.transport.baudrate = 115200; // the real main() opens the port at the ROM rate first
    if (scenario.main === 'connect-fail') {
      throw named('Failed to connect with the device');
    }
    if (scenario.main === 'baud-fail') {
      this.IS_STUB = true; // the flasher stub uploaded and ran fine...
      throw named('Timed out waiting for packet header'); // ...then the baud switch itself failed.
    }
    if (scenario.main === 'flash-verify-fail') {
      this.IS_STUB = true; // stub AND baud switch both fine...
      // ...esptool-js's own real wrapper (esploader.js's main():
      // `catch (error) { throw new ESPError("Unable to verify flash chip
      // connection " + error); }`) around a failed post-stub SPI-flash probe.
      throw new Error('Unable to verify flash chip connection Error: Invalid head of packet');
    }
    this.IS_STUB = true;
    return scenario.chipDescription;
  }

  async writeFlash() {
    if (scenario.writeFlashThrows) {
      throw new Error('Timed out waiting for packet header');
    }
  }

  async after(mode) {
    scenario.afterCalls.push(mode);
    if (scenario.afterThrows) {
      throw new Error('Hard reset via RTS pin failed');
    }
  }

  async readFlash(addr, size, onPacketReceived) {
    if (scenario.readFlashThrows) {
      throw new Error('Timeout');
    }
    if (typeof onPacketReceived === 'function') onPacketReceived(new Uint8Array(0), size, size);
    return new Uint8Array(size);
  }
}
