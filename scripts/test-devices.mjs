// Plain-Node assertions for the device model / firmware profile registry.
// Run: node scripts/test-devices.mjs
// No test framework in this repo by design.
import assert from 'node:assert/strict';
import fs from 'node:fs';
// Parses sectionRegistry.js and Dashboard.js as TEXT to extract the ids
// their section tables cover, without ever importing either file — both
// pull in React components ('use client' + SCSS module imports), which
// Node cannot load. acorn and acorn-jsx are direct devDependencies (see
// package.json) — parsing is the only thing asked of them here, no code
// from either target file is ever executed. Dashboard.js also contains
// JSX (its `renderSection` return), which plain acorn cannot parse on its
// own — hence the acorn-jsx extension, used only for that file below.
// See this file's own coverage checks below for why a regex was rejected
// in favor of an AST walk.
import { parse, Parser } from 'acorn';
import jsx from 'acorn-jsx';

const JSXParser = Parser.extend(jsx());

import parseSerialLog from '../src/functions/parseSerialLog.js';
import WireDecoder from '../src/services/transports/WireDecoder.js';
import eventBus from '../src/class/EventBus.js';
import { FIRMWARE_VERSION_V234, FIRMWARE_VERSION_V241, FIRMWARE_VERSION_V242, FIRMWARE_VERSION_V243, FIRMWARE_TYPES, supportsBinaryScreenshot, supportsMemoryNames, resetsBandSettings } from '../src/const/firmware.js';
import { MEMORY_NAME_MAX, memoryNameError, toMemoryName, formatMemoryWrite } from '../src/functions/memoryNames.js';
import {
  createFirmwareDetector,
  DETECTOR_STATUS,
  AMBIGUITY_TIMEOUT_MS,
  PROBE_REPLY_QUIET_MS,
  PROBE_REPLY_MAX_WAIT_MS,
  UNIDENTIFIED_SAMPLE_MAX_LINES,
  UNIDENTIFIED_SAMPLE_MAX_CHARS,
  isMonsterOptionDump,
  decisionKey,
  CAT_PROBE,
  CAT_ERROR_REPLY_RE,
  RECHECK_SILENCE_MS,
  RECHECK_AFTER_MS,
  isRecheckDue,
} from '../src/services/FirmwareDetector.js';
import { t } from '../src/i18n/t.js';
// Made reachable from this plain-Node suite by switching its
// (and bands.js's) own internal imports from `@/` to relative — see both
// files' own header comments. Needed for a real, observable-wire-output
// test of the sparse-status tuning hazard, not just an internal flag.
import tuneToFrequency from '../src/functions/tuneToFrequency.js';
// Berndt's binary BMP screenshot transfer.
import { readBmpFileSize, bytesToBmpDataUrl } from '../src/functions/bytesToBmpDataUrl.js';
// The atomic "flip screenshotMode off AND clear the
// decoder" pair, extracted out of ConnectionService.cancelScreenshot()
// specifically so this suite can reach it — ConnectionService.js is
// `@/`-aliased throughout and has no path into this plain-Node script.
import { cancelScreenshotOnTransport } from '../src/services/transports/cancelScreenshot.js';
// The auto-screenshot gate, extracted out of
// useScreenshot.js — a React hook with no path into this plain-Node script
// either — for the same reason.
import { shouldAutoScreenshot, shouldEnableAutoScreenshotByDefault } from '../src/hooks/shouldAutoScreenshot.js';
// The pure gate behind page.js's on-first-connect toggleLog send.
import { shouldSendLogToggleOnConnect, nextNudgeDeadline } from '../src/hooks/shouldSendLogToggleOnConnect.js';
// 2026-09-15: the grace period the silence banner waits out before it shows.
import { askBannerDelayMs, SILENCE_ASK_GRACE_MS } from '../src/hooks/askBannerGrace.js';
// Device model. Hoisted to the top level rather than dynamically
// imported inside a check — `check()` below is synchronous, so an async
// check function's body would run after `check()` already reported success,
// passing vacuously regardless of what it asserts. parseSerialLog and
// FIRMWARE_VERSION_V234 are already imported above and reused as-is.
import { Device } from '../src/devices/Device.js';
import { getDevice, listDevices, DEVICE_IDS, DEFAULT_DEVICE_ID, resolveDeviceForSwitch } from '../src/devices/registry.js';
// Same hoisting rule as the imports above.
import { AtsMiniOfficial } from '../src/devices/atsMini/AtsMiniOfficial.js';
import { AtsMiniDevice } from '../src/devices/atsMini/AtsMiniDevice.js';
// Same hoisting rule as the imports above.
import { SECTION_IDS } from '../src/devices/sections.js';
// The app-wide defaults Berndt now inherits instead of declaring its own
// baud rate.
import config from '../src/const/config.js';
// The verified Berndt facts, in the one file that owns them.
import {
  BERNDT_BUILDS,
  parseBerndtBuild,
  BERNDT_VERIFIED_TOKENS,
  BERNDT_FORBIDDEN_TOKENS,
  BERNDT_MEMORY_ROW_RE,
  BERNDT_BAND_TABLE,
  BERNDT_MODE_TABLE,
  BERNDT_EMPTY_RECORD_FREQ,
  decodeBerndtMemoryRow,
} from '../src/devices/atsMini/berndtBuild.js';
// The transport write pacer: import-free and clock-injected precisely so
// this suite can drive its arithmetic with numbers instead of timers.
import {
  createWritePacer,
  PACED_MAX_PENDING,
  allowsUnpromptedWrite,
  isPacedRefusal,
  effectiveGapMs,
} from '../src/services/transports/writePacer.js';
// The identity-pacing arithmetic, moved out of useConnectionBootstrap.js
// precisely so this suite can reach it without the loader hook.
import {
  pacingFloorMs,
  UNIDENTIFIED_COMMAND_GAP_MS as PACING_UNIDENTIFIED_GAP_MS,
} from '../src/services/firmwareIdentityPacing.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

// Same contract as check(), for the handful of tests that must actually
// await real (bounded) async work — the shared engine's status-frame waits
// use real timers, not fake ones (no test-framework dependency in this
// repo by design).
async function checkAsync(name, fn) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

// A real official status frame: 15 fields, VHF/FM, firmware 2.38.
const OFFICIAL_LINE = '238,10790,0,0,VHF,FM,10k,Auto,0,35,28,12,0,4.05,17';

check('registry exposes every declared id and defaults to official', () => {
  const ids = listDevices().map(p => p.id);
  // This used to check the OPPOSITE direction too — "every
  // declared DEVICE_IDS value is already registered" — which broke the
  // moment DEVICE_IDS gained 'berndt' ahead of its own device module (the
  // detector needs a stable id for a firmware it cannot register yet).
  // The direction that
  // still matters — every REGISTERED profile's id is a declared DEVICE_IDS
  // value, catching a typo'd id — is unaffected and stays enforced below.
  for (const id of ids) assert.ok(Object.values(DEVICE_IDS).includes(id), `${id} registered but not declared in DEVICE_IDS`);
  assert.ok(ids.includes(DEVICE_IDS.ATS_MINI_OFFICIAL), 'official missing from registry');
  assert.ok(ids.includes(DEVICE_IDS.ATS_MINI_MONSTER), 'monster missing from registry');
  assert.equal(DEFAULT_DEVICE_ID, DEVICE_IDS.ATS_MINI_OFFICIAL);
});

check('getProfile falls back to the default for an unknown id', () => {
  assert.equal(getDevice('no-such-firmware').id, DEFAULT_DEVICE_ID);
});

check('every profile exposes the full interface', () => {
  for (const profile of listDevices()) {
    for (const key of ['id', 'label', 'defaultBaudRate', 'commands', 'capabilities', 'extraControls']) {
      assert.ok(key in profile, `${profile.id} is missing ${key}`);
    }
    for (const fn of ['classifyLine', 'parseStatusLine', 'parseMemoryLine', 'buildTune', 'supportsCommand']) {
      assert.equal(typeof profile[fn], 'function', `${profile.id}.${fn} is not a function`);
    }
    assert.ok(Object.isFrozen(profile.capabilities), `${profile.id} capabilities must be frozen`);
  }
});

// GOLDEN: the official parse result must not move. Compare against the existing
// parser rather than a hand-copied literal, so the two can never drift apart.
check('official profile parses a status frame identically to parseSerialLog', () => {
  const viaProfile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).parseStatusLine(OFFICIAL_LINE);
  const viaLegacy = parseSerialLog(OFFICIAL_LINE);
  assert.deepEqual(viaProfile, viaLegacy);
});

check('official status frame decodes the documented field semantics', () => {
  const s = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).parseStatusLine(OFFICIAL_LINE);
  assert.equal(s.version, 238);
  assert.equal(s.bandName, 'VHF');
  assert.equal(s.mode, 'FM');
  // FM frequency is carried in 10 kHz units.
  assert.equal(s.frequencyHz, s.frequency * 10000);
  assert.equal(s.seqNum, 17);
  // Literal-value pins for rssi/snr: the cross-profile equality
  // check below compares official against monster, both delegating to the
  // SAME parseSerialLog() — a field swap inside that shared parser moves
  // both profiles together and stays invisible to that check. These two
  // literal assertions are what actually catch it. OFFICIAL_LINE's 11th and
  // 12th CSV fields are rssi=28, snr=12 — verified by swapping the two
  // fields in src/functions/parseSerialLog.js and watching this go red.
  assert.equal(s.rssi, 28);
  assert.equal(s.snr, 12);
});

check('official profile rejects a frame with the wrong field count', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(profile.parseStatusLine(OFFICIAL_LINE + ',999'), null);
  assert.equal(profile.parseStatusLine(OFFICIAL_LINE.split(',').slice(0, 14).join(',')), null);
});

check('official profile classifies each line kind', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(profile.classifyLine(OFFICIAL_LINE).kind, 'status');
  assert.equal(profile.classifyLine('#01,VHF,145500000,FM').kind, 'memory');
  assert.equal(profile.classifyLine('Color theme Default: x0001x0002').kind, 'theme');
  assert.equal(profile.classifyLine('hello world'), null);
});

check('official profile parses a memory slot line', () => {
  const slot = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).parseMemoryLine('#01,VHF,145500000,FM');
  assert.deepEqual(slot, { index: 1, band: 'VHF', frequency: 145500000, mode: 'FM', name: '' });
});

// Firmware 2.42: `$` appends `,NAME` when a slot
// has one, and the name is any printable ASCII, commas and spaces included.
// Captured from a real 2.42 radio on 2026-10-01.
check('a 2.42 memory line with a name is still a memory slot, name and all', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(profile.classifyLine('#99,VHF,88100000,FM,Radio One').kind, 'memory');
  assert.deepEqual(profile.parseMemoryLine('#99,VHF,88100000,FM,Radio One'),
    { index: 99, band: 'VHF', frequency: 88100000, mode: 'FM', name: 'Radio One' });
  assert.equal(profile.parseMemoryLine('#99,VHF,88100000,FM,A,B c').name, 'A,B c', 'everything after MODE is the name');
  assert.equal(profile.parseMemoryLine('#07,31M,9580000,AM,').name, '', 'an empty name field is no name');
});

check('memory names: the 2.42 gate, official only', () => {
  assert.equal(FIRMWARE_VERSION_V242, 242);
  for (const version of [null, undefined, Number.NaN, FIRMWARE_VERSION_V241]) {
    assert.equal(supportsMemoryNames(version), false, `${version}`);
  }
  assert.equal(supportsMemoryNames(FIRMWARE_VERSION_V242), true);
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(official.capabilities.memory.names, false, 'unknown version: no names');
  assert.equal(official.resolveCapabilities(FIRMWARE_VERSION_V241).memory.names, false);
  assert.equal(official.resolveCapabilities(FIRMWARE_VERSION_V242).memory.names, true);
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_MONSTER).resolveCapabilities(FIRMWARE_VERSION_V242).memory.names, false,
    'Monster reports its own baseline; no names whatever it says');
});

check('band settings reset: the 2.43 gate', () => {
  assert.equal(FIRMWARE_VERSION_V243, 243);
  for (const version of [null, undefined, Number.NaN, FIRMWARE_VERSION_V242]) {
    assert.equal(resetsBandSettings(version), false, `${version}`);
  }
  assert.equal(resetsBandSettings(FIRMWARE_VERSION_V243), true);
  assert.equal(resetsBandSettings(248), true);
});

// 2.43+ tunes SSB on a fixed 28 kHz grid
// (((hz + 14000) / 28000) * 28000, clamped to the band): the frequency field is
// the grid point in kHz and the BFO field the rest, up to ±14000 Hz. Frames
// built from that rule, not captured: 7150.000 kHz LSB on 40M is grid 7140
// + 10000 Hz, 7153.500 kHz is grid 7140 + 13500 Hz, and 14100.250 kHz USB is
// grid 14112 − 11750 Hz (a negative BFO).
check('status frame: 2.43+ SSB grid point plus BFO is the tuned frequency', () => {
  const cases = [
    ['248,7140,10000,0,40M,LSB,1k,3.0k,0,35,20,10,0,4.05,7\r\n', 7150000],
    ['248,7140,13500,0,40M,LSB,1k,3.0k,0,35,20,10,0,4.05,8\r\n', 7153500],
    ['248,14112,-11750,0,20M,USB,1k,3.0k,0,35,20,10,0,4.05,9\r\n', 14100250],
  ];
  for (const [line, hz] of cases) {
    const frame = parseSerialLog(line);
    assert.equal(frame.frequencyHz, hz, line);
    assert.equal(frame.version, 248);
  }
});

// Before 2.42 anything after MODE is "Expected newline"; from 2.42 an omitted
// name keeps the stored one and a bare trailing comma clears it (verified on
// hardware: a slot cleared with `#NN,VHF,0,FM` brings its old name back on the
// next write without a name).
check('memory writes: the name only from 2.42, and always stated there', () => {
  const slot = { slotNumber: 5, band: '31M', frequency: 9580000, mode: 'AM', name: 'BBC' };
  assert.equal(formatMemoryWrite(slot, { names: false }), '#05,31M,9580000,AM\r');
  assert.equal(formatMemoryWrite(slot, { names: true }), '#05,31M,9580000,AM,BBC\r');
  assert.equal(formatMemoryWrite({ ...slot, name: '' }, { names: true }), '#05,31M,9580000,AM,\r', 'no name clears it');
  assert.equal(formatMemoryWrite({ slotNumber: 12 }, { names: false }), '#12,VHF,0,FM\r', 'a clear before 2.42');
  assert.equal(formatMemoryWrite({ slotNumber: 12 }, { names: true }), '#12,VHF,0,FM,\r', 'a clear from 2.42 takes the name with it');
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(profile.buildMemoryWrite(slot), '#05,31M,9580000,AM\r', 'the profile default is the pre-2.42 form');
  assert.equal(profile.buildMemoryWrite(slot, { names: true }), '#05,31M,9580000,AM,BBC\r');
});

check('memory names: validation matches the firmware, EiBi names are made to fit', () => {
  assert.equal(MEMORY_NAME_MAX, 9);
  assert.equal(memoryNameError(''), null);
  assert.equal(memoryNameError('Radio One'), null);
  assert.equal(memoryNameError('A,B c'), null);
  assert.equal(memoryNameError('TooLongName'), 'tooLong');
  assert.equal(memoryNameError('Zürich'), 'notAscii');
  assert.equal(memoryNameError('tab\there'), 'notAscii');
  assert.equal(toMemoryName('Radio Österreich International'), 'Radio Ost');
  assert.equal(toMemoryName('  BBC   World Service '), 'BBC World');
  assert.equal(toMemoryName('Радио России'), '', 'nothing printable left is no name');
  assert.equal(toMemoryName(null), '');
  for (const s of ['Radio Österreich International', 'Voice of Vietnam', 'Ö1', 'CRI 中国']) {
    assert.equal(memoryNameError(toMemoryName(s)), null, `${s} fits`);
  }
});

// The official firmware takes hertz. This is a wire format, not a computation.
check('official buildTune emits the hertz form', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(profile.buildTune(107900000, 'FM'), 'F107900000\r');
  assert.equal(profile.buildTune(7200000, 'AM'), 'F7200000\r');
});

check('supportsCommand answers from the profile command map', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(profile.supportsCommand('screenshot'), true);
  assert.equal(profile.supportsCommand('seekUp'), false);
});

// Monster profile — a superset firmware with a wider 18-field
// status frame (15 official fields + brightness/menuState/menuItem) and
// its own version-suffix convention (`233M`).
const MONSTER_LINE = '233M,10790,0,0,VHF,FM,10k,Auto,0,35,28,12,0,4.05,17,180,0,Volume';

check('monster parses its 18-field frame including the M-suffixed version', () => {
  const s = getDevice(DEVICE_IDS.ATS_MINI_MONSTER).parseStatusLine(MONSTER_LINE);
  assert.equal(s.version, 233);
  assert.equal(s.mode, 'FM');
  assert.equal(s.seqNum, 17);
  assert.equal(s.brightness, 180);
  assert.equal(s.menuItem, 'Volume');
});

check('monster produces the same core fields as the official parser for shared columns', () => {
  const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER).parseStatusLine(MONSTER_LINE);
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).parseStatusLine(OFFICIAL_LINE);
  for (const key of ['frequency', 'bfo', 'bandCal', 'bandName', 'mode', 'stepIdx',
                     'bandwidthIdx', 'agcIdx', 'volume', 'rssi', 'snr',
                     'tuningCapacitor', 'voltage', 'seqNum', 'frequencyHz']) {
    assert.deepEqual(monster[key], official[key], `${key} diverges between profiles`);
  }
});

check('the official profile rejects a monster frame and vice versa', () => {
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).parseStatusLine(MONSTER_LINE), null);
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_MONSTER).parseStatusLine(OFFICIAL_LINE), null);
});

// Monster's F takes display units; the official hertz form returns
// "Error: Out of range" on the device.
check('monster buildTune emits display units, not hertz', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(profile.buildTune(107900000, 'FM'), 'F10790');
  assert.equal(profile.buildTune(7200000, 'AM'), 'F7200');
});

// "Make refusal the shared rule" —
// berndt.js's buildTune already refuses an unknown mode rather than
// guessing a divisor (a real, proven hazard — see its own header comment).
// monster.js's buildTune did not share that rule, so the identical mistake
// (`buildTune(freqHz, null)` silently picking the AM/default divisor,
// producing a value ten times too large for FM) was still reachable there.
check('monster buildTune refuses an unknown mode instead of guessing a divisor', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(profile.buildTune(98500000, null), null, 'an unresolved mode must refuse, not guess a divisor');
  assert.equal(profile.buildTune(98500000, 'FM'), 'F9850', 'a known FM mode must still produce the correct value');
  assert.equal(profile.buildTune(98500000, 'XYZ'), null, 'an unrecognised mode string must also refuse, not fall through to a default');
});

check('monster writes themes with ! because ^ is repurposed', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(profile.commands.setTheme, '!');
  assert.notEqual(profile.commands.setTheme, '^');
});

// Monster reports 233, which the version helper calls LEGACY. Capability
// must not follow the version tag here.
check('monster declares fast tuning despite reporting a pre-2.34 version', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(profile.parseStatusLine(MONSTER_LINE).version < 234, true);
  assert.equal(profile.capabilities.fastTune, true);
});

check('monster recalls a memory slot with one command', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(profile.capabilities.memory.format, 'ats-slots');
  assert.equal(profile.buildSlotRecall(15), '*15');
});

check('monster direct-set payloads match the documented =X,value form', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(profile.buildDirectSet('B', 'VHF'), '=B,VHF');
  assert.equal(profile.buildDirectSet('M', 'AM'), '=M,AM');
  assert.equal(profile.buildDirectSet('W', 'Auto'), '=W,Auto');
  assert.equal(profile.buildDirectSet('A', 5), '=A,5');
});

check('profiles without directSet expose no direct-set builder', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(official.capabilities.directSet, undefined);
  assert.equal(official.buildDirectSet, undefined);
});

// Collect events emitted while running fn(), so assertions read as
// "what did the decoder tell the app", not "what is its private state".
function captureEvents(names, fn) {
  const seen = [];
  const handlers = names.map(name => {
    const handler = payload => seen.push({ name, payload });
    eventBus.on(name, handler);
    return [name, handler];
  });
  try { fn(); } finally { handlers.forEach(([name, handler]) => eventBus.off(name, handler)); }
  return seen;
}

check('decoder emits a serialLog for an official frame under the official profile', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const seen = captureEvents(['serialLog'], () => decoder.ingest(OFFICIAL_LINE + '\n', false));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.version, 238);
  assert.equal(seen[0].payload.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
});

check('decoder emits a memorySlot event under the official profile', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const seen = captureEvents(['memorySlot'], () => decoder.ingest('#07,31M,9500000,AM\n', false));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.index, 7);
});

check('decoder reassembles a frame split across two ingests', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const head = OFFICIAL_LINE.slice(0, 12);
  const tail = OFFICIAL_LINE.slice(12) + '\n';
  const seen = captureEvents(['serialLog'], () => { decoder.ingest(head, false); decoder.ingest(tail, false); });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.seqNum, 17);
});

check('decoder with no profile set behaves as the official one', () => {
  const decoder = new WireDecoder(200);
  const seen = captureEvents(['serialLog'], () => decoder.ingest(OFFICIAL_LINE + '\n', false));
  assert.equal(seen.length, 1);
});

// Real devices emit stray whitespace/CR around a line, and classifyLine
// itself does not trim (see WireDecoder._ingestText's comment) — trimming
// is _ingestText's job, on the reassembled line, before classification ever
// sees it. Pin the observable property (the frame is understood) rather
// than the internal detail of how the whitespace was removed.
check('a status frame with incidental leading and trailing whitespace still classifies', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const seen = captureEvents(['serialLog'], () => decoder.ingest(`  ${OFFICIAL_LINE}  \n`, false));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.version, 238);
  assert.equal(seen[0].payload.bandName, 'VHF');
  assert.equal(seen[0].payload.mode, 'FM');
  assert.equal(seen[0].payload.seqNum, 17);
});

// A theme dump must never be emitted per raw chunk — over BLE each notify
// carries only a slice of the colour string, and emitting early would show
// the theme editor only the last fragment (see the isThemeData comment in
// WireDecoder._ingestText). Assert the property that matters: exactly one
// `themeData` event, once the line is fully reassembled, carrying every
// colour from every fragment — not a specific fragment boundary.
check('a theme line fragmented across three ingests emits themeData exactly once, fully reassembled', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const themeLine = 'Color theme Default: x0001x0002x0003x0004x0005';
  const part1 = themeLine.slice(0, 10);   // no embedded newline until part3
  const part2 = themeLine.slice(10, 25);
  const part3 = themeLine.slice(25) + '\n';
  const seen = captureEvents(['themeData'], () => {
    decoder.ingest(part1, false);
    decoder.ingest(part2, false);
    decoder.ingest(part3, false);
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload, themeLine);
  for (const token of ['x0001', 'x0002', 'x0003', 'x0004', 'x0005']) {
    assert.ok(seen[0].payload.includes(token), `${token} missing from reassembled theme line`);
  }
});

// Capability gating in the UI (ControlButtons/HelpFab/useWebMcp) all
// key off a profile's declared capabilities, so a control can never be shown
// without a command behind it. This is the pure part of that gating — the
// components themselves aren't rendered in this test suite (no framework by
// design).
check('a declared capability always has a command behind it', () => {
  for (const profile of listDevices()) {
    const c = profile.capabilities;
    if (c.theme) assert.ok(profile.supportsCommand('getTheme'), `${profile.id} claims theme without getTheme`);
    if (c.calibration) assert.ok(profile.supportsCommand('calibrationUp'), `${profile.id} claims calibration without calibrationUp`);
    if (c.sleep) assert.ok(profile.supportsCommand('sleepOn'), `${profile.id} claims sleep without sleepOn`);
    if (c.screenshot) assert.ok(profile.supportsCommand('screenshot'), `${profile.id} claims screenshot without a screenshot command`);
    if (c.seek === 'native') assert.ok(profile.supportsCommand('seekUp'), `${profile.id} claims native seek without seekUp`);
    // This gap was proved by execution — turning
    // `memory` on and deleting `showMemorySlots` from the command map left
    // this whole suite green. Every other capability above was already
    // covered; memory was not.
    if (c.memory) assert.ok(profile.supportsCommand('showMemorySlots'), `${profile.id} claims memory without showMemorySlots`);
  }
});

check('every extraControl names a command the profile can send', () => {
  for (const profile of listDevices()) {
    for (const control of profile.extraControls) {
      assert.ok(profile.supportsCommand(control.command),
        `${profile.id} extraControl ${control.command} has no character`);
      assert.equal(typeof control.labelKey, 'string');
    }
  }
});

// A module-level `capabilities` is frozen at
// import time and cannot know a runtime firmware version, so every
// version-dependent key (fastTune, theme for the official profile) sits at
// its conservative pre-2.34 baseline there — the check above never
// exercises them actually being ON. resolveCapabilities(238) is the
// object useFirmware() actually hands the UI once a 2.38 device is detected,
// so the same consistency rule has to hold there too, or a control could be
// shown for a resolved capability with no command behind it.
check('a declared capability always has a command behind it, for resolved 2.38 capabilities too', () => {
  for (const profile of listDevices()) {
    const c = profile.resolveCapabilities(238);
    if (c.theme) assert.ok(profile.supportsCommand('getTheme'), `${profile.id}@238 claims theme without getTheme`);
    if (c.calibration) assert.ok(profile.supportsCommand('calibrationUp'), `${profile.id}@238 claims calibration without calibrationUp`);
    if (c.sleep) assert.ok(profile.supportsCommand('sleepOn'), `${profile.id}@238 claims sleep without sleepOn`);
    if (c.screenshot) assert.ok(profile.supportsCommand('screenshot'), `${profile.id}@238 claims screenshot without a screenshot command`);
    if (c.seek === 'native') assert.ok(profile.supportsCommand('seekUp'), `${profile.id}@238 claims native seek without seekUp`);
    if (c.memory) assert.ok(profile.supportsCommand('showMemorySlots'), `${profile.id}@238 claims memory without showMemorySlots`);
  }
});

// The central requirement (tuneToFrequency asking the PROFILE,
// not a version-tag heuristic, whether fast tuning applies) has NO net here —
// every check above exercises the *profile-selection* half (Monster's
// resolveCapabilities ignoring its version argument) but nothing pins the
// official profile's own version-dependent resolution actually working.
// Proven by forcing supportsSetFrequency() to return false
// unconditionally: the whole gate (this file, logbook, decoder tests, lint)
// stayed green, silently disabling fast tuning for every 2.34+ official
// device. These two checks are that net. Versions are derived from the
// threshold constant, not restated as a literal, so this still means what it
// says if the threshold ever moves.
check('official resolves fastTune/theme to their 2.34+ values at the v234 threshold', () => {
  const c = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).resolveCapabilities(FIRMWARE_VERSION_V234);
  assert.equal(c.fastTune, true);
  assert.equal(c.theme, 'v234');
});

check('official resolves fastTune/theme to their legacy values just below the v234 threshold', () => {
  const c = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).resolveCapabilities(FIRMWARE_VERSION_V234 - 1);
  assert.equal(c.fastTune, false);
  assert.equal(c.theme, 'legacy');
});

// Official 2.41 added `c`, the screenshot as a raw BMP. 2.40 and older answer `c` with nothing at all, so the
// threshold decides between a capture and a 6 s watchdog abort.
check('official captures with the binary `c` from 2.41 on', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  for (const version of [FIRMWARE_VERSION_V241, FIRMWARE_VERSION_V241 + 9]) {
    const c = official.resolveCapabilities(version);
    assert.equal(c.screenshot, 'binary-bmp', `${version}: wire format`);
    assert.equal(c.screenshotCommand, 'screenshotBinary', `${version}: command`);
    assert.equal(official.buildCommand(c.screenshotCommand), 'c');
    assert.notEqual(c.screenshotSlow, true, 'official binary capture is fast: auto-capture, no Cancel, no warning');
  }
});

check('official keeps the hex `C` below 2.41 and while the version is unknown', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  for (const version of [null, undefined, FIRMWARE_VERSION_V234, FIRMWARE_VERSION_V241 - 1]) {
    const c = official.resolveCapabilities(version);
    assert.equal(c.screenshot, 'hex', `${version}: wire format`);
    assert.equal(official.buildCommand(c.screenshotCommand), 'C', `${version}: command`);
  }
  assert.equal(supportsBinaryScreenshot(null), false);
  assert.equal(supportsBinaryScreenshot(Number.NaN), false);
  assert.equal(supportsBinaryScreenshot(FIRMWARE_VERSION_V241), true);
});

// WireDecoder reads the version-less baseline for its binary safety net, so
// the timeout must be there even though the baseline captures in hex.
check('official declares a binary safety-net timeout in its baseline, longer than the watchdog', () => {
  const baseline = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).capabilities;
  assert.ok(baseline.screenshotBinaryTimeoutMs > config.screenshot.watchdogMs,
    'a stalled transfer must end as a watchdog abort, not as a truncated image');
});

check('Monster never switches to `c`, whatever version it reports', () => {
  const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(monster.resolveCapabilities(FIRMWARE_VERSION_V241).screenshot, 'hex');
  assert.equal(monster.supportsCommand('screenshotBinary'), false);
});

// encoderShortPress DROPPED entirely — it
// was declared (version-gated on official, unconditional on Monster, false
// on Berndt) but consumed by NO production code. Pin the removal itself, so
// a future re-introduction is a visible, deliberate diff rather than a
// silent capability creep the way its original addition was.
check('encoderShortPress is not a capability on any registered profile (dropped as unconsumed)', () => {
  for (const profile of listDevices()) {
    assert.equal('encoderShortPress' in profile.capabilities, false, `${profile.id} still declares encoderShortPress`);
    assert.equal('encoderShortPress' in profile.resolveCapabilities(238), false, `${profile.id}@238 still declares encoderShortPress`);
  }
});


check('an official frame confirms official with no user interaction', () => {
  const d = createFirmwareDetector();
  const decision = d.ingestLine(OFFICIAL_LINE, 0);
  assert.equal(decision.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
});

check('a monster frame confirms monster with no user interaction', () => {
  const d = createFirmwareDetector();
  const decision = d.ingestLine(MONSTER_LINE, 0);
  assert.equal(decision.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
});

check('a berndt fingerprint before the timeout does not switch on its own', () => {
  const d = createFirmwareDetector();
  const decision = d.ingestLine('28\t12', 0);
  assert.notEqual(d.state.status, DETECTOR_STATUS.CONFIRMED);
  if (decision) assert.notEqual(decision.type, 'auto');
});

check('a berndt fingerprint after the timeout asks the user', () => {
  const d = createFirmwareDetector();
  const decision = d.ingestLine('28\t12', AMBIGUITY_TIMEOUT_MS + 1);
  assert.equal(decision.type, 'ask');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(d.state.status, DETECTOR_STATUS.CANDIDATE);
});

check('a berndt memory dump line is also a fingerprint', () => {
  const d = createFirmwareDetector();
  const decision = d.ingestLine('09,05195,19,2,-977', AMBIGUITY_TIMEOUT_MS + 1);
  assert.equal(decision.type, 'ask');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
});

// 2026-09-15, reproduced on hardware: the OFFICIAL memory dump
// (`#NN,BAND,hz,MODE`, the reply to `$`) matched no fingerprint at all. It
// is the one line an official radio reliably sends BEFORE its status log
// is on (the log is off after every boot), so on any radio with saved
// memories the connect-time `$` drew a dump that the detector buffered as
// unrecognised output and, two ticks later, turned into an 'unidentified'
// verdict — a 5.2 s write gap and refused clicks on a stock radio. The
// dump is positive evidence for the official/Monster family (Berndt's own
// dump has no '#' and a different column layout — BERNDT_MEMORY_ROW_RE
// above) and confirms it like a status frame does.
const OFFICIAL_MEMORY_LINE = '#01,VHF,145500000,FM';

check('an official memory dump line confirms official with no user interaction', () => {
  const d = createFirmwareDetector();
  const decision = d.ingestLine(OFFICIAL_MEMORY_LINE, 0);
  assert.equal(decision?.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
});

check('the reported sequence — silence, probe, silence ask, then the memory dump — ends confirmed, never unidentified', () => {
  const d = createFirmwareDetector();
  assert.equal(d.tick(AMBIGUITY_TIMEOUT_MS + 1).type, 'probe');
  assert.equal(d.tick(5000).profileId, DEVICE_IDS.ATS_MINI_OFFICIAL, 'silence names official');
  // `$` goes out on the candidate-official verdict; the radio answers with
  // its saved memories, one line each.
  const first = d.ingestLine(OFFICIAL_MEMORY_LINE, 5200);
  assert.equal(first?.type, 'auto');
  assert.equal(first.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(d.ingestLine('#02,MW1,999000,AM', 5205), null, 'more of the same dump is consistent evidence, not a second decision');
  assert.equal(d.tick(5200 + PROBE_REPLY_QUIET_MS + 1), null);
  assert.equal(d.tick(5200 + PROBE_REPLY_MAX_WAIT_MS + 1), null);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
});

// Official and Monster share the dump format, so the line can only ever
// name the family, not the member. A session already confirmed as Monster
// by its 18-field frame must not flip to official on its own `$` reply
// (and back again on the next frame): under a safe confirmation the dump
// is consistent evidence and no decision.
check('a memory dump line never flips a confirmed Monster session to official', () => {
  const d = createFirmwareDetector();
  assert.equal(d.ingestLine(MONSTER_LINE, 0).profileId, DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(d.ingestLine(OFFICIAL_MEMORY_LINE, 100), null);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
});

check('silence past the timeout probes rather than guessing', () => {
  const d = createFirmwareDetector();
  const decision = d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  assert.equal(decision.type, 'probe');
  assert.equal(d.state.status, DETECTOR_STATUS.AMBIGUOUS);
});

// The stock official firmware is silent until Settings -> USB Port -> Ad hoc.
// Silence plus no probe reply must never be reported as Berndt.
check('no probe reply points at the official firmware, not at berndt', () => {
  const d = createFirmwareDetector();
  d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  const decision = d.tick(AMBIGUITY_TIMEOUT_MS * 3);
  assert.equal(decision.type, 'ask');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.match(decision.reason, /ad ?hoc/i);
});

// Firmware 2.47+ CAT TS-2000 mode looks like silence. The CAT probe's
// Kenwood error reply turns the silence ask into a CAT ask, once, and only
// after the silence verdict: a stray `?;` earlier proves nothing.
check('CAT reply: only after the silence verdict, once, and still official', () => {
  const d = createFirmwareDetector();
  assert.equal(d.ingestCatReply(), null, 'before any verdict a `?;` proves nothing');
  d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  assert.equal(d.ingestCatReply(), null, 'nor while the probe is out');
  assert.equal(d.tick(AMBIGUITY_TIMEOUT_MS * 3).evidence, 'silence');
  const decision = d.ingestCatReply();
  assert.equal(decision.type, 'ask');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(decision.evidence, 'cat');
  assert.equal(d.ingestCatReply(), null, 'reported once per connection');
  assert.equal(d.state.status, DETECTOR_STATUS.CANDIDATE, 'the t nudge still sees a candidate official');
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.notEqual(decisionKey(decision), decisionKey({ type: 'ask', profileId: DEVICE_IDS.ATS_MINI_OFFICIAL, evidence: 'silence' }),
    'dismissing the silence banner must not swallow the CAT one');
  // A real frame after the user switched the port to Ad hoc still confirms.
  assert.equal(d.ingestLine(OFFICIAL_LINE, 20000).type, 'auto');
  d.reset();
  d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  d.tick(AMBIGUITY_TIMEOUT_MS * 3);
  assert.equal(d.ingestCatReply()?.evidence, 'cat', 'reset re-arms it');
});

check('CAT reply: other confirmed or suspected identities ignore it', () => {
  const confirmed = createFirmwareDetector();
  confirmed.ingestLine(OFFICIAL_LINE, 0);
  assert.equal(confirmed.ingestCatReply(), null);
  const unidentified = createFirmwareDetector();
  unidentified.tick(AMBIGUITY_TIMEOUT_MS + 1);
  unidentified.ingestProbeReply('hello from another firmware', AMBIGUITY_TIMEOUT_MS + 10);
  unidentified.tick(AMBIGUITY_TIMEOUT_MS + 10 + PROBE_REPLY_MAX_WAIT_MS + 1);
  assert.equal(unidentified.state.status, DETECTOR_STATUS.UNIDENTIFIED);
  assert.equal(unidentified.ingestCatReply(), null);
});

check('CAT probe bytes and reply shape', () => {
  assert.equal(CAT_PROBE, '?;');
  for (const reply of ['?;', '?;?;']) assert.match(reply, CAT_ERROR_REPLY_RE);
  for (const other of ['', '?', ';', 'ID019;', '?;x', OFFICIAL_LINE]) assert.doesNotMatch(other, CAT_ERROR_REPLY_RE);
});

check('WireDecoder takes an unterminated `?;` whole and hands it to the detector', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const detector = createFirmwareDetector();
  detector.tick(AMBIGUITY_TIMEOUT_MS + 1);
  detector.tick(AMBIGUITY_TIMEOUT_MS * 3);
  const decisions = [];
  decoder.setDetector(detector, { getNowMs: () => 13000, onDecision: decision => decisions.push(decision) });
  const logs = captureEvents(['addLog'], () => decoder.ingest('?;', false));
  assert.deepEqual(decisions.map(x => x.evidence), ['cat']);
  assert.ok(logs.some(e => /\?;/.test(e.payload.message)), 'the reply shows in the terminal');
  // The buffer was taken: a following status frame still parses.
  const frames = captureEvents(['serialLog'], () => decoder.ingest(`${OFFICIAL_LINE}\n`, false));
  assert.equal(frames.length, 1);
});

check('a monster option list in the probe reply confirms monster', () => {
  const d = createFirmwareDetector();
  d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  const decision = d.ingestProbeReply('Available options:', AMBIGUITY_TIMEOUT_MS + 50);
  assert.equal(decision.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
});

// REPLACED, and the old assertion is the defect this task removed: it read
// "any other probe reply makes berndt a candidate", which is the
// else-branch that named one obscure firmware for every reply the app did
// not recognise. The observed hardware case was a Monster build whose
// `Available options:` marker arrived on the SECOND line. A reply nobody
// recognises now names nobody — see the unidentified-outcome block at the
// end of this file for the full transition set.
check('a probe reply matching nothing names nobody', () => {
  const d = createFirmwareDetector();
  d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  const decision = d.ingestProbeReply('7200 kHz AM', AMBIGUITY_TIMEOUT_MS + 50);
  assert.equal(decision, null, 'one unrecognised line is not a verdict about anybody');
  assert.equal(d.state.profileId, null);
  assert.notEqual(d.state.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
});

// This test used to assert the OPPOSITE
// of what it says below — that a CONFIRMED official profile ignores a Berndt
// fingerprint forever. That was a real bug: Web
// Serial exposes no persistent per-device identity (see
// UsbSerialTransport.getDeviceKey's own comment), so a confirmation earned by
// one physical radio (A, official) was silently inherited by a DIFFERENT
// physical radio (B, Berndt) plugged in later — "confirmed official" then
// stayed true forever, and the app sent official's characters (t/e/o) to a
// Berndt radio for good. Re-arming on an unmistakable Berndt fingerprint —
// even after confirmation — is the fix. Still never an automatic SWITCH:
// Berndt only ever becomes a CANDIDATE the user must confirm, same as rule 4.
check('a confirmed official profile re-arms to an ask when traffic starts matching a Berndt fingerprint', () => {
  const d = createFirmwareDetector();
  d.ingestLine(OFFICIAL_LINE, 0);
  const decision = d.ingestLine('28\t12', AMBIGUITY_TIMEOUT_MS * 10);
  assert.equal(decision.type, 'ask');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(d.state.status, DETECTOR_STATUS.CANDIDATE);
});

// Companion/regression guard for the fix above: re-arming must be SPECIFIC to
// an unmistakable Berndt fingerprint, not a general "anything unrecognised
// disturbs a confirmation" rule — an ordinary line that is neither a status
// frame nor a Berndt fingerprint (a stray terminal message, log noise, …)
// must leave an existing confirmation alone, exactly as before this fix.
check('a confirmed official profile stays confirmed under ordinary non-Berndt-shaped traffic', () => {
  const d = createFirmwareDetector();
  d.ingestLine(OFFICIAL_LINE, 0);
  const decision = d.ingestLine('hello world', AMBIGUITY_TIMEOUT_MS * 10);
  assert.equal(decision, null);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
});

// Same re-arm rule, Monster side — the safe-auto-switch set treats official
// and Monster identically, so a confirmed Monster session must re-arm too.
check('a confirmed monster profile also re-arms to an ask on a Berndt fingerprint', () => {
  const d = createFirmwareDetector();
  d.ingestLine(MONSTER_LINE, 0);
  const decision = d.ingestLine('09,05195,19,2,-977', AMBIGUITY_TIMEOUT_MS * 10);
  assert.equal(decision.type, 'ask');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
});

check('a persisted profile starts confirmed and skips the banner', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT });
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(d.ingestLine('28\t12', 0), null);
});

// --- A remembered Berndt choice is offered for a re-check ---
// Waldemar, 2026-12-03: Berndt was confirmed, then official 2.35 went on the
// same radio. The official firmware stays silent until the app sends 't',
// which is never sent under the Berndt profile, so the remembered choice held
// for good. A choice due for a re-check, on a radio that stays silent, now
// yields ONE 'recheck' decision; the user decides, nothing goes on the wire.

check('a remembered Berndt choice due for a re-check asks once after the silence window', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT, recheck: true });
  assert.equal(d.tick(RECHECK_SILENCE_MS - 1), null, 'not before the window ends');
  const decision = d.tick(RECHECK_SILENCE_MS);
  assert.equal(decision?.type, 'recheck');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED, 'the remembered profile stays active until the user answers');
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(d.tick(RECHECK_SILENCE_MS * 3), null, 'asked once per connection');
});

check('a radio that says anything is not offered a re-check', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT, recheck: true });
  d.ingestLine('28\t12', 1000);
  assert.equal(d.tick(RECHECK_SILENCE_MS * 2), null);
});

check('a remembered choice not due for a re-check never asks', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT });
  assert.equal(d.tick(RECHECK_SILENCE_MS * 2), null);
});

check('an official status frame still replaces a remembered Berndt at once, and no re-check follows', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT, recheck: true });
  assert.equal(d.ingestLine(OFFICIAL_LINE, 500)?.type, 'auto');
  assert.equal(d.tick(RECHECK_SILENCE_MS * 2), null);
});

// A due choice on a radio that TALKS Berndt answers the re-check by itself.
// connect() no longer reports a due choice as known, so the
// app needs this answer, once, or a genuine Berndt radio whose choice is due
// would never be reported at all.
check('a due Berndt choice answered by Berndt-shaped output yields one kept decision and no question', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT, recheck: true });
  const kept = d.ingestLine('28\t12', 1000);
  assert.equal(kept?.type, 'kept');
  assert.equal(kept.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.ingestLine('29\t11', 2000), null, 'reported once');
  assert.equal(d.tick(RECHECK_SILENCE_MS * 2), null, 'and no re-check question follows');
});

check('a stray line before the Berndt output does not lose the kept answer', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT, recheck: true });
  assert.equal(d.ingestLine('hello world', 500), null);
  assert.equal(d.ingestLine('28\t12', 1500)?.type, 'kept');
});

check('no kept decision without a due re-check, after the question, or for other output', () => {
  const notDue = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT });
  assert.equal(notDue.ingestLine('28\t12', 1000), null);
  const asked = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT, recheck: true });
  assert.equal(asked.tick(RECHECK_SILENCE_MS)?.type, 'recheck');
  assert.equal(asked.ingestLine('28\t12', RECHECK_SILENCE_MS + 500), null, 'the person is answering the question');
  const other = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT, recheck: true });
  assert.equal(other.ingestLine('hello world', 1000), null);
  assert.equal(other.ingestLine(OFFICIAL_LINE, 1500)?.type, 'auto', 'an official frame still replaces the choice');
});

check('isRecheckDue: never checked or older than the interval is due, a recent check is not', () => {
  const now = Date.UTC(2026, 11, 3);
  assert.equal(isRecheckDue(undefined, now), true);
  assert.equal(isRecheckDue(now - RECHECK_AFTER_MS - 1, now), true);
  assert.equal(isRecheckDue(now - RECHECK_AFTER_MS + 1, now), false);
  assert.equal(isRecheckDue(now, now), false);
  // A clock set back must not silence the question for ever.
  assert.equal(isRecheckDue(now + RECHECK_AFTER_MS * 10, now), true);
});

check('reset returns the detector to its initial state', () => {
  const d = createFirmwareDetector();
  d.ingestLine(OFFICIAL_LINE, 0);
  d.reset();
  assert.equal(d.state.status, DETECTOR_STATUS.UNKNOWN);
});

// The tests above exercise the detector in
// isolation. Nothing in them proves WireDecoder actually WIRES it in —
// forcing WireDecoder to ignore its detector entirely would leave
// every check above green. These two pin the integration seam
// (WireDecoder.setDetector) that ConnectionService uses in the real app.

check('WireDecoder auto-switches profiles silently via an attached detector', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const detector = createFirmwareDetector();
  const autoSwitches = [];
  const asks = [];
  decoder.setDetector(detector, {
    getNowMs: () => 0,
    onDecision: decision => {
      if (decision.type === 'auto') autoSwitches.push(decision.profileId);
      else asks.push(decision);
    },
  });

  const seen = captureEvents(['serialLog'], () => {
    decoder.ingest(OFFICIAL_LINE + '\n', false);
    decoder.ingest(MONSTER_LINE + '\n', false);
  });

  assert.deepEqual(autoSwitches, [DEVICE_IDS.ATS_MINI_OFFICIAL, DEVICE_IDS.ATS_MINI_MONSTER]);
  assert.equal(asks.length, 0);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].payload.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(seen[1].payload.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
});

// The memory-dump confirmation (see the OFFICIAL_MEMORY_LINE block above)
// through the real seam: the decision must reach onDecision AND the very
// same line must still be classified and emitted as a memory slot — the
// detector runs first in _ingestText, and a confirmation that ate the line
// it was made from would lose the first slot of every dump.
check('WireDecoder confirms official from the memory dump and still emits that slot', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const detector = createFirmwareDetector();
  const decisions = [];
  decoder.setDetector(detector, { getNowMs: () => 5200, onDecision: decision => decisions.push(decision) });

  const seen = captureEvents(['memorySlot'], () => {
    decoder.ingest('#01,VHF,145500000,FM\r\n#02,MW1,999000,AM\r\n', false);
  });

  assert.deepEqual(decisions.map(d => [d.type, d.profileId]), [['auto', DEVICE_IDS.ATS_MINI_OFFICIAL]]);
  assert.equal(detector.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.deepEqual(seen.map(e => e.payload.index), [1, 2]);
});

check('WireDecoder never switches its own active profile on an ask decision', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const detector = createFirmwareDetector();
  const decisions = [];
  // Fixed clock past the ambiguity timeout — every ingested line is
  // evaluated as "past the window", matching the fingerprint
  // tests above.
  decoder.setDetector(detector, {
    getNowMs: () => AMBIGUITY_TIMEOUT_MS + 1,
    onDecision: decision => decisions.push(decision),
  });

  // WireDecoder only ever calls the injected onDecision callback for
  // 'ask'/'probe' — publishing that to the app (eventBus, a banner) is
  // ConnectionService's job, not the wire-decoding layer's, so a bare
  // decoder like this one emits no event of its own for it.
  const seen = captureEvents(['serialLog'], () => {
    decoder.ingest('28\t12\n', false);
  });

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].type, 'ask');
  assert.equal(decisions[0].profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  // The active profile used for parsing must not have moved — a Berndt
  // fingerprint is only ever a suggestion, never an automatic switch.
  assert.equal(seen.length, 0);
});

// Confirming a firmware whose id is
// DECLARED (DEVICE_IDS has it) but not yet backed by a registered profile
// module must REFUSE, not silently apply getDevice()'s default fallback
// while claiming the requested id was applied. resolveDeviceForSwitch is
// the mechanism ConnectionService.setProfile actually uses — see that
// file. Tested here with a synthetic id that will NEVER be registered, so
// this assertion stays true forever, independent of whether Berndt
// specifically is registered by a later task.
check('resolveDeviceForSwitch refuses any id that does not resolve to itself', () => {
  const bogus = resolveDeviceForSwitch('definitely-not-a-real-firmware-id');
  assert.equal(bogus, null);

  const real = resolveDeviceForSwitch(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(real.id, DEVICE_IDS.ATS_MINI_OFFICIAL);
});

// berndt.js is registered, so the temporary check that used to pin
// "declared but not yet registered, confirm refused" here no longer holds
// — getDevice(DEVICE_IDS.ATS_MINI_BERNDT).id now equals DEVICE_IDS.ATS_MINI_BERNDT, and a
// switch to it succeeds (see the Berndt section below). Per that check's
// own instructions, updated to assert the MECHANISM instead — a switch to
// an id the registry genuinely cannot honour is still refused — using a
// synthetic id that will never be registered, so this stays true forever
// regardless of which real firmware profiles land later. This is the same
// mechanism 'resolveDeviceForSwitch refuses any id that does not resolve
// to itself' above already exercises; kept as its own check because it is
// the direct descendant of that temporary one.
check('a profile id declared nowhere in the registry is refused, not silently swapped for the default', () => {
  assert.equal(getDevice('still-not-a-real-firmware').id, DEFAULT_DEVICE_ID);
  const result = resolveDeviceForSwitch('still-not-a-real-firmware');
  assert.equal(result, null);
});

// The AMBIGUOUS/probe-reply slot
// is a wire-timing heuristic, not a guarantee the next line really is the
// probe's reply. A user finishing an Ad hoc settings change routinely
// takes longer than AMBIGUITY_TIMEOUT_MS, so a genuine status frame can
// land here. It must confirm normally, never be forced through the
// Monster-marker/Berndt fork.
check('an ordinary official frame arriving while AMBIGUOUS confirms official, not a berndt ask', () => {
  const d = createFirmwareDetector();
  d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  assert.equal(d.state.status, DETECTOR_STATUS.AMBIGUOUS);
  const decision = d.ingestProbeReply(OFFICIAL_LINE, AMBIGUITY_TIMEOUT_MS + 50);
  assert.equal(decision.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
});

// Same fix, Monster side — also closes Minor 5 (an ordinary Monster frame
// in this same slot was previously misclassified as Berndt instead of
// silently confirming Monster).
check('an ordinary monster frame arriving while AMBIGUOUS confirms monster, not a berndt ask', () => {
  const d = createFirmwareDetector();
  d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  const decision = d.ingestProbeReply(MONSTER_LINE, AMBIGUITY_TIMEOUT_MS + 50);
  assert.equal(decision.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
});

// An 'auto' decision must reach
// whatever channel a stale 'ask' used to appear on, so the UI can clear it.
// WireDecoder's onDecision callback is that channel at this layer (the
// same one ConnectionService's eventBus forwarding — untestable here, it
// lives behind `@/` aliases and browser APIs outside this Node graph —
// is built on). This proves the necessary precondition: a stale ask
// followed by a genuine self-correcting frame produces [ask, auto] in
// order through the SAME callback, not a swallowed auto.
check('a stale berndt ask is followed by an auto decision once a genuine frame arrives', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const detector = createFirmwareDetector();
  const decisions = [];
  decoder.setDetector(detector, {
    getNowMs: () => AMBIGUITY_TIMEOUT_MS + 1,
    onDecision: decision => decisions.push(decision),
  });

  // A probe reply carrying a Berndt fingerprint — this is the "stale ask"
  // moment (requires first reaching AMBIGUOUS via tick, since ingest()
  // alone never calls tick()). It used to be an arbitrary unrecognised line
  // ('7200 kHz AM'), back when ANY unrecognised reply was asserted to be
  // Berndt; only a real fingerprint produces a named ask now.
  detector.tick(AMBIGUITY_TIMEOUT_MS + 1);
  decoder.ingest('28\t12\n', false);

  // The active profile is still official's — WireDecoder must not have
  // switched on a mere ask — so this line classifies and parses normally,
  // landing on ingestLine (state is now CANDIDATE, not AMBIGUOUS).
  decoder.ingest(OFFICIAL_LINE + '\n', false);

  assert.equal(decisions.length, 2);
  assert.equal(decisions[0].type, 'ask');
  assert.equal(decisions[0].profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(decisions[1].type, 'auto');
  assert.equal(decisions[1].profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(detector.state.status, DETECTOR_STATUS.CONFIRMED);
});

// Berndt's dispatch ladder shares characters with official ('t', 'e', 'o'
// among them) and what its handlers do is not known — a single wrong
// character here does not throw, it acts on a listener's radio in a way
// nobody can predict.

// The ESP32-S3 talks native USB CDC and the firmware has no baud setting,
// so the 9600 this profile used to declare was wrong everywhere it
// appeared — most damagingly in the banner and in the persisted choice.
check('berndt runs at the app default baud rate and declares no theme support', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(profile.defaultBaudRate, config.serial.defaultBaudRate);
  assert.notEqual(profile.defaultBaudRate, 9600);
  assert.equal(profile.capabilities.theme, false);
  assert.equal(profile.supportsCommand('getTheme'), false);
  assert.equal(profile.supportsCommand('setTheme'), false);
});

// Berndt reuses official characters for DIFFERENT actions, so only tokens
// whose behaviour a hardware capture establishes
// ship at all. The colliding names are ABSENT, not remapped and not
// present-with-a-null — absence is what closes the button, keyboard,
// WebMCP and engine paths at once.
check('berndt ships exactly the four verified tokens and nothing else', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.deepEqual({ ...profile.commands }, {
    screenshot: '1',
    showMemorySlots: '4',
    showStationList: '5',
    outputToggle: '3',
  });
  // '3' gates the master unsolicited-output flag, not a log stream: the
  // rename is what makes capabilities.logToggle false.
  assert.equal(profile.supportsCommand('toggleLog'), false);
  assert.equal(profile.supportsCommand('ok'), false);
  assert.equal(profile.supportsCommand('etm'), false);
  assert.equal(profile.supportsCommand('bfo'), false);
});

// No `seek` key at all, deliberately: a false or 'emulated' value would
// invite a caller to try 'N'/'n', which are not shipped.
check('berndt declares no seek key and the official profile is unaffected', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal('seek' in profile.capabilities, false, "seek must be ABSENT, not false and not 'native'");
  assert.equal(profile.supportsCommand('seekUp'), false);
  assert.equal(profile.supportsCommand('seekDown'), false);
  assert.notEqual(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).capabilities.seek, 'native');
});

// 'F' is accepted only by the September build, and only as a token —
// nothing establishes what it does with its argument. A wrong divisor is a
// wildly wrong frequency on a stranger's radio.
check('berndt buildTune refuses unconditionally', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(profile.buildTune(107900000, 'FM'), null);
  assert.equal(profile.buildTune(7200000, 'AM'), null);
  assert.equal(profile.capabilities.fastTune, false);
});

check('berndt rejects an official or monster status frame outright', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(profile.parseStatusLine(OFFICIAL_LINE), null);
  assert.equal(profile.parseStatusLine(MONSTER_LINE), null);
});

check('the aggregator fills rssi and snr from an AM fragment', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  agg.ingest('28\t12');
  const s = agg.snapshot();
  assert.equal(s.rssi, 28);
  assert.equal(s.snr, 12);
});

// A field never observed must read as absent, not as zero — a zero would
// render as a real measurement in the status panel.
check('unobserved fields are null, never zero', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  agg.ingest('28\t12');
  const s = agg.snapshot();
  for (const key of ['frequency', 'bandName', 'mode', 'volume', 'voltage']) {
    assert.equal(s[key], null, `${key} should be null until observed`);
  }
});

check('the aggregator keeps the last value of a field across later fragments', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  agg.ingest('28\t12');
  agg.ingest('BBC World Service');
  const s = agg.snapshot();
  assert.equal(s.rssi, 28);
  assert.equal(s.radioText, 'BBC World Service');
});

check('the aggregator ignores a line it cannot interpret', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  const before = agg.snapshot();
  agg.ingest('');
  agg.ingest('   ');
  assert.deepEqual(agg.snapshot(), before);
});

check('a snapshot is a copy, so callers cannot mutate aggregator state', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  agg.ingest('28\t12');
  const first = agg.snapshot();
  first.rssi = 999;
  assert.equal(agg.snapshot().rssi, 28);
});

// The tests above
// pin the Berndt profile in isolation. These pin two more things every
// other profile in this registry is already held to (see 'every profile
// exposes the full interface' and 'a declared capability always has a
// command behind it' earlier in this file) and one thing unique to
// Berndt's deliberately-conservative capabilities.

check('berndt is a real, fully-interfaced registry member, not a fallback in disguise', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(profile.id, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.ok(listDevices().includes(profile), 'berndt missing from listDevices()');
  const result = resolveDeviceForSwitch(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(result.id, DEVICE_IDS.ATS_MINI_BERNDT);
});

// capabilities.memory stays null even though the '4' dump now DECODES, and
// that is the whole point of this check. `memory` is the writable-store key:
// MemorySidebar mounts its Edit/Delete/Load/Upload UI on
// `Boolean(capabilities.memory)`, useMemorySlots takes slotCount from
// `capabilities.memory?.slots`, and useWebMcp registers its memory tools on
// the same truthiness — none of them consult a `writable` field. So
// `memory: { slots: 64, writable: false }` would not be a read-only
// declaration, it would be a write UI. spectrumScan stays false for a
// now-measured reason rather than an unknown one: one command per ~5 s gate
// window makes even a 50-point sweep over four minutes. Pinned so a future
// commit turning either on is a visible, deliberate diff, not silent
// capability creep.
check('berndt keeps the writable memory store and spectrumScan off', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(profile.capabilities.memory, null);
  assert.equal(profile.capabilities.spectrumScan, false);
  assert.equal(profile.buildMemoryWrite({ slotNumber: 9, band: 'ALL', frequency: 5194023, mode: 'USB' }), null,
    'a decodable dump must not imply a writable one — the upload protocol is unproven');
});

// The read-only half of that shape. The decoded dump is declared under its
// OWN capability key carrying the same `writable` vocabulary official and
// Monster use, with the opposite value, so the two firmwares differ by one
// grep rather than by a comment.
check('berndt declares the dump as decoded and NOT writable, under a separate key', () => {
  const { memory, memoryDump } = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).capabilities;
  assert.equal(memory, null, 'the writable-store key must stay null');
  assert.equal(memoryDump.decoded, true);
  assert.equal(memoryDump.writable, false);
  assert.equal(memoryDump.slots, 64);
  assert.equal(memoryDump.header, '9999');
  // Official and Monster say writable: true on `memory` itself. The
  // vocabulary match is what makes the contrast readable.
  for (const id of [DEVICE_IDS.ATS_MINI_OFFICIAL, DEVICE_IDS.ATS_MINI_MONSTER]) {
    assert.equal(getDevice(id).capabilities.memory.writable, true);
    assert.equal('memoryDump' in getDevice(id).capabilities, false,
      'only a firmware whose dump is read-only needs the separate key');
  }
});

// The Memory & stations card's gate, asserted against the component's own
// source rather than trusted from a comment: this is the fact that makes `memory: null`
// the only read-only shape available. If someone rewrites that gate to
// honour `writable`, this check fails and the capability shape above can be
// reconsidered on purpose.
check('the memory write UI is gated on capabilities.memory truthiness alone', () => {
  const code = stripComments(fs.readFileSync(
    new URL('../src/features/controller/MemoryStationsSidebar/MemoryStationsSidebar.js', import.meta.url), 'utf8'));
  assert.match(code, /hasMemory = Boolean\(capabilities\.memory\)/);
  assert.equal(/capabilities\.memory\??\.writable/.test(code), false,
    'the write UI does not check `writable`, so a truthy memory object switches writes on');
  assert.match(code, /capabilities\.memory\??\.slots/, 'the slot grid is sized from the same object');
});

// The verified band table. 21 entries is a fixed property of the
// firmware (the band selector wraps modulo 21), not a count of what a dump
// happened to show, so the length is pinned as hard as the contents.
check('the berndt band table is the verified 21 entries, indexed by the record byte', () => {
  assert.equal(BERNDT_BAND_TABLE.length, 21);
  BERNDT_BAND_TABLE.forEach((band, i) => assert.equal(band.index, i, 'index must equal position'));
  // The FM entry is the only bandType 0 one, which is what makes the band
  // byte a usable (if secondary) unit discriminator.
  assert.deepEqual(BERNDT_BAND_TABLE.filter(b => b.bandType === 0).map(b => b.index), [0]);
  // Its display name differs from its table string — the table says 'FM ',
  // the radio's main band field says 'VHF', and the app shows what the
  // radio shows.
  assert.equal(BERNDT_BAND_TABLE[0].name, 'FM ');
  assert.equal(BERNDT_BAND_TABLE[0].display, 'VHF');
  assert.equal(BERNDT_BAND_TABLE[0].rangeUnitHz, 10000, '64.00-108.00 MHz only fits in 10 kHz units');
  // The one selector-list override. The main band field still shows SW2.
  assert.equal(BERNDT_BAND_TABLE[6].selector, 'Europa');
  assert.equal(BERNDT_BAND_TABLE[6].display, 'SW2');
  // The firmware default, and the band the vendor page's sample row names.
  assert.equal(BERNDT_BAND_TABLE[19].display, 'ALL');
  assert.equal(BERNDT_BAND_TABLE[19].min, 145);
  assert.equal(BERNDT_BAND_TABLE[19].max, 30000);
  // Trailing spaces belong to the literals and must not be tidied away.
  assert.equal(BERNDT_BAND_TABLE[17].name, 'CB ');
  // Every non-FM entry is in kHz. A single uniform unit fits neither
  // 6400-10800 nor 150-1720.
  for (const band of BERNDT_BAND_TABLE.slice(1)) {
    assert.equal(band.rangeUnitHz, 1000, `${band.display} should be kHz`);
  }
});

// The mode table, and the fact the whole decode hangs on: the frequency
// unit is a property of the MODE: the radio formats a frequency by the
// mode byte.
check('the berndt mode table carries the unit discriminator, not the band table', () => {
  assert.deepEqual(BERNDT_MODE_TABLE.map(m => m.display), ['FM', 'LSB', 'USB', 'AM']);
  assert.deepEqual(BERNDT_MODE_TABLE.map(m => m.name), ['FM ', 'LSB', 'USB', 'AM ']);
  assert.equal(BERNDT_MODE_TABLE[0].freqUnitHz, 10000);
  for (const mode of BERNDT_MODE_TABLE.slice(1)) assert.equal(mode.freqUnitHz, 1000);
  // isSSB is true for exactly modes 1 and 2.
  assert.deepEqual(BERNDT_MODE_TABLE.filter(m => m.ssb).map(m => m.index), [1, 2]);
  // FM is the only mode whose formatter branch never touches the BFO.
  assert.equal(BERNDT_MODE_TABLE[0].addsBfo, false);
  // No fifth entry in any of the three builds.
  assert.equal(BERNDT_MODE_TABLE.length, 4);
});

// The documented sample row, decoded. 5195 kHz * 1000 - 977 Hz = 5194.023
// kHz is the exact figure the radio shows for it, so
// this row is the decoder's arithmetic check, not just a shape check.
check('a berndt dump row decodes to a slot, sample row included', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const slot = profile.parseMemoryLine('09,05195,19,2,-977');
  assert.equal(slot.index, 9);
  assert.equal(slot.band, 'ALL');
  assert.equal(slot.mode, 'USB');
  assert.equal(slot.frequency, 5194023, 'freq*1000 + signed bfo, in Hz');
  assert.equal(slot.bfo, -977);
  assert.equal(slot.freqRaw, 5195);
  assert.equal(slot.coherent, true);
  // And it is routed: a row has to classify as `memory` or parseMemoryLine
  // is never reached from WireDecoder.
  assert.deepEqual(profile.classifyLine('09,05195,19,2,-977'),
    { kind: 'memory', payload: '09,05195,19,2,-977' });
  // The owning module's own function, not just the device wrapper: the
  // wrapper only renames fields, so a regression could hide in either.
  const row = decodeBerndtMemoryRow('09,05195,19,2,-977');
  assert.equal(row.slotNumber, 9);
  assert.equal(row.frequencyHz, 5194023);
  assert.equal(decodeBerndtMemoryRow(null), null);
  assert.equal(decodeBerndtMemoryRow('not a row'), null);
});

// An FM row is the case a single uniform divisor gets wrong by a factor of
// ten, and the case that proves the unit comes off the mode byte.
check('an fm berndt row scales by 10 kHz and ignores the bfo', () => {
  const slot = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).parseMemoryLine('01,08880,00,0,0');
  assert.equal(slot.frequency, 88800000, '8880 in 10 kHz units is 88.80 MHz');
  assert.equal(slot.band, 'VHF');
  assert.equal(slot.mode, 'FM');
  assert.equal(slot.coherent, true);
});

// The mode byte wins when the two disagree, because that is what the
// firmware's own formatters test. A row like this cannot come off a radio
// that wrote it itself, so it is flagged rather than silently reinterpreted.
check('a row whose band and mode disagree follows the mode and reports itself incoherent', () => {
  const slot = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).parseMemoryLine('02,08880,19,0,0');
  assert.equal(slot.frequency, 88800000, 'the MODE byte is the discriminator, not the band byte');
  assert.equal(slot.coherent, false);
});

// 0x270F is the record's empty marker, compared as an unsigned 16-bit
// equality in both the dump routine and recallMemory. A row carrying it is
// not a station, and it is also why 9999 kHz is unstorable despite sitting
// inside SW4's range.
check('the empty-record marker never decodes into a slot', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(BERNDT_EMPTY_RECORD_FREQ, 9999);
  assert.equal(profile.parseMemoryLine('03,09999,09,3,0'), null);
  // The bare header is not a row either, and neither is an ETM line.
  assert.equal(profile.parseMemoryLine('9999'), null);
  assert.equal(profile.classifyLine('9999'), null);
  assert.equal(profile.classifyLine('01 0000           8730  28'), null);
  assert.equal(profile.classifyLine('28\t12'), null, 'an AM fragment belongs to the aggregator');
});

// A row the tables cannot name is decoded as far as it goes and no further.
// The frequency specifically must stay null on an unknown MODE: the mode
// sets the units, and a guessed divisor is a ten-times-wrong frequency.
check('an out-of-range index leaves the name null, and an unknown mode leaves the frequency null', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const unknownBand = profile.parseMemoryLine('04,07100,21,3,0');
  assert.equal(unknownBand.band, null, 'index 21 is past the modulo-21 end of the table');
  assert.equal(unknownBand.bandIndex, 21, 'the raw byte survives so the row can still be shown');
  assert.equal(unknownBand.frequency, 7100000, 'a known mode still settles the units');
  const unknownMode = profile.parseMemoryLine('05,07100,19,7,0');
  assert.equal(unknownMode.mode, null);
  assert.equal(unknownMode.modeIndex, 7);
  assert.equal(unknownMode.frequency, null, 'no mode means no unit, and no guess');
});

// Berndt's dump rows must not be read by the profiles that speak the
// `#XX,BAND,FREQ,MODE` format, and vice versa — the two shapes share no
// syntax, so this is a cheap guard against a future "unified" parser.
check('the official and monster profiles do not parse a berndt dump row', () => {
  for (const id of [DEVICE_IDS.ATS_MINI_OFFICIAL, DEVICE_IDS.ATS_MINI_MONSTER]) {
    assert.equal(getDevice(id).parseMemoryLine('09,05195,19,2,-977'), null);
    assert.equal(getDevice(id).classifyLine('09,05195,19,2,-977'), null);
  }
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).parseMemoryLine('#01,VHF,145500000,FM'), null);
});

// Proved by execution, not reading —
// useFirmware() learns the active profile only from `serialLog`, which
// WireDecoder only ever emitted from the frame path (classifyLine ->
// 'status' -> parseStatusLine). Berndt's parseStatusLine always returns
// null by design (no monolithic frame exists), so `serialLog` could never
// fire for Berndt at all: the app stayed on the official profile forever
// after confirming Berndt, with every consequence that implies (theme
// editor/calibration/sleep/spectrum-scanner all still visible, extra
// controls never appearing, status panel blank even though Berndt DOES
// send RSSI/SNR). These tests pin the fix at the layer that is actually
// testable in plain Node — WireDecoder wiring the profile's own
// createStatusAggregator() into the classify-miss path. The React-side
// half of this fix (useFirmware() learning a confirmed profile from a
// SECOND event source, so it need not wait for any fragment at all) lives
// in ConnectionService.js and useFirmware.js. ConnectionService.js is now
// reachable from here — it was converted to relative `.js` imports and this
// suite imports it directly further down — but useFirmware.js is a React
// hook, so the half that needs a renderer is still outside this suite's
// reach; see the fix report for how that half was verified instead.

check('a sparse-profile fragment reaches the aggregator and emits a serialLog carrying the profile id', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  const seen = captureEvents(['serialLog'], () => decoder.ingest('28\t12\n', false));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(seen[0].payload.rssi, 28);
  assert.equal(seen[0].payload.snr, 12);
});

// Same "never zero" rule the profile's own aggregator test already pins
// (this file's berndt section above) — this test
// is what proves WireDecoder actually PROPAGATES that shape into the
// serialLog event apps subscribe to, rather than just building it and
// never using it.
check('unobserved fields in a sparse serialLog emission are null', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  const seen = captureEvents(['serialLog'], () => decoder.ingest('28\t12\n', false));
  const payload = seen[0].payload;
  for (const key of ['frequency', 'bandName', 'mode', 'volume', 'voltage']) {
    assert.equal(payload[key], null, `${key} should be null until observed`);
  }
});

check('re-activating a profile resets its aggregator, so a previous session cannot leak into the next', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  decoder.ingest('28\t12\n', false); // rssi=28, snr=12 now held by the aggregator

  // Re-activating the SAME profile (what a fresh connect()/reconnect does
  // via ConnectionService._applyProfile, even to the same device) must
  // throw away that state — a stale rssi/snr reading is exactly the "shows
  // the previous session's signal readings as if they were current" bug.
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  const seen = captureEvents(['serialLog'], () => decoder.ingest('BBC World Service\n', false));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.rssi, null, 'rssi leaked across a profile re-activation');
  assert.equal(seen[0].payload.snr, null, 'snr leaked across a profile re-activation');
  assert.equal(seen[0].payload.radioText, 'BBC World Service');
});

check('reset() clears the sparse aggregator like a fresh connection', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  decoder.ingest('28\t12\n', false);

  decoder.reset(); // what both transports call on connect() AND disconnect()
  const seen = captureEvents(['serialLog'], () => decoder.ingest('BBC World Service\n', false));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.rssi, null, 'rssi survived reset()');
  assert.equal(seen[0].payload.snr, null, 'snr survived reset()');
});

// Design choice, stated explicitly per the fix instructions: emit on a
// CHANGED snapshot, not on every fragment, so a burst of identical/no-op
// lines does not burst-render the status panel.
check('an unchanged snapshot after ingest does not re-emit serialLog', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  const first = captureEvents(['serialLog'], () => decoder.ingest('28\t12\n', false));
  // Asserted here, not assumed: without this, a decoder that never wires
  // the aggregator at all would ALSO emit zero serialLogs below and this
  // check would pass for the wrong reason.
  assert.equal(first.length, 1, 'the first fragment must itself emit — otherwise "no re-emit" below is vacuous');
  // The exact same AM fragment again — no field actually changes value.
  const second = captureEvents(['serialLog'], () => decoder.ingest('28\t12\n', false));
  assert.equal(second.length, 0, 'an unchanged snapshot must not trigger a second serialLog');
});

// The other half: WireDecoder's own hex-line heuristic
// ("lines made purely of hex chars are screenshot remnants, keep them out
// of the terminal") matches Berndt's AM fragment shape by coincidence —
// `28\t12` is nothing but hex digits and whitespace — so a Berndt user
// watching the terminal saw almost nothing. The heuristic must not apply
// when the active profile's status stream is sparse.
check("a berndt AM fragment reaches the terminal instead of being swallowed as hex noise", () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  const seen = captureEvents(['addLog'], () => decoder.ingest('28\t12\n', false));
  const expected = t('connection.received', { line: '28\t12' });
  assert.ok(seen.some(e => e.payload.message === expected),
    'the AM fragment never reached the terminal — still being swallowed as hex noise');
});

// Regression guard for the fix above: the hex-suppression heuristic must
// still do its job for profiles with a real frame (official/Monster),
// where genuine screenshot hex remnants are common and should stay quiet.
check('the hex-noise heuristic still suppresses hex-only lines for the official profile', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const seen = captureEvents(['addLog'], () => decoder.ingest('DEADBEEF\n', false));
  assert.equal(seen.length, 0, 'a pure-hex line should stay out of the terminal for official');
});

// The fix above only let a Berndt
// fragment through the terminal once the profile is ALREADY confirmed
// sparse (Berndt). Before confirmation the active profile is still the
// official default (never sparse), so `isHexData` stayed true and the very
// evidence a user needs to answer "is this a Berndt radio?" — the banner's
// ask is driven by this exact fingerprint — was hidden from the terminal
// until AFTER they answered. Letting a Berndt-fingerprint-shaped line
// through regardless of the CURRENT profile closes this without touching
// genuine hex-screenshot suppression (a real remnant never contains a tab
// or the memory-dump comma layout — see FirmwareDetector.js's own comment
// on why the two shapes cannot collide).
check('a berndt fingerprint line reaches the terminal even before any profile is confirmed', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL)); // the pre-confirmation default
  const seen = captureEvents(['addLog'], () => decoder.ingest('28\t12\n', false));
  const expected = t('connection.received', { line: '28\t12' });
  assert.ok(seen.some(e => e.payload.message === expected),
    'the fingerprint evidence must be visible in the terminal BEFORE the user is asked to confirm it');
});

// Berndt's deviceStatus is truthy after the first fragment — which un-blocked the
// manual tune panel for the first time. Proved by execution: a manual
// frequency-only tune supplies no mode, `buildTune` picked a divisor
// anyway, and `buildTune(98500000, null)` returned 'F98500' where the
// correct FM value is 'F9850' — a ten-times-wrong frequency on the wire.
// Separately, Berndt's aggregator frequency is ALSO permanently null, so
// the post-tune verification can never match; letting the legacy
// step-cascade fallback run anyway compares the target against a
// null-coerced-to-zero "current" frequency, always concludes "tune up",
// and sends real, blind frequency-nudge commands. These tests assert the
// OBSERVABLE outcome (what reached a mocked wire, what did not), not an
// internal flag, per the fix instructions.

check('berndt buildTune refuses every mode, known or not', () => {
  const profile = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(profile.buildTune(98500000, null), null, 'an unresolved mode must refuse, not guess a divisor');
  assert.equal(profile.buildTune(98500000, 'FM'), null, 'a resolved mode must refuse too — the divisor itself is the guess');
  assert.equal(profile.buildTune(98500000, 'XYZ'), null);
});

// ---------------------------------------------------------------------
// Berndt's binary BMP screenshot transfer.
//
// Two of the three firmwares send a screenshot as ASCII hex text; Berndt
// sends raw binary — a BMP header followed by pixel data, 163254 bytes
// total. A capture that size is slow whatever the link runs at, and the
// transfer cannot end on inactivity (the existing 200 ms USB flush would truncate it at the first
// gap) — it ends on the byte count the BMP header itself declares.
//
// In the tests immediately below
// the property under test is the ROUND TRIP (a header built from a
// chosen size reads back as that size), not a hand-computed byte pattern —
// do not "simplify" this into a literal
// byte comparison.
// ---------------------------------------------------------------------

// Berndt sends 320x170x2 pixel bytes plus a BMP header = 163254 bytes total.
const BERNDT_BMP_SIZE = 163254;

function makeBmp(size) {
  const bytes = new Uint8Array(size);
  bytes[0] = 0x42; // 'B'
  bytes[1] = 0x4d; // 'M'
  new DataView(bytes.buffer).setUint32(2, size, true); // little-endian
  return bytes;
}

check('readBmpFileSize round-trips the size it was given', () => {
  for (const size of [108, 1024, BERNDT_BMP_SIZE]) {
    assert.equal(readBmpFileSize(makeBmp(size)), size);
  }
});

check('readBmpFileSize rejects a buffer that does not start with BM', () => {
  const bytes = makeBmp(1024);
  bytes[0] = 0x00;
  assert.equal(readBmpFileSize(bytes), null);
});

check('readBmpFileSize returns null before the header is complete', () => {
  assert.equal(readBmpFileSize(makeBmp(1024).subarray(0, 5)), null);
});

check('bytesToBmpDataUrl produces a decodable BMP data URL', () => {
  const size = 512;
  const url = bytesToBmpDataUrl(makeBmp(size));
  assert.match(url, /^data:image\/bmp;base64,/);
  const decoded = Buffer.from(url.split(',')[1], 'base64');
  assert.equal(decoded.length, size);
  assert.equal(decoded[0], 0x42);
  assert.equal(decoded[1], 0x4d);
});

check('bytesToBmpDataUrl handles a buffer larger than one chunk of the encoder', () => {
  const url = bytesToBmpDataUrl(makeBmp(BERNDT_BMP_SIZE));
  const decoded = Buffer.from(url.split(',')[1], 'base64');
  assert.equal(decoded.length, BERNDT_BMP_SIZE);
});

// The tests above pin the two
// pure functions in isolation. These pin WireDecoder's own binary-mode
// integration — deciding when a live transfer is "done" and what a cancel
// does to its state — which the pure-function tests above cannot reach.

check('ingestBytes completes exactly at the size the BMP header declares, not on inactivity', () => {
  const decoder = new WireDecoder(200); // 200 ms hex flush — must never fire here
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  const bmp = makeBmp(BERNDT_BMP_SIZE);
  const seen = captureEvents(['screenshotEnd'], () => {
    // Small, irregular chunk sizes — closer to what a real serial link
    // actually delivers than one giant write.
    for (let i = 0; i < bmp.length; i += 37) {
      decoder.ingestBytes(bmp.subarray(i, i + 37));
    }
  });
  assert.equal(seen.length, 1, 'exactly one screenshotEnd for one completed transfer');
  const finalBytes = seen[0].payload;
  assert.equal(finalBytes.length, BERNDT_BMP_SIZE);
  assert.equal(finalBytes[0], 0x42);
  assert.equal(finalBytes[1], 0x4d);
});

check('ingestBytes progress carries the declared total once the header has arrived', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  const bmp = makeBmp(BERNDT_BMP_SIZE);
  const seen = captureEvents(['screenshotProgress'], () => {
    for (let i = 0; i < bmp.length; i += 4000) {
      decoder.ingestBytes(bmp.subarray(i, i + 4000));
    }
  });
  assert.ok(seen.length > 1, 'a multi-second transfer must emit more than one progress tick');
  assert.ok(seen.every(e => e.payload.totalBytes === BERNDT_BMP_SIZE),
    'every progress event once the header has arrived must carry the declared total');
  // Monotonically non-decreasing — the 6 s stuck-capture watchdog re-arms
  // off this value on every tick.
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i].payload.bytesReceived >= seen[i - 1].payload.bytesReceived);
  }
});

await checkAsync('a binary transfer that never reaches its declared size still flushes on the long safety-net timeout', async () => {
  const decoder = new WireDecoder(200);
  // A stand-in profile with the same binary-screenshot capability as
  // Berndt but a tiny safety-net timeout — proves the FALLBACK path
  // without a real multi-second wait. Spreads the real profile so every
  // other field (classifyLine, buildTune, ...) stays genuinely Berndt's.
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const impatientProfile = {
    ...berndt,
    capabilities: Object.freeze({ ...berndt.capabilities, screenshotBinaryTimeoutMs: 30 }),
  };
  decoder.setProfile(impatientProfile);
  const partial = makeBmp(BERNDT_BMP_SIZE).subarray(0, 500); // far short of the declared size
  const ended = await new Promise((resolve, reject) => {
    const giveUp = setTimeout(() => {
      eventBus.off('screenshotEnd', handler);
      reject(new Error('safety-net timeout never fired'));
    }, 2000);
    const handler = payload => {
      clearTimeout(giveUp);
      eventBus.off('screenshotEnd', handler);
      resolve(payload);
    };
    eventBus.on('screenshotEnd', handler);
    decoder.ingestBytes(partial);
  });
  assert.equal(ended.length, 500, 'the safety net must flush exactly what was received, not the declared size');
});

check('cancelScreenshot discards in-flight binary state instead of leaking it into the next capture', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  decoder.ingestBytes(makeBmp(BERNDT_BMP_SIZE).subarray(0, 1000)); // partial, mid-transfer

  decoder.cancelScreenshot();

  // A fresh capture right after cancel must start clean — if the old
  // partial chunks leaked forward, this would either complete too early
  // (stale bytes counted toward the new declared size) or land on the
  // wrong final size.
  const freshSize = 2048;
  const seen = captureEvents(['screenshotEnd'], () => {
    decoder.ingestBytes(makeBmp(freshSize));
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.length, freshSize, 'stale bytes from the cancelled capture leaked into the next one');
});

await checkAsync('cancelScreenshot silences a safety-net timer already armed before the cancel', async () => {
  const decoder = new WireDecoder(200);
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const impatientProfile = {
    ...berndt,
    capabilities: Object.freeze({ ...berndt.capabilities, screenshotBinaryTimeoutMs: 20 }),
  };
  decoder.setProfile(impatientProfile);
  decoder.ingestBytes(makeBmp(BERNDT_BMP_SIZE).subarray(0, 500));
  decoder.cancelScreenshot();

  // Cancelling mid-transfer, then hearing nothing else from a real Berndt
  // for the rest of its ~170 s transfer (there is no wire command that
  // stops it), must not surface as a screenshot completing anyway.
  const seenAfterCancel = await new Promise(resolve => {
    const seen = [];
    const handler = payload => seen.push(payload);
    eventBus.on('screenshotEnd', handler);
    setTimeout(() => { eventBus.off('screenshotEnd', handler); resolve(seen); }, 80);
  });
  assert.equal(seenAfterCancel.length, 0,
    'the pre-cancel safety-net timer must not fire a stale screenshotEnd after cancelScreenshot()');
});

// Official 2.41's `c` has no framing: the BMP simply starts. The firmware
// prints a due status frame in the same serialLoop pass that reads `c`
// (remoteTickTime runs before remoteDoCommand), so that frame can arrive
// after the transport has switched to binary mode. It must neither shift the
// header off byte 0 nor be lost.
const OFFICIAL_241_LINE = OFFICIAL_LINE.replace(/^238,/, '241,');
function textThenBytes(text, bytes) {
  const prefix = new TextEncoder().encode(text);
  const out = new Uint8Array(prefix.length + bytes.length);
  out.set(prefix);
  out.set(bytes, prefix.length);
  return out;
}

check('ingestBytes finds the BMP after a status frame, and the frame still parses', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const bmp = makeBmp(4096);
  const seen = captureEvents(['serialLog', 'screenshotEnd'], () => {
    decoder.ingestBytes(textThenBytes(`${OFFICIAL_241_LINE}\r\n`, bmp));
  });
  const frames = seen.filter(e => e.name === 'serialLog');
  const ends = seen.filter(e => e.name === 'screenshotEnd');
  assert.equal(frames.length, 1, 'the frame before the image must reach the line path');
  assert.equal(frames[0].payload.version, 241);
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0].payload, bmp, 'the image must be exactly the BMP, without the text before it');
});

// What the radio sends right after the image (the `$` dump it was asked for
// during the capture, a status frame) can arrive in the same read as the
// image's last bytes. It is text, and it must reach the line path: dropping
// it lost the first memory slots after the connection's own capture.
check('ingestBytes hands what follows the image in the same read to the line path', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const bmp = makeBmp(4096);
  const tail = new TextEncoder().encode(`#07,31M,9500000,AM,My SW\r\n${OFFICIAL_241_LINE}\r\n`);
  const wire = new Uint8Array(bmp.length + tail.length);
  wire.set(bmp, 0);
  wire.set(tail, bmp.length);
  const seen = captureEvents(['serialLog', 'memorySlot', 'screenshotEnd'], () => {
    decoder.ingestBytes(wire.subarray(0, 1000));
    decoder.ingestBytes(wire.subarray(1000));
  });
  assert.deepEqual(seen.map(e => e.name), ['screenshotEnd', 'memorySlot', 'serialLog'], 'the image first, then the text after it');
  assert.deepEqual(seen[0].payload, bmp, 'the image is exactly the declared BMP');
  assert.equal(seen[1].payload.name, 'My SW');
});

check('ingestBytes finds a BMP start split across reads, one byte at a time', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const bmp = makeBmp(4096);
  const wire = textThenBytes(`${OFFICIAL_241_LINE}\r\n`, bmp);
  const seen = captureEvents(['serialLog', 'screenshotEnd'], () => {
    for (let i = 0; i < 120; i++) decoder.ingestBytes(wire.subarray(i, i + 1));
    decoder.ingestBytes(wire.subarray(120));
  });
  assert.equal(seen.filter(e => e.name === 'serialLog').length, 1);
  const ends = seen.filter(e => e.name === 'screenshotEnd');
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0].payload, bmp);
});

check('ingestBytes does not take "BM" inside text for the start of the image', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const bmp = makeBmp(4096);
  const seen = captureEvents(['screenshotEnd'], () => {
    decoder.ingestBytes(textThenBytes('BM BMBMBM BM\r\nB', bmp));
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].payload, bmp, 'a text "BM" is followed by no zero byte, so no plausible file size, and must be skipped');
});

check('text alone in binary mode is neither an image nor progress', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  const seen = captureEvents(['serialLog', 'screenshotProgress', 'screenshotEnd'], () => {
    decoder.ingestBytes(new TextEncoder().encode(`${OFFICIAL_241_LINE}\r\n${OFFICIAL_241_LINE}\r\n`));
  });
  assert.equal(seen.filter(e => e.name === 'serialLog').length, 2);
  assert.equal(seen.filter(e => e.name !== 'serialLog').length, 0,
    'progress re-arms the stuck-capture watchdog; text before the image must not look like a transfer');
});

// The tests above exercise WireDecoder.cancelScreenshot()
// directly, which proves the decoder half of a cancel. They prove NOTHING
// about whether ConnectionService.cancelScreenshot() actually flips the
// TRANSPORT's `screenshotMode` flag off — with exactly that
// line removed from ConnectionService by hand this entire suite (and lint, and
// build) stayed green, because at the time ConnectionService.js was
// `@/`-aliased and unreachable here. (It has since been converted to
// relative `.js` imports and this suite loads it directly, further down —
// the tests below stay as they are: they cover the atomic contract itself,
// which is worth pinning at the module that owns it rather than only
// through its caller.) Without that flag flip, every byte the radio sends
// after a cancel keeps being routed to the binary/hex accumulator instead
// of the ordinary line path — the "app goes deaf" hazard.
// These tests target cancelScreenshotOnTransport (the
// import-free module ConnectionService now delegates to) directly, using a
// minimal duck-typed transport stand-in, so the atomic contract has real
// coverage instead of only the decoder half of it.

check('cancelScreenshotOnTransport flips screenshotMode off, not just the decoder', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  decoder.ingestBytes(makeBmp(BERNDT_BMP_SIZE).subarray(0, 500)); // partial, mid-transfer
  const transport = { screenshotMode: 'binary', wireDecoder: decoder };

  cancelScreenshotOnTransport(transport);

  assert.equal(transport.screenshotMode, false,
    'cancelling must clear screenshotMode — otherwise every later byte keeps being fed to the decoder as image data');
});

check('cancelScreenshotOnTransport also clears the decoder half, together with the flag', () => {
  const decoder = new WireDecoder(200);
  decoder.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  decoder.ingestBytes(makeBmp(BERNDT_BMP_SIZE).subarray(0, 500));
  const transport = { screenshotMode: 'binary', wireDecoder: decoder };

  cancelScreenshotOnTransport(transport);

  // Proves BOTH halves happen from the one call — a fresh capture right
  // after must start clean, exactly like the decoder-level test above, but
  // reached through the same entry point ConnectionService actually calls.
  const freshSize = 2048;
  const seen = captureEvents(['screenshotEnd'], () => decoder.ingestBytes(makeBmp(freshSize)));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.length, freshSize, 'stale bytes from before the cancel leaked into the next capture');
});

check('cancelScreenshotOnTransport is a safe no-op when nothing is connected', () => {
  cancelScreenshotOnTransport(null);
  cancelScreenshotOnTransport(undefined);
  // No assertion beyond "did not throw" — the point of this test.
});

// A THIRD auto-capture trigger (page.js's on-first-
// connect effect) used to decide "should this fire" on its own — a local
// ref for `autoScreenshot`, with no reference to the firmware's screenshot
// capability at all. That gap let auto-screenshot, left on from an earlier
// hex-capable connection, start an unwarned ~170 s Berndt binary capture
// unattended, 500 ms after connecting — reached by neither of the earlier
// gates, because neither of them lived on this path. The fix
// centralises the decision into shouldAutoScreenshot() (imported above),
// used by BOTH of useScreenshot.js's own trigger sites; page.js's
// on-connect effect now only emits the `autoScreenshotRequest` event with
// no decision logic of its own left to get wrong. These tests pin that one
// function directly — the actual chokepoint — rather than the page-level
// wiring around it; see this file's own header note on why (a plain-Node
// script cannot mount a React hook or exercise page.js at all).

check('shouldAutoScreenshot refuses a firmware whose capture is slow, even when otherwise eligible', () => {
  assert.equal(
    shouldAutoScreenshot({ autoScreenshot: true, connected: true, capabilities: { screenshot: 'binary-bmp', screenshotSlow: true } }),
    false,
    'a slow-capture firmware must never receive an automatic capture request'
  );
});

// Official 2.41+ captures with the binary `c`: the same wire format as
// Berndt, but about a second over USB and no command gate. Binary alone must
// not switch auto-capture off; only `screenshotSlow` does.
check('shouldAutoScreenshot allows official 2.41+, whose binary capture is fast', () => {
  const official241 = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).resolveCapabilities(241);
  assert.equal(official241.screenshot, 'binary-bmp', 'test premise: official 2.41 must capture in binary');
  assert.equal(
    shouldAutoScreenshot({ autoScreenshot: true, connected: true, capabilities: official241 }),
    true
  );
});

// The per-connection default: auto-capture starts ON only where a capture is
// fast and cheap, official 2.41+ (`c`) over USB. Bluetooth and the older hex
// capture keep the preference as it was.
check('auto-capture defaults on for official 2.41+ over USB only', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const v241 = official.resolveCapabilities(FIRMWARE_VERSION_V241);
  assert.equal(shouldEnableAutoScreenshotByDefault({ transportType: 'usb', capabilities: v241 }), true);
  assert.equal(shouldEnableAutoScreenshotByDefault({ transportType: 'ble', capabilities: v241 }), false, 'Bluetooth');
  assert.equal(shouldEnableAutoScreenshotByDefault({ transportType: null, capabilities: v241 }), false, 'no link');
  for (const version of [null, FIRMWARE_VERSION_V241 - 1]) {
    assert.equal(shouldEnableAutoScreenshotByDefault({ transportType: 'usb', capabilities: official.resolveCapabilities(version) }), false,
      `official ${version}: the hex capture`);
  }
  for (const id of [DEVICE_IDS.ATS_MINI_MONSTER, DEVICE_IDS.ATS_MINI_BERNDT]) {
    assert.equal(shouldEnableAutoScreenshotByDefault({ transportType: 'usb', capabilities: getDevice(id).resolveCapabilities(FIRMWARE_VERSION_V241) }), false, id);
  }
  assert.equal(shouldEnableAutoScreenshotByDefault({ transportType: 'usb', capabilities: null }), false);
});

check('shouldAutoScreenshot refuses the REAL Berndt profile specifically, not just a synthetic capability object', () => {
  const berndtCapabilities = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).capabilities;
  assert.equal(berndtCapabilities.screenshot, 'binary-bmp', 'test premise: Berndt must actually declare the binary capability');
  assert.equal(berndtCapabilities.screenshotSlow, true, 'Berndt must declare its capture slow — that flag is what the ban reads');
  assert.equal(
    shouldAutoScreenshot({ autoScreenshot: true, connected: true, capabilities: berndtCapabilities }),
    false
  );
});

check('shouldAutoScreenshot allows a hex-capture firmware when the preference is on and connected', () => {
  assert.equal(
    shouldAutoScreenshot({ autoScreenshot: true, connected: true, capabilities: { screenshot: 'hex' } }),
    true
  );
  const officialCapabilities = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).capabilities;
  assert.equal(
    shouldAutoScreenshot({ autoScreenshot: true, connected: true, capabilities: officialCapabilities }),
    true
  );
});

check('shouldAutoScreenshot refuses when the preference is off or nothing is connected, independent of capability', () => {
  const hexCapabilities = { screenshot: 'hex' };
  assert.equal(shouldAutoScreenshot({ autoScreenshot: false, connected: true, capabilities: hexCapabilities }), false);
  assert.equal(shouldAutoScreenshot({ autoScreenshot: true, connected: false, capabilities: hexCapabilities }), false);
  assert.equal(shouldAutoScreenshot({ autoScreenshot: true, connected: true, capabilities: null }), true,
    'a firmware with no capabilities object at all is not itself a reason to block — only an explicit slow capture is');
});

// A minimal serial mock shared by the two tuneToFrequency() tests below —
// captures exactly what characters reached the wire, decoded back to text.
function makeMockSerial(writes) {
  return {
    writer: {
      write(bytes) {
        writes.push(Buffer.from(bytes).toString('utf8'));
        return Promise.resolve();
      },
    },
  };
}

await checkAsync('a manual tune with an unknown mode under a sparse profile writes nothing to the wire', async () => {
  const writes = [];
  const serial = makeMockSerial(writes);
  const abortRef = { current: false };
  // No targetMode (a plain "Tune to frequency"), and currentMode is null —
  // exactly what Berndt's aggregator always reports (its `mode` field is
  // permanently null; see createStatusAggregator's own header comment).
  const result = await tuneToFrequency(98500000, serial, {
    currentBand: null, currentFreqHz: 90000000, currentMode: null, targetMode: null,
    firmwareType: null, profile: getDevice(DEVICE_IDS.ATS_MINI_BERNDT), currentVersion: null, abortRef,
  });
  assert.deepEqual(writes, [], 'no wire command may be sent when the mode is unknown under a sparse profile');
  assert.equal(result.success, false);
  // The EXACT translated reason, not merely "some truthy error" — a crash
  // deep inside the engine (e.g. buildTune returning null and a caller
  // still calling `.replace` on it) would ALSO land on the outer
  // try/catch's generic error path and produce a truthy-but-wrong message;
  // asserting the precise string is what proves this is a deliberate,
  // accurate refusal rather than an absorbed exception with the same
  // shape.
  assert.equal(result.error, t('tuning.modeRequiredSparse'), 'the refusal must carry the accurate, translated reason — not a generic/crash message');
});

await checkAsync('an explicit-mode tune on a gated profile refuses and writes zero bytes', async () => {
  const writes = [];
  const serial = makeMockSerial(writes);
  const abortRef = { current: false };
  // targetMode supplied explicitly — the memory/EiBi-recall shape, which
  // sails straight past the unknown-mode refusal above and used to walk
  // into the encoder cascade. This is the regression test for the
  // sendChar(undefined) hazard: Berndt's map carries no band/step/mode
  // character at all, and `String(undefined)` on the wire is the literal
  // 'undefined'.
  const result = await tuneToFrequency(98500000, serial, {
    currentBand: null, currentFreqHz: 90000000, currentMode: null, targetMode: 'FM',
    firmwareType: null, profile: getDevice(DEVICE_IDS.ATS_MINI_BERNDT), currentVersion: null, abortRef,
  });
  assert.deepEqual(writes, [], 'a firmware that refuses multi-command sequences must receive nothing at all');
  assert.equal(result.success, false);
  // The exact translated reason, not merely a truthy error: a crash inside
  // the engine would land on the same outer failure shape.
  assert.equal(result.error, t('tuning.cascadeRefusedGated'));
});

await checkAsync('a verified tune on a frame-based firmware still renders the existing success message unchanged', async () => {
  // Contrast case for the fix above: official (statusStream: 'csv15') CAN
  // report frequency, so a fast-tune that lands exactly on target must
  // keep using the ORIGINAL success message — the new sparse-only branch
  // must never fire for a firmware that can actually confirm the tune.
  const writes = [];
  const serial = makeMockSerial(writes);
  const abortRef = { current: false };
  const targetFreqHz = 98500000;
  // A real, matching status arrives quickly — exactly what "verified
  // against a real reading" means for a frame-based firmware.
  const fragmentTimer = setTimeout(() => {
    eventBus.emit('serialLog', {
      version: 238, frequency: 9850, frequencyHz: targetFreqHz, bfo: 0, bandCal: 0,
      bandName: 'VHF', mode: 'FM', stepIdx: '100k', bandwidthIdx: 'Auto', agcIdx: 0,
      volume: 35, rssi: 28, snr: 12, tuningCapacitor: 0, voltage: '4.05', seqNum: 1,
      firmwareType: 'v234+', profileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
    });
  }, 20);
  const addLogMessages = [];
  const addLogHandler = payload => addLogMessages.push(payload.message);
  eventBus.on('addLog', addLogHandler);
  try {
    const result = await tuneToFrequency(targetFreqHz, serial, {
      currentBand: 'VHF', currentFreqHz: 90000000, currentMode: 'FM', targetMode: 'FM',
      firmwareType: 'v234+', profile: getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL), currentVersion: 238, abortRef,
    });
    assert.equal(result.success, true);
    assert.equal(result.finalFreqHz, targetFreqHz);
    assert.equal(result.frequencyUnverifiable, false, 'a firmware that can report frequency must never be marked unverifiable');
    const expectedLine = `[Tune] ${t('tuning.logTunedSuccess', { freq: '98.50 MHz' })}`;
    assert.ok(addLogMessages.includes(expectedLine),
      `expected the unchanged success line "${expectedLine}", got: ${JSON.stringify(addLogMessages)}`);
    assert.ok(!addLogMessages.some(msg => msg.includes(t('tuning.logSentUnverifiable', { freq: '98.50 MHz' }))),
      'the new sparse-only message must never appear for a firmware that can verify frequency');
  } finally {
    eventBus.off('addLog', addLogHandler);
    clearTimeout(fragmentTimer);
  }
});

// ---------------------------------------------------------------------
// page.js's on-first-connect effect used to send toggleLog blind, 1.5 s
// after connecting, whenever no status frame had arrived yet — which is
// ALWAYS true for a live Berndt radio, whose 't' handler is unknown.
// shouldSendLogToggleOnConnect (src/hooks/shouldSendLogToggleOnConnect.js)
// is the extracted, pure gate; these pin every branch of it directly.
// ---------------------------------------------------------------------

check('shouldSendLogToggleOnConnect refuses while the detector is unknown or ambiguous', () => {
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'unknown', detectorProfileId: null,
    officialProfileId: 'official', logToggleSupported: true,
  }), false);
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'ambiguous', detectorProfileId: null,
    officialProfileId: 'official', logToggleSupported: true,
  }), false);
});

check('shouldSendLogToggleOnConnect refuses an unconfirmed Berndt candidate — the exact hazard this closes', () => {
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'candidate', detectorProfileId: 'berndt',
    officialProfileId: 'official', logToggleSupported: true,
  }), false);
});

// `askPending: false` is passed explicitly, never left undefined: the
// refusal it pairs with is asserted right below, so deleting that branch
// cannot leave this half green on its own.
check('shouldSendLogToggleOnConnect allows an official candidate (the ordinary ad-hoc-off ambiguity) and any confirmed profile', () => {
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'candidate', detectorProfileId: 'official',
    officialProfileId: 'official', logToggleSupported: true, askPending: false,
  }), true);
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'confirmed', detectorProfileId: 'berndt',
    officialProfileId: 'official', logToggleSupported: true, askPending: false,
  }), true);
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'confirmed', detectorProfileId: 'official',
    officialProfileId: 'official', logToggleSupported: true, askPending: false,
  }), true);
});

// The banner and this decision flip on the SAME poll tick — see the
// ask-pending pair in this file's Berndt section for the full statement.
//
// 2026-09-15, reproduced on a stock 2.35 radio with Ad hoc ON: the
// silence ask ('candidate' official) is the ONE ask this gate must not
// defer to. The official firmware's status log is off after every boot
// (`remoteLogOn = false` in Remote.h, never persisted, never switched on
// by Ad hoc) — so a stock radio is silent until it receives 't', the
// detector names official on that silence and raises the banner, and the
// banner's askPending then refused the only byte that would have ended
// the silence. The app never sent 't' at all; the terminal showed nothing
// and the status panel stayed empty for good. A candidate-official ask
// therefore ALLOWS the nudge; a stale banner over a CONFIRMED profile
// still refuses, exactly as before.
check('shouldSendLogToggleOnConnect sends into the silence ask, refuses under a stale banner over a confirmed profile', () => {
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'candidate', detectorProfileId: 'official',
    officialProfileId: 'official', logToggleSupported: true, askPending: true,
  }), true, 'the silence ask is the case the nudge exists for — the banner must not veto it');
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'confirmed', detectorProfileId: 'official',
    officialProfileId: 'official', logToggleSupported: true, askPending: true,
  }), false);
});

check('shouldSendLogToggleOnConnect refuses when the active profile has no log-toggle concept, regardless of detector state', () => {
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'confirmed', detectorProfileId: 'official',
    officialProfileId: 'official', logToggleSupported: false,
  }), false);
});

// ---------------------------------------------------------------------
// ConnectionService.js and both transports
// USED to use the `@/` alias throughout, which plain Node cannot resolve — so
// none of the wiring that actually connects the firmware-profile registry to
// the wire had mutation coverage. All three have since been converted to
// relative `.js` imports and now resolve under plain Node unaided (verified:
// `node -e "import('./src/services/ConnectionService.js')"` succeeds with no
// loader registered). The shim below is still required, but for the OTHER
// modules imported at the bottom of this file — sendThemeCommand, seekStation,
// applyRadioConfig, loadMemorySlots — which do still use the alias. Four
// invariants were each broken in isolation with the whole gate (including this
// file) staying green:
//   1. A transport resolving command characters from the ACTIVE PROFILE,
//      not a static official map.
//   2. sendThemeCommand deriving its character from RESOLVED capabilities,
//      not a re-derived version threshold.
//   3. ConnectionService.setProfile REFUSING a switch to an unregistered id.
//   4. ConnectionService.setProfile EMITTING `profileChanged` on a real
//      switch.
// scripts/firmware-test-loader.mjs (registered here, via node:module's
// register()) is the ~30-line shim that makes these modules resolve under
// plain Node: it rewrites the `@/` alias to `src/` and retries an
// extensionless relative specifier with `.js` appended. Everything below is
// loaded through it via dynamic import() — a STATIC import at the top of
// this file would resolve before register() ever runs (ESM links all
// static imports up front), which is why these come last, not first.
// ---------------------------------------------------------------------

import { register } from 'node:module';
register('./firmware-test-loader.mjs', import.meta.url);

const { default: UsbSerialTransport, resolveBaudRate } =
  await import('../src/services/transports/UsbSerialTransport.js');
const { default: BleTransport } = await import('../src/services/transports/BleTransport.js');
const { default: connectionService } = await import('../src/services/ConnectionService.js');
const { default: sendThemeCommand } = await import('../src/functions/sendThemeCommand.js');
const { default: seekStation } = await import('../src/functions/seekStation.js');
const { applyRadioParams } = await import('../src/functions/applyRadioConfig.js');
// loadMemorySlots.js imports @/class/EventBus, @/i18n/t
// and @/const/bands, so it needs the loader hook too, same reason as above.
// saveMemorySlots.js has no imports of its own but is loaded the same way
// for consistency with its counterpart.
const { default: saveMemorySlots } = await import('../src/functions/saveMemorySlots.js');
const { default: loadMemorySlots } = await import('../src/functions/loadMemorySlots.js');

// A duck-typed writer — the `{ writer: { write } }` shape both transports'
// legacy helpers and sendThemeCommand's `serial` param already expect, per
// their own doc comments. No real Web Serial/Bluetooth object is needed for
// any of these: none of the code paths under test touch `navigator`.
function makeDuckWriter(writes) {
  return { write: async bytes => { writes.push(Buffer.from(bytes).toString('utf8')); } };
}

// --- Invariant 1: a transport resolves commands from the ACTIVE PROFILE ---

// A duck-typed Nordic-UART RX characteristic. Both payloads under test are
// one or two bytes, well under ble.maxWriteChunk, so the chunking loop runs
// exactly once and the adaptive write-mode fallback never fires.
function makeDuckRxCharacteristic(writes) {
  return { writeValueWithoutResponse: async bytes => { writes.push(Buffer.from(bytes).toString('utf8')); } };
}

await checkAsync('UsbSerialTransport resolves command payloads from the active profile, not a static map', async () => {
  const transport = new UsbSerialTransport();
  const writes = [];
  transport._writer = makeDuckWriter(writes);
  transport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  await transport.sendCommand('outputToggle');
  assert.deepEqual(writes, ['3\n'], "berndt's '3' must reach the wire WITH its line terminator — the console reads until '\\n' before dispatching");

  writes.length = 0;
  transport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  await transport.sendCommand('toggleLog');
  assert.deepEqual(writes, ['t'], "official's byte must stay exactly one character, with nothing appended");
});

await checkAsync('BleTransport resolves the same payloads, terminator included', async () => {
  const transport = new BleTransport();
  const writes = [];
  transport.rxCh = makeDuckRxCharacteristic(writes);
  transport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  await transport.sendCommand('outputToggle');
  assert.deepEqual(writes, ['3\n']);

  writes.length = 0;
  transport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  await transport.sendCommand('toggleLog');
  assert.deepEqual(writes, ['t']);
});

// The unknown-command branch: `buildCommand` returns null, so nothing is
// written and no 'undefined' reaches the wire.
await checkAsync('a command the active profile does not have writes nothing on either transport', async () => {
  const usb = new UsbSerialTransport();
  const usbWrites = [];
  usb._writer = makeDuckWriter(usbWrites);
  usb.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  await usb.sendCommand('nextBand');
  assert.deepEqual(usbWrites, []);

  const bleTransport = new BleTransport();
  const bleWrites = [];
  bleTransport.rxCh = makeDuckRxCharacteristic(bleWrites);
  bleTransport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_BERNDT));
  await bleTransport.sendCommand('nextBand');
  assert.deepEqual(bleWrites, []);
});

// --- Invariant 2: sendThemeCommand derives its character from RESOLVED capabilities ---

await checkAsync('sendThemeCommand derives the set-theme character from resolved capabilities, not a re-derived version threshold', async () => {
  const writes = [];
  const serial = { writer: makeDuckWriter(writes) };
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);

  await sendThemeCommand('set', serial, 'x0001x0002', official, official.resolveCapabilities(FIRMWARE_VERSION_V234), FIRMWARE_TYPES.V234_PLUS);
  assert.equal(writes[0][0], '^', 'a 2.34+ official device must write the v234 theme character');

  writes.length = 0;
  await sendThemeCommand('set', serial, 'x0001x0002', official, official.resolveCapabilities(FIRMWARE_VERSION_V234 - 1), FIRMWARE_TYPES.LEGACY);
  assert.equal(writes[0][0], '!', 'a pre-2.34 official device must write the legacy theme character');

  // Monster is pinned to 'legacy' regardless of its reported version — see
  // monster.js's own comment on why. Proves this reads resolveCapabilities'
  // OUTPUT, not the version number itself.
  writes.length = 0;
  const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  await sendThemeCommand('set', serial, 'x0001x0002', monster, monster.resolveCapabilities(238), FIRMWARE_TYPES.V234_PLUS);
  assert.equal(writes[0][0], '!', "monster must never write '^', even at a version official would treat as 2.34+");
});

// The regression this restores: `theme: 'legacy'` is what official resolves
// to at an UNKNOWN version as well as at a confirmed pre-2.34 one, so a
// 'set' driven by the capability alone writes '!' to a radio that may be
// 2.34+, where '!' has no case and is discarded — with the terminal
// reporting success. The refusal has to key off the version being unknown,
// which the capability cannot express.
await checkAsync('sendThemeCommand refuses a set while the firmware version is unknown, on a profile whose character depends on it', async () => {
  const writes = [];
  const serial = { writer: makeDuckWriter(writes) };
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const unknownCaps = official.resolveCapabilities(null);
  assert.equal(unknownCaps.theme, 'legacy',
    "test premise: an unknown version must still resolve to 'legacy', which is exactly why the capability alone cannot decide this");

  const seen = [];
  const onLog = payload => seen.push(payload?.message);
  eventBus.on('addLog', onLog);
  try {
    await sendThemeCommand('set', serial, 'x0001x0002', official, unknownCaps, null);
  } finally {
    eventBus.off('addLog', onLog);
  }

  assert.deepEqual(writes, [], 'not one byte may reach a radio whose firmware version is still unknown');
  assert.ok(seen.includes(t('theme.notWrittenFirmwareUnknown')),
    'the refusal must say why, or a silently discarded write looks identical to a working one');
});

await checkAsync('sendThemeCommand still writes at an unknown version when the character does not depend on one', async () => {
  const writes = [];
  const serial = { writer: makeDuckWriter(writes) };
  const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  // Monster resolves to 'legacy' at every version, so an unknown version
  // costs it nothing — refusing here would be a new restriction, not a
  // restored one.
  await sendThemeCommand('set', serial, 'x0001x0002', monster, monster.resolveCapabilities(null), null);
  assert.equal(writes[0][0], '!');
});

// --- Invariants 3 & 4: ConnectionService.setProfile's refusal and its profileChanged emission ---

check('ConnectionService.setProfile refuses an unregistered id and leaves the active profile untouched', () => {
  connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true }); // known starting point
  const before = connectionService.profile.id;
  const applied = connectionService.setProfile('definitely-not-a-real-firmware-id');
  assert.equal(applied, false);
  assert.equal(connectionService.profile.id, before, 'a refused switch must not change the active profile');
});

check('ConnectionService.setProfile emits profileChanged when a switch actually applies', () => {
  connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true }); // known starting point
  const seen = captureEvents(['profileChanged'], () => {
    connectionService.setProfile(DEVICE_IDS.ATS_MINI_MONSTER);
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_MONSTER);
  connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true }); // restore
});

check('ConnectionService.setProfile emits nothing and is a no-op when re-selecting the already-active profile', () => {
  connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true }); // known starting point
  const seen = captureEvents(['profileChanged'], () => {
    connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL);
  });
  assert.equal(seen.length, 0);
});

// --- Only an EXPLICIT user choice is ever persisted ---
// firmwareProfileStorage.js's read/write functions are SSR-guarded on
// `typeof window === 'undefined'`, which is true under plain Node — a
// minimal fake `window.localStorage` makes them actually read/write, so
// "was anything persisted" is an observable fact here, not an assumption.

const fakeStorage = new Map();
globalThis.window = {
  localStorage: {
    getItem: k => (fakeStorage.has(k) ? fakeStorage.get(k) : null),
    setItem: (k, v) => fakeStorage.set(k, String(v)),
    removeItem: k => fakeStorage.delete(k),
  },
};

check('an automatic official/Monster confirmation is never persisted to localStorage', () => {
  fakeStorage.clear();
  connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true });
  connectionService._deviceKey = 'usb:test:auto';
  connectionService._handleDetectorDecision({ type: 'auto', profileId: DEVICE_IDS.ATS_MINI_MONSTER, reason: 'test' });
  assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_MONSTER, 'sanity: the auto decision must still apply the profile');
  assert.equal(fakeStorage.size, 0, 'an automatic decision must never write a persisted firmware choice');
  connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true }); // restore
  connectionService._deviceKey = null;
  fakeStorage.clear();
});

check('an explicit confirmProfile call DOES persist the choice', () => {
  fakeStorage.clear();
  connectionService._deviceKey = 'usb:test:explicit';
  const applied = connectionService.confirmProfile(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(applied, true);
  assert.equal(fakeStorage.size, 1, 'an explicit user confirmation must be persisted');
  // The profile id and NOTHING else. A rate written into localStorage
  // outlives every deploy, so a record pinning one is unreachable by any
  // correction to the device module.
  const stored = JSON.parse([...fakeStorage.values()][0]);
  // The profile id and when a person last vouched for it — no baudRate, ever.
  assert.deepEqual(Object.keys(stored).sort(), ['checkedAt', 'profileId'],
    'confirmProfile must persist the profile id and the check time alone — no baudRate, ever');
  assert.equal(stored.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.ok(Number.isFinite(stored.checkedAt));
  connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true }); // restore
  connectionService._deviceKey = null;
  fakeStorage.clear();
});

// "Actually, this is Berndt firmware" on the silence or
// unidentified banner rests on nothing the radio sent. Dated, it locked every
// ATS Mini in the browser (shared USB key) into silence for 30 days.
check('a provisional confirmProfile persists the choice without a check time, so the next connection re-checks it', () => {
  fakeStorage.clear();
  const transport = connectionService.transports.usb;
  const original = transport.getDeviceKey;
  transport.getDeviceKey = () => 'usb:test:provisional';
  try {
    connectionService._deviceKey = 'usb:test:provisional';
    const seen = captureEvents(['profileConfirmed'], () => {
      assert.equal(connectionService.confirmProfile(DEVICE_IDS.ATS_MINI_BERNDT, { provisional: true }), true);
    });
    assert.deepEqual(seen.map(e => e.payload), [{ profileId: DEVICE_IDS.ATS_MINI_BERNDT, provisional: true }]);
    const stored = JSON.parse(fakeStorage.get('ats-mini-firmware-profile:usb:test:provisional'));
    assert.deepEqual(stored, { profileId: DEVICE_IDS.ATS_MINI_BERNDT });
    connectionService._beginDetection('usb');
    assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_BERNDT, 'the choice still applies');
    assert.equal(connectionService._detector.recheckPending, true, 'but the next silent connection asks again');
  } finally {
    transport.getDeviceKey = original;
    connectionService._stopDetectorTimer();
    connectionService._detector = null;
    connectionService._deviceKey = null;
    connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true });
    fakeStorage.clear();
  }
});

// --- The "not this firmware?" escape hatch actually clears storage ---

check('resetFirmwareChoice clears the persisted choice and drops the active profile back to the default', () => {
  fakeStorage.clear();
  connectionService._deviceKey = 'usb:test:reset';
  connectionService.confirmProfile(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(fakeStorage.size, 1, 'sanity: the confirmation must have persisted something to reset');

  connectionService.resetFirmwareChoice();

  assert.equal(fakeStorage.size, 0, 'resetFirmwareChoice must clear the persisted choice');
  assert.equal(connectionService.profile.id, DEFAULT_DEVICE_ID, 'the active profile must drop back to the default');
  connectionService._deviceKey = null;
  fakeStorage.clear();
});

// --- The two active-profile variables must not diverge across a reconnect ---
// ConnectionService._beginDetection's else-branch (an UNCONFIRMED fresh
// detection) must reset `_profile` to the default itself — simulating
// exactly the reproduction: confirm Berndt, then a later connect() with no
// persisted choice for the new device.

check('_beginDetection resets the active profile to the default when the new device has no persisted (or a non-matching) choice', () => {
  fakeStorage.clear();
  connectionService._deviceKey = 'usb:test:deviceA';
  connectionService.confirmProfile(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_BERNDT, 'sanity: device A is confirmed Berndt');

  // Device B: same call _beginDetection makes on every connect(), but for a
  // device key with nothing persisted.
  connectionService._beginDetection('usb');

  assert.equal(connectionService.profile.id, DEFAULT_DEVICE_ID,
    'a fresh, unconfirmed detection must not inherit the previous device\'s profile');
  connectionService._stopDetectorTimer();
  connectionService._detector = null;
  connectionService._deviceKey = null;
  fakeStorage.clear();
});

// --- The re-check of a remembered Berndt choice ---

function withPersisted(key, record, fn) {
  fakeStorage.clear();
  if (record) fakeStorage.set(`ats-mini-firmware-profile:${key}`, JSON.stringify(record));
  const transport = connectionService.transports.usb;
  const original = transport.getDeviceKey;
  transport.getDeviceKey = () => key;
  try {
    connectionService._beginDetection('usb');
    fn();
  } finally {
    transport.getDeviceKey = original;
    connectionService._stopDetectorTimer();
    connectionService._detector = null;
    connectionService._deviceKey = null;
    connectionService.setProfile(DEVICE_IDS.ATS_MINI_OFFICIAL, { silent: true });
    fakeStorage.clear();
  }
}

check('a remembered Berndt never checked is due for a re-check, and the timer runs for it', () => {
  withPersisted('usb:test:old-berndt', { profileId: DEVICE_IDS.ATS_MINI_BERNDT }, () => {
    assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_BERNDT, 'the remembered profile is applied as before');
    assert.equal(connectionService._detector.recheckPending, true);
    assert.ok(connectionService._detectorTimerId, 'nothing would ever tick the re-check');
  });
});

check('a Berndt choice checked recently is not re-checked', () => {
  withPersisted('usb:test:fresh-berndt', { profileId: DEVICE_IDS.ATS_MINI_BERNDT, checkedAt: Date.now() - 1000 }, () => {
    assert.equal(connectionService._detector.recheckPending, false);
  });
});

check('a Berndt choice checked longer ago than the interval is re-checked', () => {
  withPersisted('usb:test:stale-berndt', { profileId: DEVICE_IDS.ATS_MINI_BERNDT, checkedAt: Date.now() - RECHECK_AFTER_MS - 1000 }, () => {
    assert.equal(connectionService._detector.recheckPending, true);
  });
});

check('the recheck decision reaches the banner and changes neither the profile nor storage', () => {
  withPersisted('usb:test:recheck-event', { profileId: DEVICE_IDS.ATS_MINI_BERNDT }, () => {
    const before = [...fakeStorage.entries()];
    const seen = captureEvents(['firmwareDetection', 'profileChanged'], () => {
      connectionService._handleDetectorDecision({ type: 'recheck', profileId: DEVICE_IDS.ATS_MINI_BERNDT, reason: 'test' });
    });
    assert.deepEqual(seen.map(({ name, payload }) => [name, payload?.type]), [['firmwareDetection', 'recheck']]);
    assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_BERNDT);
    assert.deepEqual([...fakeStorage.entries()], before);
  });
});

check('keepFirmwareChoice stamps a new check time on the remembered choice and nothing else', () => {
  withPersisted('usb:test:keep', { profileId: DEVICE_IDS.ATS_MINI_BERNDT, checkedAt: 5 }, () => {
    connectionService.keepFirmwareChoice();
    const stored = JSON.parse(fakeStorage.get('ats-mini-firmware-profile:usb:test:keep'));
    assert.equal(stored.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
    assert.ok(stored.checkedAt > 5 && stored.checkedAt <= Date.now());
    assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_BERNDT);
  });
});

check('keepFirmwareChoice writes nothing when no choice is remembered', () => {
  withPersisted('usb:test:keep-none', null, () => {
    const seen = captureEvents(['profileConfirmed'], () => connectionService.keepFirmwareChoice());
    assert.equal(fakeStorage.size, 0, 'keeping must never create a choice the person did not make');
    assert.equal(seen.length, 0, 'and nothing was confirmed');
  });
});

check('a kept decision reports the remembered choice and changes neither the profile nor storage', () => {
  withPersisted('usb:test:kept-event', { profileId: DEVICE_IDS.ATS_MINI_BERNDT }, () => {
    const before = [...fakeStorage.entries()];
    const seen = captureEvents(['profileConfirmed', 'profileChanged', 'firmwareDetection'], () => {
      connectionService._handleDetectorDecision({ type: 'kept', profileId: DEVICE_IDS.ATS_MINI_BERNDT, evidence: 'fingerprint', reason: 'test' });
    });
    assert.deepEqual(seen.map(({ name }) => name), ['profileConfirmed', 'firmwareDetection']);
    assert.equal(seen[0].payload.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
    assert.equal(connectionService.profile.id, DEVICE_IDS.ATS_MINI_BERNDT);
    assert.deepEqual([...fakeStorage.entries()], before, 'no new check time: the device key is shared');
    assert.equal(connectionService._detectorTimerId, null, 'nothing left for the timer to decide');
  });
});

delete globalThis.window;

// --- tuneToFrequency's band/mode/step cascade reads the ACTIVE PROFILE ---
// A synthetic profile whose left/right/band/mode/step characters all differ
// from the real official map proves the cascade actually asks `profile`,
// not the static `commands` import — every one of these was, before this
// fix, silently read from `commands.js` regardless of what `profile` was
// passed in (harmless only because all three registered profiles happen to
// agree on these fourteen characters today).

function makeCascadeProfile(overrides) {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  return {
    ...official,
    commands: Object.freeze({ ...official.commands, ...overrides }),
  };
}

await checkAsync('the manual step-cascade fallback reads left/right from the active profile', async () => {
  const writes = [];
  const serial = makeMockSerial(writes);
  const abortRef = { current: false };
  const weirdProfile = makeCascadeProfile({ right: '>', left: '<' });

  // Emit an initial status frame so waitForStabilize resolves immediately —
  // AM at 7200 kHz, already on-band, one grid step below the 7201 kHz
  // target, forcing exactly one fine-tune command.
  const send = data => eventBus.emit('serialLog', data);
  const baseStatus = {
    version: 200, frequency: 7200, frequencyHz: 7200000, bfo: 0, bandCal: 0,
    bandName: '40M', mode: 'AM', stepIdx: '1k', bandwidthIdx: 'Auto', agcIdx: 0,
    volume: 35, rssi: 28, snr: 12, tuningCapacitor: 0, voltage: '4.05', seqNum: 1,
    firmwareType: 'legacy', profileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
  };
  let seq = 1;
  const timers = [];
  timers.push(setTimeout(() => send({ ...baseStatus, seqNum: seq++ }), 10));
  // Two more identical frames so waitForStabilize's "2 consecutive matches"
  // rule is satisfied quickly.
  timers.push(setTimeout(() => send({ ...baseStatus, seqNum: seq++ }), 30));
  timers.push(setTimeout(() => send({ ...baseStatus, seqNum: seq++ }), 50));
  // After the fine-tune command goes out, answer with the target frequency
  // so fineTuneWithFeedback's status read resolves and the loop ends.
  timers.push(setTimeout(() => send({ ...baseStatus, frequencyHz: 7201000, seqNum: seq++ }), 250));

  try {
    await tuneToFrequency(7201000, serial, {
      currentBand: '40M', currentFreqHz: 7200000, currentMode: 'AM', targetMode: null,
      firmwareType: 'legacy', profile: weirdProfile, currentVersion: 200, abortRef,
    });
  } finally {
    timers.forEach(clearTimeout);
  }

  assert.ok(writes.length > 0, 'the cascade must have written something to the wire');
  assert.ok(writes.every(w => w !== 'R' && w !== 'r'),
    "official's own right/left characters (R/r) must never reach the wire once a different profile supplies them");
  assert.ok(writes.includes('>'), "the profile's own right character ('>') must reach the wire");
});

// --- seekStation reads left/right from the active profile ---

await checkAsync('seekStation resolves its step command from the active profile, not a static map', async () => {
  const writes = [];
  const duckTransport = { writeRaw: async char => { writes.push(char); } };
  // Duck-typed active transport (the pattern used above) — exercises the
  // REAL ConnectionService.writeRaw plumbing without a browser.
  connectionService.active = 'usb';
  connectionService.transports.usb = duckTransport;
  try {
    const weirdProfile = makeCascadeProfile({ right: '>', left: '<' });
    const initialStatus = { frequencyHz: 7200000, mode: 'AM', bandName: '40M_SW', rssi: 0, snr: 0 };
    const abortRef = { current: false };
    const timer = setTimeout(() => {
      eventBus.emit('serialLog', { frequencyHz: 7210000, mode: 'AM', bandName: '40M_SW', rssi: 30, snr: 20 });
    }, 10);
    try {
      const result = await seekStation({
        direction: 'next', initialStatus, abortRef, profile: weirdProfile,
        rssiThreshold: 10, snrThreshold: 5,
      });
      assert.equal(result.found, true);
    } finally {
      clearTimeout(timer);
    }
    assert.deepEqual(writes, ['>'], "the profile's own right character ('>') must reach the wire, not official's static R");
  } finally {
    connectionService.active = null;
    connectionService.transports.usb = new UsbSerialTransport();
  }
});

// --- applyRadioParams reads step/bandwidth/AGC/volume commands from the active profile ---

await checkAsync('applyRadioParams resolves its step-navigation command from the active profile, not a static map', async () => {
  const writes = [];
  const duckTransport = { writeRaw: async char => { writes.push(char); } };
  connectionService.active = 'usb';
  connectionService.transports.usb = duckTransport;
  try {
    const weirdProfile = makeCascadeProfile({ nextStep: '+', previousStep: '-' });
    // AM step table (src/const/scanParams.js) — start at a small step,
    // target a larger one, so a nextStep/previousStep command is required.
    let status = { mode: 'AM', stepIdx: '1k', frequencyHz: 7200000 };
    const getStatus = () => status;
    const abortRef = { current: false };
    // sendAndConfirm (applyRadioConfig.js) expects a serialLog frame after
    // each write to confirm it landed — simulate the firmware's own
    // confirmation for whichever character was actually written.
    const interval = setInterval(() => {
      const char = writes[writes.length - 1];
      if (char === '+' || char === '-') {
        status = { ...status, stepIdx: '5k' };
        eventBus.emit('serialLog', status);
      }
    }, 5);
    try {
      await applyRadioParams({ step: '5k' }, getStatus, abortRef, () => {}, weirdProfile);
    } finally {
      clearInterval(interval);
    }
    assert.ok(writes.length > 0, 'applyRadioParams must have written something to the wire');
    assert.ok(writes.every(w => w !== 'S' && w !== 's'),
      "official's own nextStep/previousStep characters (S/s) must never reach the wire once a different profile supplies them");
    assert.ok(writes.includes('+') || writes.includes('-'),
      "the profile's own step character must reach the wire");
  } finally {
    connectionService.active = null;
    connectionService.transports.usb = new UsbSerialTransport();
  }
});

// --- Device model (Device base, AtsMiniDevice family, AtsMiniOfficial variant) ---

/**
 * Recursively asserts a value, and every nested plain object/array reachable
 * from it through own enumerable properties, is frozen. A single top-level
 * `Object.isFrozen(device.capabilities)` check passes even when a nested
 * literal — e.g. `capabilities.memory` — is left mutable: `Object.freeze()`
 * is shallow by nature, so `device.capabilities.memory.slots = 5` sticks
 * silently past a check that only looks one level deep. That stray write
 * also stays stuck forever: every device is a frozen module-level
 * singleton (src/devices/registry.js), so a later getDevice() keeps
 * returning the mutated value for the rest of the process. This walker is
 * what actually catches that class of gap.
 * @param {*} value
 * @param {string} label - identifies `value` in the failure message, e.g.
 *   'official.capabilities.memory'
 * @param {Set<*>} [seen] - guards against re-walking (and, for a circular
 *   reference, infinitely recursing into) an object reached more than once
 */
function assertDeepFrozen(value, label, seen = new Set()) {
  if (value === null || typeof value !== 'object') return;
  assert.ok(Object.isFrozen(value), `${label} is not frozen`);
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    assertDeepFrozen(value[key], `${label}.${key}`, seen);
  }
}

check('every registered device is a Device and is frozen, including nested capability shapes', () => {
  for (const device of listDevices()) {
    assert.ok(device instanceof Device, `${device.id} is not a Device`);
    assert.ok(Object.isFrozen(device), `${device.id} is not frozen`);
    assertDeepFrozen(device.capabilities, `${device.id}.capabilities`);
    assertDeepFrozen(device.dashboard, `${device.id}.dashboard`);
  }
});

// The purity rule, asserted rather than trusted: calling a method must not
// change what the device reports afterwards.
check('device methods do not mutate the device', () => {
  for (const device of listDevices()) {
    const before = JSON.stringify({ caps: device.capabilities, dash: device.dashboard });
    device.classifyLine('238,10790,0,0,VHF,FM,10k,Auto,0,35,28,12,0,4.05,17');
    device.buildTune(107900000, 'FM');
    device.supportsCommand('screenshot');
    device.resolveCapabilities(238);
    const after = JSON.stringify({ caps: device.capabilities, dash: device.dashboard });
    assert.equal(after, before, `${device.id} mutated under method calls`);
  }
});

check('a status aggregator is a fresh object each time, never shared', () => {
  for (const device of listDevices()) {
    const first = device.createStatusAggregator();
    if (first === null) continue;
    const second = device.createStatusAggregator();
    assert.notEqual(first, second, `${device.id} returns a shared aggregator`);
  }
});

check('registry falls back to the default for an unknown id', () => {
  assert.equal(getDevice('no-such-device').id, DEFAULT_DEVICE_ID);
});

check('resolveDeviceForSwitch refuses an id that does not resolve to itself', () => {
  assert.equal(resolveDeviceForSwitch('no-such-device'), null);
  assert.equal(resolveDeviceForSwitch(DEFAULT_DEVICE_ID).id, DEFAULT_DEVICE_ID);
});

check('every registered id is declared and every declared id resolves', () => {
  const registered = listDevices().map(d => d.id);
  for (const id of registered) {
    assert.ok(Object.values(DEVICE_IDS).includes(id), `${id} registered but not declared`);
  }
});

// The official device is the regression baseline: its parse result must match
// what the existing parser produces, so a second copy cannot drift in.
check('the official device parses a status frame identically to parseSerialLog', () => {
  const line = '238,10790,0,0,VHF,FM,10k,Auto,0,35,28,12,0,4.05,17';
  assert.deepEqual(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).parseStatusLine(line), parseSerialLog(line));
});

check('the official device emits the hertz tune form', () => {
  const device = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(device.buildTune(107900000, 'FM'), 'F107900000\r');
  assert.equal(device.buildTune(7200000, 'AM'), 'F7200000\r');
});

check('the official device resolves version-dependent capabilities at both sides of the threshold', () => {
  const device = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const modern = device.resolveCapabilities(FIRMWARE_VERSION_V234);
  const legacy = device.resolveCapabilities(FIRMWARE_VERSION_V234 - 1);
  assert.equal(modern.fastTune, true);
  assert.equal(legacy.fastTune, false);
});

// Pin the Device contract surface (src/devices/Device.js's
// own interface documentation) against an INDEPENDENT list, deliberately
// not imported from Device.js itself — importing its internal list would
// mean shrinking that list also shrinks what this check looks at, which
// is exactly the blind spot that let a removed method name go unnoticed
// once already (before this check existed, it was only ever caught by
// accident, via an unrelated test that happened to spread a device and
// then call that exact method downstream).
const DEVICE_CONTRACT_METHODS = [
  'resolveCapabilities', 'supportsCommand', 'buildCommand', 'classifyLine',
  'parseStatusLine', 'parseMemoryLine', 'buildTune', 'buildMemoryWrite',
  'createStatusAggregator',
];

check('every contract method is an own, enumerable, callable property on each device', () => {
  for (const device of listDevices()) {
    for (const method of DEVICE_CONTRACT_METHODS) {
      assert.ok(Object.prototype.hasOwnProperty.call(device, method),
        `${device.id}.${method} is not an OWN property`);
      assert.ok(Object.prototype.propertyIsEnumerable.call(device, method),
        `${device.id}.${method} is not enumerable`);
      assert.equal(typeof device[method], 'function', `${device.id}.${method} is not callable`);
    }
  }
});

// A spread
// copy must answer from ITS OWN overridden data, not silently keep reading
// the original's. This is what a `.bind(this)` in the constructor would
// have broken: the copied function would still close over the ORIGINAL
// instance, so `spread.supportsCommand` would report on the wrong object.
check('a spread copy answers supportsCommand from its own overridden commands, not the original device\'s', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const spread = { ...official, commands: Object.freeze({ onlyOnTheCopy: 'Z' }) };
  assert.equal(spread.supportsCommand('onlyOnTheCopy'), true,
    'the spread copy must recognise a command that exists ONLY in its own override');
  assert.equal(spread.supportsCommand('toggleLog'), false,
    "the spread copy must NOT recognise the original device's command once its own commands map has replaced it");
  assert.equal(official.supportsCommand('onlyOnTheCopy'), false,
    'the original device must be unaffected by the copy');
  assert.equal(official.supportsCommand('toggleLog'), true,
    'the original device must still answer from its own commands');
});

// --- Monster and Berndt variants ---

// The inheritance shape IS the design: Monster is "official plus", Berndt is not.
check('Monster extends the official variant; Berndt does not', () => {
  const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.ok(monster instanceof AtsMiniOfficial, 'Monster must extend the official variant');
  assert.ok(berndt instanceof AtsMiniDevice, 'Berndt must extend the family');
  assert.equal(berndt instanceof AtsMiniOfficial, false, 'Berndt must NOT extend the official variant');
});

// The check this replaced compared Monster's value to
// official's for two cherry-picked keys (nextBand, volumeUp) and called
// that "inherits". Proven wrong by a mutation: removing `agcUp`
// (a key this suite did not special-case) left the whole suite green while
// the two maps silently disagreed — 27 of Monster's 29 shared characters
// had no drift protection at all. Comparing the two maps to each other also
// encodes the wrong intent: Monster's command map is an independently
// declared literal BY DESIGN (see AtsMiniMonster.js's own header comment —
// two separate firmware binaries that merely agree today), so asserting
// that they must stay equal asserts a relationship the design does not
// want. A future official-firmware change moving one character must be
// free to do so without failing a Monster test that never touched that
// firmware.
//
// Pinned instead against its own independent literal, exactly like
// DEVICE_CONTRACT_METHODS above: each map is written out here, not derived
// from the source or from the other map, so an edit to either fails only
// its own pin. It was proven against four mutation transitions.
const OFFICIAL_COMMANDS_PIN = {
  left: 'r',
  right: 'R',
  ok: 'e',
  volumeUp: 'V',
  volumeDown: 'v',
  nextBand: 'B',
  previousBand: 'b',
  nextMode: 'M',
  previousMode: 'm',
  nextStep: 'S',
  previousStep: 's',
  nextBandwidth: 'W',
  previousBandwidth: 'w',
  agcUp: 'A',
  agcDown: 'a',
  backlightUp: 'L',
  backlightDown: 'l',
  calibrationUp: 'I',
  calibrationDown: 'i',
  sleepOn: 'O',
  sleepOff: 'o',
  toggleLog: 't',
  screenshot: 'C',
  screenshotBinary: 'c',
  showMemorySlots: '$',
  themeEditor: 'T',
  getTheme: '@',
  setTheme: '!',
  encoderShortPress: 'E',
  setFrequency: 'F',
};

check('official command map matches its own pinned literal', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.deepEqual({ ...official.commands }, OFFICIAL_COMMANDS_PIN);
});

// Monster's own pin — every character it shares with official PLUS its own
// extras (recallSlot, listOptions). Deliberately not derived from
// OFFICIAL_COMMANDS_PIN above, for the same reason: the whole point is that
// the two are allowed to diverge.
const MONSTER_COMMANDS_PIN = {
  left: 'r',
  right: 'R',
  ok: 'e',
  volumeUp: 'V',
  volumeDown: 'v',
  nextBand: 'B',
  previousBand: 'b',
  nextMode: 'M',
  previousMode: 'm',
  nextStep: 'S',
  previousStep: 's',
  nextBandwidth: 'W',
  previousBandwidth: 'w',
  agcUp: 'A',
  agcDown: 'a',
  backlightUp: 'L',
  backlightDown: 'l',
  calibrationUp: 'I',
  calibrationDown: 'i',
  sleepOn: 'O',
  sleepOff: 'o',
  toggleLog: 't',
  screenshot: 'C',
  showMemorySlots: '$',
  themeEditor: 'T',
  getTheme: '@',
  setTheme: '!',
  encoderShortPress: 'E',
  setFrequency: 'F',
  recallSlot: '*',
  // Documented for Monster in the same domain-facts table Berndt's map
  // cites —
  // an inherited gap from the pre-device-model profile, closed here.
  listOptions: '?',
};

check('Monster command map matches its own pinned literal', () => {
  const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.deepEqual({ ...monster.commands }, MONSTER_COMMANDS_PIN);
});

// Monster repurposes '^', so a theme write must use '!' or it hits the wrong handler.
check('Monster overrides the theme write character', () => {
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_MONSTER).commands.setTheme, '!');
});

check('Monster parses its 18-field frame and the official device rejects it', () => {
  const line = '233M,10790,0,0,VHF,FM,10k,Auto,0,35,28,12,0,4.05,17,180,0,Volume';
  const parsed = getDevice(DEVICE_IDS.ATS_MINI_MONSTER).parseStatusLine(line);
  assert.equal(parsed.version, 233);
  assert.equal(parsed.brightness, 180);
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).parseStatusLine(line), null);
});

check('Monster declares fast tuning despite a pre-2.34 version integer', () => {
  const monster = getDevice(DEVICE_IDS.ATS_MINI_MONSTER);
  assert.equal(monster.capabilities.fastTune, true);
  assert.equal(monster.resolveCapabilities(233).fastTune, true);
});

check('the devices that can tune emit different payloads, and Berndt emits none', () => {
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).buildTune(107900000, 'FM'), 'F107900000\r');
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_MONSTER).buildTune(107900000, 'FM'), 'F10790');
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).buildTune(107900000, 'FM'), null);
});

// Refusing beats guessing: no device may invent a divisor it cannot know.
check('no device guesses a divisor for an unknown mode', () => {
  for (const id of [DEVICE_IDS.ATS_MINI_MONSTER, DEVICE_IDS.ATS_MINI_BERNDT]) {
    assert.equal(getDevice(id).buildTune(107900000, null), null, `${id} guessed a divisor`);
  }
});

check('Berndt ships no character that collides with an official meaning', () => {
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(berndt.commands.screenshot, '1');
  assert.equal(berndt.commands.outputToggle, '3');
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  for (const [name, char] of Object.entries(berndt.commands)) {
    assert.equal(official.commands[name] === char, false,
      `${name} (${char}) would mean the same thing on both firmwares — verify that before shipping it`);
  }
});

check('Berndt exposes no theme surface at all', () => {
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(berndt.capabilities.theme, false);
  for (const name of ['getTheme', 'setTheme', 'themeEditor']) {
    assert.equal(berndt.supportsCommand(name), false, `${name} must be absent`);
  }
});

check('Berndt aggregates sparse fragments, with unobserved fields null and never zero', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  agg.ingest('28\t12');
  const snapshot = agg.snapshot();
  assert.equal(snapshot.rssi, 28);
  assert.equal(snapshot.snr, 12);
  for (const field of ['frequency', 'bandName', 'mode', 'volume', 'voltage']) {
    assert.equal(snapshot[field], null, `${field} should be null until observed`);
  }
});

// --- Structured capabilities and the slot count ---

check('memory capability carries a shape, not a boolean', () => {
  for (const device of listDevices()) {
    const memory = device.capabilities.memory;
    if (memory === null) continue;
    assert.equal(typeof memory, 'object', `${device.id} memory is not a shape`);
    assert.equal(typeof memory.slots, 'number', `${device.id} memory.slots missing`);
    assert.ok(memory.slots > 0, `${device.id} memory.slots must be positive`);
    assert.equal(typeof memory.writable, 'boolean', `${device.id} memory.writable missing`);
    assert.equal(typeof memory.format, 'string', `${device.id} memory.format missing`);
  }
});

check('the ATS Mini firmwares that support memory report 99 slots', () => {
  for (const id of [DEVICE_IDS.ATS_MINI_OFFICIAL, DEVICE_IDS.ATS_MINI_MONSTER]) {
    assert.equal(getDevice(id).capabilities.memory.slots, 99);
  }
});

// Berndt's memory stays disabled pending a hardware capture, so the shape is
// absent rather than declared with a guessed slot count.
check('Berndt declares no memory shape while its format is unconfirmed', () => {
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).capabilities.memory, null);
});

// The export/import round trip
// (saveMemorySlots.js/loadMemorySlots.js) hardcoded the identical 99 and is
// the same defect in the same shape, one file over. Comments are stripped with
// TWO passes (line `//` and block `/* */`), not one — a JSDoc block
// mentioning "99" as a worked example (as this file's own comments do, e.g.
// "official/Monster's 99") would otherwise trip this check on prose, not code.
function stripComments(code) {
  return code.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

check('no source file hardcodes the slot count any more', () => {
  const files = [
    'src/hooks/useMemorySlots.js',
    'src/features/controller/MemoryStationsSidebar/MemoryStationsSidebar.js',
    'src/features/controller/MemoryPanel/MemoryPanel.js',
    'src/functions/saveMemorySlots.js',
    'src/functions/loadMemorySlots.js',
  ];
  for (const rel of files) {
    const code = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    assert.equal(/\b99\b/.test(stripComments(code)), false,
      `${rel} still hardcodes a slot count outside a comment`);
  }
});

// useFirmware.js's own doc comment states the rule in prose: consumers must
// read the version-RESOLVED capabilities (profile.resolveCapabilities(version))
// and never a device's STATIC `capabilities` field — a module-level frozen
// object cannot know a runtime version, so the static field is only a
// conservative baseline (see AtsMiniOfficial's `fastTune`/`theme`, which
// already differ between the two for some firmware versions). useMemorySlots
// used to take the device itself as its 4th argument and read
// `profile.capabilities.memory.slots` from it — the STATIC source — while
// DeviceControlContext.js already had the RESOLVED `capabilities` in hand
// (used for useScreenshot two lines above) and MemorySidebar.js reads the
// resolved one directly via its own useFirmware() call. Two sources of
// truth for one capability, inside one feature, agreeing only because no
// ATS Mini firmware's `memory.slots` happens to vary by version today —
// nothing stops that from changing. Checked as source text (not runtime
// behavior) because useMemorySlots is a React hook with no path into this
// plain-Node suite and no component test harness exists in this repo.
check('useMemorySlots reads the slot count from resolved capabilities, not the static device field', () => {
  const code = fs.readFileSync(new URL('../src/hooks/useMemorySlots.js', import.meta.url), 'utf8');
  const stripped = stripComments(code);
  assert.equal(/profile\s*\??\.\s*capabilities/.test(stripped), false,
    'useMemorySlots.js reads profile.capabilities (the STATIC baseline) — it must take the ' +
    'version-RESOLVED capabilities as its own argument instead, same as MemorySidebar.js already does');
});

check('DeviceControlContext.js passes the resolved capabilities into useMemorySlots', () => {
  const code = fs.readFileSync(new URL('../src/context/DeviceControlContext.js', import.meta.url), 'utf8');
  const stripped = stripComments(code);
  const call = stripped.match(/useMemorySlots\(([^)]*)\)/);
  assert.ok(call, 'DeviceControlContext.js has no useMemorySlots(...) call — did the hook get renamed?');
  assert.match(call[1], /\bcapabilities\b/,
    'DeviceControlContext.js must pass `capabilities` (the version-resolved object already destructured ' +
    'from useDeviceStatusContext() for useScreenshot) into useMemorySlots, not just `device`');
});

// The "no fallback default" contract was documentation only —
// nothing enforced it. Array(undefined) is a one-element array, not an
// empty one, so an omitted slotCount used to silently write a one-slot
// backup file; slice(0, undefined) is slice(0), no cap at all, so an
// omitted slotCount used to silently accept an unbounded import. Both are
// now a thrown Error naming the function and the missing argument. These
// are the first checks in this suite to exercise saveMemorySlots/
// loadMemorySlots at runtime at all.

check('saveMemorySlots throws when slotCount is omitted, instead of silently writing a one-slot file', () => {
  assert.throws(() => saveMemorySlots([], undefined), /saveMemorySlots: slotCount is required/);
});

// saveMemorySlots triggers a browser download via document.createElement('a')
// + .click(). Blob and URL.createObjectURL/revokeObjectURL are already
// native Node globals (verified separately) — document is the one piece
// Node has no equivalent for at all, so exercising the "valid count
// succeeds" path needs a minimal stub. Scoped to this one check and removed
// immediately after, same pattern as this file's own `globalThis.window`
// stub used earlier for firmwareProfileStorage.js's localStorage access.
globalThis.document = { createElement: () => ({ click() {}, href: '', download: '' }) };
check('saveMemorySlots does not throw for a valid slotCount', () => {
  assert.doesNotThrow(() => saveMemorySlots([], 99));
});
delete globalThis.document;

await checkAsync('loadMemorySlots throws when slotCount is omitted, instead of silently accepting an unbounded import', async () => {
  await assert.rejects(() => loadMemorySlots(null, () => {}, false, undefined), /loadMemorySlots: slotCount is required/);
});

// No FileReader stub needed here: validation runs before the `!file` early
// return, so a falsy `file` reaches that return immediately afterward
// without ever touching the browser-only FileReader — this isolates the
// validation contract under test from the unrelated (and browser-only) file
// reading path, rather than stubbing away something not being tested.
await checkAsync('loadMemorySlots does not throw for a valid slotCount', async () => {
  await assert.doesNotReject(() => loadMemorySlots(null, () => {}, false, 99));
});

// --- Dashboard descriptors and the section registry ---

check('every device declares a non-empty dashboard of known section ids', () => {
  const known = new Set(Object.values(SECTION_IDS));
  for (const device of listDevices()) {
    // A dashboardComponent device (RTL-SDR) owns its whole page through
    // ControllerView's escape hatch and declares NO sections — the walker,
    // the registry and the omission sentences never see it. Skipped here
    // (and pinned empty just below) rather than exempted silently.
    if (device.dashboardComponent) continue;
    assert.ok(Array.isArray(device.dashboard), `${device.id} dashboard is not an array`);
    assert.ok(device.dashboard.length > 0, `${device.id} dashboard is empty`);
    for (const section of device.dashboard) {
      assert.ok(known.has(section.id), `${device.id} declares unknown section "${section.id}"`);
    }
  }
});

check('a dashboard never repeats a section', () => {
  for (const device of listDevices()) {
    const ids = device.dashboard.map(s => s.id);
    assert.equal(new Set(ids).size, ids.length, `${device.id} repeats a section`);
  }
});

// The boundary that stops the descriptor becoming a DSL: data only.
check('a descriptor carries no functions and no nesting', () => {
  for (const device of listDevices()) {
    for (const section of device.dashboard) {
      for (const [key, value] of Object.entries(section)) {
        assert.notEqual(typeof value, 'function', `${device.id}.${section.id}.${key} is a function`);
        if (Array.isArray(value)) {
          for (const item of value) {
            assert.ok(typeof item === 'string' || typeof item === 'number',
              `${device.id}.${section.id}.${key} nests non-primitives`);
          }
        } else {
          assert.notEqual(typeof value, 'object', `${device.id}.${section.id}.${key} nests an object`);
        }
      }
    }
  }
});

// A section a device shows must be one it can actually serve.
check('a device does not declare a section its capabilities cannot serve', () => {
  for (const device of listDevices()) {
    const ids = device.dashboard.map(s => s.id);
    if (ids.includes(SECTION_IDS.MEMORY)) {
      assert.notEqual(device.capabilities.memory, null,
        `${device.id} shows a memory section with no memory capability`);
    }
  }
});

check('Berndt does not declare sections for what it cannot do', () => {
  const ids = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).dashboard.map(s => s.id);
  assert.equal(ids.includes(SECTION_IDS.MEMORY), false);
});

// --- Follow-up checks ---
//
// Two gaps. First: the original design said the registry's covered-ids array would sit
// "alongside the component map" and be checked by this suite — impossible,
// since ES module evaluation runs sectionRegistry.js's static `import`s
// (React components, SCSS modules) before ANY of its own exports become
// reachable, and Node cannot load those. The fix is not "leave it
// untested" — it is "don't import the file". This suite reads
// sectionRegistry.js as TEXT and walks its AST instead, which never
// executes a single line of it.
//
// Second: nothing pinned the actual dashboard ORDER for official/Monster,
// only prose ("reproduces today's page order exactly"). A swap of two
// entries left every existing check green. Pinned below, same
// independent-literal pattern as OFFICIAL_COMMANDS_PIN/MONSTER_COMMANDS_PIN
// above: literal id strings, not `SECTION_IDS.X` references, so editing
// sections.js cannot shrink what this pin checks.

const SECTION_REGISTRY_PATH = new URL('../src/features/controller/sectionRegistry.js', import.meta.url);

/**
 * Statically extracts the section ids `sectionRegistry.js`'s
 * `SECTION_COMPONENTS` object literal covers, WITHOUT importing the module
 * (which would pull in React components this plain-Node suite cannot load).
 * Parses the file's source with acorn and walks the AST for the
 * `SECTION_COMPONENTS` declarator's computed keys of the shape
 * `SECTION_IDS.SOMETHING`, then resolves each `SOMETHING` through the real,
 * already-imported `SECTION_IDS` object — so a computed key that references
 * a name `SECTION_IDS` does not actually have is caught too, rather than
 * silently resolving to `undefined` and comparing false-positive.
 *
 * AST-based rather than regex-based on purpose: an ObjectExpression's
 * computed properties survive reformatting (reordering, reindenting,
 * multi-line vs single-line, trailing commas, comments interspersed) that
 * would defeat a naive line-oriented regex. Tested by hand against: the
 * file's real current (multi-line, trailing-comma) form; the whole map
 * collapsed onto one line; keys reordered; blank lines and a comment
 * inserted between entries; and single-quote vs double-quote unaffected
 * since these are Identifier keys, not string literals. All five extracted
 * the same 9-id set.
 * @returns {Set<string>} section id STRING VALUES (e.g. 'connection'), not
 *   the `SECTION_IDS` member names (e.g. 'CONNECTION').
 */
function extractRegistrySectionIds() {
  const source = fs.readFileSync(SECTION_REGISTRY_PATH, 'utf8');
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

  let mapInit = null;
  walkAst(ast, node => {
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.id.name === 'SECTION_COMPONENTS') {
      mapInit = node.init;
    }
  });
  assert.ok(mapInit, 'sectionRegistry.js has no SECTION_COMPONENTS declarator — did it get renamed?');

  const memberNames = new Set();
  walkAst(mapInit, node => {
    if (
      node.type === 'Property' && node.computed &&
      node.key?.type === 'MemberExpression' &&
      node.key.object?.type === 'Identifier' && node.key.object.name === 'SECTION_IDS' &&
      node.key.property?.type === 'Identifier'
    ) {
      memberNames.add(node.key.property.name);
    }
  });

  const ids = new Set();
  for (const name of memberNames) {
    assert.ok(name in SECTION_IDS, `sectionRegistry.js references SECTION_IDS.${name}, which does not exist`);
    ids.add(SECTION_IDS[name]);
  }
  return ids;
}

// Generic ESTree walk — no acorn-walk dependency needed for a tree this
// shallow. Skips acorn's own position bookkeeping fields so it cannot
// recurse into anything but real AST structure.
function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  if (typeof node.type === 'string') visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'range') continue;
    walkAst(node[key], visit);
  }
}

// This is the check that was missing. Without it, a device can
// declare a section id the registry has no component for — the exact
// silent blank the whole registry exists to prevent (getSectionComponent
// returns null, the section renders nothing, nothing fails).
check('the section registry has a component for every id any device declares', () => {
  const registered = extractRegistrySectionIds();
  for (const device of listDevices()) {
    for (const section of device.dashboard) {
      assert.ok(registered.has(section.id),
        `sectionRegistry.js has no component for "${section.id}", declared by ${device.id} — it would render nothing`);
    }
  }
});

// The other direction: a registry entry no device ever declares is a
// smaller problem (dead code, not a silent blank) but still worth catching
// before it goes stale.
check('the section registry has no entry that no device declares', () => {
  const registered = extractRegistrySectionIds();
  const declared = new Set();
  for (const device of listDevices()) {
    for (const section of device.dashboard) declared.add(section.id);
  }
  for (const id of registered) {
    assert.ok(declared.has(id), `sectionRegistry.js registers "${id}", which no device declares`);
  }
});

// --- A second section table ---
//
// LAYOUT_SLOT (Dashboard.js) maps each section id to the layout slot
// ('display'/'main'/'sidebar'/'drawer') it renders into, and Dashboard()
// filters device.dashboard against it four times. A section id that IS in
// SECTION_IDS, IS in sectionRegistry.js's SECTION_COMPONENTS (so the two
// checks above pass), and IS declared by a device, but has no entry in
// LAYOUT_SLOT, matches none of the four filters — it renders nothing, and
// nothing here would have caught it. Same defect the registry checks above
// exist to catch, one layer up. Same technique: Dashboard.js is a 'use
// client' component that imports React components and SCSS modules
// transitively (via sectionRegistry.js), so this suite parses it as TEXT
// and walks the AST instead of importing it — see extractRegistrySectionIds
// above for why a regex was rejected in favor of an AST walk.

// The section walker the app ships: ControllerView (it owns LAYOUT_SLOT and
// the escape hatch; the previous UI's Dashboard.js was removed 2026-09-28).
const SECTION_WALKERS = [
  ['ControllerView.js', new URL('../src/features/controller/ControllerView/ControllerView.js', import.meta.url)],
];

/**
 * Statically extracts the section ids covered by Dashboard.js's
 * `LAYOUT_SLOT` object literal, WITHOUT importing the module. Same shape as
 * `SECTION_COMPONENTS` (computed keys of the form `SECTION_IDS.SOMETHING`),
 * so this is extractRegistrySectionIds' own technique aimed at a different
 * declarator in a different file.
 * @returns {Set<string>} section id STRING VALUES (e.g. 'connection').
 */
// JSXParser, not plain acorn: Dashboard.js's `renderSection` and its
// default export both return JSX, which plain acorn cannot parse — see
// this file's header comment. Parsed fresh per call (cheap, and keeps each
// check below independent of the others' state) rather than cached.
function parseDashboardAst(url = SECTION_WALKERS[0][1]) {
  const source = fs.readFileSync(url, 'utf8');
  return JSXParser.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
}

function extractLayoutSlotIds(url = SECTION_WALKERS[0][1], label = SECTION_WALKERS[0][0]) {
  const ast = parseDashboardAst(url);

  let mapInit = null;
  walkAst(ast, node => {
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.id.name === 'LAYOUT_SLOT') {
      mapInit = node.init;
    }
  });
  assert.ok(mapInit, `${label} has no LAYOUT_SLOT declarator — did it get renamed?`);

  const memberNames = new Set();
  walkAst(mapInit, node => {
    if (
      node.type === 'Property' && node.computed &&
      node.key?.type === 'MemberExpression' &&
      node.key.object?.type === 'Identifier' && node.key.object.name === 'SECTION_IDS' &&
      node.key.property?.type === 'Identifier'
    ) {
      memberNames.add(node.key.property.name);
    }
  });

  const ids = new Set();
  for (const name of memberNames) {
    assert.ok(name in SECTION_IDS, `${label} references SECTION_IDS.${name}, which does not exist`);
    ids.add(SECTION_IDS[name]);
  }
  return ids;
}

// The check that was missing: with a tenth id added,
// a component registered for it and the id declared on a device, the whole
// suite (before this check existed) stayed green while the section quietly
// rendered nothing.
for (const [label, url] of SECTION_WALKERS) {
  check(`${label}'s LAYOUT_SLOT has a slot for every section id any device declares`, () => {
    const slotted = extractLayoutSlotIds(url, label);
    for (const device of listDevices()) {
      for (const section of device.dashboard) {
        assert.ok(slotted.has(section.id),
          `${label}'s LAYOUT_SLOT has no entry for "${section.id}", declared by ${device.id} — it would render nothing`);
      }
    }
  });

  // The other direction, same reasoning as the registry's own mirror check
  // above: a LAYOUT_SLOT entry no device ever declares is dead code, not a
  // silent blank, but still worth catching before it goes stale.
  check(`${label}'s LAYOUT_SLOT has no entry that no device declares`, () => {
    const slotted = extractLayoutSlotIds(url, label);
    const declared = new Set();
    for (const device of listDevices()) {
      for (const section of device.dashboard) declared.add(section.id);
    }
    for (const id of slotted) {
      assert.ok(declared.has(id), `${label}'s LAYOUT_SLOT has an entry for "${id}", which no device declares`);
    }
  });
}

// --- The escape hatch must not drop the firmware-correction banner ---
//
// Dashboard()'s `if (device.dashboardComponent)` branch returns early, before
// <ShareConfigBanner>/<FirmwareBanner> render, for a device that supplies its
// own whole-dashboard component. FirmwareBanner is the user's only route to
// "actually, this is a different firmware" and to clearing a wrong persisted
// choice — the one piece of UI that corrects the exact hazard this app
// exists to prevent (sending one firmware's characters to another). Losing
// it behind the escape hatch would silently remove that correction path for
// whichever future device uses it. Checked structurally (source position of
// the JSX vs. the early-return `if`), the same reason LAYOUT_SLOT's coverage
// is checked by parsing rather than importing: Dashboard.js cannot be
// imported into this plain-Node suite.
for (const [label, url] of SECTION_WALKERS) {
check(`${label} renders both persistent banners before the dashboardComponent escape hatch`, () => {
  const ast = parseDashboardAst(url);

  let escapeHatchStart = null;
  walkAst(ast, node => {
    if (
      escapeHatchStart === null &&
      node.type === 'IfStatement' &&
      node.test?.type === 'MemberExpression' &&
      node.test.object?.type === 'Identifier' && node.test.object.name === 'device' &&
      node.test.property?.type === 'Identifier' && node.test.property.name === 'dashboardComponent'
    ) {
      escapeHatchStart = node.start;
    }
  });
  assert.ok(escapeHatchStart !== null,
    `${label} has no "if (device.dashboardComponent)" escape hatch — did it get renamed or restructured?`);

  for (const bannerName of ['ShareConfigBanner', 'FirmwareBanner']) {
    let bannerStart = null;
    walkAst(ast, node => {
      if (
        bannerStart === null &&
        node.type === 'JSXOpeningElement' &&
        node.name?.type === 'JSXIdentifier' && node.name.name === bannerName
      ) {
        bannerStart = node.start;
      }
    });
    assert.ok(bannerStart !== null, `${label} never renders <${bannerName}>`);
    assert.ok(bannerStart < escapeHatchStart,
      `<${bannerName}> is rendered after the dashboardComponent escape hatch — a device using ` +
      'that escape hatch would never see it');
  }
});
}

// The order promise ("official and Monster reproduce today's page order
// exactly") lived only in prose. Pinned against independent literals, raw
// strings rather than SECTION_IDS references, exactly like
// OFFICIAL_COMMANDS_PIN above — an edit to sections.js or to the device's
// own array cannot shrink what this pin checks.
const OFFICIAL_DASHBOARD_ORDER_PIN = [
  'connection', 'display', 'tune', 'controls', 'terminal', 'memory', 'propagation', 'audio', 'logbook',
];

check("official's dashboard order matches its own pinned literal", () => {
  const ids = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).dashboard.map(s => s.id);
  assert.deepEqual(ids, OFFICIAL_DASHBOARD_ORDER_PIN);
});

// Monster's own pin — today identical in content to official's, but
// deliberately not derived from OFFICIAL_DASHBOARD_ORDER_PIN above: the
// whole point of separate pins (see the commands-map pins) is that the two
// are free to diverge without either test noticing the other moved.
const MONSTER_DASHBOARD_ORDER_PIN = [
  'connection', 'display', 'tune', 'controls', 'terminal', 'memory', 'propagation', 'audio', 'logbook',
];

check("Monster's dashboard order matches its own pinned literal", () => {
  const ids = getDevice(DEVICE_IDS.ATS_MINI_MONSTER).dashboard.map(s => s.id);
  assert.deepEqual(ids, MONSTER_DASHBOARD_ORDER_PIN);
});

// Berndt's own pin — unlike official/Monster's identical two, this one is
// genuinely different content (no 'memory': Berndt's capabilities.memory is
// null, so its dashboard omits that section entirely — see
// AtsMiniBerndt.js's own header comment). Same independent-literal pattern:
// not derived from either pin above.
const BERNDT_DASHBOARD_ORDER_PIN = [
  'connection', 'display', 'tune', 'controls', 'terminal', 'propagation', 'audio', 'logbook',
];

check("Berndt's dashboard order matches its own pinned literal", () => {
  const ids = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).dashboard.map(s => s.id);
  assert.deepEqual(ids, BERNDT_DASHBOARD_ORDER_PIN);
});

// --- RTL-SDR: the first dashboardComponent (whole-page) device ---
//
// The stick is not a serial-line radio: no command vocabulary, no status
// frame, no radio-side slots, no serial port at all. These pins keep every
// one of those "none of that" answers honest, so an ATS-shaped consumer can
// never mistake the SDR profile for a radio it can command.

check('RTL-SDR is registered, switchable, and takes the dashboard hatch', () => {
  const ids = listDevices().map(p => p.id);
  assert.ok(ids.includes(DEVICE_IDS.RTL_SDR), 'rtlsdr missing from registry');
  const device = getDevice(DEVICE_IDS.RTL_SDR);
  assert.equal(device.id, 'rtlsdr');
  // The hatch key sectionRegistry.getDashboardComponent resolves — a string,
  // never a component import (devices stay plain-Node reachable).
  assert.equal(device.dashboardComponent, 'sdr');
  // Empty ON PURPOSE: sections declared here would never render behind the
  // hatch, so any entry is dead config, not a second dashboard.
  assert.deepEqual(device.dashboard, []);
  // An explicit switch must resolve to itself, never to the ATS fallback.
  assert.equal(resolveDeviceForSwitch(DEVICE_IDS.RTL_SDR)?.id, 'rtlsdr');
  // No serial port exists for this id.
  assert.equal(device.defaultBaudRate, null);
  assert.equal(device.commandGapMs, 0);
});

check('RTL-SDR answers every serial contract method with "none of that"', () => {
  const device = getDevice(DEVICE_IDS.RTL_SDR);
  assert.deepEqual(device.commands, {});
  assert.equal(device.supportsCommand('tune'), false);
  assert.equal(device.supportsCommand('toString'), false);
  assert.equal(device.buildCommand('tune'), null);
  assert.equal(device.buildTune(145500000, 'FM'), null);
  assert.equal(device.buildTune(145500000, null), null);
  assert.equal(device.buildMemoryWrite({ index: 1 }), null);
  assert.equal(device.classifyLine('238,10790,0,0,VHF,FM,10k,Auto,0,35,28,12,0,4.05,17'), null);
  assert.equal(device.parseStatusLine('238,10790,0,0,VHF,FM,10k,Auto,0,35,28,12,0,4.05,17'), null);
  assert.equal(device.parseMemoryLine('#01,VHF,145500000,FM'), null);
  assert.equal(device.createStatusAggregator(), null);
  assert.deepEqual(device.extraControls, []);
});

check('RTL-SDR capabilities keep every ATS-shaped consumer quiet', () => {
  const device = getDevice(DEVICE_IDS.RTL_SDR);
  const caps = device.resolveCapabilities(null);
  assert.equal(caps, device.resolveCapabilities(242), 'capabilities must not vary by version');
  assert.ok(Object.isFrozen(caps), 'capabilities must be frozen');
  // Null (not { slots, writable: false }) is the only shape that keeps the
  // ATS memory write UI unmounted — see AtsMiniBerndt.js.
  assert.equal(caps.memory, null);
  assert.equal(caps.theme, false);
  assert.equal(caps.spectrumScan, false);
  assert.equal(caps.fastTune, false);
  assert.equal(caps.burstCommands, false);
  assert.equal(caps.logToggle, false);
  assert.equal(caps.sleep, false);
  assert.equal(caps.calibration, false);
  assert.equal(caps.screenshot, null);
  // A distinct value: consumers compare against 'sparse' explicitly.
  assert.equal(caps.statusStream, 'none');
  assert.ok(!('seek' in caps), 'no seek key at all, like Berndt');
  assert.ok(!('directSet' in caps), 'no directSet key at all');
});

check('the SDR config section carries the Source panel vocabulary', () => {
  assert.ok(config.sdr, 'config.sdr is missing');
  assert.equal(typeof config.sdr.familyStorageKey, 'string');
  assert.equal(typeof config.sdr.pairedStorageKey, 'string');
  assert.notEqual(config.sdr.familyStorageKey, config.sdr.pairedStorageKey);
  assert.equal(config.sdr.familyDefault, 'ats');
  // The offered rate list, in Hz; the default is one of them.
  assert.ok(Array.isArray(config.sdr.sampleRates), 'sampleRates is not an array');
  assert.ok(config.sdr.sampleRates.includes(config.sdr.defaultSampleRate),
    'defaultSampleRate is not one of sampleRates');
  // 1.8 MS/s: measured stable on the real stick.
  assert.equal(config.sdr.defaultSampleRate, 1800000);
  assert.equal(config.sdr.unstableAbove, 2560000);
});

// --- Standing guard: DeviceControlContext.js must stay a STABLE context ---
//
// Twice a fast-changing value had to be pulled back OUT of this context
// after it crept in: a log mirroring status lines, then an audio-recording
// timer (see DeviceControlContext.js's own header comment on `terminal` and
// `recording` for the full story — both would force the context's `value`
// to a new identity multiple times a second, waking every zero-prop-memo'd
// consumer regardless of what it actually reads). Both incidents were only
// caught by a human reading the diff; the rule otherwise lives in prose.
//
// This mechanizes the NARROW slice of that rule that is actually checkable
// without a false-positive risk: it looks, in the exact hook files
// DeviceControlContext.js calls directly, for either historical incident's
// own mechanical shape —
//   1. `setInterval`/`requestAnimationFrame` whose callback calls one of
//      THAT SAME hook's own `useState` setters (the recording-timer shape:
//      useAudioRecording.js's 500 ms interval called
//      setRecordElapsedSec/setRecordBytes), or
//   2. an `eventBus.on('serialLog', …)` handler that calls one of that
//      hook's own setters (the log-mirror shape: deviceStatus already lives
//      in DeviceStatusContext, at the stream's own ~2 Hz rate, on purpose —
//      surfacing it again via a second setState here reintroduces exactly
//      the defect that value's own separation was for).
//
// Setters are resolved from each file's OWN `const [x, setX] = useState(...)`
// declarations, not name-matched by convention (`/^set[A-Z]/`) — a plain
// naming guess would also flag an unrelated ordinary function that happens
// to be named `setSomething` for reasons that have nothing to do with
// React state. A handler passed by reference (e.g. `eventBus.on('serialLog',
// probe)`, as useScreenshot.js's own legitimate probe does) is resolved to
// its declaration in the same file before its body is checked — this is why
// that probe (which touches only a local closure variable, never a setter)
// passes: subscribing to 'serialLog' itself is not the violation, surfacing
// it through a setState is.
//
// Deliberately NOT flagged, and correctly so — read this before extending
// the check: an ordinary `useState` setter called directly inside a
// `eventBus.on('screenshotProgress', …)`/`'memorySlot'`/other DOMAIN event
// handler, or inside a plain callback with no timer/rAF/serialLog
// involved. That is the "accepted trade" left
// alone on purpose (screenshot/tuning/memory/share all churn during their
// OWN bounded, user-initiated operations — see DeviceControlContext.js's
// header comment) — WireDecoder's screenshotMode gate even makes that
// churn and the 2 Hz status stream mutually exclusive by construction, so
// it cannot degrade into the continuous, whole-session-scale churn the two
// historical incidents actually were.
//
// KNOWN LIMIT, stated rather than hidden: this scans each listed file's OWN
// source text, not the transitive graph of hooks it calls. A hook that
// reintroduces one of these two shapes by CALLING an already-tainted
// third-party/sibling hook (composition), rather than writing the
// setInterval/eventBus.on itself, would not be caught here — the same
// reason this suite cannot import Dashboard.js/sectionRegistry.js and walks
// their text instead applies here too, just one level removed: a general
// import-following analysis would need to tell a real React state setter
// apart from an unrelated `setXxx`-named export reached transitively
// through this codebase's many utility modules, which is a substantially
// larger, more error-prone undertaking than this repo's plain-Node,
// no-framework test style is set up for. Direct edits to these hook files —
// which is how both historical incidents actually happened — are what this
// catches.
const CONTEXT_HOOK_FILES = [
  'src/hooks/useSerial.js',
  'src/hooks/useToast.js',
  'src/hooks/useScreenshot.js',
  'src/hooks/useMemorySlots.js',
  'src/hooks/useTuning.js',
  'src/hooks/useAudio.js',
  'src/hooks/useDocumentPip.js',
  'src/hooks/useShareConfig.js',
];

/**
 * Every `useState` setter this file's own top-level source declares, by
 * name — resolved from real `const [x, setX] = useState(...)`
 * destructuring, not guessed from a `set[A-Z]` naming convention.
 * @param {import('acorn').Node} ast
 * @returns {Set<string>}
 */
function extractUseStateSetters(ast) {
  const setters = new Set();
  walkAst(ast, node => {
    if (
      node.type === 'VariableDeclarator' &&
      node.id?.type === 'ArrayPattern' &&
      node.id.elements?.length === 2 &&
      node.id.elements[1]?.type === 'Identifier' &&
      node.init?.type === 'CallExpression' &&
      ((node.init.callee.type === 'Identifier' && node.init.callee.name === 'useState') ||
        (node.init.callee.type === 'MemberExpression' && node.init.callee.property?.name === 'useState'))
    ) {
      setters.add(node.id.elements[1].name);
    }
  });
  return setters;
}

/**
 * Maps every top-level-reachable named function in the file (`const f = ()
 * => {}` / `const f = function () {}` / `function f() {}`) to its body, so
 * an `eventBus.on('serialLog', probe)` passed BY REFERENCE can be resolved
 * to the same body an inline arrow would have given directly.
 * @param {import('acorn').Node} ast
 * @returns {Map<string, import('acorn').Node>}
 */
function buildFunctionBodyMap(ast) {
  const map = new Map();
  walkAst(ast, node => {
    if (
      node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' &&
      (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression')
    ) {
      map.set(node.id.name, node.init.body);
    }
    if (node.type === 'FunctionDeclaration' && node.id?.type === 'Identifier') {
      map.set(node.id.name, node.body);
    }
  });
  return map;
}

// Resolves a callback argument (inline function OR a by-reference
// Identifier) to the function body to actually inspect.
function resolveCallbackBody(argNode, functionBodyMap) {
  if (!argNode) return null;
  if (argNode.type === 'ArrowFunctionExpression' || argNode.type === 'FunctionExpression') return argNode.body;
  if (argNode.type === 'Identifier') return functionBodyMap.get(argNode.name) ?? null;
  return null;
}

function bodyCallsAnySetter(bodyNode, setters) {
  if (!bodyNode || setters.size === 0) return false;
  let found = false;
  walkAst(bodyNode, node => {
    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && setters.has(node.callee.name)) {
      found = true;
    }
  });
  return found;
}

check('no hook feeding DeviceControlContext ties a timer/rAF/status-frame subscription to one of its own state setters', () => {
  for (const rel of CONTEXT_HOOK_FILES) {
    const source = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    const setters = extractUseStateSetters(ast);
    const functionBodyMap = buildFunctionBodyMap(ast);

    walkAst(ast, node => {
      if (node.type !== 'CallExpression') return;

      if (
        node.callee?.type === 'Identifier' &&
        (node.callee.name === 'setInterval' || node.callee.name === 'requestAnimationFrame')
      ) {
        const body = resolveCallbackBody(node.arguments[0], functionBodyMap);
        assert.equal(bodyCallsAnySetter(body, setters), false,
          `${rel}: a ${node.callee.name} callback calls one of this hook's own useState setters — a ` +
          'value ticking on a timer/frame does not belong in the context billed as stable (see ' +
          'DeviceControlContext.js\'s own header comment on why useAudioRecording lives outside it)');
      }

      if (
        node.callee?.type === 'MemberExpression' &&
        node.callee.object?.type === 'Identifier' && node.callee.object.name === 'eventBus' &&
        node.callee.property?.type === 'Identifier' && node.callee.property.name === 'on' &&
        node.arguments[0]?.type === 'Literal' && node.arguments[0].value === 'serialLog'
      ) {
        const body = resolveCallbackBody(node.arguments[1], functionBodyMap);
        assert.equal(bodyCallsAnySetter(body, setters), false,
          `${rel}: a 'serialLog' handler calls one of this hook's own useState setters — deviceStatus ` +
          'already lives in DeviceStatusContext at the stream\'s own rate; mirroring it into a ' +
          'DeviceControlContext-feeding hook\'s own state reintroduces the exact defect that value\'s ' +
          'own separation fixed');
      }
    });
  }
});

// ---------------------------------------------------------------------
// The Berndt lean: four verified tokens, one line terminator, one write
// pacer. Everything below pins a fact verified on a real radio or a refusal
// that keeps an INFERRED byte off the wire. A firmware with no default
// branch answers a wrong guess with silence, so absence of an error is
// never evidence here — only these assertions are.
// ---------------------------------------------------------------------

// --- buildCommand: the terminator, applied in exactly one place ---

check('buildCommand survives a spread copy, like every other contract method', () => {
  for (const device of listDevices()) {
    const spread = { ...device };
    assert.equal(typeof spread.buildCommand, 'function', `${device.id}.buildCommand did not survive a spread`);
  }
  // And answers from the COPY's own map, not the original's — the same
  // property the bind-free contract copy exists to preserve.
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const spread = { ...berndt, commands: Object.freeze({ onlyOnTheCopy: 'Z' }) };
  assert.equal(spread.buildCommand('onlyOnTheCopy'), 'Z\n');
  assert.equal(spread.buildCommand('outputToggle'), null);
});

// GOLDEN, byte for byte. Official and Monster declare terminator '' so
// their bytes are provably unchanged; Berndt's console reads a whole line
// before comparing it, so a bare character is never dispatched at all.
check('buildCommand emits exactly one character on official and Monster, and a terminated line on Berndt', () => {
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).buildCommand('toggleLog'), 't');
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_MONSTER).buildCommand('toggleLog'), 't');
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).buildCommand('outputToggle'), '3\n');
});

// The unknown-command answer is null — never the string 'undefined' (what
// `undefined + terminator` would produce) and never a bare terminator.
check('buildCommand answers null for a name the device does not have', () => {
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(berndt.buildCommand('nextBand'), null);
  assert.notEqual(berndt.buildCommand('nextBand'), 'undefined');
  assert.notEqual(berndt.buildCommand('nextBand'), '\n');
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).buildCommand('noSuchCommand'), null);
});

// A stray CR is the one byte that breaks every exact-match comparison in
// this firmware's token ladder, and the ladder has no default branch to
// report it.
check('no Berndt outbound payload carries a CR, and every named command ends in LF', () => {
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  for (const name of Object.keys(berndt.commands)) {
    const payload = berndt.buildCommand(name);
    assert.equal(typeof payload, 'string', `${name} must build a payload`);
    assert.equal(payload.includes('\r'), false, `${name} put a CR on the wire`);
    assert.ok(payload.endsWith('\n'), `${name} must end in the line terminator`);
  }
  for (const mode of ['FM', 'AM', 'LSB', 'USB', 'CW', null]) {
    for (const freqHz of [98500000, 7200000, 27230000]) {
      assert.equal(berndt.buildTune(freqHz, mode), null, `buildTune(${freqHz}, ${mode}) must refuse`);
    }
  }
});

// --- The shrunk map, written out by name ---

// Every command name the profile used to carry and no longer does. Written
// out here, not derived from anything, so a future "restore the controls"
// commit has to delete these names on purpose rather than silently widen
// the map. Each of these characters means something else on this firmware:
// 't', 'e' and 'o' are tokens whose effects are unknown;
// 'D' is a date setter and 'R' writes into a volatile encoder-step int32.
const BERNDT_REMOVED_COMMAND_NAMES = [
  'left', 'right', 'ok',
  'volumeUp', 'volumeDown',
  'nextBand', 'previousBand',
  'nextMode', 'previousMode',
  'nextStep', 'previousStep',
  'nextBandwidth', 'previousBandwidth',
  'agcUp', 'agcDown',
  'backlightUp', 'backlightDown',
  'toggleLog',
  'seekUp', 'seekDown',
  'autoMuteUp', 'autoMuteDown',
  'batteryToggle',
  'etm', 'bfo',
  'listOptions',
];

check('every command name the Berndt profile dropped is absent, not present-and-disabled', () => {
  assert.equal(BERNDT_REMOVED_COMMAND_NAMES.length, 26);
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  for (const name of BERNDT_REMOVED_COMMAND_NAMES) {
    assert.equal(berndt.supportsCommand(name), false, `${name} is back in the Berndt map`);
    assert.equal(name in berndt.commands, false, `${name} is present (a disabled button still ships the mapping)`);
    assert.equal(berndt.buildCommand(name), null);
  }
});

// The map is derived from the verified-token set BY HAND — deliberately
// not generated from it — so this is the check that the hand stayed
// honest: no character ships whose behaviour that set does not establish.
check('every character Berndt ships has a verified-token entry behind it', () => {
  for (const [name, char] of Object.entries(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).commands)) {
    assert.ok(char in BERNDT_VERIFIED_TOKENS,
      `${name} ships ${char}, which no entry in BERNDT_VERIFIED_TOKENS accounts for`);
  }
});

// The single letters are exactly what escapes through the keyboard, WebMCP
// and engine paths, so the map holds none of them at all.
check("Berndt's command map contains no ASCII letter", () => {
  for (const [name, char] of Object.entries(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).commands)) {
    assert.equal(/[A-Za-z]/.test(char), false, `${name} ships the letter ${char}`);
  }
});

// --- Capability shape ---

check('Berndt declares the exact capability shape the lean commits to', () => {
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const capabilities = berndt.capabilities;
  assert.equal(capabilities.memory, null);
  assert.equal('seek' in capabilities, false);
  assert.equal(capabilities.logToggle, false);
  assert.equal(capabilities.burstCommands, false);
  assert.equal(capabilities.fastTune, false);
  assert.equal(capabilities.screenshotDisablesLog, false);
  assert.equal(berndt.commandGapMs, 5200);
  assert.equal(berndt.terminator, '\n');
  assert.equal(berndt.defaultBaudRate, config.serial.defaultBaudRate);
  // The dump's own key, separate from `memory` precisely so "decodable"
  // and "writable" cannot be confused: `decoded: true` is an
  // fact about the firmware, `writable: false` is the
  // standing refusal, and `memory` stays null above because that is the
  // key every write path in the app actually reads.
  assert.deepEqual({ ...capabilities.memoryDump },
    { slots: 64, header: '9999', format: 'berndt-csv5', decoded: true, writable: false, bands: 21, modes: 4 });
  assertDeepFrozen(capabilities, 'berndt capabilities');
  // resolveCapabilities() takes no build argument — the observed build is
  // displayed, never a capability dimension.
  assert.equal(berndt.resolveCapabilities(), berndt.resolveCapabilities(238));
  assert.deepEqual(berndt.resolveCapabilities(238), capabilities);
});

// Official and Monster declare their side of the same two invariants
// explicitly, which is what makes "their bytes are unchanged" an assertion
// rather than a reading of the diff.
check('official and Monster declare an empty terminator, no pacing, and a log toggle that disables on capture', () => {
  for (const id of [DEVICE_IDS.ATS_MINI_OFFICIAL, DEVICE_IDS.ATS_MINI_MONSTER]) {
    const device = getDevice(id);
    assert.equal(device.terminator, '', `${id} must append nothing to a named command`);
    assert.equal(device.commandGapMs, 0, `${id} must not be paced`);
    assert.equal(device.capabilities.screenshotDisablesLog, true);
  }
});

// --- The build banner: observed, displayed, never a capability ---

check('parseBerndtBuild resolves both banners, single- or space-padded', () => {
  assert.equal(parseBerndtBuild('Jul 29 2026'), BERNDT_BUILDS.SSTV_2026_07_29);
  assert.equal(parseBerndtBuild('Sep  2 2026'), BERNDT_BUILDS.BLE_2026_09_02);
  // C's __DATE__ space-pads a single-digit day; a transcription that
  // collapsed the pair must still resolve to the same build.
  assert.equal(parseBerndtBuild('Sep 2 2026'), BERNDT_BUILDS.BLE_2026_09_02);
});

check('parseBerndtBuild finds the banner inside a longer boot line', () => {
  assert.equal(parseBerndtBuild('PocketSI4735 DualCoreDecoder  Sep  2 2026  21:14:07'),
    BERNDT_BUILDS.BLE_2026_09_02);
  assert.equal(parseBerndtBuild('build Jul 29 2026 at boot'), BERNDT_BUILDS.SSTV_2026_07_29);
});

check('an unrecognised date is null, never the BLE build', () => {
  for (const line of ['Aug 14 2026', 'Sep 12 2026', 'not a date at all', '', null, undefined]) {
    assert.equal(parseBerndtBuild(line), null, `${line} resolved to a build`);
  }
});

// --- The aggregator's two new fields ---

check('a boot banner sets build without clobbering radioText', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  agg.ingest('BBC World Service');
  agg.ingest('PocketSI4735 DualCoreDecoder  Sep  2 2026  21:14:07');
  const s = agg.snapshot();
  assert.equal(s.build, BERNDT_BUILDS.BLE_2026_09_02);
  assert.equal(s.radioText, 'BBC World Service', 'the banner fell through to the RadioText branch');
});

// The '3' echo is matched on the WHOLE line: RadioText is free text and can
// contain either word, so a contains-match would report the radio's output
// state from a station's text.
check("an on/off echo sets outputEnabled and does not fall through to RadioText", () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  agg.ingest('on');
  assert.equal(agg.snapshot().outputEnabled, true);
  assert.equal(agg.snapshot().radioText, null);
  agg.ingest('off');
  assert.equal(agg.snapshot().outputEnabled, false);
  // A station's text that merely CONTAINS the word is RadioText, not an echo.
  agg.ingest('Radio One is on the air');
  assert.equal(agg.snapshot().outputEnabled, false, 'a contains-match would have flipped this');
  assert.equal(agg.snapshot().radioText, 'Radio One is on the air');
});

check('build and outputEnabled start null and an RSSI/SNR pair still parses beside them', () => {
  const agg = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).createStatusAggregator();
  const initial = agg.snapshot();
  assert.equal(initial.build, null, 'null build — the app usually connects long after the banner printed');
  assert.equal(initial.outputEnabled, null);
  agg.ingest('28\t12');
  assert.equal(agg.snapshot().rssi, 28);
  assert.equal(agg.snapshot().snr, 12);
  assert.notEqual(agg.snapshot(), agg.snapshot(), 'snapshot() must hand out a fresh object each call');
});

// --- The shared memory-row regex ---

check('the detector and berndtBuild agree on the memory-row shape, because there is one definition', () => {
  assert.ok(BERNDT_MEMORY_ROW_RE.test('09,05195,19,2,-977'));
  assert.ok(BERNDT_MEMORY_ROW_RE.test('01,09510,0,0,70'));
  assert.equal(BERNDT_MEMORY_ROW_RE.test(OFFICIAL_LINE), false);
  assert.equal(BERNDT_MEMORY_ROW_RE.test('#01,VHF,145500000,FM'), false);
  const code = fs.readFileSync(new URL('../src/services/FirmwareDetector.js', import.meta.url), 'utf8');
  assert.match(code, /import \{[^}]*BERNDT_MEMORY_ROW_RE[^}]*\} from/,
    'FirmwareDetector must import the shared row regex, not keep a second copy of the same shape');
});

// The detector's own decisions must be unchanged by that switch — the two
// fingerprint paths, re-run against the same lines.
check('a memory-dump row and an RSSI/SNR pair are both still Berndt fingerprints', () => {
  for (const line of ['09,05195,19,2,-977', '28\t12']) {
    const detector = createFirmwareDetector();
    detector.tick(AMBIGUITY_TIMEOUT_MS + 1);
    const decision = detector.ingestLine(line);
    assert.equal(decision?.type, 'ask', `${JSON.stringify(line)} stopped being a fingerprint`);
    assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  }
});

// --- The forbidden tokens ---

check('no Berndt command equals or starts with a forbidden token', () => {
  const values = Object.values(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).commands);
  for (const token of BERNDT_FORBIDDEN_TOKENS) {
    for (const value of values) {
      assert.equal(value === token || value.startsWith(token), false,
        `a shipped command (${value}) collides with the forbidden token ${JSON.stringify(token)}`);
    }
  }
});

// ProtocolProbe.js is a 'use client' component with no path into this
// plain-Node suite, but its guard is a pure, dependency-free function — so
// the REAL one is lifted out of the source and executed here, rather than
// re-implemented (a copy would pass while the shipped matcher rotted).
function loadProtocolProbeGuard() {
  const code = fs.readFileSync(new URL('../src/components/ProtocolProbe/ProtocolProbe.js', import.meta.url), 'utf8');
  const match = code.match(/function findForbiddenToken\(payload, tokens\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'ProtocolProbe.js no longer declares findForbiddenToken(payload, tokens)');
  return new Function(`${match[0]}; return findForbiddenToken;`)();
}

check("ProtocolProbe's guard refuses every forbidden token, exact and prefixed", () => {
  const findForbiddenToken = loadProtocolProbeGuard();
  for (const token of BERNDT_FORBIDDEN_TOKENS) {
    assert.equal(findForbiddenToken(token, BERNDT_FORBIDDEN_TOKENS), token,
      `${JSON.stringify(token)} passed the guard as an exact payload`);
    // On a line-oriented console `erase` and `erase 3` reach the same
    // handler, and the four space-suffixed entries exist precisely because
    // their argument form is what makes them destructive.
    assert.equal(findForbiddenToken(`${token}3`, BERNDT_FORBIDDEN_TOKENS), token,
      `${JSON.stringify(token)} passed the guard with an argument appended`);
  }
  assert.equal(findForbiddenToken('1', BERNDT_FORBIDDEN_TOKENS), null, 'a verified token must still be allowed');
  assert.equal(findForbiddenToken('?', BERNDT_FORBIDDEN_TOKENS), null);
});

check('ProtocolProbe guards its single-shot, manual and sweep writes alike', () => {
  const code = fs.readFileSync(new URL('../src/components/ProtocolProbe/ProtocolProbe.js', import.meta.url), 'utf8');
  const stripped = stripComments(code);
  const guards = stripped.match(/findForbiddenToken\(/g) || [];
  assert.ok(guards.length >= 3,
    `every write path must consult the guard — found ${guards.length} call sites`);
  assert.match(stripped, /berndt:\s*BERNDT_FORBIDDEN_TOKENS/,
    'the Berndt profile must map to the shared forbidden-token list');
});

// --- The write pacer's arithmetic ---

// A ticket dispenser, not a "has enough time passed?" check: two doors
// (sendCommand through the shared queue, writeRaw straight through) may
// both be inside their own await, and a since-check would clear both to
// send inside one window with one of them silently dropped.
// The companion to the check below: an unpaced stretch legitimately stamps
// nothing, but a gap that RISES from zero must not hand its first write an
// open window. The radio gates on what it received, not on which profile the
// app had active while sending it — so a positively-identified official radio
// later overridden to a paced firmware is the one case where unpaced history
// matters.
// The label in the connection panel was the last place the app named a
// firmware it had not established (now the status bar's connection menu,
// and the header's device switch through useDeviceSummary): it renders on `connected` alone, and the active
// profile defaults to official, so a Monster radio with dead PSRAM and a
// Berndt radio both read "Firmware: Official (esp32-si4732/ats-mini)" during
// hardware testing — on screen, next to a banner saying the firmware could
// not be told. It misled the person reading it.
check('the connection panel names a firmware only once one is established', () => {
  const panel = fs.readFileSync(
    new URL('../src/features/controller/StatusBar/ConnectionMenu.js', import.meta.url), 'utf8');
  assert.match(panel, /detection\.identityConfirmed/,
    'the label must gate on an established identity, not on `connected`');
  assert.match(panel, /identityConfirmed[\s\S]{0,200}firmwareLabelUnconfirmed/,
    'the unconfirmed branch must use its own message, not the asserting one');
  const summary = stripComments(fs.readFileSync(
    new URL('../src/shell/useDeviceSummary.js', import.meta.url), 'utf8'));
  assert.match(summary, /identity\.identityConfirmed/,
    'the header names a firmware only once detection has established it');

  const hook = fs.readFileSync(
    new URL('../src/hooks/useFirmwareDetection.js', import.meta.url), 'utf8');
  assert.match(hook, /identityConfirmed:\s*status === DETECTOR_STATUS\.CONFIRMED/,
    'identityConfirmed must mean CONFIRMED, not merely "a profile is active"');

  for (const locale of ['en', 'pl', 'de', 'it']) {
    const messages = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/ConnectionPanel.json`, import.meta.url), 'utf8'));
    assert.ok(messages.firmwareLabelUnconfirmed,
      `${locale}: no unconfirmed-identity label`);
    assert.match(messages.firmwareLabelUnconfirmed, /\{name\}/,
      `${locale}: the unconfirmed label must still name the profile in use`);
    assert.notEqual(messages.firmwareLabelUnconfirmed, messages.firmwareLabel,
      `${locale}: the two labels must say different things`);
  }
});

check('a gap rising from zero seeds the pacer, so the first paced write waits', () => {
  const pacer = createWritePacer();
  assert.equal(pacer.reserveSlot(0, 0), 0, 'unpaced writes still cost nothing');
  pacer.seed(1000);
  assert.equal(pacer.reserveSlot(1000, 5200), 5200,
    'the first write after the gap rises must wait a full gap, not go out immediately');
  assert.equal(pacer.reserveSlot(1000, 5200), 10400, 'and the one behind it queues after that');
});

check('seeding is what the transports do when the effective gap rises from zero', () => {
  const src = fs.readFileSync(
    new URL('../src/services/transports/UsbSerialTransport.js', import.meta.url), 'utf8');
  const ble = fs.readFileSync(
    new URL('../src/services/transports/BleTransport.js', import.meta.url), 'utf8');
  for (const [name, text] of [['usb', src], ['ble', ble]]) {
    assert.match(text, /_seedPacerIfNowPaced/, `${name}: no seed-on-rise hook`);
    // The body, not just the name: a hook that is called but seeds nothing
    // passes every structural check while the defect is fully present.
    assert.match(text, /_seedPacerIfNowPaced\(prevGapMs\)\s*\{[\s\S]{0,240}_pacer\.seed\(/,
      `${name}: the seed-on-rise hook never calls _pacer.seed`);
    assert.match(text, /setProfile\([\s\S]{0,200}_seedPacerIfNowPaced/,
      `${name}: a profile change must re-check the pace`);
    assert.match(text, /setPacingFloorMs\([\s\S]{0,240}_seedPacerIfNowPaced/,
      `${name}: a floor change must re-check the pace`);
  }
});

check('a gapless profile pays nothing and never stamps the clock', () => {
  const pacer = createWritePacer();
  assert.equal(pacer.reserveSlot(0, 0), 0);
  assert.equal(pacer.reserveSlot(1, 0), 0);
  assert.equal(pacer.reserveSlot(2, 0), 0);
  // If any of those had stamped, this first paced reservation would have to
  // wait out a window that never existed.
  assert.equal(pacer.reserveSlot(3, 5200), 0, 'a gapless reservation must not stamp the schedule');
});

check('three reservations inside one window serialise onto their own slots', () => {
  const pacer = createWritePacer();
  assert.equal(pacer.reserveSlot(0, 5200), 0);
  assert.equal(pacer.reserveSlot(0, 5200), 5200);
  assert.equal(pacer.reserveSlot(0, 5200), 10400);
});

check('a reservation after a long idle waits for nothing', () => {
  const pacer = createWritePacer();
  assert.equal(pacer.reserveSlot(0, 5200), 0);
  assert.equal(pacer.reserveSlot(60000, 5200), 0);
  // And the schedule continues from THAT write, not from the stale one.
  assert.equal(pacer.reserveSlot(60000, 5200), 5200);
});

check('the third concurrent waiter exceeds the depth cap', () => {
  const pacer = createWritePacer();
  assert.equal(PACED_MAX_PENDING, 2);
  assert.ok(pacer.reserve() <= PACED_MAX_PENDING);
  assert.ok(pacer.reserve() <= PACED_MAX_PENDING);
  assert.ok(pacer.reserve() > PACED_MAX_PENDING, 'a third pending write must be refused, not queued into a 40 s backlog');
  pacer.release();
  pacer.release();
  pacer.release();
  assert.equal(pacer.pendingCount, 0);
  pacer.reset();
  assert.equal(pacer.reserveSlot(0, 5200), 0, 'reset() must forget a schedule that belongs to a radio no longer there');
});

check('both transports reset the pacer beside the command queue on disconnect', () => {
  for (const rel of ['UsbSerialTransport', 'BleTransport']) {
    const code = stripComments(fs.readFileSync(
      new URL(`../src/services/transports/${rel}.js`, import.meta.url), 'utf8'));
    assert.match(code, /commandQueue\.clear\(\);\s*\n\s*this\._pacer\.reset\(\);/,
      `${rel}.js must reset the pacer where it already clears the command queue`);
  }
});

// --- The depth cap must be reachable where the bursts actually arrive ---

// The cap once sat INSIDE commandQueue.enqueue, which runs one task at a
// time — so it never saw more than one waiter while the real backlog piled
// up behind it, uncapped and cancellable only by disconnecting. Six clicks
// bought 31 s of writes with no refusal. Driven through the REAL transport
// and the REAL shared queue, because that combination is exactly what hid
// the defect from a pacer-only test.
function makePacedDevice(commandGapMs) {
  return new Device({
    id: 'test-paced',
    label: 'Paced test device',
    commands: { ping: 'p' },
    terminator: '',
    commandGapMs,
  });
}

await checkAsync('a burst of named commands is capped before the shared queue, not inside it', async () => {
  const transport = new UsbSerialTransport();
  const writes = [];
  transport._writer = makeDuckWriter(writes);
  transport.setProfile(makePacedDevice(30));

  // Four clicks in a row — issued without awaiting, exactly as the button,
  // keyboard and WebMCP paths issue them.
  const outcomes = await Promise.all([0, 1, 2, 3].map(() => transport.sendCommand('ping')));

  assert.deepEqual(outcomes, [true, true, false, false],
    'the third and fourth writes must be refused, not queued behind the first two');
  assert.deepEqual(writes, ['p', 'p'], 'exactly PACED_MAX_PENDING writes may reach the wire');
  assert.equal(transport._pacer.pendingCount, 0, 'every reservation must be released, refusals included');
});

await checkAsync('an unpaced profile is untouched by the cap — every command still goes out', async () => {
  const transport = new UsbSerialTransport();
  const writes = [];
  transport._writer = makeDuckWriter(writes);
  transport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));

  const outcomes = await Promise.all([0, 1, 2, 3].map(() => transport.sendCommand('toggleLog')));
  assert.deepEqual(outcomes, [true, true, true, true]);
  assert.deepEqual(writes, ['t', 't', 't', 't'],
    'a device with no declared gap must keep its exact existing behaviour');
});

// --- A refused write must not look like a completed one ---

// _paced used to release() and return undefined on refusal, so writeRaw
// resolved normally and ProtocolProbe — whose whole purpose is an accurate
// record of what left the wire — counted refused writes as sent.
await checkAsync('writeRaw throws an identifiable refusal instead of resolving', async () => {
  for (const transport of [new UsbSerialTransport(), new BleTransport()]) {
    const writes = [];
    if (transport instanceof BleTransport) transport.rxCh = makeDuckRxCharacteristic(writes);
    else transport._writer = makeDuckWriter(writes);
    transport.setProfile(makePacedDevice(40));

    const first = transport.writeRaw('a');
    const second = transport.writeRaw('b');
    await assert.rejects(
      transport.writeRaw('c'),
      err => isPacedRefusal(err) && typeof err.message === 'string' && err.message.length > 0,
      'a third concurrent raw write must reject, and say so in a way a caller can test',
    );
    await Promise.all([first, second]);
    assert.deepEqual(writes, ['a', 'b'], 'the refused byte must never reach the wire');
  }
});

await checkAsync('an unpaced writeRaw never rejects, however many are in flight', async () => {
  const transport = new UsbSerialTransport();
  const writes = [];
  transport._writer = makeDuckWriter(writes);
  transport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
  await Promise.all(['a', 'b', 'c', 'd'].map(char => transport.writeRaw(char)));
  assert.deepEqual(writes, ['a', 'b', 'c', 'd']);
});

check('ProtocolProbe tells a gate refusal apart from a real failure', () => {
  const code = stripComments(fs.readFileSync(
    new URL('../src/components/ProtocolProbe/ProtocolProbe.js', import.meta.url), 'utf8'));
  assert.match(code, /isPacedRefusal\(err\)/,
    'the sweep must test for a gate refusal rather than counting the write as sent');
  assert.match(code, /refusedCount\+\+/, 'a refused write must be counted separately from a sent one');
  // The 'tx' transcript line belongs AFTER the write resolves: a line
  // written before it records an attempt as a send.
  assert.match(code, /await serialService\.writeRaw\(payload[^;]*\);\s*\n\s*pushSessionLine\('tx', payload\);/,
    "the 'tx' line must be written only once the byte has actually left");
});

// --- The sweep payload ---

// 'R'/'r' write -1/+1 straight into the volatile encoder-step int32 on the
// Berndt BLE image, and the sweep bursts its payload up to 100 times per
// gap across six gaps. The list and the payload are checked together: each
// alone was green while a hundred raw encoder steps stayed reachable.
function loadSweepPayload() {
  const code = fs.readFileSync(
    new URL('../src/components/ProtocolProbe/ProtocolProbe.js', import.meta.url), 'utf8');
  const match = code.match(/const SWEEP_PAYLOAD = '((?:[^'\\]|\\.)*)';/);
  assert.ok(match, 'ProtocolProbe.js no longer declares a single SWEEP_PAYLOAD constant');
  return match[1];
}

check('the encoder-step characters are forbidden on Berndt, argument forms included', () => {
  const findForbiddenToken = loadProtocolProbeGuard();
  for (const payload of ['R', 'r', 'R5', 'r-1', 'ram']) {
    assert.ok(findForbiddenToken(payload, BERNDT_FORBIDDEN_TOKENS) !== null,
      `${JSON.stringify(payload)} injects raw rotary-encoder steps and must never reach the wire`);
  }
  // Order matters for the MESSAGE only: a longer entry must still name
  // itself rather than being swallowed by the single letter.
  assert.equal(findForbiddenToken('remove foo', BERNDT_FORBIDDEN_TOKENS), 'remove ');
  assert.equal(findForbiddenToken('rename a b', BERNDT_FORBIDDEN_TOKENS), 'rename ');
});

check('the sweep payload is a read, and the panel does not claim more than that', () => {
  const payload = loadSweepPayload();
  const findForbiddenToken = loadProtocolProbeGuard();
  assert.notEqual(payload, 'R', "the sweep must not burst the encoder-step character");
  assert.equal(findForbiddenToken(payload, BERNDT_FORBIDDEN_TOKENS), null,
    'the sweep payload must pass the firmware guard it is checked against');
  // Not merely "not currently listed": the burst byte has to be one the
  // project already accepts on an undecided wire. That is the detector
  // probe, and nothing else.
  assert.equal(payload, '?', 'the only byte this project puts on an unidentified wire is the detector probe');

  // AND the stated reason has to be true. The BLE test build DOES answer
  // '?' — it prints the '400,%u' status line, the literal that
  // identified the bench radio as the OTHER build. "No dispatch maps it" was false in source and in
  // the shipped copy alike, which is worse than the wrong payload: a false
  // safety argument survives the next edit.
  const raw = fs.readFileSync(
    new URL('../src/components/ProtocolProbe/ProtocolProbe.js', import.meta.url), 'utf8');
  assert.equal(/no dispatch on either Berndt build maps it/.test(raw), false,
    "targetBLEtest's dispatch does map '?' — do not restate that claim");
  for (const locale of ['en', 'pl', 'de', 'it']) {
    const messages = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/ProtocolProbe.json`, import.meta.url), 'utf8'));
    assert.equal(/no firmware dispatch maps/.test(messages.sweep.description), false,
      `${locale}: the sweep copy must not repeat the unmapped claim`);
    // Locale-specific term, not the English word: the claim being pinned is
    // that the copy says what the burst IS, in the language it ships in.
    const burstTerm = { en: /status/, pl: /statusu/, de: /Status/, it: /stato/ }[locale];
    assert.match(messages.sweep.description, burstTerm,
      `${locale}: the copy must say what the burst actually is — a run of status-line requests`);
  }

  // The before/after readings and the burst must stay the same byte, which
  // is the whole basis for reading them as one measurement.
  const readbacks = raw.match(/sendAndCapture\('([^']*)'\)/g) || [];
  assert.ok(readbacks.length >= 2, 'the sweep no longer takes a before and an after reading');
  for (const call of readbacks) {
    assert.equal(call, `sendAndCapture('${payload}')`,
      'a reading that sends a different byte than the burst measures a different dispatch');
  }
});

// --- Nothing is written automatically to a paced device ---

check('a declared command gap refuses every unprompted write', () => {
  assert.equal(allowsUnpromptedWrite(0), true);
  assert.equal(allowsUnpromptedWrite(null), true);
  assert.equal(allowsUnpromptedWrite(undefined), true);
  assert.equal(allowsUnpromptedWrite(5200), false);
  // The real registered devices, so this cannot pass on invented numbers.
  assert.equal(allowsUnpromptedWrite(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).commandGapMs), false,
    "Berndt's first window belongs to the user's first click");
  assert.equal(allowsUnpromptedWrite(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).commandGapMs), true);
});

const { unpromptedWriteGapMs, UNIDENTIFIED_COMMAND_GAP_MS } =
  await import('../src/hooks/useConnectionBootstrap.js');

check('the connect-time memory dump sits behind that gate', () => {
  const code = stripComments(fs.readFileSync(
    new URL('../src/hooks/useConnectionBootstrap.js', import.meta.url), 'utf8'));
  assert.match(
    code,
    /if \(allowsUnpromptedWrite\(gapMs\)\) \{[^}]*\bawait serialService\.sendCommand\('showMemorySlots'\);/,
    'the bootstrap must not write to a paced device at all — the connect-time dump needs the gate',
  );
  // And the gate must be fed the gap that ACTUALLY applies, never the
  // active profile's read straight off the service — see the next check.
  assert.equal(/allowsUnpromptedWrite\(serialService\.profile/.test(code), false,
    "the active profile is official's 0 for the whole detection window; that read gates nothing");
});

// THE CASE THE GATE EXISTED FOR AND NEVER SAW. Berndt is the only paced
// device and is never auto-selected, so a radio that really is Berndt is
// unidentified for the entire detection window — exactly the window the
// bootstrap writes in. Reading the ACTIVE profile's gap there always read
// official's 0.
check('an unidentified radio is paced like the most restrictive firmware there is', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  // Derived from the registry, so registering another paced device raises it.
  assert.equal(UNIDENTIFIED_COMMAND_GAP_MS, berndt.commandGapMs,
    'the unidentified gap must be the longest any registered firmware declares');

  // The active profile during detection, in every case below, is official.
  const active = { officialProfileId: official.id, activeGapMs: official.commandGapMs,
    unidentifiedGapMs: UNIDENTIFIED_COMMAND_GAP_MS };

  for (const detectorStatus of [DETECTOR_STATUS.UNKNOWN, DETECTOR_STATUS.AMBIGUOUS, undefined, null]) {
    assert.equal(allowsUnpromptedWrite(unpromptedWriteGapMs({ ...active, detectorStatus })), false,
      `identity is not decided at ${detectorStatus} — nothing unprompted may go out yet`);
  }
  // The reported defect, exactly: a candidate pointing AWAY from the active
  // profile used to write anyway, because the active profile's gap was 0.
  assert.equal(allowsUnpromptedWrite(unpromptedWriteGapMs({
    ...active, detectorStatus: DETECTOR_STATUS.CANDIDATE, detectorProfileId: berndt.id,
  })), false, 'a Berndt candidate must pace like Berndt, not like the profile still active');

  // And the two answers that ARE answers still let the ordinary radio work.
  assert.equal(allowsUnpromptedWrite(unpromptedWriteGapMs({
    ...active, detectorStatus: DETECTOR_STATUS.CANDIDATE, detectorProfileId: official.id,
  })), true, 'the ad-hoc-off case is the one this dump is for');
  assert.equal(allowsUnpromptedWrite(unpromptedWriteGapMs({
    ...active, detectorStatus: DETECTOR_STATUS.CONFIRMED, detectorProfileId: official.id,
  })), true);
  // A confirmed (persisted or user-confirmed) Berndt is the active profile
  // by then, so its own gap is the real one and still refuses.
  assert.equal(allowsUnpromptedWrite(unpromptedWriteGapMs({
    ...active, activeGapMs: berndt.commandGapMs,
    detectorStatus: DETECTOR_STATUS.CONFIRMED, detectorProfileId: berndt.id,
  })), false);
});

// --- The nudge the askPending refusal would otherwise have killed ---

// Both facts are true at once: sending official's 't' automatically while
// the radio might be Berndt is the observed hardware defect, AND a radio
// that genuinely is official with Ad hoc off must still get help. The
// detector transition that permits the send is the same one that raises the
// banner, so the window has to survive the human answering it.
check('an unanswered banner is bounded, but answering one buys a full fresh window', () => {
  const windowMs = 8000;
  const hardDeadline = 45000;
  const args = { deadline: 8000, hardDeadline, windowMs };

  // Steady state: no banner, nothing to extend.
  assert.equal(nextNudgeDeadline({ ...args, nowMs: 1000, asking: false, wasAsking: false }), 8000);

  // Banner up: pushed out, but clipped — an unanswered question must not
  // keep a poll loop alive forever.
  assert.equal(nextNudgeDeadline({ ...args, nowMs: 5000, asking: true, wasAsking: false }), 13000);
  assert.equal(nextNudgeDeadline({ ...args, nowMs: 44000, asking: true, wasAsking: true }), hardDeadline,
    'the hard cap bounds how long the app waits for an answer');

  // The exact reported failure: the user reads the banner for 44 s and then
  // dismisses it. Clipping here is what left that radio with no nudge at
  // all, so the window after the answer is deliberately NOT clipped.
  const afterAnswer = nextNudgeDeadline({
    ...args, deadline: hardDeadline, nowMs: 44500, asking: false, wasAsking: true,
  });
  assert.equal(afterAnswer, 52500);
  assert.ok(afterAnswer > hardDeadline, 'the hard cap must bound the wait, never the chance to act on the answer');
});

// THE BUTTON THAT WAS THE DEFECT WEARING A UI. Its defence — "the ACTIVE
// profile's own character, never official's 't' assumed" — was empty:
// during an 'ask' the active profile is ALWAYS official, because Berndt is
// never auto-selected. So the click could only ever send official's 't', to
// a radio the app had just said it could not identify, and on targetBLEtest
// 't' is one of the single-letter tokens whose meaning was never established.
// The banner's instruction (enable Ad hoc on the receiver) needs no bytes.
// Its "Check again" (2026-12-07) has ONE way to the wire, pinned below:
// ConnectionService.checkSilentRadio, which sends only in the silence ask's
// state and only what the bootstrap's nudge sends there, with the toggles
// paired when nothing answers (tests/contract/firmwareIdentify.test.js). The
// banner itself still writes nothing and imports no connection module.
const hookSourceForBanner = () => fs.readFileSync(new URL('../src/hooks/useFirmwareDetection.js', import.meta.url), 'utf8');
check('the firmware banner puts nothing on the wire', () => {
  const bannerPath = new URL('../src/components/FirmwareBanner/FirmwareBanner.js', import.meta.url);
  const source = fs.readFileSync(bannerPath, 'utf8');
  // An AST walk, not a regex: this file's own comments discuss sendCommand
  // by name, and a text match would either trip on them or have to be
  // loosened until it proved nothing.
  const ast = JSXParser.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const wireCalls = [];
  walkAst(ast, node => {
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression'
      && node.callee.property?.type === 'Identifier'
      && ['sendCommand', 'writeRaw', 'sendRaw', 'reopenAt'].includes(node.callee.property.name)) {
      wireCalls.push(node.callee.property.name);
    }
    if (node.type === 'ImportDeclaration' && /SerialService|ConnectionService/.test(node.source.value)) {
      wireCalls.push(`import ${node.source.value}`);
    }
  });
  assert.deepEqual(wireCalls, [],
    'the banner asks a question about identity — it must not act on the answer it does not have');

  // The copy has to match: no button label left behind, and no promise that
  // a send "does nothing if this is not the official firmware".
  for (const locale of ['en', 'pl', 'de', 'it']) {
    const messages = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/FirmwareBanner.json`, import.meta.url), 'utf8'));
    assert.equal('enableLogging' in messages.adHoc, false,
      `${locale}: the banner no longer sends anything, so it must not offer to`);
    assert.equal(/does nothing if this is not the official firmware/.test(messages.adHoc.description), false,
      `${locale}: that promise was false on the Berndt BLE build`);
  }

  const bootstrap = stripComments(fs.readFileSync(
    new URL('../src/hooks/useConnectionBootstrap.js', import.meta.url), 'utf8'));
  assert.match(bootstrap, /if \(sawStatusFrame\) return;/,
    'a status frame arriving mid-wait must cancel the nudge, not only one arriving before it');
  assert.equal(/logToggleSent/.test(bootstrap), false,
    'the banner was the only emitter — a listener for an event nobody emits is a claim, not a guard');
  // And the askPending refusal itself stays: the automatic path is still
  // refused while an ask is outstanding.
  assert.match(bootstrap, /askPending: askPendingRef\.current/);

  // Its one route to the wire: the default of `onCheckAgain` is the hook
  // module's `checkSilentRadio`, which is serialService.checkSilentRadio()
  // and nothing else. A second import from the hook, a second use of the
  // function, or more in its body would each be a new way to send.
  const hookImports = [];
  const checkUses = [];
  walkAst(ast, node => {
    if (node.type === 'ImportDeclaration' && node.source.value === '@/hooks/useFirmwareDetection') {
      hookImports.push(...node.specifiers.map(spec => spec.imported?.name ?? spec.type));
    }
    if (node.type === 'AssignmentPattern' && node.right.type === 'Identifier' && node.right.name === 'checkSilentRadio') {
      checkUses.push(`default of ${node.left.name}`);
    } else if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'checkSilentRadio') {
      checkUses.push('called directly');
    }
  });
  assert.deepEqual(hookImports.sort(), ['BERNDT_BAUD_RATE', 'checkSilentRadio', 'openPortLacksUsbId']);
  // openPortLacksUsbId only reads the open port's ids (getInfo).
  assert.match(hookSourceForBanner(), /export const openPortLacksUsbId = \(\) => serialService\.portLacksUsbId === true;/);
  assert.deepEqual(checkUses, ['default of onCheckAgain']);
  const hookAst = JSXParser.parse(fs.readFileSync(
    new URL('../src/hooks/useFirmwareDetection.js', import.meta.url), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
  let checkBody = null;
  walkAst(hookAst, node => {
    if (node.type === 'FunctionDeclaration' && node.id?.name === 'checkSilentRadio') checkBody = node.body.body;
  });
  assert.ok(checkBody, 'useFirmwareDetection exports checkSilentRadio');
  assert.equal(checkBody.length, 1);
  const [only] = checkBody;
  assert.equal(only.type, 'ReturnStatement');
  assert.equal(only.argument?.type, 'CallExpression');
  assert.equal(only.argument.arguments.length, 0);
  assert.equal(only.argument.callee.type, 'MemberExpression');
  assert.equal(only.argument.callee.object.name, 'serialService');
  assert.equal(only.argument.callee.property.name, 'checkSilentRadio');
});

// --- The baud selector the user actually chose ---

check('a profile rate wins only where it differs from the app default', () => {
  const appDefault = config.serial.defaultBaudRate;
  // Every registered device declares the app default today, which is
  // exactly why `profileRate || requestedRate` silently overrode the
  // selector for any device the user had ever confirmed.
  for (const device of listDevices()) {
    // A null rate is not a serial rate at all (RTL-SDR: a WebUSB bulk
    // device with no port to open) — resolveBaudRate's null-profileRate
    // behaviour is pinned separately below, not through this loop.
    if (device.defaultBaudRate === null) continue;
    assert.equal(device.defaultBaudRate, appDefault,
      `${device.id} no longer declares the app default — re-check resolveBaudRate's premise`);
  }
  assert.equal(resolveBaudRate({ profileRate: appDefault, requestedRate: 9600, appDefault }), 9600,
    'a deliberate 9600 pick must survive a confirmed profile — the UART-bridge case the option exists for');
  assert.equal(resolveBaudRate({ profileRate: null, requestedRate: 9600, appDefault }), 9600);
  assert.equal(resolveBaudRate({ profileRate: 9600, requestedRate: appDefault, appDefault }), 9600,
    'a genuinely non-default profile rate still overrides the generic default');
  assert.equal(resolveBaudRate({ profileRate: appDefault, requestedRate: appDefault, appDefault }), appDefault);
});

// The second place that decision is made, and it used to disagree with the
// first. `confirmBerndt` reopened the port whenever the live rate differed
// from BERNDT_BAUD_RATE — and Berndt's rate IS the app default (native USB
// CDC, no baud setting at all), so confirming the firmware threw away a
// deliberate 9600 pick, which is exactly what resolveBaudRate refuses to do.
check('confirming a firmware does not discard the baud rate the user picked', () => {
  const appDefault = config.serial.defaultBaudRate;
  const berndtRate = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).defaultBaudRate;
  assert.equal(berndtRate, appDefault,
    'Berndt declares the app default — the premise that makes a direct comparison wrong');
  assert.equal(
    resolveBaudRate({ profileRate: berndtRate, requestedRate: 9600, appDefault }), 9600,
    'a UART-bridge board driven at 9600 must still be at 9600 after the user confirms Berndt');

  const hook = readSource('src/hooks/useFirmwareDetection.js');
  assert.match(hook, /resolveBaudRate\(\{/,
    'the reopen target must come from the same function the transport uses, not be re-derived');
  assert.equal(/serialService\.baudRate === BERNDT_BAUD_RATE/.test(hook), false,
    'comparing the live rate against the profile rate is the disagreement itself');
  assert.match(hook, /await serialService\.reopenAt\(targetBaudRate\)/,
    'and the reopen must go to the resolved rate, not to the profile rate regardless');
});

// --- Multi-command engines refuse explicitly, not by absence ---

// `sendChar(undefined, serial)` writes the literal string 'undefined', so
// an absent command name is NOT a closed door on the two engines that read
// profile.commands.* directly.
await checkAsync('applyRadioParams refuses a gated profile and writes zero bytes', async () => {
  const writes = [];
  const originalWriteRaw = connectionService.writeRaw;
  connectionService.writeRaw = async char => { writes.push(char); };
  try {
    await assert.rejects(
      () => applyRadioParams(
        { step: '5k', bw: '4k', agc: 3, vol: 40 },
        () => ({ mode: 'AM', stepIdx: '1k', bandwidthIdx: '6k', agcIdx: 0, volume: 20 }),
        { current: false },
        undefined,
        getDevice(DEVICE_IDS.ATS_MINI_BERNDT),
      ),
      err => err.message === t('tuning.cascadeRefusedGated'),
    );
    assert.deepEqual(writes, [], 'not one relative command may reach a firmware that refuses sequences');
  } finally {
    connectionService.writeRaw = originalWriteRaw;
  }
});

// --- The connect-time log toggle stays shut on its own ---

// No edit to shouldSendLogToggleOnConnect.js was needed for Berndt: the
// capability telling the truth is what closes the path, at the gate's very
// first line.
check('the real Berndt capability alone closes the connect-time toggle, in every detector state', () => {
  const logToggleSupported = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).capabilities.logToggle;
  assert.equal(logToggleSupported, false, 'sanity: the capability itself must be false');
  for (const detectorStatus of ['confirmed', 'candidate', 'unknown', 'ambiguous']) {
    assert.equal(shouldSendLogToggleOnConnect({
      detectorStatus, detectorProfileId: DEVICE_IDS.ATS_MINI_BERNDT,
      officialProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL, logToggleSupported, askPending: false,
    }), false, `a Berndt profile must never get a connect-time toggle (${detectorStatus})`);
  }
  // The contrast case, so this is not passing because the gate refuses
  // everything: official still gets its toggle once confirmed.
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: 'confirmed', detectorProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
    officialProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
    logToggleSupported: getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).capabilities.logToggle,
    askPending: false,
  }), true);
});

// The banner and this decision flip on the SAME poll tick. The askPending
// refusal guards the CONFIRMED branch: React clears the banner one render
// behind the service, so a stale banner over a just-confirmed profile must
// still refuse (the next poll, 200 ms later, sends). It does NOT guard the
// candidate-official branch any more — that is the silence verdict, and
// the 't' it permits is the only thing that ends the silence on a stock
// radio (log off after every boot; see the 2026-09-15 note at this gate's
// main block above). Stated as a PAIR — refusal and allowance — so deleting
// the branch outright cannot leave this suite green.
check('a stale banner over a confirmed profile refuses the toggle; the silence ask does not', () => {
  const base = {
    detectorProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
    officialProfileId: DEVICE_IDS.ATS_MINI_OFFICIAL,
    logToggleSupported: true,
  };
  assert.equal(shouldSendLogToggleOnConnect({ ...base, detectorStatus: 'confirmed', askPending: true }), false);
  assert.equal(shouldSendLogToggleOnConnect({ ...base, detectorStatus: 'candidate', askPending: true }), true,
    'the silence banner is the question; this byte is the answer');
  assert.equal(shouldSendLogToggleOnConnect({ ...base, detectorStatus: 'candidate', askPending: false }), true);
});

// --- The silence banner waits for the nudge before it shows ---

// The silence verdict and the 't' nudge it permits land on the same tick;
// on a healthy official radio the first frame follows within a few hundred
// milliseconds and the 'auto' confirmation withdraws the ask. Rendered at
// once, the banner was on screen for exactly that window — a role="status"
// region every screen reader announces, gone before anyone could read it.
// The grace is a pure, import-free decision so it can be pinned here. Only
// the silence ask waits: a fingerprint ask or an unidentified verdict rests
// on output the radio actually sent, and no frame is on its way to
// withdraw it.
check('only the silence ask waits for the nudge; every other decision shows at once', () => {
  assert.ok(SILENCE_ASK_GRACE_MS >= 1000,
    'must outlast one nudge poll (200 ms), the queue spacing and a full 500 ms frame period, with margin');
  assert.equal(askBannerDelayMs({ type: 'ask', profileId: DEVICE_IDS.ATS_MINI_OFFICIAL, evidence: 'silence' }),
    SILENCE_ASK_GRACE_MS);
  assert.equal(askBannerDelayMs({ type: 'ask', profileId: DEVICE_IDS.ATS_MINI_BERNDT, evidence: 'fingerprint' }), 0);
  assert.equal(askBannerDelayMs({ type: 'unidentified', profileId: null, evidence: 'unrecognised-reply' }), 0);
  assert.equal(askBannerDelayMs({ type: 'auto', profileId: DEVICE_IDS.ATS_MINI_OFFICIAL }), 0);
  assert.equal(askBannerDelayMs(null), 0);
});

// Tripwire on the hook's wiring, matched against the comment-stripped source
// per this suite's own rule: a deferred ask must be cancelled by whatever
// supersedes it — the 'auto' confirmation that is the whole point, and a
// disconnect. What this does not catch: a timer that fires but sets stale
// state, or a cancel that runs on the wrong ref. There is no React harness.
check('useFirmwareDetection defers the ask through askBannerDelayMs and cancels it on auto-confirm and disconnect', () => {
  const hook = stripComments(fs.readFileSync(
    new URL('../src/hooks/useFirmwareDetection.js', import.meta.url), 'utf8'));
  assert.match(hook, /askBannerDelayMs\(incoming\)/, 'the delay must come from the pinned function, not a literal');
  assert.match(hook, /incoming\.type === 'auto'\)\s*\{\s*cancelPendingAsk\(\)/,
    'an auto-confirmation must cancel a pending silence banner before it clears the shown one');
  assert.match(hook, /if \(!connected\)\s*\{\s*cancelPendingAsk\(\)/,
    'a disconnect must cancel a pending silence banner');
});

// --- The persisted baud rate that would otherwise pin a wrong rate forever ---

const { readPersistedFirmwareChoice: readChoice, writePersistedFirmwareChoice: writeChoice } =
  await import('../src/services/firmwareProfileStorage.js');

check('a persisted Berndt record drops its stale baudRate and keeps the profile', () => {
  const storage = new Map();
  globalThis.window = {
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
  };
  try {
    // Exactly what a browser that confirmed Berndt before the correction
    // still holds. A deploy cannot reach it; only this read-side migration
    // can, and dropping the whole record would re-ask a question the user
    // already answered.
    writeChoice('usb:test:legacy', { profileId: DEVICE_IDS.ATS_MINI_BERNDT, baudRate: 9600 });
    const restored = readChoice('usb:test:legacy');
    assert.deepEqual(restored, { profileId: DEVICE_IDS.ATS_MINI_BERNDT });
    assert.equal('baudRate' in restored, false, 'a persisted rate pins the device forever — it must not survive the read');

    // A record for any other profile comes back on the same terms.
    writeChoice('usb:test:official', { profileId: DEVICE_IDS.ATS_MINI_OFFICIAL });
    assert.deepEqual(readChoice('usb:test:official'), { profileId: DEVICE_IDS.ATS_MINI_OFFICIAL });
  } finally {
    delete globalThis.window;
  }
});

// --- The orphan-component guard ---

// A whole feature once shipped as a file nothing rendered: ProtocolProbe.js
// was fully written and self-gated on ?probe=1, no module imported it, and
// visiting ?probe=1 produced an ordinary page — a defect no lint rule, no
// build and no deploy reports. Scanned as SOURCE, not by importing: every
// component pulls in React and SCSS modules, which plain Node cannot load.
function collectImportSpecifiers(code) {
  const specifiers = new Set();
  const re = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
  let match;
  while ((match = re.exec(code)) !== null) specifiers.add(match[1]);
  return specifiers;
}

function listSourceFiles(dirUrl, out = []) {
  for (const entry of fs.readdirSync(dirUrl, { withFileTypes: true })) {
    const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dirUrl);
    if (entry.isDirectory()) listSourceFiles(child, out);
    else if (entry.name.endsWith('.js')) out.push(child);
  }
  return out;
}

// Folder-per-component roots: `<root>/**/X/X.js` is a component.
// src/components/X/X.js is flat; the others nest
// (src/features/controller/StatusBar/StatusBar.js), hence the recursion.
const COMPONENT_ROOTS = ['components/', 'ui/', 'shell/', 'features/'];

function listComponents(dirUrl, out = []) {
  if (!fs.existsSync(dirUrl)) return out;
  for (const entry of fs.readdirSync(dirUrl, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const childUrl = new URL(`${entry.name}/`, dirUrl);
    const ownUrl = new URL(`${entry.name}.js`, childUrl);
    if (fs.existsSync(ownUrl)) out.push({ name: entry.name, url: ownUrl });
    listComponents(childUrl, out);
  }
  return out;
}

check('every component is imported by at least one other module', () => {
  const srcUrl = new URL('../src/', import.meta.url);
  // An import from a unit test proves nothing about the app rendering the
  // component, so tests never count. The UI gallery (src/features/dev, a
  // dev-only page) counts for the primitives in src/ui, which it exists to
  // show, and for nothing else: a shell or feature component only the
  // gallery renders is dead.
  const GALLERY = '/features/dev/';
  const files = listSourceFiles(srcUrl).filter(url => !url.href.endsWith('.test.js'));
  const importsByFile = new Map(
    files.map(url => [url.href, collectImportSpecifiers(fs.readFileSync(url, 'utf8'))]),
  );

  for (const root of COMPONENT_ROOTS) {
    for (const { name, url: ownUrl } of listComponents(new URL(root, srcUrl))) {
      // Matches both the aliased '@/components/X/X' and a relative '../X/X'.
      const suffix = `${name}/${name}`;
      const imported = [...importsByFile].some(([href, specifiers]) =>
        href !== ownUrl.href
        && (root === 'ui/' || !href.includes(GALLERY))
        && [...specifiers].some(spec => spec.endsWith(suffix)));
      assert.ok(imported,
        `src/${ownUrl.href.slice(srcUrl.href.length)} is rendered by nothing — a feature that ships as an unreferenced file ` +
        'looks identical to a working one from the terminal, the build and the deploy');
    }
  }
});


// ── Announcements: state changes, never a running total ─────────────
//
// All source-text, for the reason the memory-slot checks above already give:
// these are React components and hooks with no path into this plain-Node
// suite, and the repo has no component-test harness. The defect each one
// guards is invisible on screen — it only exists in the accessibility tree.

function readSource(rel) {
  return stripComments(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
}

check('the screenshot byte counters are not live regions', () => {
  const code = readSource('src/features/controller/RadioDisplayCard/RadioDisplayCard.js');
  // WireDecoder emits ~80 progress events per capture and a polite region
  // QUEUES rather than replaces, so a counter wired to role="status" keeps a
  // screen reader talking long after the image arrived.
  const tag = code.match(/<span className=\{S\.progress\}[^>]*>/);
  assert.ok(tag, 'RadioDisplayCard no longer renders a <span className={S.progress}> — did it get renamed?');
  assert.equal(/role=/.test(tag[0]), false, 'the byte counter must not be a live region');
  const binaryRow = code.match(/<p className=\{S\.binaryRow\}>[\s\S]*?<\/p>/);
  assert.ok(binaryRow, 'RadioDisplayCard no longer renders the binary transfer row');
  assert.equal(/role=/.test(binaryRow[0]), false, 'the binary running total must not be a live region');
});

check('the radio display has exactly one capture live region, fed by transitions only', () => {
  const code = readSource('src/features/controller/RadioDisplayCard/RadioDisplayCard.js');
  const regions = code.match(/role="status"/g) || [];
  assert.equal(regions.length, 1, 'a capture must have exactly one live region, not one per readout');
  assert.match(code, /role="status">\{shot\.screenshotAnnouncement\}/,
    'the live region must render useScreenshot\'s transition string, not a byte count');
});

check('useScreenshot writes the announcement only at capture transitions', () => {
  const code = readSource('src/hooks/useScreenshot.js');
  // The progress handler runs ~80 times per capture; one setState of the
  // announced string in there is the whole defect, moved one file over.
  const handler = code.match(/const handleProgress = payload => \{[\s\S]*?\n {4}\};/);
  assert.ok(handler, 'useScreenshot no longer declares handleProgress — did it get renamed?');
  assert.equal(/setScreenshotAnnouncement/.test(handler[0]), false,
    'handleProgress must never write the announced string — it fires per progress event');
  for (const key of ['captureStarted', 'captureComplete', 'captureFailed']) {
    assert.match(code, new RegExp(`screenshot\\.${key}`),
      `useScreenshot must announce the ${key} transition`);
    assert.notEqual(t(`screenshot.${key}`), `screenshot.${key}`,
      `screenshot.${key} must exist in the messages`);
  }
  const end = code.match(/const handleEnd = data => \{[\s\S]*?\n {4}\};/);
  assert.ok(end, 'useScreenshot no longer declares handleEnd — did it get renamed?');
  assert.match(end[0], /setScreenshotAnnouncement\(imgData \?/,
    'the finished/failed transition is the one the end of a capture must announce');
});

check('the stuck-capture watchdog starts only once the command has left', () => {
  const code = readSource('src/hooks/useScreenshot.js');
  const body = code.match(/const takeScreenshot = useCallback\(async \(\) => \{[\s\S]*?\n {2}\}, \[/);
  assert.ok(body, 'useScreenshot no longer declares takeScreenshot as an async useCallback');
  const sendAt = body[0].indexOf('await serialService.sendCommand(');
  const armAt = body[0].indexOf('armWatchdog()');
  assert.ok(sendAt !== -1 && armAt !== -1, 'takeScreenshot must both send the command and arm the watchdog');
  // A paced firmware holds the write for over 5 s, longer than the 6 s
  // watchdog: armed first, it aborts a capture whose command has not been
  // sent, and clears screenshotMode so the bytes arriving later go down the
  // text path.
  assert.ok(armAt > sendAt,
    'armWatchdog() runs before the awaited write — the watchdog would time out a command still in the pacer');
  assert.match(body[0], /if \(sent !== true\)/,
    'a refused or undelivered write must abort the capture instead of leaving screenshotMode set');
  // Official 2.41+ must go out as `c`: the firmware names the command in
  // capabilities, every other firmware falls back to its own `screenshot`.
  assert.match(body[0], /sendCommand\(capabilities\?\.screenshotCommand \?\? 'screenshot'\)/,
    'takeScreenshot must send the command the resolved capabilities name');
});

check('the pacing countdown is a timer, not a polite live region', () => {
  const code = readSource('src/features/controller/ControlsCard/ControlsCard.js');
  const el = code.match(/<p id=\{pacingId\}[^>]*>/);
  assert.ok(el, 'ControlsCard no longer renders the pacing region by id');
  assert.match(el[0], /role="timer"/,
    'the countdown text changes once a second; a polite region re-announces every tick (SC 4.1.3)');
  assert.equal(/role="status"/.test(el[0]), false, 'the countdown must not be a live region');
  // The transitions still have to reach a screen reader somewhere.
  assert.match(code, /className=\{S\.srOnly\} role="status">\{pacingAnnouncement\}/,
    'the gate transitions need their own polite region');
  const hook = readSource('src/hooks/controls/usePacingGate.js');
  const effect = hook.match(/const handlePacing = \(info = \{\}\) => \{[\s\S]*?\n {4}\};/);
  assert.ok(effect, 'usePacingGate no longer declares handlePacing');
  assert.equal(/paced\.countdown/.test(effect[0]), false,
    'the per-second countdown string must never be written into the announced region');
});

check('the pacing countdown reserves its space unconditionally', () => {
  const scss = fs.readFileSync(
    new URL('../src/features/controller/ControlsCard/ControlsCard.module.scss', import.meta.url), 'utf8');
  const rule = scss.match(/\.pacedStatus \{[\s\S]*?\n\}/);
  assert.ok(rule, 'ControlsCard.module.scss no longer declares .pacedStatus');
  assert.match(rule[0], /min-height/, 'the countdown must reserve its height');
  assert.equal(/:empty/.test(rule[0]), false,
    '.pacedStatus collapses while empty — that is when the space must be reserved');
});

check('the capture button keeps focus while its own capture runs', () => {
  const code = readSource('src/features/controller/RadioDisplayCard/RadioDisplayCard.js');
  // screenshotLoading is set synchronously at request time, so `disabled`
  // drops the just-activated button out of the tab order while it holds
  // focus and the browser sends focus to <body>.
  assert.equal(/(?<!aria-)disabled=\{[^}]*screenshotLoading/.test(code), false,
    'screenshotLoading must not feed `disabled` — it destroys focus on the button that caused it');
  assert.match(code, /aria-disabled=\{shot\.screenshotLoading \|\| undefined\}/,
    'the in-flight state must be aria-disabled, which stays focusable');
  assert.match(code, /onClick=\{\(\) => \{ if \(!shot\.screenshotLoading\) eventBus\.emit\('screenshot'\); \}\}/,
    'an aria-disabled control still fires onClick — the handler has to refuse the second capture');
});

check('a firmware that cannot tune says so where the frequency box was', () => {
  const code = readSource('src/features/controller/TuneCard/TuneCard.js');
  assert.match(code, /if \(!canTune\) \{/,
    'TuneCard must render something when canTune is false, not just drop the strip');
  assert.match(code, /tp\('unavailable'\)/,
    'the hidden frequency box needs its own explanation, in its own place');
  assert.notEqual(t('TunePanel.unavailable'), 'TunePanel.unavailable',
    'the explanation string must exist in the messages');
});

check('a sparse-status firmware explains its dashes instead of showing them forever', () => {
  const readouts = readSource('src/features/controller/RadioDisplayCard/DeviceReadouts.js');
  assert.match(readouts, /sparseStatus/, 'the readings must know the status stream is sparse');
  assert.match(readouts, /t\('sparseStatusNote'\)/, 'and say so once, in words');
  const display = readSource('src/features/controller/RadioDisplayCard/RadioDisplayCard.js');
  assert.match(display, /sparseStatus=\{connected && capabilities\.statusStream === 'sparse'\}/,
    'the display card holds the resolved capabilities and must pass the sparse flag down');
});

check('the cockpit and PiP windows gate their commands like every other panel', () => {
  // Ungated, these emit named commands a profile may not map at all; the
  // transport then logs "unknown command" into a terminal that is closed by
  // default, so the button looks broken rather than absent.
  const hook = readSource('src/features/overlays/useQuickControls.js');
  assert.match(hook, /profile\.supportsCommand\(name\)/, 'useQuickControls must ask the profile what it accepts');
  // Mute ramps the volume one press at a time — a burst, which a gated
  // firmware refuses outright rather than running for minutes.
  assert.match(hook, /hasMute: hasVolume && canBurst/, 'the mute ramp must be gated on the burst allowance too');
  for (const rel of ['src/features/overlays/Cockpit/Cockpit.js', 'src/features/overlays/PipPanel/PipPanel.js']) {
    const code = readSource(rel);
    assert.match(code, /useQuickControls\(/, `${rel} must take its gates from useQuickControls`);
    for (const gate of ['hasBand', 'hasMode', 'hasStep', 'hasVolume']) {
      assert.match(code, new RegExp(`\\{q\\.${gate} && `), `${rel} must hide its ${gate} group when unsupported`);
    }
    assert.match(code, /q\.hasMute \?/, `${rel} must offer mute only where the ramp is allowed`);
    assert.match(code, /\('unverifiedControls'\)/,
      `${rel} must explain an empty control area rather than showing a blank box`);
  }
});

check('every profile in the registry answers the gates these panels ask it', () => {
  // The panels above are source-checked; this is the runtime half — a
  // profile that answered supportsCommand with a truthy 'undefined' would
  // pass every check above and still put an unmapped name on the wire.
  for (const profile of listDevices()) {
    for (const name of ['left', 'right', 'previousBand', 'volumeUp', 'setFrequency']) {
      assert.equal(typeof profile.supportsCommand(name), 'boolean',
        `${profile.id}.supportsCommand('${name}') must answer with a boolean`);
    }
  }
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  for (const name of ['left', 'right', 'previousBand', 'nextBand', 'previousMode', 'nextMode',
    'previousStep', 'nextStep', 'volumeUp', 'volumeDown']) {
    assert.equal(berndt.supportsCommand(name), false,
      `Berndt must not claim ${name} — the cockpit and PiP rows are hidden on exactly this answer`);
  }
});

// ── An agent is never offered a tool the profile refuses ────────────
//
// The MCP tool list is the same false-advertisement surface the shrunk
// command map exists to close, reached through a different door: a
// capability read for truthiness rather than for its value.

check('tune_to_frequency is not advertised to a firmware whose cascade is refused', () => {
  const code = readSource('src/hooks/useWebMcp.js');
  const gate = code.match(/capabilities\.statusStream[\s\S]{0,160}?name: 'tune_to_frequency'/);
  assert.ok(gate, 'useWebMcp no longer gates tune_to_frequency on statusStream — did the tool move?');
  // statusStream alone is a truthiness test, and Berndt's value is the
  // truthy string 'sparse'. The tool must also require a way to actually
  // get there: an absolute-frequency command, or permission to send the
  // encoder cascade.
  assert.match(gate[0], /capabilities\.fastTune/,
    'the tool must require either fast tune…');
  assert.match(gate[0], /capabilities\.burstCommands !== false/,
    '…or an explicit burst allowance — otherwise every call comes back refused');
});

check('the profile that motivates that gate would pass the truthiness test alone', () => {
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT).capabilities;
  assert.ok(berndt.statusStream, "Berndt's statusStream is a truthy string, which is the whole bug");
  assert.equal(berndt.fastTune, false);
  assert.equal(berndt.burstCommands, false);
  assert.equal(Boolean(berndt.statusStream) && (berndt.fastTune || berndt.burstCommands !== false), false,
    'the two gates together must exclude the profile whose engine refuses unconditionally');

  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).capabilities;
  assert.equal(Boolean(official.statusStream) && (official.fastTune || official.burstCommands !== false), true,
    'and must leave every profile that can tune untouched, fast tune resolved or not');
});

check('the Berndt command map claims only the evidence it has', () => {
  // Two of the four shipped tokens have never been sent to a radio, and a
  // third was seen only as its header. Stating one uniform "known
  // AND seen on a radio" bar for all four sets the practical bar at
  // "appears in the dispatch ladder" for whoever ships the fifth.
  const raw = fs.readFileSync(new URL('../src/devices/atsMini/AtsMiniBerndt.js', import.meta.url), 'utf8');
  assert.equal(/known AND confirmed on a radio/.test(raw), false,
    'the shipped set is not hardware-confirmed as a whole — do not restate that rule here');
  assert.ok((raw.match(/NOT CONFIRMED on a radio/g) || []).length >= 2,
    "'3' and '5' must each be marked as not confirmed on a radio, per token");
});

check('the auto-screenshot gate does not state a capture duration as a bare fact', () => {
  const raw = fs.readFileSync(new URL('../src/hooks/shouldAutoScreenshot.js', import.meta.url), 'utf8');
  // 163254 bytes / 9600 baud is where ~170 s comes from, and 9600 is the
  // rate this firmware turned out never to use — the same capture measured
  // 6 s at 115200 on hardware. Quoting the figure is fine; quoting it
  // without the rate it assumes tells a maintainer the ban is about
  // duration.
  if (/170\s*s/.test(raw)) {
    assert.match(raw, /9600/, 'a ~170 s figure must name the 9600 baud it is arithmetic for');
    assert.match(raw, /115200/, 'and the rate the firmware actually runs at, where the same capture is ~6 s');
  }
});

// ── The probe panel may not speak words to a character dispatcher ──────
//
// PROBE_COMMANDS carries multi-character payloads ('user', 'log', 'ram')
// that mean something only to Berndt's line-oriented console. Sent verbatim
// to the firmware most users run, each LETTER is its own command.

check('every letter of a multi-character probe payload is a live control on the official firmware', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const byChar = new Map(Object.entries(official.commands).map(([name, ch]) => [ch, name]));
  // This is the hazard itself, asserted against the shipped command map
  // rather than described: 'user' reaches an official radio as four writes.
  assert.deepEqual(
    [...'user'].map(ch => byChar.get(ch) || null),
    [null, 'previousStep', 'ok', 'left'],
    "'user' is not one unknown word to the official firmware — 'e' is the encoder click, 'r'/'s' are real controls"
  );
  assert.deepEqual(
    [...'ram'].map(ch => byChar.get(ch) || null),
    ['left', 'agcDown', 'previousMode'],
    "'ram' retunes and re-configures an official radio"
  );
});

check('`terminator` is the field that says whether a console reads whole lines', () => {
  // The probe panel's gate reads exactly this, rather than adding a new
  // flag — it is already the place each device states its wire shape.
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL).terminator, '',
    'official dispatches bare characters');
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_MONSTER).terminator, '',
    'so does Monster');
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_BERNDT).terminator, '\n',
    "Berndt's console does readStringUntil('\\n'), which is what makes a word meaningful to it");
  assert.equal(new Device({}).terminator, '',
    'and a device that declares none falls on the character-dispatch side, so unknown is the safe answer');
});

check('the probe panel cannot put a multi-character payload on a character-dispatch firmware', () => {
  const code = readSource('src/components/ProtocolProbe/ProtocolProbe.js');
  assert.match(code, /function isLineOrientedConsole\(profile\) \{\s*return Boolean\(profile && profile\.terminator\);/,
    'the gate must read the profile\'s own terminator, and treat an absent profile as a character dispatcher');

  // sendRaw is the single choke point every probe write goes through
  // (buttons AND the sweep's sendAndCapture), so the refusal has to live
  // there and not only in the click handler.
  const sendRaw = code.match(/const sendRaw = useCallback\([\s\S]*?\}, \[[^\]]*\]\);/);
  assert.ok(sendRaw, 'ProtocolProbe no longer has a sendRaw choke point — did the writes move?');
  assert.match(sendRaw[0], /isMultiChar\(payload\) && !lineOriented/,
    'sendRaw must refuse a multi-character payload on a character-dispatch firmware');
  assert.match(sendRaw[0], /charDispatch\.refused/,
    'and must refuse it with the stated reason, not a bare throw');
  assert.match(sendRaw[0], /\}, \[[^\]]*lineOriented[^\]]*\]\);/,
    'sendRaw must re-create when the active console changes, or a mid-session profile switch leaves a stale gate');

  // The fix is a REFUSAL, never a terminator quietly appended to make the
  // payload deliverable — see PROBE_COMMANDS' own comment.
  assert.equal(/writeRaw\(payload \+|writeRaw\(`\$\{payload\}/.test(code), false,
    'the panel must still send the payload verbatim, with nothing appended');

  // And it says so on the page: a disabled button is not focusable, so an
  // aria-describedby alone would never be announced.
  assert.match(code, /disabled=\{sendDisabled \|\| charBlocked\}/,
    'an unavailable payload must be a disabled button, not a button that fails when pressed');
  assert.match(code, /t\('charDispatch\.note'/,
    'and the panel must render the reason those buttons are dead');
});

check('the charDispatch copy exists in every shipped locale', () => {
  for (const locale of ['en', 'pl', 'de', 'it']) {
    const rel = `src/i18n/messages/${locale}/ProtocolProbe.json`;
    const messages = JSON.parse(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
    assert.ok(messages.charDispatch, `${rel} is missing the charDispatch block`);
    assert.match(messages.charDispatch.note, /\{commands\}/,
      `${rel}: the note must name the payloads it is about`);
    assert.match(messages.charDispatch.refused, /\{command\}/,
      `${rel}: the refusal must name the payload that was refused`);
  }
});

// ── Duration claims that outlived the baud rate they were computed from ──

check('berndtBuild does not claim its whole token set is hardware-confirmed', () => {
  // Two of the four ('3', '5') have never been confirmed on a radio and '4'
  // was seen only as its header. What is known is reason
  // enough to ship them; overstating it sets the bar for the fifth token at
  // "appears in the dispatch ladder, and someone watched it work".
  const raw = fs.readFileSync(new URL('../src/devices/atsMini/berndtBuild.js', import.meta.url), 'utf8');
  assert.equal(/known AND confirmed on a radio/.test(raw), false,
    'the shipped set is not hardware-confirmed as a whole — do not restate that rule here');
  assert.ok((raw.match(/NOT CONFIRMED on a radio/g) || []).length >= 2,
    "'3' and '5' must each be marked as not confirmed on a radio, per token");
});

check('the bootstrap auto-screenshot note does not state a capture duration as a bare fact', () => {
  // Same rule the shouldAutoScreenshot check above applies, at the second
  // site that quotes the figure: 163254 bytes / 9600 baud is where ~170 s
  // comes from, and 9600 is the rate this firmware turned out never to use.
  const raw = fs.readFileSync(new URL('../src/hooks/useConnectionBootstrap.js', import.meta.url), 'utf8');
  if (/170\s*s/.test(raw)) {
    assert.match(raw, /9600/, 'a ~170 s figure must name the 9600 baud it is arithmetic for');
    assert.match(raw, /115200/, 'and the rate the firmware actually runs at, where the same capture is ~6 s');
  }
});

// ── useWebMcp's registration dependencies ──────────────────────────────
//
// `[deps.capabilities, deps.profile]` is only safe while both identities
// are stable across the ~2 Hz status renders. Nothing in this repo would
// fail loudly if that stopped being true — every MCP tool would simply be
// unregistered and re-registered twice a second — so it is pinned here.

check("useWebMcp's registration dependencies are stable identities, not per-render objects", () => {
  // getDevice returns the SAME frozen singleton for an id, including the
  // unknown-id fallback useFirmware relies on before the first frame.
  assert.equal(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL), getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL),
    'a profile must be a singleton, or every render would re-register every tool');
  assert.equal(getDevice(null), getDevice(DEFAULT_DEVICE_ID));

  // resolveCapabilities itself DOES build a fresh object per call — which
  // is exactly why useFirmware's useMemo is what makes the dependency safe,
  // and why that memo's dependency list is pinned below rather than assumed.
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.notEqual(official.resolveCapabilities(238), official.resolveCapabilities(238),
    'a fresh object per call is the thing the memo absorbs');
  assert.deepEqual(official.resolveCapabilities(238), official.resolveCapabilities(238),
    'and the two must be value-equal, so re-registering on a memo miss would be a no-op change');

  const firmware = readSource('src/hooks/useFirmware.js');
  assert.match(firmware, /useMemo\(\(\) => profile\.resolveCapabilities\(version\), \[profile, version\]\)/,
    'useFirmware must memoize capabilities on [profile, version] — useWebMcp depends on that identity');
  const webMcp = readSource('src/hooks/useWebMcp.js');
  assert.match(webMcp, /\}, \[deps\.capabilities, deps\.profile, demo\]\);/,
    'useWebMcp must depend on those two identities, whether the demo runs (a boolean), and nothing that churns per render');
});

// ── Nothing announces itself by taking focus, and nothing drops it ─────

check('the firmware banner announces itself without stealing focus', () => {
  const code = readSource('src/components/FirmwareBanner/FirmwareBanner.js');
  // The banner appears on an asynchronous detector decision, not on
  // anything the user did — focusing it there is an unrequested change of
  // context (SC 3.2.2 / 3.2.5) that yanks the caret out of whatever the
  // user was typing. role="status" is what announces it instead.
  assert.equal(/containerRef\.current\.focus\(\)/.test(code), false,
    'the banner must not focus itself when it appears — role="status" announces it in place');
  assert.match(code, /role="status"/,
    'without the live region the banner would appear silently');
});

check('the firmware banner hands focus back when it goes away', () => {
  const code = readSource('src/components/FirmwareBanner/FirmwareBanner.js');
  // Confirm and dismiss both remove the focused element from the DOM,
  // which drops focus to <body> and restarts Tab order at the top of the
  // page (SC 2.4.3).
  assert.match(code, /onFocus=\{handleFocus\}/, 'the banner must know when focus enters it');
  assert.match(code, /onBlur=\{handleBlur\}/, 'and when it leaves');
  assert.match(code, /hasFocusRef\.current/,
    'the restore must be conditional: focus that was never inside the banner must not be moved');
  assert.match(code, /previous\.focus\(\)/,
    'focus goes back where it came from');
  assert.match(code, /main\.focus\(\)/,
    'and to the main landmark when it came from nowhere (a click)');
  assert.match(code, /main\.tabIndex = -1/,
    'a landmark is not focusable on its own, and must not join the tab order either');
});

// ── A command whose whole product is raw text nobody decodes ───────────

check('the Berndt dump commands declare that their result is raw terminal text', () => {
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const byCommand = new Map(berndt.extraControls.map(control => [control.command, control]));
  for (const command of ['showMemorySlots', 'showStationList']) {
    assert.ok(byCommand.has(command), `berndt no longer declares the ${command} control`);
    assert.equal(byCommand.get(command).result, 'terminal',
      `${command} writes raw text into a Terminal panel that opens CLOSED — the click is invisible without the flag`);
  }
  // Not a blanket flag: outputToggle's result is the on/off echo already
  // rendered beside its button.
  assert.equal(byCommand.get('outputToggle')?.result, undefined,
    'outputToggle has its own readout — it must not claim the terminal note as well');
});

check('a raw-text control says where its reply lands, before the click and on focus', () => {
  const code = readSource('src/features/controller/ControlsCard/ControlsCard.js');
  assert.match(code, /control\.result === 'terminal'/,
    'ControlsCard must read the flag the device declares, not a hardcoded command list');
  assert.match(code, /<p id=\{terminalNoteId\}/,
    'the sentence needs an id so the buttons can point at it');
  assert.match(code, /t\('terminalResult', \{ controls: /,
    'and must name the controls it is about');
  assert.match(code, /aria-describedby=\{\[gateProps\?\.\['aria-describedby'\], control\.result === 'terminal'/,
    'the note must reach a screen reader on focus, without dropping the pacing description');
  for (const locale of ['en', 'pl', 'de', 'it']) {
    const rel = `src/i18n/messages/${locale}/Controller.json`;
    const messages = JSON.parse(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
    assert.ok(messages.controls?.terminalResult, `${rel} is missing controls.terminalResult`);
    assert.match(messages.controls.terminalResult, /\{controls\}/,
      `${rel}: the note must name the controls it is about`);
  }
});

// ── A section a device drops is a panel that vanishes ──────────────────

/**
 * The section ids ControlButtons' OMITTED_SECTION_NOTES has a sentence for,
 * read statically — same technique (and same reason) as
 * extractRegistrySectionIds above: ControlButtons.js is a React component
 * this plain-Node suite cannot import. JSX-aware parser, since the file is
 * mostly JSX.
 * @returns {Set<string>} section id string values.
 */
function extractExplainedOmissionIds() {
  // The map moved out of ControlButtons.js into a module both control
  // surfaces share (2026-09-27).
  const source = fs.readFileSync(
    new URL('../src/functions/omittedSections.js', import.meta.url), 'utf8');
  const ast = JSXParser.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

  let mapInit = null;
  walkAst(ast, node => {
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.id.name === 'OMITTED_SECTION_NOTES') {
      mapInit = node.init;
    }
  });
  assert.ok(mapInit, 'omittedSections.js has no OMITTED_SECTION_NOTES declarator — did it get renamed?');

  const ids = new Set();
  walkAst(mapInit, node => {
    if (
      node.type === 'Property' && node.computed &&
      node.key?.type === 'MemberExpression' &&
      node.key.object?.type === 'Identifier' && node.key.object.name === 'SECTION_IDS' &&
      node.key.property?.type === 'Identifier'
    ) {
      const name = node.key.property.name;
      assert.ok(name in SECTION_IDS, `omittedSections.js references SECTION_IDS.${name}, which does not exist`);
      ids.add(SECTION_IDS[name]);
    }
  });
  return ids;
}

check('every dashboard section a device drops has a sentence explaining the hole', () => {
  const explained = extractExplainedOmissionIds();
  for (const device of listDevices()) {
    // A dashboardComponent device drops nothing: its page is not the ATS
    // dashboard with holes in it, it is a different page entirely, so no
    // omission sentence applies.
    if (device.dashboardComponent) continue;
    const declared = new Set(device.dashboard.map(section => section.id));
    for (const id of Object.values(SECTION_IDS)) {
      if (declared.has(id)) continue;
      assert.ok(explained.has(id),
        `${device.id} drops the "${id}" section and nothing on the page says why — add its entry to OMITTED_SECTION_NOTES`);
    }
  }
  // Berndt is the only device that drops anything today, and memory is the
  // only thing it drops: pinned so "which other sections are missing?" has
  // a checked answer rather than a remembered one.
  const berndt = getDevice(DEVICE_IDS.ATS_MINI_BERNDT);
  const berndtIds = new Set(berndt.dashboard.map(section => section.id));
  assert.deepEqual(
    Object.values(SECTION_IDS).filter(id => !berndtIds.has(id)),
    [SECTION_IDS.MEMORY],
    'berndt must drop memory and nothing else — a new omission needs its own explanation');
});

check('the controls card renders the omission notices it computes', () => {
  const walk = readSource('src/functions/omittedSections.js');
  assert.match(walk, /const omittedSectionNotes = Object\.values\(SECTION_IDS\)/,
    'the walk must be over the whole section vocabulary, not over one hardcoded id');
  const code = readSource('src/features/controller/ControlsCard/ControlsCard.js');
  assert.match(code, /omittedSectionNotesFor\(profile\)/, 'ControlsCard must compute the notices for the active device');
  assert.match(code, /omitted\.map\(key => /,
    'a computed notice that is never rendered explains nothing');
  for (const locale of ['en', 'pl', 'de', 'it']) {
    const rel = `src/i18n/messages/${locale}/ControlButtons.json`;
    const messages = JSON.parse(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
    assert.ok(messages.omittedSections?.memory, `${rel} is missing omittedSections.memory`);
  }
});

// ── The baud rate the public copy kept selling ────────────────────────
//
// `defaultBaudRate: 9600` was corrected in the device profile long before
// the copy that quotes it was. These four files are the ones a reader (or
// an agent reading llms.txt) takes the claim from, and none of them is
// reachable from any other check in this suite.

check('no public copy gives Berndt a connection speed of its own', () => {
  // The ESP32-S3 talks native USB CDC and the firmware has no baud setting
  // at all, so there is no Berndt rate to quote — 9600 came from the
  // author's documentation and the radio on the bench was deaf at it.
  for (const rel of ['public/llms.txt', 'public/llms-full.txt']) {
    const raw = fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    assert.equal(/9600/.test(raw), false, `${rel} still quotes a 9600 baud Berndt connection`);
    assert.match(raw, /Berndt/, `${rel} no longer mentions Berndt at all — did the clause move?`);
  }
});

// ── "Known to accept" flattened the evidence the map is built on ───────
//
// The four shipped tokens are known; only
// '1' and '4' have also answered on hardware. Copy that says the app ships
// what the firmware "is known to accept" reads as four confirmed commands,
// which is the standard a fifth token would then be held to.

check('the firmware banner does not claim the shipped controls are known-good', () => {
  // Per locale, because the claim is a sentence, not a token: an English
  // regex over a German string proves nothing. `forbidden` is the phrasing
  // that overstated it; `count` is the number the copy now states plainly,
  // which is what makes room for the evidence sentence after it.
  const copy = {
    en: { forbidden: /known to accept/, count: /only four controls/ },
    pl: { forbidden: /wiadomo, że to firmware je przyjmuje/, count: /tylko cztery funkcje/ },
    de: { forbidden: /von denen bekannt ist/, count: /nur vier Bedienelemente/ },
    it: { forbidden: /si sa essere accettati/, count: /solo quattro comandi/ },
  };
  for (const [locale, { forbidden, count }] of Object.entries(copy)) {
    const rel = `src/i18n/messages/${locale}/FirmwareBanner.json`;
    const messages = JSON.parse(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
    const description = messages.berndt.description;
    assert.equal(forbidden.test(description), false,
      `${rel}: two of the four have never been sent to a radio — do not present the set as known-good`);
    assert.match(description, count,
      `${rel}: the banner must say how many controls it offers, not how well they are known`);
  }
});

// Firmware 2.47 added CAT TS-2000 (named TS-480 in 2.47) and FM-DX to the
// USB Port, TCP Port and Bluetooth menus. In either
// the radio frames input as Kenwood `;` commands or FM-DX lines and never
// sends the Ad hoc status stream, so it looks exactly like a radio with the
// port switched off. The silence banner has to name them.
check('the silence banner names the 2.47 protocols the app cannot use', () => {
  for (const locale of ['en', 'pl', 'de', 'it']) {
    const messages = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/FirmwareBanner.json`, import.meta.url), 'utf8'));
    assert.match(messages.adHoc.description, /CAT TS-2000/, `${locale}: CAT TS-2000 is missing`);
    assert.match(messages.adHoc.description, /FM-DX/, `${locale}: FM-DX is missing`);
    assert.match(messages.adHoc.description, /USB Port → Ad hoc/, `${locale}: the fix itself is missing`);
  }
});

check('the Berndt safety rule argues from unknown meanings, not from invented ones', () => {
  // 't', 'e' and 'o' are known to be ACCEPTED by the BLE build and
  // nothing is known about what they do. The tune/ETM/BFO
  // readings came from the documentation table this file no longer cites,
  // and the only one ever tested ('t') did not tune. Unknown is the
  // stronger argument for the rule anyway — a specific wrong claim can be
  // refuted, and taking it down takes the rule with it.
  const raw = fs.readFileSync(new URL('../src/devices/atsMini/AtsMiniBerndt.js', import.meta.url), 'utf8');
  const rule = raw.slice(raw.indexOf('THE SAFETY RULE'), raw.indexOf('INSTRUCTION BY INSTRUCTION'));
  assert.ok(rule.length > 0, 'the safety rule header is gone — it is what keeps a fifth token off the wire');
  assert.equal(/TUNES here/.test(rule), false, "'t' was tested on hardware and did not tune");
  assert.equal(/starts ETM here/.test(rule), false, "nothing establishes what 'e' does on Berndt");
  assert.equal(/opens BFO/.test(rule), false, "nothing establishes what 'o' does on Berndt");
  assert.match(rule, /unknown/, 'the rule rests on the meanings being unrecovered — say so');
});


// ── The fourth outcome: something answered and nobody knows what ───────
//
// What these pin is a removal. `ingestProbeReply` used to end in
// `else -> CANDIDATE berndt`: every reply the app did not recognise was
// asserted to be one specific obscure German firmware, on no evidence
// beyond "it was not Monster's option list". The observed hardware case
// was a Monster build whose marker arrived on the second line.

// A detector that has already sent its probe and is waiting for the reply.
function ambiguousDetector(atMs = AMBIGUITY_TIMEOUT_MS + 1) {
  const d = createFirmwareDetector();
  const probe = d.tick(atMs);
  assert.equal(probe.type, 'probe', 'setup: the probe must have gone out');
  assert.equal(d.state.status, DETECTOR_STATUS.AMBIGUOUS);
  return d;
}

const PROBE_AT_MS = AMBIGUITY_TIMEOUT_MS + 1;
// The captured Monster option dump, all three shapes. The middle two are
// exactly why the marker check moved out of "first line of the reply":
// a radio that sent these was named Berndt.
const MONSTER_DUMP_LINES = [
  'Available options:',
  'Bands: VHF MW SW1 SW2',
  'Modes: FM AM LSB USB [current: LSB]',
];

check('an unrecognised probe reply is evidence, never a Berndt accusation', () => {
  const d = ambiguousDetector();
  const decision = d.ingestProbeReply('WX7 42 ready', PROBE_AT_MS + 100);
  assert.equal(decision, null, 'one unrecognised line is not a verdict about anybody');
  assert.equal(d.state.status, DETECTOR_STATUS.AMBIGUOUS);
  assert.equal(d.state.profileId, null, 'nothing may be named on this evidence');
});

check('buffered evidence becomes an unidentified verdict once the reply goes quiet', () => {
  const d = ambiguousDetector();
  const lineAtMs = PROBE_AT_MS + 100;
  d.ingestProbeReply('WX7 42 ready', lineAtMs);
  assert.equal(d.tick(lineAtMs + PROBE_REPLY_QUIET_MS - 1), null,
    'the burst may still be arriving — do not conclude inside the quiet window');
  const decision = d.tick(lineAtMs + PROBE_REPLY_QUIET_MS);
  assert.equal(decision.type, 'unidentified');
  assert.equal(decision.profileId, null, 'the residual bucket names nobody');
  assert.equal(decision.evidence, 'unrecognised-reply');
  assert.deepEqual(decision.sample, ['WX7 42 ready'], 'the banner shows what the radio actually sent');
  assert.equal(d.state.status, DETECTOR_STATUS.UNIDENTIFIED);
  assert.equal(d.state.profileId, null);
});

check('a firmware that never stops talking still reaches a verdict at the hard cap', () => {
  const d = ambiguousDetector();
  // A line every second, so the quiet window never once expires. The cap
  // runs from the first of them (see the detector's own comment: from
  // whichever came last, the probe or the start of the output).
  const firstAtMs = PROBE_AT_MS + 1000;
  const capAtMs = firstAtMs + PROBE_REPLY_MAX_WAIT_MS;
  for (let i = 0; i <= 8; i++) {
    const atMs = firstAtMs + i * 1000;
    assert.equal(d.ingestProbeReply(`chatter frame ${i + 1}`, atMs), null);
    if (atMs < capAtMs) {
      assert.equal(d.tick(atMs), null, `concluded early at ${atMs} — the quiet window cannot have expired`);
    }
  }
  const decision = d.tick(capAtMs);
  assert.equal(decision.type, 'unidentified');
  assert.equal(decision.sample.length, UNIDENTIFIED_SAMPLE_MAX_LINES,
    'the sample is a recognisable excerpt, not a log — the terminal already has all of it');
  assert.deepEqual(decision.sample, ['chatter frame 1', 'chatter frame 2', 'chatter frame 3',
    'chatter frame 4', 'chatter frame 5']);
});

check('a sample line is truncated, so one runaway line cannot become the banner', () => {
  const d = ambiguousDetector();
  const lineAtMs = PROBE_AT_MS + 50;
  d.ingestProbeReply('z'.repeat(UNIDENTIFIED_SAMPLE_MAX_CHARS * 4), lineAtMs);
  const decision = d.tick(lineAtMs + PROBE_REPLY_QUIET_MS);
  assert.equal(decision.sample[0].length, UNIDENTIFIED_SAMPLE_MAX_CHARS);
});

// SILENCE IS NOT THIS STATE. It is the factory-default case (Ad hoc is not
// on out of the box) and the only one the toggleLog nudge exists to rescue,
// so it keeps its own named outcome. Folding the two together would make
// every stock radio permanently unidentifiable.
check('silence keeps its own named outcome, tagged apart from an unrecognised reply', () => {
  const d = ambiguousDetector();
  const decision = d.tick(AMBIGUITY_TIMEOUT_MS * 3);
  assert.equal(decision.type, 'ask');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(decision.evidence, 'silence',
    'the two collapsed situations must be distinguishable without inferring it');
  assert.notEqual(d.state.status, DETECTOR_STATUS.UNIDENTIFIED);
});

check('a blank probe reply is not evidence — Berndt opens its reply with one', () => {
  const d = ambiguousDetector();
  assert.equal(d.ingestProbeReply('', PROBE_AT_MS + 10), null);
  assert.equal(d.ingestProbeReply('   \t ', PROBE_AT_MS + 20), null);
  const decision = d.tick(AMBIGUITY_TIMEOUT_MS * 3);
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL,
    'whitespace must still count as silence, not as an answer nobody understood');
});

check('a line arriving after the silence verdict concludes unidentified instead', () => {
  const d = ambiguousDetector();
  d.tick(AMBIGUITY_TIMEOUT_MS * 3);
  assert.equal(d.state.status, DETECTOR_STATUS.CANDIDATE);
  const lineAtMs = AMBIGUITY_TIMEOUT_MS * 4;
  assert.equal(d.ingestLine('WX7 42 ready', lineAtMs), null);
  assert.equal(d.tick(lineAtMs + PROBE_REPLY_QUIET_MS - 1), null,
    'the cap must not run from the long-past probe and cut the first burst short');
  const decision = d.tick(lineAtMs + PROBE_REPLY_QUIET_MS);
  assert.equal(decision.type, 'unidentified');
  assert.deepEqual(decision.sample, ['WX7 42 ready']);
});

// ── The Monster dump is recognised wherever it turns up ────────────────

check('a Monster option dump on the SECOND reply line still confirms Monster', () => {
  for (const marker of MONSTER_DUMP_LINES) {
    const d = ambiguousDetector();
    assert.equal(d.ingestProbeReply('WX7 42 ready', PROBE_AT_MS + 10), null);
    const decision = d.ingestProbeReply(marker, PROBE_AT_MS + 20);
    assert.equal(decision.type, 'auto', `${marker} was not recognised as the Monster dump`);
    assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
    assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  }
});

check('a Monster option dump self-corrects an unidentified verdict', () => {
  for (const marker of MONSTER_DUMP_LINES) {
    const d = ambiguousDetector();
    const lineAtMs = PROBE_AT_MS + 10;
    d.ingestProbeReply('WX7 42 ready', lineAtMs);
    assert.equal(d.tick(lineAtMs + PROBE_REPLY_QUIET_MS).type, 'unidentified');
    const decision = d.ingestLine(marker, lineAtMs + 20000);
    assert.equal(decision.type, 'auto', `${marker} stayed invisible outside a probe reply`);
    assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
  }
});

// The verbatim `?` reply from the 2026-09-10 hardware capture. `?` is this
// build's "input not recognised" response, so the ETM listing is the reply
// the probe reliably draws — which is what keeps a genuine Berndt owner on a
// named question instead of in the residual bucket.
check('a Berndt ETM probe reply stays a NAMED ask, never the residual bucket', () => {
  for (const line of ['ETM at 01.01.1970 - 00:34 Local', '01 0000           8730  28']) {
    const d = ambiguousDetector();
    const decision = d.ingestProbeReply(line, PROBE_AT_MS + 10);
    assert.equal(decision && decision.type, 'ask', `${line} no longer matches a Berndt fingerprint`);
    assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
    assert.equal(decision.evidence, 'fingerprint');
    assert.equal(d.state.status, DETECTOR_STATUS.CANDIDATE,
      'still only ever an ask — Berndt is never auto-selected');
  }
});

check('a Monster marker is tested before any Berndt fingerprint', () => {
  const d = ambiguousDetector();
  // Both shapes in one line: Monster must win, because a false Berndt is the
  // failure that silently remaps the user's keyboard.
  const decision = d.ingestProbeReply('Available options: 01 0000           8730  28', PROBE_AT_MS + 10);
  assert.equal(decision.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_MONSTER);
});

check('isMonsterOptionDump does not fire on an ordinary status frame or on noise', () => {
  assert.equal(isMonsterOptionDump(OFFICIAL_LINE), false);
  assert.equal(isMonsterOptionDump(MONSTER_LINE), false);
  assert.equal(isMonsterOptionDump('28\t12'), false);
  assert.equal(isMonsterOptionDump('Bandspread is off'), false, 'the band line needs its colon and space');
  assert.equal(isMonsterOptionDump(''), false);
  assert.equal(isMonsterOptionDump(null), false);
});

// ── Never downgrade, and never bury a named question ──────────────────

check('a real status frame self-corrects an unidentified verdict', () => {
  const d = ambiguousDetector();
  const lineAtMs = PROBE_AT_MS + 10;
  d.ingestProbeReply('WX7 42 ready', lineAtMs);
  d.tick(lineAtMs + PROBE_REPLY_QUIET_MS);
  const decision = d.ingestLine(OFFICIAL_LINE, lineAtMs + 20000);
  assert.equal(decision.type, 'auto');
  assert.equal(decision.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
});

check('a CONFIRMED profile never collects evidence and never becomes unidentified', () => {
  const d = createFirmwareDetector();
  d.ingestLine(OFFICIAL_LINE, 0);
  for (let i = 0; i < UNIDENTIFIED_SAMPLE_MAX_LINES + 3; i++) {
    assert.equal(d.ingestLine(`WX7 42 ready ${i}`, AMBIGUITY_TIMEOUT_MS * 10 + i), null);
  }
  assert.equal(d.tick(AMBIGUITY_TIMEOUT_MS * 20), null);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_OFFICIAL,
    'a proved identity must not be downgradeable by noise');
});

check('a persisted confirmation is equally immune to unrecognised traffic', () => {
  const d = createFirmwareDetector({ persistedProfileId: DEVICE_IDS.ATS_MINI_BERNDT });
  assert.equal(d.ingestLine('WX7 42 ready', AMBIGUITY_TIMEOUT_MS * 10), null);
  assert.equal(d.tick(AMBIGUITY_TIMEOUT_MS * 20), null);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
});

check('a named Berndt question is not buried under a residual verdict', () => {
  const d = createFirmwareDetector();
  const ask = d.ingestLine('28\t12', AMBIGUITY_TIMEOUT_MS + 1);
  assert.equal(ask.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(ask.evidence, 'fingerprint');
  assert.equal(d.ingestLine('WX7 42 ready', AMBIGUITY_TIMEOUT_MS + 200), null);
  assert.equal(d.tick(AMBIGUITY_TIMEOUT_MS * 10), null,
    'the user already has a named question on screen; replacing it loses their answer');
  assert.equal(d.state.status, DETECTOR_STATUS.CANDIDATE);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
});

check('confirming Berndt is the escape hatch out of the unidentified verdict', () => {
  const d = ambiguousDetector();
  const lineAtMs = PROBE_AT_MS + 10;
  d.ingestProbeReply('WX7 42 ready', lineAtMs);
  d.tick(lineAtMs + PROBE_REPLY_QUIET_MS);
  d.confirm(DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
  assert.equal(d.state.profileId, DEVICE_IDS.ATS_MINI_BERNDT);
  // The evidence buffer must go with it, or a later tick would re-verdict.
  assert.equal(d.tick(lineAtMs + 30000), null);
  assert.equal(d.state.status, DETECTOR_STATUS.CONFIRMED);
});

check('tick while unidentified neither re-probes nor repeats the verdict', () => {
  const d = ambiguousDetector();
  const lineAtMs = PROBE_AT_MS + 10;
  d.ingestProbeReply('WX7 42 ready', lineAtMs);
  d.tick(lineAtMs + PROBE_REPLY_QUIET_MS);
  for (const at of [lineAtMs + 10000, lineAtMs + 30000, lineAtMs + 90000]) {
    assert.equal(d.tick(at), null, 'no banner spam, and the probe was already answered');
  }
  assert.equal(d.state.status, DETECTOR_STATUS.UNIDENTIFIED);
});

check('reset clears the evidence buffer along with the state', () => {
  const d = ambiguousDetector();
  d.ingestProbeReply('WX7 42 ready', PROBE_AT_MS + 10);
  d.reset();
  assert.equal(d.state.status, DETECTOR_STATUS.UNKNOWN);
  // A stale buffer would make the next connection's first tick a verdict
  // instead of a probe.
  const decision = d.tick(AMBIGUITY_TIMEOUT_MS + 1);
  assert.equal(decision.type, 'probe');
});

check('an UNKNOWN tick still probes first, even with evidence already buffered', () => {
  const d = createFirmwareDetector();
  // Past the ambiguity window, so ingestLine buffers rather than waits.
  assert.equal(d.ingestLine('WX7 42 ready', AMBIGUITY_TIMEOUT_MS + 1), null);
  const decision = d.tick(AMBIGUITY_TIMEOUT_MS + 500);
  assert.equal(decision.type, 'probe', 'a probe is free and may still draw the Monster dump');
});

check('decisionKey separates an unidentified verdict from a dismissed profile', () => {
  assert.equal(decisionKey({ type: 'ask', profileId: DEVICE_IDS.ATS_MINI_BERNDT }), DEVICE_IDS.ATS_MINI_BERNDT);
  assert.equal(decisionKey({ type: 'unidentified', profileId: null }), 'unidentified');
  // The banner's de-dup ref starts at null; keying on profileId would read
  // "names nobody" as "the one I already dismissed" and swallow the banner.
  assert.notEqual(decisionKey({ type: 'unidentified', profileId: null }), null);
});

// ── Safe by construction: no new refusal rule was written for it ───────

check('an unidentified radio inherits every existing write refusal', () => {
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  assert.equal(shouldSendLogToggleOnConnect({
    detectorStatus: DETECTOR_STATUS.UNIDENTIFIED,
    detectorProfileId: null,
    officialProfileId: official.id,
    logToggleSupported: true,
    askPending: false,
  }), false, "the nudge can only ever send official's 't' — not to a radio nobody identified");

  const gapMs = unpromptedWriteGapMs({
    detectorStatus: DETECTOR_STATUS.UNIDENTIFIED,
    detectorProfileId: null,
    officialProfileId: official.id,
    activeGapMs: official.commandGapMs,
    unidentifiedGapMs: UNIDENTIFIED_COMMAND_GAP_MS,
  });
  assert.equal(gapMs, UNIDENTIFIED_COMMAND_GAP_MS, 'it falls off both allowlist branches');
  assert.equal(allowsUnpromptedWrite(gapMs), false);
});

check('only the unidentified verdict raises a pacing floor', () => {
  assert.equal(
    pacingFloorMs({ detectorStatus: DETECTOR_STATUS.UNIDENTIFIED, unidentifiedGapMs: PACING_UNIDENTIFIED_GAP_MS }),
    PACING_UNIDENTIFIED_GAP_MS,
  );
  // UNKNOWN and AMBIGUOUS happen on every ordinary connection and usually
  // resolve on their own — slowing every stock radio's first click to
  // Berndt's pace to cover them would be a cost paid by everyone.
  for (const status of [DETECTOR_STATUS.UNKNOWN, DETECTOR_STATUS.AMBIGUOUS,
    DETECTOR_STATUS.CANDIDATE, DETECTOR_STATUS.CONFIRMED, null, undefined]) {
    assert.equal(pacingFloorMs({ detectorStatus: status, unidentifiedGapMs: PACING_UNIDENTIFIED_GAP_MS }), 0,
      `${status} must not raise a floor`);
  }
  assert.equal(pacingFloorMs({ detectorStatus: DETECTOR_STATUS.UNIDENTIFIED, unidentifiedGapMs: 0 }), 0);
});

check('the identity gap and the floor are the same registry-derived number', () => {
  assert.equal(PACING_UNIDENTIFIED_GAP_MS, UNIDENTIFIED_COMMAND_GAP_MS,
    'the hook must re-export the moved constant, not keep a second copy');
  assert.equal(PACING_UNIDENTIFIED_GAP_MS, getDevice(DEVICE_IDS.ATS_MINI_BERNDT).commandGapMs);
});

check('effectiveGapMs takes the longer of the profile gap and the floor', () => {
  assert.equal(effectiveGapMs({ profileGapMs: 0, floorMs: 0 }), 0);
  assert.equal(effectiveGapMs({ profileGapMs: 0, floorMs: 5200 }), 5200);
  assert.equal(effectiveGapMs({ profileGapMs: 5200, floorMs: 0 }), 5200);
  assert.equal(effectiveGapMs({ profileGapMs: 9000, floorMs: 5200 }), 9000);
  assert.equal(effectiveGapMs({ profileGapMs: null, floorMs: undefined }), 0,
    'an unpaced session must still read a plain 0, so it never touches the clock');
});

// THE CASE THE PROFILE GAP COULD NOT COVER. `_reserveWrite` reads the ACTIVE
// profile, and no profile is ever switched to on an unidentified radio — so
// before the floor, every button on screen wrote unpaced while the app was
// telling the user the opposite.
check('a pacing floor paces user-initiated writes on both transports', () => {
  for (const makeTransport of [() => new UsbSerialTransport(), () => new BleTransport()]) {
    const transport = makeTransport();
    transport.setProfile(getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL));
    assert.equal(transport._reserveWrite().gapMs, 0,
      'an identified ordinary radio keeps its exact existing timing');

    transport.setPacingFloorMs(UNIDENTIFIED_COMMAND_GAP_MS);
    const first = transport._reserveWrite();
    assert.equal(first.gapMs, UNIDENTIFIED_COMMAND_GAP_MS);
    const second = transport._reserveWrite();
    assert.ok(second.dueAt - first.dueAt >= UNIDENTIFIED_COMMAND_GAP_MS,
      'the second write must wait out a full window behind the first');

    // And the floor comes back down when an answer arrives.
    transport.setPacingFloorMs(0);
    assert.equal(transport._reserveWrite().gapMs, 0);
  }
});

check('the pacing floor reaches both transports, never only the active one', () => {
  const code = stripComments(fs.readFileSync(
    new URL('../src/services/ConnectionService.js', import.meta.url), 'utf8'));
  const start = code.indexOf('_syncPacingFloor() {');
  assert.ok(start > 0, 'ConnectionService must own the floor — the detector state lives there');
  const body = code.slice(start, code.indexOf('\n  }', start));
  assert.match(body, /transports\.usb\.setPacingFloorMs/);
  assert.match(body, /transports\.ble\.setPacingFloorMs/);
  assert.match(body, /commandGapChanged/,
    'a 5 s wait with nothing on screen saying why is indistinguishable from a hang');
  // Every place the answer can change has to push the new floor.
  for (const caller of ['_beginDetection', 'confirmProfile', 'resetFirmwareChoice', 'disconnect']) {
    // The method DEFINITION, not the first mention — `disconnect(` also
    // appears as a call inside connect().
    const at = code.search(new RegExp(`\\n  (?:async )?${caller}\\(`));
    assert.ok(at > 0, `${caller} is gone`);
    assert.match(code.slice(at, code.indexOf('\n  }', at)), /_syncPacingFloor\(\)/,
      `${caller} leaves a stale pacing floor behind`);
  }
});

check('the unidentified branch applies no profile and persists nothing', () => {
  const code = stripComments(fs.readFileSync(
    new URL('../src/services/ConnectionService.js', import.meta.url), 'utf8'));
  const start = code.indexOf("decision.type === 'unidentified'");
  assert.ok(start > 0, 'the decision funnel has no unidentified branch');
  const branch = code.slice(start, code.indexOf("decision.type === 'probe'", start));
  assert.equal(/setProfile/.test(branch), false,
    'there is no profile to switch to — that is the entire point of the state');
  assert.equal(/writePersistedFirmwareChoice/.test(branch), false,
    'confirmProfile stays the sole writer of that storage; the device key is shared by every board of this revision');
  assert.equal(/writeRaw/.test(branch), false,
    'the probe was already answered — just not in a language anything here reads');
  assert.match(branch, /_syncPacingFloor\(\)/);
  assert.match(branch, /firmwareUnidentified/, 'the terminal must say what happened');
  assert.match(branch, /eventBus\.emit\('firmwareDetection', decision\)/,
    'the banner rides on this event');
});

// ── The copy must not name a firmware it could not identify ────────────

check('the unidentified banner copy names no firmware in any locale', () => {
  // Per locale, because the claim is a sentence: an English regex over a
  // German string proves nothing. The escape-hatch BUTTON may name Berndt —
  // that is the user asserting it, not the app.
  const forbidden = {
    en: [/berndt/i, /monster/i, /\bofficial\b/i],
    pl: [/berndt/i, /monster/i, /oficjaln/i],
    de: [/berndt/i, /monster/i, /offiziell/i],
    it: [/berndt/i, /monster/i, /ufficiale/i],
  };
  for (const [locale, patterns] of Object.entries(forbidden)) {
    const rel = `src/i18n/messages/${locale}/FirmwareBanner.json`;
    const messages = JSON.parse(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
    const block = messages.unidentified;
    assert.ok(block, `${rel}: the unidentified branch has no copy at all`);
    for (const key of ['title', 'description']) {
      for (const pattern of patterns) {
        assert.equal(pattern.test(block[key]), false,
          `${rel}: unidentified.${key} names a firmware the detector could not identify (${pattern})`);
      }
    }
    // It must still say what it DOES know: the radio answered, and writes
    // are being spaced out.
    assert.match(block.description, /\{seconds\}/,
      `${rel}: the copy must state the pace it imposes, not just that it imposed one`);
    assert.ok(block.sampleLabel, `${rel}: the evidence list needs a label`);
    assert.ok(block.actuallyBerndt, `${rel}: the escape hatch is the only action this branch offers`);
  }
  // And the non-English catalogues must actually be translated.
  const en = JSON.parse(fs.readFileSync(new URL('../src/i18n/messages/en/FirmwareBanner.json', import.meta.url), 'utf8'));
  for (const locale of ['pl', 'de', 'it']) {
    const other = JSON.parse(fs.readFileSync(new URL(`../src/i18n/messages/${locale}/FirmwareBanner.json`, import.meta.url), 'utf8'));
    for (const key of ['title', 'description', 'sampleLabel']) {
      assert.notEqual(other.unidentified[key], en.unidentified[key],
        `${locale}: unidentified.${key} is still the English string`);
    }
  }
});

check('the unidentified terminal line names no firmware either, in any locale', () => {
  const forbidden = {
    en: [/berndt/i, /monster/i, /\bofficial\b/i],
    pl: [/berndt/i, /monster/i, /oficjaln/i],
    de: [/berndt/i, /monster/i, /offiziell/i],
    it: [/berndt/i, /monster/i, /ufficiale/i],
  };
  for (const [locale, patterns] of Object.entries(forbidden)) {
    const rel = `src/i18n/messages/${locale}/connection.json`;
    const messages = JSON.parse(fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8'));
    const line = messages.firmwareUnidentified;
    assert.ok(line, `${rel}: connection.firmwareUnidentified is missing`);
    for (const pattern of patterns) {
      assert.equal(pattern.test(line), false, `${rel}: firmwareUnidentified names ${pattern}`);
    }
    assert.match(line, /\{seconds\}/, `${rel}: the log line must state the pace`);
  }
});

check('the banner renders the unidentified branch and offers only the escape hatch', () => {
  const raw = fs.readFileSync(
    new URL('../src/components/FirmwareBanner/FirmwareBanner.js', import.meta.url), 'utf8');
  const code = stripComments(raw);
  assert.match(code, /decision\?\.type === 'unidentified'/,
    'the banner must branch on the decision TYPE — an unidentified decision carries no profileId to match');
  const start = code.indexOf('isUnidentified) {');
  assert.ok(start > 0);
  const branch = code.slice(start, code.indexOf('} else if (isBerndtAsk)', start));
  assert.equal(/primaryAction =/.test(branch), false,
    'there is nothing to apply — a primary action would be a guess with a button on it');
  assert.match(branch, /unidentified\.actuallyBerndt/);
  assert.match(branch, /decision\.sample/, 'the evidence the verdict rests on has to be visible');
});

// --- Serial port handoff — UsbSerialTransport.releasePort() and
// ConnectionService.releasePortForHandoff() ---
//
// esptool-js needs the SAME SerialPort ConnectionService already holds — the
// user already granted access to it via requestPort() — rather than forcing
// a second browser picker for hardware already connected. disconnect()
// cannot be reused for this: it nulls this.port before anything else can
// claim it. releasePort() runs the identical teardown but returns the port
// object instead of dropping it.
{
  // A SerialPort stand-in that records what was done to it.
  const makePort = () => {
    const log = [];
    return {
      log,
      readable: null,
      writable: null,
      async close() { log.push('close'); },
      getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; },
    };
  };

  // --- disconnect()'s own post-refactor behaviour, tested directly against
  // the transport rather than resting on a manual statement-by-
  // statement comparison with the pre-refactor body. ---
  await checkAsync('disconnect() still closes the port, clears connected, and emits connectionChange exactly once', async () => {
    const transport = new UsbSerialTransport();
    const port = makePort();
    transport.port = port;
    transport._connected = true;

    const seen = [];
    const handler = payload => seen.push(payload);
    eventBus.on('connectionChange', handler);
    let result;
    try {
      result = await transport.disconnect();
    } finally {
      eventBus.off('connectionChange', handler);
    }

    assert.equal(result, undefined, 'disconnect() must keep resolving undefined — releasePort() is the one that returns the port');
    assert.ok(port.log.includes('close'), 'disconnect() must still close the port');
    assert.equal(transport.port, null);
    assert.equal(transport.connected, false);
    assert.deepEqual(seen, [false], 'exactly one connectionChange(false)');
  });

  // --- The device-lost collapse-to-null: a close() failure
  // isDeviceLostError does NOT recognise lands in _teardown()'s OUTER catch,
  // not the inner one, and must still result in null rather than handing out
  // a port that never actually closed (esptool-js's later port.open() would
  // otherwise fail with InvalidStateError, indistinguishable from a bad
  // cable to the user). ---
  await checkAsync('releasePort returns null, not an unclosed port, when close() fails for a reason isDeviceLostError does not recognise', async () => {
    const transport = new UsbSerialTransport();
    const port = {
      readable: null,
      writable: null,
      async close() { throw new Error('port is wedged'); },
      getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; },
    };
    transport.port = port;
    transport._connected = true;

    const released = await transport.releasePort();

    assert.equal(released, null, 'a port whose close() failed for an unrecognised reason must never be handed to a caller');
    assert.equal(transport.port, null, 'the transport must still drop its own reference even though close() failed');
  });

  await checkAsync('releasePortForHandoff while disconnected yields no port rather than throwing', async () => {
    assert.equal(await connectionService.releasePortForHandoff(), null);
  });

  const usb = connectionService.transports.usb;
  const port = makePort();
  usb.port = port;
  connectionService.active = 'usb';

  try {
    let handed;
    await checkAsync('releasePortForHandoff hands the caller the SAME SerialPort object', async () => {
      handed = await connectionService.releasePortForHandoff();
      assert.equal(handed, port, 'the caller receives the same SerialPort object');
    });

    await checkAsync('the port is closed before it is handed over', async () => {
      assert.ok(port.log.includes('close'), 'close() must run as part of the handoff teardown');
    });

    await checkAsync('the transport drops its reference — the caller now owns the port', async () => {
      assert.equal(usb.port, null, 'this.port must be null afterwards: the transport no longer owns it');
    });

    await checkAsync('a released port is not handed out twice', async () => {
      assert.equal(await connectionService.releasePortForHandoff(), null,
        'a second call has nothing left to give');
    });
  } finally {
    connectionService.active = null;
    connectionService.transports.usb = new UsbSerialTransport();
  }
}

// --- A throwing connectionChange listener must not leave the
// service half torn down. EventBus.emit() (src/class/EventBus.js) has no
// try/catch around listener invocation, and UsbSerialTransport._teardown()
// ends with `eventBus.emit('connectionChange', false)` — so a listener that
// throws there rejects the promise releasePortForHandoff() returns. The
// six service-level clears (active, _asleep, the detector timer, _detector,
// _deviceKey, the pacing floor) must already have run by then, exactly as
// disconnect() clears first and awaits last — otherwise a throwing listener
// reaches the exact stuck state ("active" wedged at 'usb', the detector
// timer still armed, the port already dead) an earlier fix was written to
// eliminate, through a different door. Pins the STATE, not whether the call
// rejects — rejecting here is EventBus's existing, unrelated behaviour.
await checkAsync('a connectionChange listener that throws still leaves active cleared and the detector timer stopped', async () => {
  const usb = connectionService.transports.usb;
  usb.port = {
    readable: null,
    writable: null,
    async close() {},
    getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; },
  };
  connectionService.active = 'usb';
  connectionService._connectedAtMs = Date.now();
  connectionService._deviceKey = 'usb:test:throwing-listener';
  // Cleared before _syncPacingFloor ever reads it (see the reordered
  // releasePortForHandoff) — its shape doesn't matter, only that it starts
  // truthy and ends null.
  connectionService._detector = {};
  connectionService._startDetectorTimer();

  const throwingHandler = () => { throw new Error('a misbehaving connectionChange listener'); };
  eventBus.on('connectionChange', throwingHandler);
  try {
    await connectionService.releasePortForHandoff();
  } catch (_err) {
    // Expected — EventBus has no try/catch around listener invocation, and
    // that is not what this test is pinning down. See assertions below.
  } finally {
    eventBus.off('connectionChange', throwingHandler);
  }

  assert.equal(connectionService.active, null,
    'active must be cleared even when a connectionChange listener throws during teardown');
  assert.equal(connectionService._detectorTimerId, null,
    'the detector timer must be stopped even when a connectionChange listener throws during teardown');
  assert.equal(connectionService._detector, null,
    'the detector must be cleared even when a connectionChange listener throws during teardown');

  connectionService.active = null;
  connectionService.transports.usb = new UsbSerialTransport();
});

await checkAsync('BLE cannot be flashed, so handoff reports no port instead of throwing', async () => {
  connectionService.active = 'ble';
  try {
    assert.equal(await connectionService.releasePortForHandoff(), null);
  } finally {
    connectionService.active = null;
  }
});

console.log(`\n${passed} assertions passed`);
