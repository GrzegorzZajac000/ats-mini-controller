// App code (not a port). The device abstraction: the RTL HF-path rules and the
// external converter's mapping, moved out of SdrService as pure functions.
// A golden table runs every frequency × HF mode × V4 × converter offset
// through BOTH the service methods and the new functions. Now the
// service calls these functions, so that comparison checks the wiring; the
// rules themselves are pinned by the recorded hashes
// (tests/unit/fixtures/sdrRtlsdrPaths.golden.json, "each combination gives
// what SdrService gave before the delegation", which says how to re-record them).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { MAX_TUNE_HZ } from '@/sdr/tuning';
import { BLOG_V4_UPCONVERTER_HZ as HF_UPCONVERTER_HZ } from '@/sdr/tuner/blogV4.js';
import {
  displayToDevice, deviceToDisplay, offsetHzFromMhz, sanitizeConverterOffsetMhz,
} from '@/sdr/sources/frequencyMap.js';
import { RTLSDR_STATIC_CAPABILITIES, rangesFor, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import {
  HF_MODES, canCentreOn, coerceHfMode, directMethodFor, hfRuleSettings, isHfMode, isV4Device, isV4LiteDevice, isV4LiteStrings,
  isV4Strings, lowestCentreHz, stickHzFor,
} from '@/sdr/sources/rtlsdr/rtlsdrPaths.js';

const V4_INFO = Object.freeze({ label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D' });
const CLASSIC_INFO = Object.freeze({ label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T' });
// A Blog V4L (basic support, 2026-11-03): its R828S answers like an R820T
// and the identity names it R828S; every HF rule sees its path off.
const V4L_INFO = Object.freeze({ label: 'Blog V4L', manufacturer: 'RTLSDRBlog', tuner: 'R828S' });

const FREQUENCIES = [
  0, 1, 100_000, 4_999_999, 5_000_000, 5_000_001, 7_100_000, 14_200_000, 23_999_999, 24_000_000,
  24_000_001, 27_000_000, 28_799_999, 28_800_000, 28_800_001, 30_000_000, 98_800_000, 124_999_999,
  125_000_000, 144_000_000, 145_500_000, 433_920_000, 1_090_000_000, MAX_TUNE_HZ, MAX_TUNE_HZ + 1, 1_800_000_000,
];
const MODES = [...HF_MODES, 'bogus', undefined];
// Ham It Up (−125 MHz), a downconverter, a fractional and a tiny offset,
// none, and the values the service treats as none.
const OFFSETS = [0, -125, 125, 100, 0.5, -0.0001, 7.1, undefined, null, Number.NaN];

// The recorded per-combination hashes (see the test that reads them).
const PATHS_GOLDEN = path.join(process.cwd(), 'tests/unit/fixtures/sdrRtlsdrPaths.golden.json');
const RECORD = process.env.SDR_GOLDEN_RECORD === '1';
const STICK_NAMES = new Map([[CLASSIC_INFO, 'classic'], [V4_INFO, 'v4'], [null, 'none'], [V4L_INFO, 'v4l']]);
const STICKS = [CLASSIC_INFO, V4_INFO, null, V4L_INFO];
const combinationKey = (settings, info) =>
  `hfMode=${String(settings.hfMode)} offset=${String(settings.converterOffsetMhz)} stick=${STICK_NAMES.get(info)}`;
const shortHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);

// Everything a golden row or loadProfile touches, put back after each test.
const saved = {};
const FIELDS = ['settings', 'deviceInfo', 'activeVfoId', 'profileKey', 'lastProfileKey'];
beforeEach(() => {
  for (const field of FIELDS) saved[field] = sdrService[field];
  saved.vfos = JSON.stringify(sdrService.vfos);
});
afterEach(() => {
  for (const field of FIELDS) sdrService[field] = saved[field];
  sdrService.vfos = JSON.parse(saved.vfos);
  sdrService.recordingEngine.disarmSchedule();
});

// Each combination, set on the live service as its state.
function* combinations() {
  for (const hfMode of MODES) {
    for (const converterOffsetMhz of OFFSETS) {
      for (const info of STICKS) {
        const settings = { ...saved.settings, hfMode, converterOffsetMhz };
        sdrService.settings = settings;
        sdrService.deviceInfo = info;
        // `rules`: what the HF rules read for this stick (a V4L: HF off).
        yield { settings, info, v4: isV4Device(info), rules: hfRuleSettings(settings, isV4LiteDevice(info)) };
      }
    }
  }
}

describe('the HF-path rules give exactly what SdrService gives', () => {
  it('isV4Device is isV4Stick()', () => {
    const infos = [
      V4_INFO, CLASSIC_INFO, null, undefined, { ...V4_INFO, tuner: 'R820T' }, { ...V4_INFO, tuner: null },
      { ...V4_INFO, label: ' Blog V4 ', manufacturer: ' RTLSDRBlog ' }, { ...V4_INFO, label: 'blog v4' },
      { ...V4_INFO, manufacturer: null }, { tuner: 'R828D' },
    ];
    for (const info of infos) {
      sdrService.deviceInfo = info;
      expect(isV4Device(info), JSON.stringify(info)).toBe(sdrService.isV4Stick());
    }
    expect(isV4Strings({ manufacturerName: 'RTLSDRBlog', productName: 'Blog V4' })).toBe(true);
    expect(isV4Strings({ manufacturerName: 'Nooelec', productName: 'NESDR SMArt v4' })).toBe(false);
  });

  it('stickHzFor, directMethodFor, canCentreOn, lowestCentreHz over the golden table', () => {
    let rows = 0;
    for (const { settings, v4, rules } of combinations()) {
      expect(lowestCentreHz(settings)).toBe(sdrService.lowestCentreHz());
      for (const hz of FREQUENCIES) {
        const at = `${settings.hfMode} ${settings.converterOffsetMhz} v4=${v4} ${hz}`;
        expect(stickHzFor(settings, hz), at).toBe(sdrService.stickHzFor(hz));
        // The V4 argument given, as connect passes the strings' verdict…
        for (const flag of [true, false]) {
          expect(directMethodFor(rules, hz, flag), `${at} ${flag}`).toBe(sdrService.directMethodFor(hz, flag));
          expect(canCentreOn(rules, hz, flag), `${at} ${flag}`).toBe(sdrService.canCentreOn(hz, flag));
        }
        // …and left out: the service's default is the open stick's isV4Stick().
        expect(directMethodFor(rules, hz, v4), at).toBe(sdrService.directMethodFor(hz));
        expect(canCentreOn(rules, hz, v4), at).toBe(sdrService.canCentreOn(hz));
        rows += 1;
      }
    }
    expect(rows).toBe(MODES.length * OFFSETS.length * STICKS.length * FREQUENCIES.length);
  });

  // The service methods ARE these functions (SdrService delegates),
  // so the comparisons above check the wiring (the service's own state, its
  // default V4 verdict) and no longer the rules. This test pins the rules:
  // each combination's outputs (lowestCentreHz, then per frequency
  // stickHzFor, directMethodFor and canCentreOn with V4 true, false and the
  // stick's own verdict, and the service's defaults) as today's SdrService
  // computed them BEFORE the delegation (2026-10-16), one short hash per
  // combination in tests/unit/fixtures/sdrRtlsdrPaths.golden.json, so a
  // failure names the combination that moved. A change here is a behaviour
  // change of the HF paths, never a refactor.
  //
  // To change it on purpose: re-record with
  //   SDR_GOLDEN_RECORD=1 TZ=UTC yarn vitest run tests/unit/sdrRtlsdrPaths.test.js
  // then check that only the combinations the change moves changed (diff the
  // file against its previous copy).
  // Extending the table (a frequency, a mode, an offset) re-records every
  // hash: first confirm the old table still passes, then extend and record.
  //
  // Re-recorded 2026-10-16 (HF Auto is the Q branch on a
  // non-V4 stick, a hardware finding): exactly the 30 hfMode=auto combinations
  // moved (10 offsets × 3 sticks; the V4 rows too, because every row also
  // records directMethodFor with v4 false), no other combination.
  //
  // Extended 2026-11-03 for the Blog V4L (basic support): the `stick=v4l`
  // rows are new (the rules read hfRuleSettings, HF off); every earlier
  // row's hash is unchanged (their rule settings are the stored ones).
  it('each combination gives what SdrService gave before the delegation (one recorded hash per combination)', () => {
    const actual = {};
    for (const { settings, info, v4, rules } of combinations()) {
      const outputs = [lowestCentreHz(settings)];
      for (const hz of FREQUENCIES) {
        outputs.push(
          stickHzFor(settings, hz),
          directMethodFor(rules, hz, true), directMethodFor(rules, hz, false), directMethodFor(rules, hz, v4),
          canCentreOn(rules, hz, true), canCentreOn(rules, hz, false), canCentreOn(rules, hz, v4),
          sdrService.directMethodFor(hz), sdrService.canCentreOn(hz),
        );
      }
      actual[combinationKey(settings, info)] = shortHash(outputs);
    }
    expect(Object.keys(actual)).toHaveLength(MODES.length * OFFSETS.length * STICKS.length);
    if (RECORD) {
      writeFileSync(PATHS_GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
      return;
    }
    const recorded = JSON.parse(readFileSync(PATHS_GOLDEN, 'utf8'));
    for (const [key, hash] of Object.entries(actual)) expect(hash, key).toBe(recorded[key]);
    expect(Object.keys(recorded).sort()).toEqual(Object.keys(actual).sort());
  });

  it('coerceHfMode is setHfMode\'s own: unknown modes refused, direct sampling on a V4 back to auto', async () => {
    for (const info of [CLASSIC_INFO, V4_INFO]) {
      for (const mode of [...HF_MODES, 'bogus', '', null, undefined, 'AUTO']) {
        sdrService.settings = { ...saved.settings, hfMode: 'converter' };
        sdrService.deviceInfo = info;
        const result = await sdrService.setHfMode(mode);
        expect(result).toEqual({ recentredHz: null });
        const coerced = coerceHfMode(mode, isV4Device(info));
        // Refused: the service leaves the mode as it was.
        expect(sdrService.settings.hfMode, `${info.label} ${mode}`).toBe(coerced ?? 'converter');
        expect(isHfMode(mode)).toBe(coerced !== null);
      }
    }
  });

  it('a Blog V4L has no HF path yet: setHfMode leaves the stored mode, coerceHfMode gives the tuner path', async () => {
    for (const mode of [...HF_MODES, 'bogus']) {
      sdrService.settings = { ...saved.settings, hfMode: 'auto' };
      sdrService.deviceInfo = V4L_INFO;
      expect(await sdrService.setHfMode(mode)).toEqual({ recentredHz: null });
      expect(sdrService.settings.hfMode, String(mode)).toBe('auto');
      expect(coerceHfMode(mode, false, true)).toBe(isHfMode(mode) ? 'off' : null);
    }
  });
});

describe('the capabilities the service publishes', () => {
  // Design §5.1 / §5.7: with no stick (never opened, or after a Disconnect)
  // the static descriptor, whatever HF path the last profile left in state;
  // with one, the open stick's descriptor for its HF path.
  it('no device info: the static descriptor; an open stick: its own', () => {
    sdrService.deviceInfo = null;
    for (const hfMode of ['off', 'converter', 'directQ', 'auto']) {
      sdrService.settings = { ...saved.settings, hfMode, converterOffsetMhz: -125 };
      expect(sdrService.snapshotSettings().capabilities, hfMode).toBe(RTLSDR_STATIC_CAPABILITIES);
    }
    sdrService.deviceInfo = V4_INFO;
    sdrService.settings = { ...saved.settings, hfMode: 'off', converterOffsetMhz: 0 };
    expect(sdrService.snapshotSettings().capabilities).toBe(rtlsdrCapabilities(V4_INFO, sdrService.settings));
    expect(sdrService.capabilities.ranges).toEqual([{ fromHz: 24_000_000, toHz: MAX_TUNE_HZ }]);
  });
});

describe('the converter offset (frequencyMap, generic)', () => {
  it('maps display ↔ device Hz with the service\'s arithmetic', () => {
    for (const offset of OFFSETS) {
      sdrService.settings = { ...saved.settings, converterOffsetMhz: offset };
      for (const hz of FREQUENCIES) {
        expect(displayToDevice(hz, offset)).toBe(sdrService.stickHzFor(hz));
        expect(deviceToDisplay(displayToDevice(hz, offset), offset)).toBeCloseTo(hz, 3);
      }
    }
    expect(offsetHzFromMhz(-125)).toBe(-125_000_000);
    expect(offsetHzFromMhz(undefined)).toBe(0);
  });

  it('a stored offset that is not a finite number is none, as loadProfile reads it', () => {
    for (const [value, expected] of [[-125, -125], [0.5, 0.5], [Number.NaN, 0], [Infinity, 0], ['5', 0], [null, 0], [undefined, 0]]) {
      expect(sanitizeConverterOffsetMhz(value), String(value)).toBe(expected);
      sdrService.profiles.sticks['3034:10296:OFFSET'] = { converterOffsetMhz: value };
      sdrService.loadProfile({ vendorId: 3034, productId: 10296, serialNumber: 'OFFSET' });
      expect(sdrService.settings.converterOffsetMhz).toBe(expected);
    }
    delete sdrService.profiles.sticks['3034:10296:OFFSET'];
  });
});

describe('capabilities.ranges say what canCentreOn says', () => {
  it('a display frequency is inside a range exactly when the stick can centre on it', () => {
    let checked = 0;
    for (const { settings, info, v4, rules } of combinations()) {
      // A profile always carries hfMode (loadProfile); the descriptor reads a
      // missing one as the default, auto, which the auto rows already cover.
      if (settings.hfMode === undefined) continue;
      const ranges = rtlsdrCapabilities(info === V4L_INFO ? V4L_INFO : (v4 ? V4_INFO : CLASSIC_INFO), settings).ranges;
      expect(ranges).toEqual(rangesFor({ v4, hfMode: rules.hfMode, converterOffsetMhz: settings.converterOffsetMhz }));
      for (const hz of FREQUENCIES) {
        // The app's tuning clamp on top, and nothing the stick would have to
        // tune below 0 Hz for (the service never checks either end).
        if (hz > MAX_TUNE_HZ || stickHzFor(settings, hz) < 0) continue;
        const inside = ranges.some(r => hz >= r.fromHz && hz <= r.toHz);
        expect(inside, `${settings.hfMode} ${settings.converterOffsetMhz} v4=${v4} ${hz}`).toBe(canCentreOn(rules, hz, v4));
        const range = ranges.find(r => hz >= r.fromHz && hz <= r.toHz);
        if (!v4 && range) {
          // Below the floor, the path is the branch directMethodFor picks.
          const method = directMethodFor(rules, hz, false);
          const below = stickHzFor(settings, hz) < 24_000_000;
          expect(range.path ?? null).toBe(below ? { i: 'directI', q: 'directQ' }[method] : null);
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('with no converter, a V4 on HF auto is on the upconverter exactly below 28.8 MHz (the Source summary\'s rule)', () => {
    const ranges = rtlsdrCapabilities(V4_INFO, { hfMode: 'auto', converterOffsetMhz: 0 }).ranges;
    for (const hz of FREQUENCIES.filter(f => f <= MAX_TUNE_HZ)) {
      const path = ranges.find(r => hz >= r.fromHz && hz <= r.toHz)?.path ?? null;
      expect(path === 'upconverter', String(hz)).toBe(hz < HF_UPCONVERTER_HZ);
    }
  });
});

// Measured on the real stick (R820T), 2026-10-16:
// the
// I branch is dead on this stick (floor −78…−82 dB/bin, only clock spurs)
// while Q is live, and HF Auto used I below 5 MHz, so MW, LW, 160 m and
// 80 m received nothing in the default HF mode. Auto is Q for all of HF on
// a non-V4 stick; Direct sampling I stays a manual choice.
describe('HF Auto on a non-V4 stick is the Q branch everywhere below the tuner floor', () => {
  it('should pick Q for every HF frequency on Auto, and I only when chosen', () => {
    for (const hz of [0, 153_000, 1_500_000, 3_600_000, 4_999_999, 5_000_000, 7_100_000, 23_999_999]) {
      expect(directMethodFor({ hfMode: 'auto' }, hz, false), String(hz)).toBe('q');
      expect(directMethodFor({ hfMode: 'directI' }, hz, false), String(hz)).toBe('i');
    }
    expect(directMethodFor({ hfMode: 'auto' }, 1_500_000, true)).toBe('off');
  });

  it('should publish one direct-Q range below the floor on Auto, with or without a converter', () => {
    expect(rangesFor({ v4: false, hfMode: 'auto' })).toEqual([
      { fromHz: 0, toHz: 23_999_999, path: 'directQ' },
      { fromHz: 24_000_000, toHz: MAX_TUNE_HZ },
    ]);
    // A downconverter (+100 MHz): the stick's 0–24 MHz is 100–124 MHz on the antenna.
    expect(rangesFor({ v4: false, hfMode: 'auto', converterOffsetMhz: 100 })).toEqual([
      { fromHz: 100_000_000, toHz: 123_999_999, path: 'directQ' },
      { fromHz: 124_000_000, toHz: MAX_TUNE_HZ },
    ]);
    expect(rangesFor({ v4: false, hfMode: 'directI' })[0]).toEqual({ fromHz: 0, toHz: 23_999_999, path: 'directI' });
  });
});
