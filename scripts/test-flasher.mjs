// Plain-Node assertions for src/services/FlasherService.js — the module
// that drives esptool-js against a real ESP32-S3 over a real Web Serial
// port, neither of which exists here. scripts/flasher-test-loader.mjs
// (registered below via node:module's register()) substitutes
// scripts/fake-esptool-js.mjs, a configurable fake exposing exactly the
// `esptool-js` surface FlasherService.js uses, for the real npm package —
// so every failure path once found (and fixed) stays fixed: a
// throwing chip getter no longer leaks the open port, a post-write reset
// failure is no longer conflated with a write failure, and esptool-js's
// own "Unable to verify flash chip connection" wrapper is no longer
// misreported as a baud-switch problem.
// Run: node scripts/test-flasher.mjs
// No test framework in this repo by design.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import eventBus from '../src/class/EventBus.js';
import { scenario, resetScenario } from './fake-esptool-js.mjs';

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`ok - ${name}`); }
async function checkAsync(name, fn) { await fn(); passed++; console.log(`ok - ${name}`); }

// ---------------------------------------------------------------------
// Tripwire: FlasherService.connect()'s catch block
// layers THREE heuristics on top of esptool-js's own `main()`, none of
// them part of its public .d.ts contract:
//   1. A literal string match on "Unable to verify flash chip connection"
//      — esptool-js's own wrapper (esploader.js's `main()`: `catch (error)
//      { throw new ESPError("Unable to verify flash chip connection " +
//      error); }`) around a failed post-stub SPI-flash probe.
//   2. `loader.IS_STUB`, read as "did runStub() finish" to tell a
//      baud-switch failure (BAUD_CHANGE_FAILED) apart from a pre-stub
//      failure (CONNECT_FAILED) — its exact timing (set as the literal
//      last statement of runStub() succeeding) was confirmed by reading
//      runStub() itself, not the .d.ts, which only declares the field's
//      type.
//   3. The documented corner case where a chip already running a stub
//      from a previous, never-reset session (exactly the failure write()'s hard_reset call now prevents) makes
//      `sync()` set `syncStubDetected`, which makes THAT session's
//      `runStub()` return early WITHOUT ever setting IS_STUB — so
//      heuristic 2 can misfire in that one path.
//   4. `transport.baudrate === 0`, read as "the very first port.open() never
//      succeeded" (PORT_BUSY): Transport sets it to 0 in its constructor and
//      to the real rate only after `device.open()` resolves, and main() opens
//      the port before anything else. A failed REopen (changeBaud) leaves
//      115200, so it is never mistaken for a busy port. Checked against the
//      installed webserial.js source by its own assertion below.
// All three were verified against esptool-js@0.6.1's actual SOURCE
// (esploader.js), not its changelog. This check fails loudly, naming all
// three, the moment the installed version moves — re-read esploader.js's
// main()/runStub()/changeBaud() and update connect()'s three checks to
// match before ever bumping this pin.
// ---------------------------------------------------------------------

check('esptool-js is pinned at the version FlasherService.connect()\'s heuristics were verified against', () => {
  const pkgUrl = new URL('../node_modules/esptool-js/package.json', import.meta.url);
  const { version } = JSON.parse(fs.readFileSync(pkgUrl, 'utf8'));
  assert.equal(version, '0.6.1', [
    'esptool-js has moved off the version FlasherService.connect() was verified against.',
    'Its catch block layers three heuristics on esptool-js internals, none of them',
    'part of the public .d.ts: (1) a literal string match on "Unable to verify flash',
    'chip connection"; (2) loader.IS_STUB\'s exact timing (last statement of a',
    'successful runStub()); (3) the syncStubDetected corner case where runStub()',
    'returns early without setting IS_STUB. All three were verified by reading',
    `esptool-js@0.6.1's actual esploader.js source — installed version is ${version}.`,
    'Re-read esploader.js\'s main()/runStub()/changeBaud() (the SOURCE, not the',
    'changelog) and update all three checks in FlasherService.connect() to match',
    'before moving this pin.',
  ].join(' '));
});

// ---------------------------------------------------------------------
// scripts/flasher-test-loader.mjs (registered here, via node:module's
// register()) rewrites the bare `esptool-js` specifier to
// scripts/fake-esptool-js.mjs. Everything below is loaded through it via
// dynamic import() — a STATIC import at the top of this file would
// resolve before register() ever runs (ESM links all static imports up
// front) — see scripts/firmware-test-loader.mjs's own header comment
// (registered the same way, from scripts/test-devices.mjs) for the same
// rule elsewhere in this repo.
// ---------------------------------------------------------------------

import { register } from 'node:module';
register('./flasher-test-loader.mjs', import.meta.url);

const { FlasherService, FlasherError, FLASH_ERROR_CODES } = await import('../src/services/FlasherService.js');
const { portLockName, parsePortLockName } = await import('../src/services/portLock.js');

check('esptool-js\'s Transport still starts at baudrate 0 and sets it only after the port opened (PORT_BUSY rests on it)', () => {
  // Heuristic 4 above. Read from the installed SOURCE, not the typings: the
  // field is public in the .d.ts but its timing is not.
  const src = fs.readFileSync(new URL('../node_modules/esptool-js/lib/webserial.js', import.meta.url), 'utf8');
  const ctor = src.slice(src.indexOf('constructor('), src.indexOf('constructor(') + 400);
  assert.match(ctor, /this\.baudrate\s*=\s*0\s*;/, 'Transport no longer starts at baudrate 0');
  const connectAt = src.indexOf('async connect(');
  assert.ok(connectAt > 0, 'Transport.connect() not found');
  const body = src.slice(connectAt, src.indexOf('\n    }', connectAt));
  const openAt = body.search(/await this\.device\.open\(/);
  const setAt = body.search(/this\.baudrate\s*=\s*baud\s*;/);
  assert.ok(openAt > 0 && setAt > openAt, 'Transport.connect() no longer sets baudrate only after device.open() resolved');
  const loader = fs.readFileSync(new URL('../node_modules/esptool-js/lib/esploader.js', import.meta.url), 'utf8');
  const main = loader.slice(loader.indexOf('async connect(mode'), loader.indexOf('async connect(mode') + 300);
  assert.match(main, /^[^]*?await this\.transport\.connect\(/, 'ESPLoader.connect() no longer opens the port first');
});

// The installer's beacon (src/services/portLock.js), as the real browser's
// Web Locks see it. Node has navigator.locks from v24 (this machine: v26);
// without it the beacon is a documented no-op and these checks only log.
const locksAvailable = typeof navigator !== 'undefined' && typeof navigator.locks?.query === 'function';
async function installerBeacons() {
  const { held } = await navigator.locks.query();
  return held.map(lock => parsePortLockName(lock.name)).filter(b => b && b.role === 'installer');
}

// Captures every `flash:*` EventBus event fired during one scenario.
// EventBus (src/class/EventBus.js) is a process-wide singleton, so each
// test attaches its own listeners and removes them again immediately
// after — never left registered across scenarios.
function captureFlashEvents() {
  const captured = { error: [], log: [], progress: [], done: 0 };
  const onError = (d) => captured.error.push(d);
  const onLog = (d) => captured.log.push(d);
  const onProgress = (d) => captured.progress.push(d);
  const onDone = () => { captured.done += 1; };
  eventBus.on('flash:error', onError);
  eventBus.on('flash:log', onLog);
  eventBus.on('flash:progress', onProgress);
  eventBus.on('flash:done', onDone);
  return {
    captured,
    cleanup() {
      eventBus.off('flash:error', onError);
      eventBus.off('flash:log', onLog);
      eventBus.off('flash:progress', onProgress);
      eventBus.off('flash:done', onDone);
    },
  };
}

async function expectReject(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection, got none');
}

const A_PLAN = [{ data: new Uint8Array([1, 2, 3]), address: 0 }];

// --- connect(): an 8-scenario matrix, each pinning the code AND
//     its observable side effect (port state / connected state / emitted
//     events), not the code alone. --------------------------------------

await checkAsync('connect(null) reports NOT_CONNECTED as a flow error, without ever touching esptool-js', async () => {
  resetScenario();
  const { captured, cleanup } = captureFlashEvents();
  const svc = new FlasherService();
  const err = await expectReject(svc.connect(null));
  cleanup();
  assert.ok(err instanceof FlasherError);
  assert.equal(err.code, FLASH_ERROR_CODES.NOT_CONNECTED);
  assert.deepEqual(captured.error.map((e) => e.code), [FLASH_ERROR_CODES.NOT_CONNECTED]);
});

await checkAsync('a pre-stub main() failure reports CONNECT_FAILED', async () => {
  resetScenario();
  scenario.main = 'connect-fail';
  const svc = new FlasherService();
  const err = await expectReject(svc.connect({}));
  assert.equal(err.code, FLASH_ERROR_CODES.CONNECT_FAILED);
  assert.equal(scenario.lastTransport.disconnected, true, 'the port is released even on a pre-stub failure');
});

await checkAsync('a post-stub main() failure (the baud switch itself) reports BAUD_CHANGE_FAILED, and closes the port', async () => {
  resetScenario();
  scenario.main = 'baud-fail';
  const svc = new FlasherService();
  const err = await expectReject(svc.connect({}));
  assert.equal(err.code, FLASH_ERROR_CODES.BAUD_CHANGE_FAILED);
  assert.equal(scenario.lastTransport.disconnected, true);
});

await checkAsync('esptool-js\'s "Unable to verify flash chip connection" wrapper reports FLASH_VERIFY_FAILED, never BAUD_CHANGE_FAILED', async () => {
  resetScenario();
  scenario.main = 'flash-verify-fail';
  const svc = new FlasherService();
  const err = await expectReject(svc.connect({}));
  assert.equal(err.code, FLASH_ERROR_CODES.FLASH_VERIFY_FAILED);
  assert.notEqual(err.code, FLASH_ERROR_CODES.BAUD_CHANGE_FAILED,
    'a dead/unseated SPI flash must not be reported as "your adapter may not support 921600"');
});

await checkAsync('a throwing chip getter reports CHIP_READ_FAILED AND actually closes the port', async () => {
  resetScenario();
  scenario.psramCapThrows = true;
  const { captured, cleanup } = captureFlashEvents();
  const svc = new FlasherService();
  const err = await expectReject(svc.connect({}));
  cleanup();
  assert.equal(err.code, FLASH_ERROR_CODES.CHIP_READ_FAILED);
  assert.deepEqual(captured.error.map((e) => e.code), [FLASH_ERROR_CODES.CHIP_READ_FAILED]);
  // This is the half that actually leaked once: a code alone is
  // not enough — the port must be genuinely released, or ConnectionService
  // can never reclaim it and the user has to unplug the radio by hand.
  assert.equal(scenario.lastTransport.disconnected, true, 'the port must be closed, not left open and locked');
});

await checkAsync('a non-number psramCap reading is refused, not coerced', async () => {
  resetScenario();
  // The exact shape the `in`-operator ToPropertyKey bug in
  // detectVariantFromEfuse would otherwise accept — see firmwareVariant.js.
  scenario.psramCap = '1';
  const svc = new FlasherService();
  const err = await expectReject(svc.connect({}));
  assert.equal(err.code, FLASH_ERROR_CODES.INVALID_PSRAM_READING);
  assert.equal(scenario.lastTransport.disconnected, true);
});

await checkAsync('a chip description missing "ESP32-S3" reports WRONG_CHIP', async () => {
  // Not one of the 8 scenarios above, but a
  // mandated safety guard, and the harness makes it free to pin now.
  resetScenario();
  scenario.chipDescription = 'ESP32-C3 (QFN32) (revision v0.1)';
  const svc = new FlasherService();
  const err = await expectReject(svc.connect({}));
  assert.equal(err.code, FLASH_ERROR_CODES.WRONG_CHIP);
  assert.equal(scenario.lastTransport.disconnected, true);
});

await checkAsync('a clean connect() returns the chip/eFuse data verbatim and logs the PSRAM line', async () => {
  resetScenario();
  const { captured, cleanup } = captureFlashEvents();
  const svc = new FlasherService();
  const info = await svc.connect({});
  cleanup();
  assert.equal(info.chip, scenario.chipDescription);
  assert.equal(info.psramCap, 1);
  assert.equal(info.psramVendor, 'AP_3v3');
  assert.deepEqual(info.features, ['Wi-Fi', 'BLE']);
  assert.ok(captured.log.some((l) => l.line.includes('PSRAM')), 'a human PSRAM line is logged');
  assert.deepEqual(captured.error, [], 'no flash:error on the happy path');
});

// --- the busy port (PORT_BUSY) and the installer beacon ------------------

await checkAsync('a failed first open reports PORT_BUSY, not CONNECT_FAILED, and releases the port', async () => {
  resetScenario();
  scenario.main = 'open-fail';
  const { captured, cleanup } = captureFlashEvents();
  const svc = new FlasherService();
  const err = await expectReject(svc.connect({}));
  cleanup();
  assert.equal(err.code, FLASH_ERROR_CODES.PORT_BUSY);
  assert.equal(scenario.lastTransport.baudrate, 0, 'the scenario must fail before the open');
  assert.equal(scenario.lastTransport.disconnected, true);
  assert.deepEqual(captured.error.map(e => e.code), [FLASH_ERROR_CODES.PORT_BUSY]);
  assert.equal(err.holder, null, 'no other page holds the port: no holder is named');
});

await checkAsync('a NetworkError AFTER the port opened is never PORT_BUSY (failed reopen, device lost mid-reset)', async () => {
  for (const [main, expected] of [
    ['baud-fail', FLASH_ERROR_CODES.BAUD_CHANGE_FAILED],
    ['connect-fail', FLASH_ERROR_CODES.CONNECT_FAILED],
  ]) {
    resetScenario();
    scenario.main = main;
    scenario.errorName = 'NetworkError';
    const svc = new FlasherService();
    const err = await expectReject(svc.connect({}));
    assert.equal(err.code, expected, `${main} with a NetworkError`);
    assert.notEqual(err.code, FLASH_ERROR_CODES.PORT_BUSY);
  }
});

if (locksAvailable) {
  await checkAsync('PORT_BUSY names this app\'s other tab, and the installer wins over a controller', async () => {
    for (const roles of [['controller'], ['installer'], ['controller', 'installer']]) {
      const releases = roles.map(role => {
        let release;
        const held = new Promise(r => { release = r; });
        navigator.locks.request(portLockName({ family: 'ats', role, device: 'usb', pageId: `other-${role}` }), { mode: 'shared' }, () => held);
        return release;
      });
      resetScenario();
      scenario.main = 'open-fail';
      const svc = new FlasherService();
      const err = await expectReject(svc.connect({}));
      releases.forEach(r => r());
      assert.equal(err.code, FLASH_ERROR_CODES.PORT_BUSY);
      assert.equal(err.holder, roles.includes('installer') ? 'installer' : 'controller', roles.join('+'));
    }
  });

  await checkAsync('the installer beacon is up while esptool-js opens the port, and down after every failure', async () => {
    const port = { getInfo: () => ({ usbVendorId: 12346, usbProductId: 4097 }) };
    for (const setup of [
      () => { scenario.main = 'open-fail'; },
      () => { scenario.main = 'connect-fail'; },
      () => { scenario.main = 'baud-fail'; },
      () => { scenario.main = 'flash-verify-fail'; },
      () => { scenario.chipDescription = 'ESP32-C3'; },
      () => { scenario.psramCapThrows = true; },
      () => { scenario.psramCap = '1'; },
    ]) {
      resetScenario();
      setup();
      // Earlier checks leave connected services behind: count from here.
      const before = (await installerBeacons()).length;
      const svc = new FlasherService();
      await expectReject(svc.connect(port));
      const during = (scenario.locksDuringMain?.held ?? []).map(l => parsePortLockName(l.name)).filter(Boolean);
      assert.ok(during.some(b => b.role === 'installer' && b.family === 'ats' && b.device === 'usb:12346:4097'),
        `no installer beacon while main() ran (${scenario.main})`);
      assert.equal((await installerBeacons()).length, before, `the beacon outlived a failed connect (${scenario.main}, ${scenario.chipDescription})`);
    }
  });

  await checkAsync('a connected installer holds the beacon until disconnect(), including after a write', async () => {
    resetScenario();
    const before = (await installerBeacons()).length;
    const svc = new FlasherService();
    await svc.connect({});
    assert.equal((await installerBeacons()).length, before + 1, 'connected: exactly one beacon');
    scenario.writeFlashThrows = true;
    await expectReject(svc.write(A_PLAN));
    assert.equal((await installerBeacons()).length, before + 1, 'a failed write keeps the port, and so the beacon');
    await svc.connect({});
    assert.equal((await installerBeacons()).length, before + 1, 'a second connect replaces the beacon, never stacks one');
    await svc.disconnect();
    assert.equal((await installerBeacons()).length, before, 'disconnect() releases it');
    await svc.disconnect();
  });
} else {
  // .nvmrc's Node has navigator.locks; a Node without it must not pass the gate quietly.
  throw new Error('navigator.locks is not available in this Node: the port-lock checks cannot run');
}

await checkAsync('a backup is read in pieces that fit the serial buffer, in order, with whole-flash progress', async () => {
  resetScenario();
  const svc = new FlasherService();
  await svc.connect({});
  const { bufferSize } = scenario.lastLoaderOptions.serialOptions;
  const reads = [];
  svc._loader.readFlash = async (addr, size, onPacket) => {
    reads.push({ addr, size });
    onPacket(new Uint8Array(0), size, size);
    return new Uint8Array(size).fill(reads.length);
  };
  const progress = [];
  const flash = await svc.backup((written, total) => progress.push([written, total]));
  assert.equal(flash.length, 0x800000);
  let next = 0;
  reads.forEach(({ addr, size }, i) => {
    assert.equal(addr, next, 'pieces are contiguous');
    assert.ok(size < bufferSize, 'a piece in flight can never overrun the buffer');
    assert.equal(flash[addr], i + 1);
    assert.equal(flash[addr + size - 1], i + 1);
    next += size;
  });
  assert.equal(next, flash.length);
  assert.ok(progress.every(([written, total], i) => total === flash.length && (i === 0 || written > progress[i - 1][0])), 'progress never restarts');
  assert.equal(progress.at(-1)[0], flash.length);
});

await checkAsync('a short piece fails the backup instead of leaving a hole in it', async () => {
  resetScenario();
  const svc = new FlasherService();
  await svc.connect({});
  svc._loader.readFlash = async (addr, size) => new Uint8Array(size - 1);
  const err = await expectReject(svc.backup());
  assert.equal(err.code, FLASH_ERROR_CODES.BACKUP_FAILED);
});

await checkAsync('a readFlash rejection reports BACKUP_FAILED and closes the session (a stub left mid-stream is unusable)', async () => {
  resetScenario();
  const svc = new FlasherService();
  await svc.connect({});
  const transport = scenario.lastTransport;
  // The reset must reach the chip while the port is still open: a stub left
  // running makes the next connect() take the syncStubDetected path (IS_STUB
  // never set, so the following writeFlash fails), see FlasherService.write().
  const loader = svc._loader;
  const realAfter = loader.after.bind(loader);
  let openAtReset = null;
  loader.after = mode => { openAtReset = !transport.disconnected; return realAfter(mode); };
  scenario.readFlashThrows = true;
  const err = await expectReject(svc.backup());
  assert.equal(err.code, FLASH_ERROR_CODES.BACKUP_FAILED);
  assert.deepEqual(scenario.afterCalls, ['hard_reset'], 'the stub left mid-stream is reset before the session closes');
  assert.equal(openAtReset, true, 'the reset goes out before the port is closed');
  assert.equal(transport.disconnected, true, 'the port must be closed so the next Read the chip starts clean');
  assert.equal(svc._loader, null, 'no write or second backup may run on the broken session');
  const again = await expectReject(svc.write(A_PLAN));
  assert.equal(again.code, FLASH_ERROR_CODES.NOT_CONNECTED);
});

await checkAsync('a failed reset after a failed backup still reports BACKUP_FAILED and closes the session', async () => {
  resetScenario();
  const svc = new FlasherService();
  await svc.connect({});
  const transport = scenario.lastTransport;
  scenario.readFlashThrows = true;
  scenario.afterThrows = true;
  const err = await expectReject(svc.backup());
  assert.equal(err.code, FLASH_ERROR_CODES.BACKUP_FAILED, 'the reset is best effort: the read failure stays the reported one');
  assert.equal(transport.disconnected, true);
  assert.equal(svc._loader, null);
});

// --- write(): partial failure, reset failure, and the happy path ---------

await checkAsync('a writeFlash rejection reports WRITE_FAILED and leaves the service connected for a retry', async () => {
  resetScenario();
  const svc = new FlasherService();
  await svc.connect({});
  scenario.writeFlashThrows = true;
  const err = await expectReject(svc.write(A_PLAN));
  assert.equal(err.code, FLASH_ERROR_CODES.WRITE_FAILED);
  assert.ok(svc._loader, 'the loader reference survives a write failure — a retry is possible');
  assert.ok(svc._transport, 'the transport reference survives a write failure — a retry is possible');
});

await checkAsync('a post-write reset failure reports RESET_FAILED — distinct from WRITE_FAILED — and flash:done never fires', async () => {
  resetScenario();
  const svc = new FlasherService();
  await svc.connect({});
  scenario.afterThrows = true;
  const { captured, cleanup } = captureFlashEvents();
  const err = await expectReject(svc.write(A_PLAN));
  cleanup();
  assert.equal(err.code, FLASH_ERROR_CODES.RESET_FAILED);
  assert.notEqual(err.code, FLASH_ERROR_CODES.WRITE_FAILED,
    'the write succeeded; re-flashing an already-fine radio is the more dangerous mistake');
  assert.match(err.message, /written successfully/i);
  assert.equal(captured.done, 0, 'flash:done must not fire when only the reset failed');
});

await checkAsync('a clean write() requests a hard reset and emits flash:done exactly once', async () => {
  resetScenario();
  const svc = new FlasherService();
  await svc.connect({});
  const { captured, cleanup } = captureFlashEvents();
  await svc.write([
    { data: new Uint8Array([1, 2, 3]), address: 0 },
    { data: new Uint8Array([4, 5]), address: 0x8000 },
  ]);
  cleanup();
  assert.deepEqual(scenario.afterCalls, ['hard_reset'], 'the chip is asked to hard-reset exactly once');
  assert.equal(captured.done, 1);
  assert.deepEqual(captured.error, []);
});

check('every FLASH_ERROR_CODES entry has user-facing text in all four locales', () => {
  // A code's advice lives in FirmwarePage (global) or, for advice shown only
  // after that failure, in the lazy HelpFirmware namespace (errors.<code>);
  // the wizard renders the Help copy through HelpMessages.
  // Derived from the exported constant, never from a transcribed list: the
  // installer page renders `errors.<code>`, so renaming a code here without
  // renaming its message would silently leave that failure with no advice at
  // all — the one place where several codes have OPPOSITE remedies
  // (RESET_FAILED means the write succeeded; WRITE_FAILED means it did not).
  const codes = Object.values(FLASH_ERROR_CODES);
  assert.ok(codes.length > 0, 'FLASH_ERROR_CODES is empty');
  for (const locale of ['en', 'pl', 'it', 'de']) {
    const messages = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/FirmwarePage.json`, import.meta.url), 'utf8'));
    const helpUrl = new URL(`../src/i18n/messages/${locale}/HelpFirmware.json`, import.meta.url);
    const help = fs.existsSync(helpUrl) ? JSON.parse(fs.readFileSync(helpUrl, 'utf8')) : {};
    for (const code of codes) {
      assert.ok(typeof messages.errors?.[code] === 'string' || typeof help.errors?.[code] === 'string',
        `${locale} has no errors.${code} in FirmwarePage.json or HelpFirmware.json`);
    }
  }
});

await checkAsync('connect() opens the port with an explicit large serial buffer', async () => {
  // REGRESSION, found on real hardware: chip detection succeeded and the
  // backup stalled partway with no error. esptool-js passes
  // `serialOptions.bufferSize` straight to `port.open()`, and omitting it
  // leaves Web Serial on its small default. readFlash asks the stub for 1024
  // blocks in flight (4 MB) and the stub streams continuously at 921600, so a
  // small buffer overruns on any main-thread pause — and esptool-js's readLoop
  // classifies BufferOverrunError as NON-FATAL and continues, dropping the
  // bytes silently. Losing bytes mid-SLIP-frame leaves the reader waiting for
  // an END marker that no longer exists, for FLASH_READ_TIMEOUT (100 s).
  //
  // Asserted as a property, not a literal: whatever the app opens its own
  // transport with is what the flasher must open with. Hardcoding 2 MB here
  // would let the two drift apart, which is exactly how this arose — the
  // flasher never inherited a value the app had carried for years.
  resetScenario();
  const { default: config } = await import('../src/const/config.js');
  const svc = new FlasherService();
  await svc.connect({});
  const opts = scenario.lastLoaderOptions;
  assert.ok(opts, 'ESPLoader was constructed without recordable options');
  assert.equal(
    opts.serialOptions?.bufferSize,
    config.serial.bufferSize,
    'FlasherService must open the port with the same buffer size as the app transport',
  );
  assert.ok(opts.serialOptions.bufferSize >= 1024 * 1024,
    'a sub-megabyte buffer cannot absorb a 4 MB in-flight window');
  await svc.disconnect();
});

console.log(`\n${passed} assertions passed`);
