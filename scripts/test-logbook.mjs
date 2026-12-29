// Plain-Node assertions for the logbook's pure functions.
// Run: node scripts/test-logbook.mjs
// No test framework in this repo by design.
import assert from 'node:assert/strict';
// Used by one assertion only: the heap-snapshot probe that pins cleanStation's
// final flatten (see 'validateHeardPayload returns a station name that does
// not retain its 512-character parent').
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';

import {
  gridFromLatLon,
  gridCenter,
  grid4,
  distanceKm,
  isGrid6,
} from '../src/functions/gridSquare.js';
import { toCsv, toAdif } from '../src/functions/logbookExport.js';
import { matchEibiStation } from '../src/functions/matchEibiStation.js';
import { validateHeardPayload, STATION_PRESCAN_LEN } from '../src/functions/heardValidation.js';
import {
  buildHeardPayload,
  canPublishNow,
  publishBlockReason,
  publishHeard,
  publishSkipReason,
  HEARD_PAYLOAD_FIELDS,
  PUBLISH_TIMEOUT_MS,
} from '../src/functions/heardPublish.js';
import { MAX_PAST_AGE_MS, MAX_FUTURE_SKEW_MS } from '../src/functions/heardValidation.js';
import { SEEK_THRESHOLDS, meetsSignalThreshold } from '../src/const/signalThresholds.js';
import { syncEibiChannels, purgeOldHeard } from '../src/functions/eibiChannelSync.js';
import { RETENTION_MS } from '../src/const/heardRetention.js';
import {
  FEED_URL,
  RADIUS_OPTIONS,
  SIGNAL_BAR_COUNT,
  buildFeedItems,
  nearbyEntries,
  relativeTime,
  signalBars,
} from '../src/functions/heardFeed.js';
import {
  FEED_GEAR_BY_BAND,
  FEED_GEAR_INTERVAL,
  pickFeedProduct,
} from '../src/content/feedGear.js';
import { GEAR_ITEMS, getGearContent } from '../src/content/gear.js';
import { bandwidthLabel } from '../src/const/scanParams.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

// Canonical Maidenhead example: Munich, 48.146 N / 11.608 E -> JN58td.
check('gridFromLatLon matches the canonical Munich example', () => {
  assert.equal(gridFromLatLon(48.146, 11.608), 'JN58td');
});

check('gridFromLatLon handles the origin', () => {
  assert.equal(gridFromLatLon(0, 0), 'JJ00aa');
});

check('gridFromLatLon truncates to 4 characters on request', () => {
  assert.equal(gridFromLatLon(48.146, 11.608, 4), 'JN58');
});

check('gridFromLatLon handles the southern and western hemispheres', () => {
  assert.equal(gridFromLatLon(-33.87, 151.21, 4), 'QF56');
});

check('gridFromLatLon clamps the north pole without throwing', () => {
  assert.equal(gridFromLatLon(90, 0), 'JR09ax');
});

check('gridFromLatLon clamps the south pole without throwing', () => {
  assert.equal(gridFromLatLon(-90, 0), 'JA00aa');
});

check('gridFromLatLon handles the antimeridian east (180 degrees)', () => {
  assert.equal(gridFromLatLon(0, 180), 'RJ90xa');
});

check('gridFromLatLon handles the antimeridian west (-180 degrees)', () => {
  assert.equal(gridFromLatLon(0, -180), 'AJ00aa');
});

check('gridFromLatLon places exact cell edges in the expected next cell', () => {
  assert.equal(gridFromLatLon(10, -160, 4), 'BK00');
});

check('grid4 truncates and upper-cases', () => {
  assert.equal(grid4('jn58td'), 'JN58');
});

check('gridCenter returns the middle of a 4-character square', () => {
  const c = gridCenter('JN58');
  assert.ok(Math.abs(c.lat - 48.5) < 1e-9, `lat was ${c.lat}`);
  assert.ok(Math.abs(c.lon - 11) < 1e-9, `lon was ${c.lon}`);
});

check('gridCenter round-trips a 6-character locator to within half a cell', () => {
  const c = gridCenter(gridFromLatLon(48.146, 11.608));
  assert.ok(Math.abs(c.lat - 48.146) < 0.021, `lat was ${c.lat}`);
  assert.ok(Math.abs(c.lon - 11.608) < 0.042, `lon was ${c.lon}`);
});

check('distanceKm is zero for identical locators', () => {
  assert.equal(distanceKm('JN58td', 'JN58td'), 0);
});

check('distanceKm spans one degree of latitude in about 111 km', () => {
  const d = distanceKm('JN58', 'JN59');
  assert.ok(d > 106 && d < 117, `distance was ${d}`);
});

check('isGrid6 accepts a valid locator and rejects malformed input', () => {
  assert.equal(isGrid6('JN58td'), true);
  assert.equal(isGrid6('JN58'), false);
  assert.equal(isGrid6('ZZ99zz'), false);
  assert.equal(isGrid6('jn58td'), false);
  assert.equal(isGrid6(null), false);
});

const SAMPLE = [
  {
    utc: Date.UTC(2026, 6, 31, 18, 42, 7),
    freqHz: 9420000,
    mode: 'AM',
    bandName: 'SW',
    bandwidth: '4 kHz',
    rssi: 34,
    snr: 12,
    station: 'Radio Romania Intl',
    grid: 'JN58td',
    notes: 'ID at ToH',
  },
  {
    utc: Date.UTC(2026, 6, 31, 19, 5, 0),
    freqHz: 7150125,
    mode: 'LSB',
    bandName: '40M',
    bandwidth: '3 kHz',
    rssi: 20,
    snr: 6,
    station: '',
    grid: 'JN58td',
  },
];

check('toCsv writes an RFC 4180 header and ISO-8601 UTC timestamps', () => {
  const lines = toCsv(SAMPLE).split('\r\n');
  assert.equal(lines[0], 'utc,freq_khz,band,mode,bandwidth,rssi,snr,station,grid,notes');
  assert.equal(
    lines[1],
    '2026-07-31T18:42:07Z,9420.000,SW,AM,4 kHz,34,12,Radio Romania Intl,JN58td,ID at ToH'
  );
  // SAMPLE[1] has no `notes` key at all (entries logged before the field
  // existed): the cell must be empty, not the string "undefined".
  assert.ok(lines[2].endsWith(',JN58td,'), lines[2]);
});

check('toCsv quotes a value containing a comma', () => {
  const csv = toCsv([{ ...SAMPLE[0], station: 'Radio Free Asia, Tinian' }]);
  assert.ok(csv.includes('"Radio Free Asia, Tinian"'), csv);
});

check('toCsv quotes a note containing a comma', () => {
  const csv = toCsv([{ ...SAMPLE[0], notes: 'weak, deep fades' }]);
  assert.ok(csv.includes('"weak, deep fades"'), csv);
});

check('toAdif emits a header with the version and an end-of-header marker', () => {
  const adi = toAdif(SAMPLE, Date.UTC(2026, 6, 31, 20, 0, 0));
  assert.ok(adi.includes('<ADIF_VER:5>3.1.6'), adi);
  assert.ok(adi.includes('<PROGRAMID:19>ATS Mini Controller'), adi);
  assert.ok(adi.includes('<EOH>'), adi);
});

check('toAdif writes frequency in MHz and closes each record', () => {
  const adi = toAdif(SAMPLE, Date.UTC(2026, 6, 31, 20, 0, 0));
  assert.ok(adi.includes('<FREQ:8>9.420000'), adi);
  assert.equal((adi.match(/<EOR>/g) || []).length, 2);
});

check('toAdif maps SSB to MODE plus SUBMODE', () => {
  const adi = toAdif([SAMPLE[1]], Date.UTC(2026, 6, 31, 20, 0, 0));
  assert.ok(adi.includes('<MODE:3>SSB'), adi);
  assert.ok(adi.includes('<SUBMODE:3>LSB'), adi);
});

check('toAdif omits CALL when no station matched', () => {
  const adi = toAdif([SAMPLE[1]], Date.UTC(2026, 6, 31, 20, 0, 0));
  assert.ok(!adi.includes('<CALL:'), adi);
});

check('toAdif never emits BAND for a broadcast shortwave frequency', () => {
  const adi = toAdif([SAMPLE[0]], Date.UTC(2026, 6, 31, 20, 0, 0));
  assert.ok(!adi.includes('<BAND:'), adi);
});

check('toAdif field lengths count bytes, not characters', () => {
  const adi = toAdif([{ ...SAMPLE[0], station: 'Радио' }], Date.UTC(2026, 6, 31, 20, 0, 0));
  // 5 Cyrillic characters encode to 10 UTF-8 bytes.
  assert.ok(adi.includes('<CALL:10>Радио'), adi);
});

check('toAdif writes the note into COMMENT and omits it when empty', () => {
  const adi = toAdif(SAMPLE, Date.UTC(2026, 6, 31, 20, 0, 0));
  // SAMPLE[0] carries the note; SAMPLE[1] has none — exactly one COMMENT.
  assert.ok(adi.includes('<COMMENT:9>ID at ToH'), adi);
  assert.equal((adi.match(/<COMMENT:/g) || []).length, 1);
});

check('toAdif flattens a multiline note for COMMENT while toCsv keeps it verbatim', () => {
  const entry = { ...SAMPLE[0], notes: 'ID at ToH\r\n\nmale announcer' };
  const adi = toAdif([entry], Date.UTC(2026, 6, 31, 20, 0, 0));
  // ADIF COMMENT is a String (no line breaks): each break run becomes '; '.
  assert.ok(adi.includes('<COMMENT:25>ID at ToH; male announcer'), adi);
  const csv = toCsv([entry]);
  assert.ok(csv.includes('"ID at ToH\r\n\nmale announcer"'), JSON.stringify(csv));
});

const STATIONS = [
  { freqKHz: 9420, station: 'Voice of Greece', startMin: 0, endMin: 1440 },
  { freqKHz: 9420, station: 'Overnight Service', startMin: 1380, endMin: 120 },
  { freqKHz: 6070, station: 'Channel 292', startMin: 600, endMin: 720 },
];

check('matchEibiStation returns a station whose window is open', () => {
  const at = Date.UTC(2026, 6, 31, 11, 0, 0); // 660 minutes UTC
  assert.equal(matchEibiStation(STATIONS, 6070000, at), 'Channel 292');
});

check('matchEibiStation returns empty when the window is closed', () => {
  const at = Date.UTC(2026, 6, 31, 8, 0, 0); // 480 minutes UTC
  assert.equal(matchEibiStation(STATIONS, 6070000, at), '');
});

check('matchEibiStation handles a window wrapping past midnight', () => {
  const at = Date.UTC(2026, 6, 31, 0, 30, 0); // 30 minutes UTC
  assert.equal(matchEibiStation(STATIONS, 9420000, at), 'Overnight Service');
});

check('matchEibiStation returns empty for an unlisted frequency', () => {
  const at = Date.UTC(2026, 6, 31, 11, 0, 0);
  assert.equal(matchEibiStation(STATIONS, 15000000, at), '');
});

check('matchEibiStation tolerates the SSB BFO offset within 1 kHz', () => {
  const at = Date.UTC(2026, 6, 31, 11, 0, 0);
  assert.equal(matchEibiStation(STATIONS, 6070300, at), 'Channel 292');
});

check('matchEibiStation is order-independent when multiple windows match', () => {
  const at = Date.UTC(2026, 6, 31, 0, 30, 0); // 30 minutes UTC
  const reversed = [...STATIONS].reverse();
  assert.equal(matchEibiStation(reversed, 9420000, at), 'Overnight Service');
});

const HEARD_NOW = Date.UTC(2026, 6, 31, 18, 42, 0);
const HEARD_VALID = {
  utc: HEARD_NOW,
  freqHz: 9420000,
  mode: 'AM',
  rssi: 34,
  snr: 12,
  station: 'Voice of Greece',
  grid6: 'JN58td',
};

check('validateHeardPayload accepts a well-formed shortwave entry', () => {
  const r = validateHeardPayload(HEARD_VALID, HEARD_NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value.grid4, 'JN58');
  assert.equal(r.value.grid6, 'JN58td');
});

check('validateHeardPayload accepts an FM reception in the VHF window', () => {
  const r = validateHeardPayload(
    { ...HEARD_VALID, freqHz: 98500000, mode: 'FM', rssi: 30, snr: 10 },
    HEARD_NOW
  );
  assert.equal(r.ok, true, r.error);
});

check('validateHeardPayload rejects FM outside the VHF window', () => {
  const r = validateHeardPayload({ ...HEARD_VALID, freqHz: 9420000, mode: 'FM' }, HEARD_NOW);
  assert.equal(r.ok, false);
});

check('validateHeardPayload rejects AM inside the VHF window', () => {
  const r = validateHeardPayload({ ...HEARD_VALID, freqHz: 98500000, mode: 'AM' }, HEARD_NOW);
  assert.equal(r.ok, false);
});

check('validateHeardPayload rejects a signal below the firmware seek threshold', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, rssi: 3 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, snr: 1 }, HEARD_NOW).ok, false);
});

check('validateHeardPayload rejects a timestamp outside the accepted window', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW - MAX_PAST_AGE_MS - 1 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW + 20 * 60_000 }, HEARD_NOW).ok, false);
});

// The backfill window is the retention window, not a number of its own:
// accepting an entry the feed's read filter (`utc >= now - RETENTION_MS`)
// would immediately hide means storing a row nobody can ever see.
check('the past bound equals the feed retention window', () => {
  assert.equal(MAX_PAST_AGE_MS, RETENTION_MS);
});

check('validateHeardPayload rejects a malformed locator', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, grid6: 'JN58' }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, grid6: 'ZZ99zz' }, HEARD_NOW).ok, false);
});

check('validateHeardPayload strips control characters and caps the station name', () => {
  // Built with String.fromCharCode rather than literal escapes so no raw
  // control bytes or backslash-escape sequences sit in this source file.
  const dirty = 'A' + String.fromCharCode(0) + String.fromCharCode(31) + 'B' + 'x'.repeat(100);
  const r = validateHeardPayload({ ...HEARD_VALID, station: dirty }, HEARD_NOW);
  assert.equal(r.ok, true);
  const hasControlChars = [...r.value.station].some(ch => {
    const code = ch.charCodeAt(0);
    return code <= 31 || code === 127;
  });
  assert.ok(!hasControlChars, r.value.station);
  assert.ok(r.value.station.length <= 64, r.value.station.length);
});

check('validateHeardPayload drops a station name containing a URL', () => {
  const r = validateHeardPayload({ ...HEARD_VALID, station: 'buy at https://spam.example' }, HEARD_NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value.station, '');
});

// --- Adversarial input -------------------------------------------------

check('validateHeardPayload allows a small future clock skew but rejects one beyond 60 seconds', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW + 30_000 }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW + 90_000 }, HEARD_NOW).ok, false);
});

check('validateHeardPayload accepts a backfilled entry days old, up to the bound', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW - 14 * 60_000 }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW - 12 * 24 * 3600_000 }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW - MAX_PAST_AGE_MS }, HEARD_NOW).ok, true);
});

check('validateHeardPayload fails closed when the reference clock is not finite', () => {
  assert.equal(validateHeardPayload(HEARD_VALID, NaN).ok, false);
});

check('validateHeardPayload rejects a non-integer utc timestamp', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, utc: HEARD_NOW + 0.5 }, HEARD_NOW).ok, false);
});

check('validateHeardPayload rejects a non-integer frequency', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, freqHz: 9420000.5 }, HEARD_NOW).ok, false);
});

check('validateHeardPayload does not error on an extremely long station value', () => {
  // A basic smoke test only: ok===true and length<=64 were already true on
  // the pre-fix code too (it also ended with a 64-char slice), so this does
  // NOT prove the pre-slice bound is doing anything -- see the next check
  // for the assertion that actually pins that behaviour.
  const huge = 'Radio Test ' + 'z'.repeat(5_000_000);
  const r = validateHeardPayload({ ...HEARD_VALID, station: huge }, HEARD_NOW);
  assert.equal(r.ok, true);
  assert.ok(r.value.station.length <= 64, r.value.station.length);
});

check('validateHeardPayload discards station content beyond the prescan bound, not merely slower to reach it', () => {
  // Content that only survives the final 64-char cut if it makes it past
  // the STATION_PRESCAN_LEN pre-slice. trim() then collapses whatever
  // leading padding survived, so the result directly reflects what the
  // pre-slice actually let through, not how long validation took (no
  // timing assertion is used, on purpose -- those are flaky).
  //
  // On the PRE-FIX module (no pre-slice), trim() strips all the leading
  // padding regardless of its length and the full "Radio Praha" name
  // survives in BOTH cases below (verified against the pre-fix source),
  // so this assertion fails on that code while passing on the fix.
  const name = 'Radio Praha';
  const justInside = ' '.repeat(STATION_PRESCAN_LEN - 1) + name;
  const justOutside = ' '.repeat(STATION_PRESCAN_LEN) + name;

  const rInside = validateHeardPayload({ ...HEARD_VALID, station: justInside }, HEARD_NOW);
  const rOutside = validateHeardPayload({ ...HEARD_VALID, station: justOutside }, HEARD_NOW);

  assert.equal(rInside.ok, true);
  assert.equal(rInside.value.station, name[0]); // only "R" made it past the pre-slice
  assert.equal(rOutside.ok, true);
  assert.equal(rOutside.value.station, ''); // none of the name made it past the pre-slice
});

check('STATION_PRESCAN_LEN stays a small, fixed bound rather than growing toward attacker scale', () => {
  // Pinned against a concrete ceiling, NOT re-derived from the module's own
  // definition (MAX_STATION_LEN * 8): the check above builds its inputs
  // from STATION_PRESCAN_LEN itself, so raising that constant -- e.g. from
  // 512 toward the tens of millions -- keeps every existing assertion
  // green while quietly reintroducing the unbounded-CPU hole in a new
  // place. A fixed, independent ceiling is what actually catches that.
  // What a bound-defeated scan costs is measured and recorded in exactly
  // one place, next to STATION_PRESCAN_LEN in src/functions/heardValidation.js;
  // this comment deliberately does not keep a second copy of that number.
  assert.ok(STATION_PRESCAN_LEN <= 2048, STATION_PRESCAN_LEN);
});

check('validateHeardPayload never leaves a lone surrogate at the end of a truncated station name', () => {
  // 63 plain chars + a surrogate pair (an emoji) straddling the 64-char cut.
  const name = 'x'.repeat(63) + String.fromCharCode(0xd83d) + String.fromCharCode(0xde00);
  const r = validateHeardPayload({ ...HEARD_VALID, station: name }, HEARD_NOW);
  assert.equal(r.ok, true);
  const lastCode = r.value.station.charCodeAt(r.value.station.length - 1);
  assert.ok(!(lastCode >= 0xd800 && lastCode <= 0xdbff), r.value.station.length);
});

check('validateHeardPayload strips a pre-existing unpaired surrogate anywhere in the name, not only at the cut', () => {
  // A lone low surrogate with no preceding high surrogate, followed by
  // ordinary characters well inside the 64-char cap -- this is nowhere
  // near the truncation boundary, so only a whole-string scan catches it.
  const name = String.fromCharCode(0xdc00) + 'Voice of Greece';
  const r = validateHeardPayload({ ...HEARD_VALID, station: name }, HEARD_NOW);
  assert.equal(r.ok, true);
  const hasLoneSurrogate = [...r.value.station].some(ch => {
    const code = ch.charCodeAt(0);
    return code >= 0xd800 && code <= 0xdfff;
  });
  assert.ok(!hasLoneSurrogate, r.value.station);
  assert.equal(r.value.station, 'Voice of Greece');
});

check('validateHeardPayload rejects non-object bodies', () => {
  assert.equal(validateHeardPayload(null, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload(undefined, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload([], HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload('hello', HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload(42, HEARD_NOW).ok, false);
});

check('validateHeardPayload rejects an array even when decorated with every valid field', () => {
  // typeof [] === 'object', so a bare non-array-shaped guard would let a
  // decorated array straight through; a plain [] (above) can't tell that
  // apart from just failing on a missing field.
  const decorated = Object.assign([], HEARD_VALID);
  assert.equal(validateHeardPayload(decorated, HEARD_NOW).ok, false);
});

check('validateHeardPayload uses the FM threshold, not the AM threshold, for FM mode', () => {
  const r = validateHeardPayload(
    { ...HEARD_VALID, freqHz: 98500000, mode: 'FM', rssi: 6, snr: 2 },
    HEARD_NOW
  );
  assert.equal(r.ok, true, r.error);
});

check('validateHeardPayload rejects rssi outside its integer/magnitude bounds', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, rssi: -1 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, rssi: 34.5 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, rssi: 200 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, rssi: '34' }, HEARD_NOW).ok, false);
});

check('validateHeardPayload rejects snr outside its integer/magnitude bounds', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, snr: -1 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, snr: 34.5 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, snr: 200 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, snr: '34' }, HEARD_NOW).ok, false);
});

check('validateHeardPayload rejects unsupported or malformed mode values', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, mode: 'RTTY' }, HEARD_NOW).ok, false);
  // A mode of its own on RESONIK firmware.
  assert.equal(validateHeardPayload({ ...HEARD_VALID, freqHz: 7_030_000, mode: 'CW' }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, mode: undefined }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, mode: 'am' }, HEARD_NOW).ok, false);
});

check('validateHeardPayload accepts LSB at a plausible HF frequency', () => {
  const r = validateHeardPayload(
    { ...HEARD_VALID, freqHz: 7_150_000, mode: 'LSB', rssi: 15, snr: 5 },
    HEARD_NOW
  );
  assert.equal(r.ok, true, r.error);
});

check('validateHeardPayload accepts USB at a plausible HF frequency', () => {
  const r = validateHeardPayload(
    { ...HEARD_VALID, freqHz: 14_200_000, mode: 'USB', rssi: 15, snr: 5 },
    HEARD_NOW
  );
  assert.equal(r.ok, true, r.error);
});

check('validateHeardPayload pins the HF window boundaries (150 kHz - 30 MHz)', () => {
  assert.equal(validateHeardPayload({ ...HEARD_VALID, freqHz: 150_000 }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, freqHz: 149_999 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, freqHz: 30_000_000 }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, freqHz: 30_000_001 }, HEARD_NOW).ok, false);
});

check('validateHeardPayload pins the VHF/FM window boundaries (64 MHz - 108 MHz)', () => {
  const base = { ...HEARD_VALID, mode: 'FM', rssi: 30, snr: 10 };
  assert.equal(validateHeardPayload({ ...base, freqHz: 64_000_000 }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...base, freqHz: 63_999_999 }, HEARD_NOW).ok, false);
  assert.equal(validateHeardPayload({ ...base, freqHz: 108_000_000 }, HEARD_NOW).ok, true);
  assert.equal(validateHeardPayload({ ...base, freqHz: 108_000_001 }, HEARD_NOW).ok, false);
});

check('validateHeardPayload derives grid4 from grid6 server-side and drops unexpected keys', () => {
  const r = validateHeardPayload(
    { ...HEARD_VALID, grid4: 'ZZ99', evil: 'nope', extra: 123 },
    HEARD_NOW
  );
  assert.equal(r.ok, true);
  assert.equal(r.value.grid4, 'JN58'); // derived from grid6, NOT the client-supplied 'ZZ99'
  assert.deepEqual(
    Object.keys(r.value).sort(),
    ['freqHz', 'grid4', 'grid6', 'mode', 'rssi', 'snr', 'station', 'utc']
  );
});

// --- The merged scrub pass --------------------------------------------

check('validateHeardPayload turns a control character into a space at the start, middle, and end of a name', () => {
  // Pins the merged scrubStationChars pass directly, at each position --
  // a revert to two separate regex passes must still turn each of these
  // into a space, so this fails if that behaviour regresses anywhere.
  const start = validateHeardPayload({ ...HEARD_VALID, station: String.fromCharCode(1) + 'AB' }, HEARD_NOW);
  const middle = validateHeardPayload({ ...HEARD_VALID, station: 'A' + String.fromCharCode(1) + 'B' }, HEARD_NOW);
  const end = validateHeardPayload({ ...HEARD_VALID, station: 'AB' + String.fromCharCode(1) }, HEARD_NOW);
  assert.equal(start.value.station, 'AB'); // leading control -> space -> trimmed away
  assert.equal(middle.value.station, 'A B'); // interior control -> a real space, kept
  assert.equal(end.value.station, 'AB'); // trailing control -> space -> trimmed away
});

check('validateHeardPayload strips (not just visualises) a stray surrogate sitting inside real text', () => {
  // Pins the merged pass's surrogate handling combined with the whitespace
  // it produces around it, distinct from the pure ordering case below.
  const loneLow = String.fromCharCode(0xdc00);
  const r = validateHeardPayload({ ...HEARD_VALID, station: 'Voice' + loneLow + 'Greece' }, HEARD_NOW);
  assert.equal(r.value.station, 'VoiceGreece');
});

check('validateHeardPayload strips-then-trims so a lone surrogate no longer strands leading padding', () => {
  // A lone surrogate between the string's edge and its padding, with the
  // padding and the surrogate both gone from the result.
  //
  // This check does NOT pin the strip/trim ordering, despite what an
  // earlier version of this comment claimed. Both orderings produce
  // "  Voice of Greece" and "Voice of Greece" respectively at the
  // intermediate stage, but cleanStation trims once more after truncating,
  // and that second trim erases the difference -- verified by mutation: a
  // copy of heardValidation.js with the merged pass split back apart still
  // passes this exact check. The real ordering pin needs an input whose two
  // orderings differ in content rather than in edge whitespace; see
  // 'validateHeardPayload strips before trimming, so stranded padding
  // cannot eat the end of a name' further below.
  const loneLow = String.fromCharCode(0xdc00);
  const r = validateHeardPayload({ ...HEARD_VALID, station: '  ' + loneLow + '  Voice of Greece' }, HEARD_NOW);
  assert.equal(r.value.station, 'Voice of Greece');
});

check('validateHeardPayload trims whitespace exposed by truncation, not only whitespace at the original edges', () => {
  // 63 non-space characters, then a space, then more text that gets cut
  // off by the 64-character truncation -- the cut lands exactly on the
  // space, which would otherwise survive as trailing whitespace.
  const name = 'x'.repeat(63) + ' ' + 'more text that gets cut off here';
  const r = validateHeardPayload({ ...HEARD_VALID, station: name }, HEARD_NOW);
  assert.equal(r.value.station, 'x'.repeat(63));
  assert.ok(!/\s$/.test(r.value.station), r.value.station);
});

check('validateHeardPayload drops bidi direction overrides so a name cannot flip its own rendering direction', () => {
  // U+202E (RIGHT-TO-LEFT OVERRIDE): with it present, "Radio " + reversed
  // "phishing" would render left-to-right text as if it read backwards.
  const rlo = String.fromCharCode(0x202e);
  const r = validateHeardPayload({ ...HEARD_VALID, station: 'Radio ' + rlo + 'gnihsihp' }, HEARD_NOW);
  assert.equal(r.value.station, 'Radio gnihsihp');
});

check('validateHeardPayload drops bidi isolates, LRM/RLM, the BOM, and zero-width space', () => {
  const isolateStart = String.fromCharCode(0x2066); // LRI
  const isolateEnd = String.fromCharCode(0x2069); // PDI
  const lrm = String.fromCharCode(0x200e);
  const rlm = String.fromCharCode(0x200f);
  const bom = String.fromCharCode(0xfeff);
  const zwsp = String.fromCharCode(0x200b);

  const r1 = validateHeardPayload({ ...HEARD_VALID, station: 'A' + isolateStart + 'B' + isolateEnd + 'C' }, HEARD_NOW);
  assert.equal(r1.value.station, 'ABC');

  const r2 = validateHeardPayload({ ...HEARD_VALID, station: 'A' + lrm + rlm + bom + 'B' }, HEARD_NOW);
  assert.equal(r2.value.station, 'AB');

  const r3 = validateHeardPayload({ ...HEARD_VALID, station: 'Radio' + zwsp + 'X' }, HEARD_NOW);
  assert.equal(r3.value.station, 'RadioX');
});

check('validateHeardPayload drops the C1 control range including U+009B (CSI)', () => {
  const csi = String.fromCharCode(0x9b);
  const r = validateHeardPayload({ ...HEARD_VALID, station: 'Radio' + csi + 'X' }, HEARD_NOW);
  assert.equal(r.value.station, 'RadioX');
});

check('validateHeardPayload keeps the joiners and combining marks real script names need', () => {
  // ZWJ (U+200D) and ZWNJ (U+200C) are required by Arabic ligatures and
  // Indic conjuncts -- unlike the other zero-width marks above, these must
  // survive.
  const zwj = String.fromCharCode(0x200d);
  const zwnj = String.fromCharCode(0x200c);
  const joinerName = 'ab' + zwj + 'cd' + zwnj + 'ef';
  const rJoiner = validateHeardPayload({ ...HEARD_VALID, station: joinerName }, HEARD_NOW);
  assert.equal(rJoiner.value.station, joinerName);

  // Arabic combining mark (fatha, U+064E) on a bare letter.
  const arabicName = 'بَت';
  const rArabic = validateHeardPayload({ ...HEARD_VALID, station: arabicName }, HEARD_NOW);
  assert.equal(rArabic.value.station, arabicName);

  // Hebrew point (patah, U+05B7) on a bare letter.
  const hebrewName = 'אַ';
  const rHebrew = validateHeardPayload({ ...HEARD_VALID, station: hebrewName }, HEARD_NOW);
  assert.equal(rHebrew.value.station, hebrewName);
});

// --- Strip before trim -------------------------------------------------

check('validateHeardPayload strips before trimming, so stranded padding cannot eat the end of a name', () => {
  // The real ordering pin. An earlier attempt at this used an input whose
  // two orderings differed only in edge whitespace, which cleanStation's
  // post-truncation trim then cleaned up identically either way -- so the
  // assertion passed against BOTH orderings and pinned nothing.
  //
  // This input differs in CONTENT. Under the old order (strip controls,
  // trim, THEN strip surrogates) the lone surrogate blocks the trim, so two
  // leading spaces survive into the 64-character truncation window and push
  // two real characters off the end: the stored name comes out as
  // 'Radio ' + 58 x's under the shipped order and 'Radio ' + 56 x's under
  // the reverted one. Confirmed by mutation, not by inspection -- a copy of
  // heardValidation.js with the merged pass split back into
  // strip-controls / trim / strip-surrogates fails this check.
  const loneLow = String.fromCharCode(0xdc00);
  const station = '  ' + loneLow + '  Radio ' + 'x'.repeat(60);
  const r = validateHeardPayload({ ...HEARD_VALID, station }, HEARD_NOW);
  assert.equal(r.value.station, 'Radio ' + 'x'.repeat(58));
});

check('validateHeardPayload returns a station name that does not retain its 512-character parent', () => {
  // Pins cleanStation's closing `(' ' + truncated).slice(1)`. Deleting that
  // line has already shipped once on this branch with no assertion noticing,
  // so this checks the property structurally rather than by heap size: each
  // input carries a unique marker PAST the 65 characters the flatten keeps
  // alive, every reference except the 64-character results is dropped, and
  // then V8 is asked which strings are still reachable. Writing a heap
  // snapshot forces a full GC first, so a marker that still shows up is a
  // parent that is genuinely still held. No byte thresholds, no timing,
  // nothing machine-dependent.
  //
  // Flattened, TWO markers survive — measured, 2 on every one of five runs,
  // not the "exactly one" an earlier revision of this comment claimed. V8
  // pins the last loop iteration's input regardless of the code under test,
  // and the snapshot records it in more than one place. The threshold below
  // is <= 5, so the assertion never depended on which of the two it was; the
  // comment did, and was wrong. With `return truncated;` instead, all BATCH
  // parents survive.
  const BATCH = 50;
  // Assembled at runtime: a marker written literally would also appear in
  // this file's own source, which is itself a string on the heap.
  const mark = String.fromCharCode(81, 90, 88, 75) + '7731';
  const kept = [];
  for (let i = 0; i < BATCH; i++) {
    const station = 'Radio ' + 'x'.repeat(74) + mark + i + 'y'.repeat(600);
    kept.push(validateHeardPayload({ ...HEARD_VALID, station }, HEARD_NOW).value.station);
  }
  assert.equal(kept[0], 'Radio ' + 'x'.repeat(58)); // the marker is well past the cut

  const file = path.join(os.tmpdir(), `heard-flatten-${process.pid}.heapsnapshot`);
  let snapshot;
  try {
    v8.writeHeapSnapshot(file);
    snapshot = fs.readFileSync(file, 'utf8');
  } finally {
    fs.rmSync(file, { force: true });
  }

  let reachable = 0;
  for (let at = snapshot.indexOf(mark); at !== -1; at = snapshot.indexOf(mark, at + 1)) reachable++;
  assert.ok(reachable <= 5, `${reachable} of ${BATCH} station parents still reachable after a forced GC`);
  assert.equal(kept.length, BATCH); // keeps `kept` alive across the snapshot
});

check('validateHeardPayload drops the invisible and deprecated format characters', () => {
  // Every code point here is invisible or deprecated, and each one achieves
  // the same two harms the shorter round-4 list cited: an unlimited supply
  // of visually-identical-but-distinct names, and (for the bidi marks) a
  // name that rewrites how the text around it reads.
  const dropped = [
    0x00ad, // SOFT HYPHEN
    0x034f, // COMBINING GRAPHEME JOINER
    0x061c, // ARABIC LETTER MARK
    0x115f, 0x1160, // HANGUL CHOSEONG / JUNGSEONG FILLER
    0x17b4, 0x17b5, // KHMER VOWEL INHERENT AQ / AA
    0x180b, 0x180c, 0x180d, 0x180e, 0x180f, // Mongolian FVS + vowel separator
    0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2065, // WORD JOINER + invisible operators
    0x206a, 0x206b, 0x206c, 0x206d, 0x206e, 0x206f, // deprecated shaping/digit controls
    0x3164, // HANGUL FILLER
    0xffa0, // HALFWIDTH HANGUL FILLER
    0xfff0, 0xfff8, 0xfffb, // unassigned Specials + interlinear annotation
  ];
  for (const code of dropped) {
    const station = 'Radio' + String.fromCharCode(code) + 'X';
    const r = validateHeardPayload({ ...HEARD_VALID, station }, HEARD_NOW);
    const label = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
    assert.equal(r.value.station, 'RadioX', `${label} survived as ${JSON.stringify(r.value.station)}`);
  }
});

check('validateHeardPayload drops the astral tag characters, which arrive as a surrogate pair', () => {
  // The scan reads code units, so U+E0001 and U+E0020-U+E007F never appear
  // as a code point it can test -- they arrive as 0xDB40 plus a low
  // surrogate, and have to be caught at that level.
  for (const cp of [0xe0001, 0xe0020, 0xe0067, 0xe007f]) {
    const station = 'Radio' + String.fromCodePoint(cp) + 'X';
    const r = validateHeardPayload({ ...HEARD_VALID, station }, HEARD_NOW);
    assert.equal(r.value.station, 'RadioX', `U+${cp.toString(16).toUpperCase()} survived`);
  }

  // Tag characters spell out printable ASCII invisibly, so a whole hidden
  // word can ride along inside an innocent-looking name.
  const hidden = [...'HELLO'].map(c => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
  const r = validateHeardPayload({ ...HEARD_VALID, station: 'Radio' + hidden + 'X' }, HEARD_NOW);
  assert.equal(r.value.station, 'RadioX');

  // The astral variation selectors share the 0xDB40 high surrogate and must
  // NOT be caught by that check.
  const vs17 = String.fromCodePoint(0xe0100);
  const rVs = validateHeardPayload({ ...HEARD_VALID, station: 'Radio' + vs17 + 'X' }, HEARD_NOW);
  assert.equal(rVs.value.station, 'Radio' + vs17 + 'X');
});

check('validateHeardPayload leaves real station names in a dozen scripts byte-identical', () => {
  // The other direction of the denylist: a filter wide enough to catch the
  // invisible characters must not touch the joiners and combining marks
  // that real names in these scripts are spelled with. Three of these names
  // carry a ZWJ or ZWNJ inside the word itself.
  const zwj = String.fromCharCode(0x200d);
  const zwnj = String.fromCharCode(0x200c);
  const names = [
    'إذاعة القرآن الكريم', // Arabic
    'صوت العرب', // Arabic
    'رادیو فردا', // Persian
    'صدای آمریکا', // Persian
    'קול ישראל', // Hebrew
    'רֵשֶׁת ב', // Hebrew with niqqud
    'आकाशवाणी', // Devanagari
    'हिन्दी' + zwnj + 'सेवा', // Devanagari, ZWNJ blocking a conjunct
    'สถานีวิทยุกระจายเสียงแห่งประเทศไทย', // Thai
    'วิทยุเสียงอเมริกา', // Thai
    'ශ්' + zwj + 'රී ලංකා ගුවන් විදුලි', // Sinhala, ZWJ forming a conjunct
    'ගුවන් විදුලි සංස්ථාව', // Sinhala
    'বাংলাদেশ বেতার', // Bengali
    'ক্' + zwnj + 'ষ বেতার', // Bengali, ZWNJ blocking a conjunct
    'அகில இந்திய வானொலி', // Tamil
    '한국방송공사', // Korean
    '자유아시아방송', // Korean
    'ラジオ日本', // Japanese
    'Đài Tiếng nói Việt Nam', // Vietnamese
    'Ἡ Φωνὴ τῆς Ἑλλάδος', // polytonic Greek
  ];
  assert.equal(names.length, 20);
  for (const name of names) {
    const r = validateHeardPayload({ ...HEARD_VALID, station: name }, HEARD_NOW);
    assert.equal(r.ok, true);
    assert.equal(r.value.station, name, `mangled: ${JSON.stringify(name)}`);
  }

  // Emoji rely on the same joiner, and on the variation selectors.
  const family = '👨' + zwj + '👩' + zwj + '👧';
  assert.equal(validateHeardPayload({ ...HEARD_VALID, station: family }, HEARD_NOW).value.station, family);
  const phone = '☎' + String.fromCharCode(0xfe0f);
  assert.equal(validateHeardPayload({ ...HEARD_VALID, station: phone }, HEARD_NOW).value.station, phone);
});

check('validateHeardPayload turns the Unicode line separators into spaces, like any other control character', () => {
  // Every C0 control becomes a space so a line break cannot enter a stored
  // name; U+2028 and U+2029 break a line just as effectively and were
  // passing through untouched.
  const ls = String.fromCharCode(0x2028);
  const ps = String.fromCharCode(0x2029);
  assert.equal(
    validateHeardPayload({ ...HEARD_VALID, station: 'Radio' + ls + 'Praha' }, HEARD_NOW).value.station,
    'Radio Praha'
  );
  assert.equal(
    validateHeardPayload({ ...HEARD_VALID, station: 'Radio' + ps + 'Praha' }, HEARD_NOW).value.station,
    'Radio Praha'
  );
  assert.equal(
    validateHeardPayload({ ...HEARD_VALID, station: ls + 'Radio' + ps }, HEARD_NOW).value.station,
    'Radio'
  );
});

// --- eibiChannelSync (the cron's channel rebuild and retention purge) --------
//
// `syncEibiChannels` takes its database and its fetch as parameters, so the whole
// module is exercisable here with stubs: no workerd, no D1, no network. What
// these assertions pin is the ORDER of the D1 calls, because that order is the
// entire failure-mode argument — the live table must not be touched until a
// complete staging table exists.

// One EiBi record, built to the real column offsets parseEibiLine slices on:
// kHz [0,14), time [14,23), days [23,30), ITU [30,34), station [34,59).
const eibiLine = (khz, station) =>
  String(khz).padEnd(14) + '0000-2400'.padEnd(9) + ''.padEnd(7) + 'D'.padEnd(4) + station;

const EIBI_SAMPLE = [
  '; a comment line',
  eibiLine(9420, 'Voice of Greece'),
  eibiLine(9420, 'Voice of Greece'), // exact duplicate -> one row
  eibiLine(9420, 'China National Radio 13'), // same freq, different station
  eibiLine(6070, 'Voice of Greece'), // same station, different freq
  eibiLine(15000, 'Jammer against something'), // dropped by parseEibiLine
  'short',
].join('\n');

const okFetch = async () => ({ ok: true, status: 200, text: async () => EIBI_SAMPLE });

function fakeDb({ failOnBatch = -1 } = {}) {
  const calls = [];
  const stmt = (sql, params) => ({
    sql,
    params,
    bind: (...p) => stmt(sql, p),
    run: async () => {
      calls.push({ kind: 'run', sql, params });
      return { meta: { changes: 7 } };
    },
  });
  let batchCount = 0;
  return {
    calls,
    prepare: sql => stmt(sql, undefined),
    batch: async list => {
      batchCount++;
      calls.push({
        kind: 'batch',
        sqls: list.map(s => s.sql),
        params: list.map(s => s.params),
        size: list.length,
      });
      if (batchCount === failOnBatch) throw new Error('D1_ERROR: simulated batch failure');
      return list.map(() => ({ meta: {} }));
    },
  };
}

const sqlOf = db => db.calls.flatMap(c => (c.kind === 'batch' ? c.sqls : [c.sql])).join('\n');
// Station names travel as BOUND PARAMETERS, never in the SQL text, so anything
// asserting on what was actually written has to look here.
const paramsOf = db =>
  db.calls.flatMap(c => (c.kind === 'batch' ? c.params : [c.params])).filter(Boolean);

// Async variant of check(): these functions return promises. check() stays
// synchronous so the 73 assertions above keep their exact call shape.
async function checkAsync(name, fn) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

await checkAsync('purgeOldHeard deletes on the shared retention cutoff and reports the count', async () => {
  const db = fakeDb();
  const now = 1_700_000_000_000;
  const deleted = await purgeOldHeard({ db, now });
  assert.equal(deleted, 7);
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].sql, /DELETE FROM heard WHERE utc < \?1/);
  // The cutoff is the SHARED constant, not a second copy that happens to agree.
  assert.deepEqual(db.calls[0].params, [now - RETENTION_MS]);
});

check('the retention window is declared in exactly one module', () => {
  // Structural, not behavioural: the /api/heard route cannot be imported here
  // (it pulls in @opennextjs/cloudflare and resolves the `@/` alias), so the
  // thing worth pinning is that neither consumer has re-grown a local copy.
  // A purge window LONGER than the read filter is invisible from the outside —
  // see src/const/heardRetention.js — so nothing else would catch it.
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  const route = read('../src/app/api/heard/route.js');
  const sync = read('../src/functions/eibiChannelSync.js');
  for (const [name, src] of [['route.js', route], ['eibiChannelSync.js', sync]]) {
    assert.equal(
      /^\s*(const|let|var)\s+RETENTION_MS\s*=/m.test(src),
      false,
      `${name} declares its own RETENTION_MS`
    );
    assert.match(src, /import \{ RETENTION_MS \}/, `${name} does not import RETENTION_MS`);
  }
  assert.equal(RETENTION_MS, 30 * 24 * 60 * 60 * 1000);
});

await checkAsync('syncEibiChannels deduplicates (freq, station) pairs', async () => {
  const db = fakeDb();
  const result = await syncEibiChannels({ db, fetchImpl: okFetch, origin: 'https://example.test' });
  // 4 parseable records, one an exact duplicate, plus a Jammer line and a
  // comment that parseEibiLine drops -> 3 unique pairs.
  assert.equal(result.rows, 3);
  assert.equal(result.batches, 1);
  assert.deepEqual(
    paramsOf(db).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])),
    [
      [6070, 'Voice of Greece'],
      [9420, 'China National Radio 13'],
      [9420, 'Voice of Greece'],
    ]
  );
});

await checkAsync('syncEibiChannels throws before any D1 call when the proxy fails', async () => {
  const db = fakeDb();
  const failing = async () => ({ ok: false, status: 502, text: async () => '' });
  await assert.rejects(
    () => syncEibiChannels({ db, fetchImpl: failing, origin: 'https://example.test' }),
    /proxy returned 502/
  );
  assert.equal(db.calls.length, 0);
});

await checkAsync('syncEibiChannels throws before any D1 call when nothing parses', async () => {
  const db = fakeDb();
  // A served-but-broken file (an HTML error page) must be a failed run, not an
  // empty rebuild that wipes the allowlist for a day.
  const htmlBody = async () => ({ ok: true, status: 200, text: async () => '<html>502</html>' });
  await assert.rejects(
    () => syncEibiChannels({ db, fetchImpl: htmlBody, origin: 'https://example.test' }),
    /parsed zero channels/
  );
  assert.equal(db.calls.length, 0);
});

await checkAsync('syncEibiChannels writes only to the staging table until the final swap', async () => {
  const db = fakeDb();
  await syncEibiChannels({ db, fetchImpl: okFetch, origin: 'https://example.test' });
  const batches = db.calls.filter(c => c.kind === 'batch');
  // Every statement before the last batch names the staging table only; the live
  // table is first mentioned by the swap itself.
  const beforeSwap = batches.slice(0, -1).flatMap(c => c.sqls).join('\n');
  assert.equal(/\beibi_channel\b(?!_stage)/.test(beforeSwap), false);
  const swap = batches.at(-1).sqls;
  assert.equal(swap.length, 2);
  assert.match(swap[0], /DROP TABLE IF EXISTS eibi_channel\b/);
  assert.match(swap[1], /ALTER TABLE eibi_channel_stage RENAME TO eibi_channel\b/);
});

await checkAsync('a failing insert batch never drops the live table', async () => {
  // Batch 1 is the staging DDL, batch 2 is the first insert batch. Killing the
  // insert must leave the previous eibi_channel serving.
  const db = fakeDb({ failOnBatch: 2 });
  await assert.rejects(
    () => syncEibiChannels({ db, fetchImpl: okFetch, origin: 'https://example.test' }),
    /simulated batch failure/
  );
  assert.equal(/DROP TABLE IF EXISTS eibi_channel\b(?!_stage)/.test(sqlOf(db)), false);
  assert.equal(/RENAME TO/.test(sqlOf(db)), false);
});

// --- The client half of POST /api/heard -----------------------------

// A logbook entry as useLogEntry builds it. Deliberately carries the fields
// that must NOT be published (bandName, bandwidth, id, shared, skipReason,
// notes — the note is the privacy-sensitive one), so the payload assertion
// below can catch a `...entry` spread.
const LOG_ENTRY = {
  id: 41,
  notes: 'personal note that must never leave the browser',
  utc: HEARD_NOW,
  freqHz: 9420000,
  mode: 'AM',
  bandName: '31m',
  bandwidth: '4.0k',
  rssi: 34,
  snr: 12,
  station: 'Voice of Greece',
  grid: 'JN58td',
  shared: false,
  skipReason: '',
};

check('buildHeardPayload publishes exactly the documented fields and nothing else', () => {
  const payload = buildHeardPayload(LOG_ENTRY);
  assert.deepEqual(Object.keys(payload).sort(), [...HEARD_PAYLOAD_FIELDS].sort());
  // Named explicitly as well as compared against the exported list: if a
  // future edit adds a field to BOTH the builder and HEARD_PAYLOAD_FIELDS, the
  // set comparison above still passes, and this is what notices that the
  // payload grew. `bandName`/`bandwidth`/`id`/`shared`/`skipReason` are on
  // LOG_ENTRY precisely so a spread would show up here.
  assert.deepEqual(payload, {
    utc: HEARD_NOW,
    freqHz: 9420000,
    mode: 'AM',
    rssi: 34,
    snr: 12,
    station: 'Voice of Greece',
    grid6: 'JN58td',
  });
});

check('canPublishNow allows a fresh, strong, located entry', () => {
  assert.equal(canPublishNow(LOG_ENTRY, HEARD_NOW), true);
  // The point of the widened bound: an entry logged days ago (sharing off at
  // the time, or the network down) still offers its Publish button.
  assert.equal(canPublishNow(LOG_ENTRY, HEARD_NOW + 5 * 24 * 3600_000), true);
  // Boundary: exactly at the validator's past limit still qualifies
  // (validateHeardPayload uses >= nowMs - MAX_PAST_AGE_MS).
  assert.equal(canPublishNow(LOG_ENTRY, HEARD_NOW + MAX_PAST_AGE_MS), true);
});

check('canPublishNow refuses missing locator, weak signal, and aged-out entries', () => {
  assert.equal(canPublishNow({ ...LOG_ENTRY, grid: '' }, HEARD_NOW), false);
  assert.equal(canPublishNow({ ...LOG_ENTRY, rssi: 0, snr: 0 }, HEARD_NOW), false);
  assert.equal(canPublishNow(LOG_ENTRY, HEARD_NOW + MAX_PAST_AGE_MS + 1), false);
  // Future-dated (clock set backwards after logging): mirrors the
  // validator's asymmetric window, so no button for a guaranteed 400.
  assert.equal(canPublishNow(LOG_ENTRY, HEARD_NOW - MAX_FUTURE_SKEW_MS), true);
  assert.equal(canPublishNow(LOG_ENTRY, HEARD_NOW - MAX_FUTURE_SKEW_MS - 1), false);
});

// The row renders this string as a badge when it has no Publish button, so a
// missing button always comes with an explanation. Before it existed, only
// entries logged while sharing was ON carried one (publishSkipReason), and a
// too-weak entry logged with the toggle off showed no button, no badge and no
// reason at all.
check('publishBlockReason names why an entry cannot be published', () => {
  assert.equal(publishBlockReason(LOG_ENTRY, HEARD_NOW), '');
  assert.equal(publishBlockReason({ ...LOG_ENTRY, grid: '' }, HEARD_NOW), 'no-location');
  assert.equal(publishBlockReason({ ...LOG_ENTRY, rssi: 4, snr: 0 }, HEARD_NOW), 'threshold');
  assert.equal(publishBlockReason(LOG_ENTRY, HEARD_NOW + MAX_PAST_AGE_MS + 1), 'out-of-window');
  assert.equal(publishBlockReason(LOG_ENTRY, HEARD_NOW - MAX_FUTURE_SKEW_MS - 1), 'out-of-window');
  // The locator is checked before the signal: an entry with neither reports
  // the one the user can still do something about.
  assert.equal(
    publishBlockReason({ ...LOG_ENTRY, grid: '', rssi: 0, snr: 0 }, HEARD_NOW),
    'no-location'
  );
});

check('buildHeardPayload sends the entry grid as the route field grid6', () => {
  // The entry calls it `grid`; the route reads `grid6` (and validateHeardPayload
  // rejects a body without it), so this rename is load-bearing.
  const payload = buildHeardPayload(LOG_ENTRY);
  assert.equal(payload.grid6, LOG_ENTRY.grid);
  assert.equal('grid' in payload, false);
  assert.equal(validateHeardPayload(payload, HEARD_NOW).ok, true);
});

check('publishSkipReason returns nothing to explain when sharing is off', () => {
  // Sharing off is not a per-entry skip: the row shows no badge at all.
  assert.equal(publishSkipReason({ sharingEnabled: false, entry: LOG_ENTRY }), '');
  assert.equal(
    publishSkipReason({ sharingEnabled: false, entry: { ...LOG_ENTRY, grid: '', rssi: 0 } }),
    ''
  );
});

check('publishSkipReason reports a missing locator before it reports a weak signal', () => {
  // Order matters for the message the user sees: with neither a location nor a
  // usable signal, "set a location" is the actionable one.
  assert.equal(
    publishSkipReason({ sharingEnabled: true, entry: { ...LOG_ENTRY, grid: '', rssi: 0, snr: 0 } }),
    'no-location'
  );
});

check('publishSkipReason gates on the shared signal threshold', () => {
  const enabled = entry => publishSkipReason({ sharingEnabled: true, entry });
  assert.equal(enabled(LOG_ENTRY), '');
  assert.equal(enabled({ ...LOG_ENTRY, rssi: SEEK_THRESHOLDS.AM.rssi, snr: SEEK_THRESHOLDS.AM.snr }), '');
  assert.equal(enabled({ ...LOG_ENTRY, rssi: SEEK_THRESHOLDS.AM.rssi - 1 }), 'threshold');
  assert.equal(enabled({ ...LOG_ENTRY, snr: SEEK_THRESHOLDS.AM.snr - 1 }), 'threshold');
  // FM is the looser row, and the mapping is "FM or else AM" — LSB/USB are
  // measured against AM.
  const fm = { ...LOG_ENTRY, mode: 'FM', freqHz: 98500000 };
  assert.equal(enabled({ ...fm, rssi: SEEK_THRESHOLDS.FM.rssi, snr: SEEK_THRESHOLDS.FM.snr }), '');
  assert.equal(
    enabled({ ...LOG_ENTRY, mode: 'LSB', rssi: SEEK_THRESHOLDS.FM.rssi, snr: SEEK_THRESHOLDS.FM.snr }),
    'threshold'
  );
});

check('the client threshold gate and the server validator never disagree', () => {
  // The drift this pins is the one src/const/signalThresholds.js exists to
  // prevent, and it is silent in both directions: a looser client POSTs
  // entries the server answers 400 to, a stricter client never sends entries
  // the feed would have taken. Both sides import the same predicate today, so
  // this is a tautology *while that holds* — and a failing assertion the
  // moment either side grows a table of its own again.
  let clientSkipped = 0;
  let serverRejected = 0;
  for (const mode of ['AM', 'LSB', 'USB', 'FM']) {
    const freqHz = mode === 'FM' ? 98500000 : 9420000;
    for (let rssi = 0; rssi <= 14; rssi++) {
      for (let snr = 0; snr <= 6; snr++) {
        const client = publishSkipReason({
          sharingEnabled: true,
          entry: { ...LOG_ENTRY, mode, freqHz, rssi, snr },
        });
        const server = validateHeardPayload(
          { ...HEARD_VALID, mode, freqHz, rssi, snr },
          HEARD_NOW
        );
        const clientBlocked = client === 'threshold';
        const serverBlocked = server.ok === false && server.error === 'threshold';
        assert.equal(
          clientBlocked,
          serverBlocked,
          `${mode} rssi=${rssi} snr=${snr}: client ${client || 'sent'} vs server ${server.error || 'ok'}`
        );
        assert.equal(clientBlocked, !meetsSignalThreshold(mode, rssi, snr));
        if (clientBlocked) clientSkipped++;
        if (serverBlocked) serverRejected++;
      }
    }
  }
  // Both counts non-zero, so a predicate that answered the same way for every
  // input could not satisfy the comparison above vacuously.
  assert.ok(clientSkipped > 0 && clientSkipped < 4 * 15 * 7, `skipped ${clientSkipped}`);
  assert.equal(clientSkipped, serverRejected);
});

check('seekStation declares no threshold table of its own', () => {
  // The one consumer of the shared thresholds that a behavioural cross-check
  // cannot reach: seekStation.js imports the EventBus and the serial service,
  // so plain node cannot load it. Asserted on the source text instead —
  // re-inlining the table there is exactly the regression this catches.
  const src = fs.readFileSync(new URL('../src/functions/seekStation.js', import.meta.url), 'utf8');
  assert.match(src, /from '@\/const\/signalThresholds'/);
  assert.equal(
    /\brssi:\s*\d/.test(src),
    false,
    'seekStation.js declares a literal RSSI threshold again'
  );
  assert.equal(/\bsnr:\s*\d/.test(src), false, 'seekStation.js declares a literal SNR threshold again');
});

const okResponse = { ok: true, status: 201 };
const statusResponse = status => ({ ok: status >= 200 && status < 300, status });
const publishStatus = async status =>
  publishHeard(LOG_ENTRY, { fetchImpl: async () => statusResponse(status) });

await checkAsync('publishHeard reports a 201 as published', async () => {
  const seen = [];
  const state = await publishHeard(LOG_ENTRY, {
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return okResponse;
    },
  });
  assert.deepEqual(state, { shared: true, skipReason: '' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/heard');
  assert.equal(seen[0].init.method, 'POST');
  // The route answers 415 without this header (it is what forces a
  // cross-origin browser POST into a preflight it cannot pass).
  assert.equal(seen[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0].init.body), buildHeardPayload(LOG_ENTRY));
});

await checkAsync('publishHeard does NOT report a rejected entry as published', async () => {
  // The defect this exists for: fetch resolves normally for every one of
  // these, so a version that only catches a thrown error marks the entry
  // `shared: true` precisely when the server refused it. Each of these is a
  // refusal of THIS payload, so the row is allowed to say a retry is pointless.
  for (const status of [400, 403, 413, 415]) {
    assert.deepEqual(await publishStatus(status), { shared: false, skipReason: 'rejected' }, `status ${status}`);
  }
});

await checkAsync('publishHeard treats a transient refusal as transient, not as a rejection', async () => {
  // 503 is what the route answers when the D1 binding is missing or the INSERT
  // fails. Nothing about the entry is wrong in any of these cases, so none of
  // them may take the 'rejected' branch, whose copy claims a retry is pointless.
  for (const status of [408, 500, 502, 503]) {
    assert.deepEqual(await publishStatus(status), { shared: false, skipReason: 'network' }, `status ${status}`);
  }

  // 429 is the go-live rate-limiting rule's Block status — MEASURED
  // against production on 2026-08-05, not assumed, because that status is
  // customisable to anything in 400-499 on Pro and above and this zone's answer
  // had to be observed before the copy could be aimed at it. It stays transient
  // by the same rule as the four above (shared:false, a retry is offered), but
  // it carries its OWN reason: 'network' says the feed could not be reached,
  // which is precisely the thing that did not happen.
  assert.deepEqual(await publishStatus(429), { shared: false, skipReason: 'rate-limited' });
});

check('every skip reason the publisher can produce is translated in all four locales', () => {
  // Why this exists: `t()` does not throw on a missing key, so an untranslated
  // reason renders a raw "row.skip.whatever.label" in the drawer and nothing
  // else in the suite notices.
  //
  // TWO mechanisms, and the comment is explicit about it because an earlier
  // draft claimed the set was "read out of the source, not listed here" while
  // the list sat hard-coded three lines below:
  //   1. the set is EXTRACTED from heardPublish.js, and drives the per-locale
  //      loop — so a new reason must be translated in all four;
  //   2. it is ALSO compared against the literal list below, so drift is loud
  //      in both directions: a reason added to the code, and a reason deleted
  //      from it, each fail here rather than silently changing what is checked.
  //
  // CEILING, stated rather than glossed: the extraction is TEXTUAL and only
  // scans lines that mention `skipReason` or are a `return '...'`. A reason
  // introduced through a constant or variable — `const R = 'x'; … skipReason: R`
  // — would not be seen, `found` would keep its six members, the deepEqual
  // would pass, and the reason would ship untranslated. Every reason in this
  // module is a literal at its return site today; if that stops being true,
  // this check must be rewritten, not trusted.
  const src = fs
    .readFileSync(path.join('src', 'functions', 'heardPublish.js'), 'utf8')
    .replace(/^\s*\*.*$/gm, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const found = new Set();
  for (const line of src.split('\n')) {
    if (!/skipReason|^\s*(if \(.*\) )?return '/.test(line)) continue;
    // `*`, not `{2,}`: a two-character reason would otherwise slip past the
    // extraction, leave `found` unchanged, satisfy the deepEqual below and ship
    // untranslated — which is the exact failure the comment above promises to
    // catch. Verified to add no false positives on the current source.
    for (const m of line.matchAll(/'([a-z][a-z-]*)'/g)) found.add(m[1]);
  }
  assert.deepEqual(
    [...found].sort(),
    // 'decoder': an entry added from a decoder spot (never published).
    ['decoder', 'network', 'no-location', 'out-of-window', 'rate-limited', 'rejected', 'threshold'],
    'the publisher\'s skip-reason set drifted from the one this check knows about'
  );

  // 'location-off' reaches the same badge but is NOT in the set above and
  // cannot be: it lives in LogRow.js, because it is a statement about the
  // CURRENT stored location rather than about the entry, and the extraction
  // above reads heardPublish.js only. Asserted by name so it cannot ship
  // untranslated either.
  found.add('location-off');

  for (const locale of ['en', 'pl', 'de', 'it']) {
    const m = JSON.parse(
      fs.readFileSync(path.join('src', 'i18n', 'messages', locale, 'LogbookPanel.json'), 'utf8')
    );
    for (const reason of found) {
      assert.ok(m.row?.skip?.[reason]?.label, `${locale} is missing row.skip.${reason}.label`);
      assert.ok(m.row?.skip?.[reason]?.title, `${locale} is missing row.skip.${reason}.title`);
    }
  }
});

await checkAsync('publishHeard treats only 201 as proof the entry was stored', async () => {
  // The route returns 201 and nothing else on a successful INSERT. Any other
  // 2xx therefore did not come from this route's success path — a proxy, an
  // interception, a future regression — and is not evidence a row exists.
  assert.deepEqual(await publishStatus(201), { shared: true, skipReason: '' });
  for (const status of [200, 202, 204]) {
    assert.deepEqual(await publishStatus(status), { shared: false, skipReason: 'network' }, `status ${status}`);
  }
});

await checkAsync('publishHeard never throws when the request fails', async () => {
  const thrown = await publishHeard(LOG_ENTRY, {
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  assert.deepEqual(thrown, { shared: false, skipReason: 'network' });
  // No fetch at all (SSR, or a runtime without one) is the same answer rather
  // than a crash inside the caller's detached .then().
  const missing = await publishHeard(LOG_ENTRY, { fetchImpl: null, timeoutMs: 20 });
  assert.deepEqual(missing, { shared: false, skipReason: 'network' });
});

await checkAsync('publishHeard bounds a request that never answers', async () => {
  let signal = null;
  const hangs = (url, init) =>
    new Promise((resolve, reject) => {
      signal = init.signal;
      // Reject immediately rather than hanging forever if the signal is gone:
      // a missing timeout must fail this assertion, not stall the suite.
      if (!init.signal) {
        reject(new Error('publishHeard sent no AbortSignal'));
        return;
      }
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });

  // Node's AbortSignal.timeout uses an UNREF'd timer, so it does not keep the
  // event loop alive on its own: with a fetch that never settles and nothing
  // else pending, the process would exit before the abort fires and node would
  // report "unsettled top-level await" instead of running this assertion. A
  // plain ref'd timer holds the loop open for the 20 ms. Harness artefact only
  // — in a browser the page is alive regardless.
  const keepAlive = setTimeout(() => {}, 500);
  const state = await publishHeard(LOG_ENTRY, { fetchImpl: hangs, timeoutMs: 20 });
  clearTimeout(keepAlive);
  assert.deepEqual(state, { shared: false, skipReason: 'network' });
  assert.ok(signal instanceof AbortSignal, 'no AbortSignal reached fetch');
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason?.name, 'TimeoutError');
  // A finite default, so the detached publish in useLogEntry cannot leave an
  // entry pending forever.
  assert.ok(Number.isFinite(PUBLISH_TIMEOUT_MS) && PUBLISH_TIMEOUT_MS <= 30_000);
});

// --- /recently-heard feed helpers -------------------------------------------

check('relativeTime switches unit exactly on the minute/hour/day boundary', () => {
  const now = 1_800_000_000_000;
  const at = ms => relativeTime(now - ms, now);
  assert.deepEqual(at(0), { unit: 'now', value: 0 });
  assert.deepEqual(at(59_999), { unit: 'now', value: 0 });
  assert.deepEqual(at(60_000), { unit: 'minutes', value: 1 });
  assert.deepEqual(at(3_599_999), { unit: 'minutes', value: 59 });
  assert.deepEqual(at(3_600_000), { unit: 'hours', value: 1 });
  assert.deepEqual(at(86_399_999), { unit: 'hours', value: 23 });
  assert.deepEqual(at(86_400_000), { unit: 'days', value: 1 });
});

// Not defensive padding: validateHeardPayload accepts an entry up to 60 s ahead
// of the SERVER's clock, and the reader's clock is a third, unrelated one, so a
// freshly posted row legitimately arrives dated in the reader's future.
check('relativeTime clamps a future reception to "just now"', () => {
  const now = 1_800_000_000_000;
  assert.deepEqual(relativeTime(now + 60_000, now), { unit: 'now', value: 0 });
  assert.deepEqual(relativeTime(now + 86_400_000, now), { unit: 'now', value: 0 });
});

check('relativeTime returns null rather than a NaN label', () => {
  const now = 1_800_000_000_000;
  assert.equal(relativeTime(NaN, now), null);
  assert.equal(relativeTime(now, NaN), null);
  assert.equal(relativeTime(undefined, now), null);
});

// A row is only IN the feed because it passed meetsSignalThreshold, so the
// weakest accepted reception of either mode must still draw a bar — a meter
// showing it as empty would contradict the row's own existence.
check('signalBars draws at least one bar for the weakest reception the feed accepts', () => {
  assert.ok(meetsSignalThreshold('FM', SEEK_THRESHOLDS.FM.rssi, SEEK_THRESHOLDS.FM.snr));
  assert.ok(meetsSignalThreshold('AM', SEEK_THRESHOLDS.AM.rssi, SEEK_THRESHOLDS.AM.snr));
  assert.ok(signalBars(SEEK_THRESHOLDS.FM.rssi, SEEK_THRESHOLDS.FM.snr) >= 1);
  assert.ok(signalBars(SEEK_THRESHOLDS.AM.rssi, SEEK_THRESHOLDS.AM.snr) >= 1);
});

check('signalBars saturates at SIGNAL_BAR_COUNT', () => {
  assert.equal(signalBars(127, 127), SIGNAL_BAR_COUNT);
  assert.equal(signalBars(45, 20), SIGNAL_BAR_COUNT);
  assert.equal(SIGNAL_BAR_COUNT, 5);
});

// min, not average: a loud carrier buried in noise is not a good reception, and
// averaging would let a high RSSI hide a low SNR behind a full-looking meter.
check('signalBars is capped by the weaker of the two scales', () => {
  const loudAndNoisy = signalBars(127, SEEK_THRESHOLDS.FM.snr);
  assert.equal(loudAndNoisy, 1);
  assert.ok(loudAndNoisy < signalBars(127, 127));
  assert.equal(signalBars(SEEK_THRESHOLDS.FM.rssi, 127), 1);
});

check('signalBars answers 0 for a value below the floor or not a number', () => {
  assert.equal(signalBars(0, 0), 0);
  assert.equal(signalBars(NaN, 12), 0);
  assert.equal(signalBars(30, undefined), 0);
});

// Newest first, exactly as the route's `ORDER BY utc DESC` delivers them.
// JN79 is here for one reason: it is 359.77 km from JO91, so its distance
// ROUNDS UP. Without a fixture like it every in-radius distance in this corpus
// happened to have a fraction below 0.5, and Math.round could be swapped for
// Math.floor with the whole suite still green — a mutant that survived the
// first run of these assertions.
const FEED_ROWS = [
  { utc: 4, freqHz: 9420000, mode: 'AM', rssi: 34, snr: 12, station: '', grid4: 'JO91' },
  { utc: 3, freqHz: 7200000, mode: 'AM', rssi: 28, snr: 10, station: '', grid4: 'JN79' },
  { utc: 2, freqHz: 6075000, mode: 'AM', rssi: 21, snr: 8, station: '', grid4: 'JN58' },
  { utc: 1, freqHz: 5975000, mode: 'AM', rssi: 40, snr: 18, station: '', grid4: 'FN31' },
];

check('nearbyEntries returns the very same array when there is nothing to filter by', () => {
  assert.equal(nearbyEntries(FEED_ROWS, '', 100), FEED_ROWS);
  assert.equal(nearbyEntries(FEED_ROWS, 'JO91', null), FEED_ROWS);
  assert.deepEqual(nearbyEntries(null, 'JO91', 100), []);
});

// THE ASSERTION THAT JUSTIFIED DROPPING THE FILTERED ENDPOINT, and it is worth
// being precise about what it pins NOW. The loop below is a transcription of
// what `src/app/api/heard/route.js`'s GET filter branch did; that branch
// is deleted, so there is no longer a live copy to disagree with. What this
// still guards is the semantics the deletion was justified by — same
// `distanceKm` between grid4 centres, same `<=`, same `Math.round`, same feed
// order — so a later "tidy-up" of nearbyEntries cannot quietly change the
// answer the endpoint used to give and call it equivalent.
check('nearbyEntries reproduces the filter the route used to perform', () => {
  const routeFilter = (rows, rawGrid, within) => {
    const origin = grid4(rawGrid);
    const near = [];
    for (const row of rows) {
      const d = distanceKm(origin, row.grid4);
      if (d <= within) near.push({ ...row, distanceKm: Math.round(d) });
    }
    return near;
  };
  let roundedUp = 0;
  for (const origin of ['JO91', 'JN58', 'FN31', 'QF56', 'AA00']) {
    for (const within of RADIUS_OPTIONS) {
      const mine = nearbyEntries(FEED_ROWS, origin, within);
      assert.deepEqual(mine, routeFilter(FEED_ROWS, origin, within), `origin=${origin} within=${within}`);
      for (const row of mine) if (distanceKm(grid4(origin), row.grid4) % 1 >= 0.5) roundedUp++;
    }
  }
  // The corpus must actually exercise rounding UP, or Math.round and
  // Math.floor are indistinguishable here and this assertion proves nothing
  // about the rounding it claims to pin. (A lesson learnt: a test can
  // be defanged without being deleted.)
  assert.ok(roundedUp > 0, 'no in-radius fixture distance rounds up');
});

check('nearbyEntries keeps feed order and includes a row exactly on the radius', () => {
  const near = nearbyEntries(FEED_ROWS, 'JO91', 1000);
  assert.deepEqual(near.map(r => r.utc), [4, 3, 2]);
  assert.equal(near[0].distanceKm, 0);
  // 359.77 km -> 360, not 359: the displayed value rounds, it does not truncate.
  assert.equal(near[1].distanceKm, 360);
  const exact = distanceKm('JO91', 'JN58');
  // The value the row shows is the rounded distance; the COMPARISON uses the
  // unrounded one, exactly as the route does — so a radius equal to the
  // displayed integer is not the boundary and must not be used as one here.
  assert.equal(near[2].distanceKm, Math.round(exact));
  // `<=`, matching the route: a row at exactly the radius is inside it.
  assert.equal(nearbyEntries(FEED_ROWS, 'JO91', exact).length, 3);
  assert.equal(nearbyEntries(FEED_ROWS, 'JO91', exact - 0.001).length, 2);
});

// The spec's third privacy invariant in its STRICTER form: no locator in a URL
// at all. The page requests one URL and it carries no query string, so there is
// nothing for Workers Logs (observability.enabled = true) to record next to the
// visitor's address.
check('FEED_URL carries no query string', () => {
  assert.equal(FEED_URL, '/api/heard');
  assert.equal(FEED_URL.includes('?'), false);
  assert.equal(FEED_URL.includes('grid'), false);
  assert.equal(FEED_URL.includes('within'), false);
});

// THE OTHER HALF OF THE SAME INVARIANT, and the half that had no test until
// the filtered branch was deleted. A client that sends no locator is only
// half the guarantee; the endpoint must not ACCEPT one either, or a future
// reader "fixes" the client to match a server that still takes `?grid=` and
// puts a locator back into Workers Logs.
//
// Source-level, because the route cannot be imported here (it pulls in
// @opennextjs/cloudflare and uses `@/` aliases). Comments are stripped first —
// the file discusses the removed parameters at length, deliberately.
check('GET /api/heard accepts no query parameters', () => {
  const routePath = path.join('src', 'app', 'api', 'heard', 'route.js');
  const source = fs.readFileSync(routePath, 'utf8');
  const code = source
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/searchParams/.test(code), false, 'route reads a query parameter');
  assert.equal(/ALLOWED_RADII/.test(code), false, 'the radius allowlist is back');
  assert.equal(/isGrid4/.test(code), false, 'the locator parameter validator is back');
  // And a query string must be REJECTED rather than ignored. Ignoring one
  // would answer a stale `?within=&grid=` client with the whole feed under a
  // `public` cache header — a different question than it asked, on a
  // shared-cacheable locator-bearing URL.
  //
  // The test is on the RAW url and not on `new URL(...).search`, which would
  // miss a bare `/api/heard?`. Note what that does and does not buy: the
  // adapter normalises an empty query away before the route runs (measured —
  // see route.js), so a bare `?` is indistinguishable from no query either way.
  // The raw check is still the right one, because it does not DEPEND on that
  // platform behaviour staying true.
  assert.ok(/request\.url\.includes\('\?'\)/.test(code), 'GET no longer rejects a query string on the raw URL');
  assert.equal(/\.search\s*!==/.test(code), false, 'the guard is back on URL.search, which misses a bare "?"');
  assert.ok(/private, no-store/.test(code), 'the rejection is missing its private cache header');
});

// Distance is measured between grid4 CELL CENTRES, so the radius menu cannot
// be finer than the cell scale without becoming theatre. route.js's rule
// (2026-08-02, with the grid4-only distance model) puts the floor at 100 km,
// which is the round number AT that scale rather than a bound above it — the
// cell measures 147 x 111 km at 48 N, so 100 km sits just inside its latitude
// span. Both facts are pinned: the menu, and the cell figure the rule
// was reasoned from, measured with the app's own distanceKm.
// The /recently-heard page MUST prerender. `force-dynamic` re-renders the tree
// on the Worker for every visitor, which is what caused this project's
// documented exceededCpu incident, and `revalidate` (ISR) freezes at the
// build-time snapshot because the incremental cache in open-next.config.ts is
// read-only. Neither is visible in any other assertion here, and the build only
// reports the outcome in a table nobody diffs — so pin the source directly.
// Path built with path.join so the literal "[locale]" is never handed to
// anything that would read it as a pattern.
check('the /recently-heard page declares no dynamic rendering mode', () => {
  const pagePath = path.join('src', 'app', '[locale]', 'recently-heard', 'page.js');
  const source = fs.readFileSync(pagePath, 'utf8');
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/export\s+const\s+dynamic\b/.test(code), false, 'page exports `dynamic`');
  assert.equal(/export\s+const\s+revalidate\b/.test(code), false, 'page exports `revalidate`');
  assert.equal(/export\s+const\s+fetchCache\b/.test(code), false, 'page exports `fetchCache`');
  // The other half of the same requirement: an unknown locale must 404 without
  // rendering the App Router on the Worker (see the guides/[slug] precedent).
  assert.ok(/export\s+const\s+dynamicParams\s*=\s*false/.test(code), 'page must set dynamicParams = false');
});

check('the radius menu is the documented set and nothing is below the 100 km floor', () => {
  assert.deepEqual(RADIUS_OPTIONS, [100, 250, 500, 1000]);
  for (const km of RADIUS_OPTIONS) {
    assert.ok(km >= 100, `radius ${km} km is below the documented floor`);
  }
  const cellLat = distanceKm('JN58', 'JN59');
  const cellLon = distanceKm('JN58', 'JN68');
  assert.ok(cellLat > 111 && cellLat < 111.5, `grid4 latitude span ${cellLat}`);
  assert.ok(cellLon > 147 && cellLon < 147.5, `grid4 longitude span at 48 N ${cellLon}`);
});

// --- Feed affiliate cards --------------------------------------------------

// A row shaped like the feed's.
//
// TWO THINGS THIS FIXTURE HAS TO GET RIGHT:
//
// 1. The MODE follows the frequency, so every fixture row is one the feed could
//    actually contain. An earlier version hardcoded mode:'AM', which made every
//    VHF fixture a 94.5 MHz AM row — `validateHeardPayload` answers
//    {ok:false, error:'range'} for exactly that, so the corpus was asserting
//    over rows the API rejects. Nothing here depends on the mode, which is
//    precisely why it could drift; pinned below so it cannot drift back.
// 2. Rows are DISTINGUISHABLE. `utc` counts up, so no two rows are deepEqual to
//    each other. When every row was the same object shape, `assert.deepEqual`
//    was identity-blind and buildFeedItems could reorder or duplicate rows with
//    the whole suite still green.
let rowSeq = 0;
const hzRow = hz => ({
  utc: ++rowSeq,
  freqHz: hz,
  mode: hz > 30_000_000 ? 'FM' : 'AM',
  rssi: 30,
  snr: 12,
  station: '',
  grid4: 'JO91',
});
const SW_ROWS = Array.from({ length: 30 }, () => hzRow(6_075_000));
const FM_ROWS = Array.from({ length: 30 }, () => hzRow(94_500_000));

// Both halves of the fixture contract, pinned so a later "tidy-up" cannot undo
// them: every row is acceptable to the real validator, and no two rows are
// equal. Without this, restoring `mode: 'AM'` or a constant `utc` would leave
// all 118 assertions green while quietly defanging the two checks that depend
// on them.
check('the gear fixtures are rows the feed could actually contain, and are distinguishable', () => {
  const base = { grid6: 'JO91aa', station: '' };
  for (const row of [SW_ROWS[0], FM_ROWS[0]]) {
    const result = validateHeardPayload(
      { ...base, utc: HEARD_NOW, freqHz: row.freqHz, mode: row.mode, rssi: row.rssi, snr: row.snr },
      HEARD_NOW
    );
    assert.equal(result.ok, true, `fixture ${row.freqHz} Hz / ${row.mode} rejected: ${result.error}`);
  }
  const utcs = [...SW_ROWS, ...FM_ROWS].map(r => r.utc);
  assert.equal(new Set(utcs).size, utcs.length, 'fixture rows are not distinguishable from one another');
});

// The ids are hand-picked by hand-typed digits, so the failure mode that
// matters is a product renamed or dropped out of src/content — after which the
// card would silently stop rendering and nothing else in this suite would
// notice, because buildFeedItems treats a missing product as "no card".
//
// TWO THINGS THIS CHECKS THAT THE OBVIOUS VERSION WOULD NOT:
//
// 1. BOTH catalogues. `src/content/gear.js`'s bare `GEAR_ITEMS` re-export is
//    `./en/gear.js`; the Polish catalogue is a separate module reachable only
//    through getGearContent('pl'). Checking en alone would let a Polish-only
//    rename ship a card whose deep link lands on a page top, for Polish readers
//    only — the hardest kind to notice.
// 2. RENDERED AS A CARD, not merely listed. The anchor the card links to
//    (`#product-<id>`) exists because ProductCard was placed there, and
//    ProductCard is only placed where the entry's BODY carries a
//    `{ type:'products', ids:[…] }` block naming the id. A product listed in
//    `products[]` but never placed has no anchor. This is the same rule
//    feedGearFor() in page.js resolves by, deliberately — the resolver and its
//    test must not drift into disagreeing about what "in the catalogue" means.
check('every curated feed product id is rendered as a card in BOTH gear catalogues', () => {
  const ids = FEED_GEAR_BY_BAND.flatMap(bucket => bucket.productIds);
  assert.ok(ids.length > 0, 'no feed products are curated at all');
  // No id appears in two buckets: that would make the band context meaningless
  // for the one product it recommends on both sides of the boundary.
  assert.equal(new Set(ids).size, ids.length, 'a product id is curated in two buckets');

  for (const locale of ['en', 'pl']) {
    const rendered = new Map();
    for (const entry of getGearContent(locale).GEAR_ITEMS) {
      const placed = new Set(
        entry.body.filter(block => block.type === 'products').flatMap(block => block.ids)
      );
      for (const product of entry.products) {
        if (placed.has(product.productId)) rendered.set(product.productId, entry.slug);
      }
    }
    for (const id of ids) {
      assert.ok(rendered.has(id), `[${locale}] productId ${id} is not rendered as a card on any gear page`);
      // The card links to /gear/<slug>#product-<id>, so the parent page must
      // exist too — a product with no slug would render a dead anchor.
      assert.ok(rendered.get(id), `[${locale}] productId ${id} has no gear page slug`);
    }
  }
  // The bare export is the English one; if that ever stops being true, the
  // en pass above would silently be testing something else.
  assert.equal(GEAR_ITEMS, getGearContent('en').GEAR_ITEMS);
});

// pickFeedProduct takes the FIRST bucket whose ceiling the median is under, so
// an out-of-order table silently shadows every later bucket — the HF entry
// placed second would never be reached and every shortwave card would
// recommend a VHF whip.
check('the band buckets are sorted ascending by maxHz', () => {
  for (let i = 1; i < FEED_GEAR_BY_BAND.length; i++) {
    assert.ok(
      FEED_GEAR_BY_BAND[i - 1].maxHz < FEED_GEAR_BY_BAND[i].maxHz,
      `bucket ${i} (${FEED_GEAR_BY_BAND[i].maxHz} Hz) does not follow its predecessor`
    );
  }
  for (const bucket of FEED_GEAR_BY_BAND) {
    assert.ok(bucket.productIds.length > 0, `bucket ${bucket.maxHz} has no products`);
  }
});

// The point of the whole mapping: the recommendation follows the band the
// reader is looking at. If these two ever agree, selection has become a
// rotation and the contextual claim in feedGear.js is false.
check('pickFeedProduct is contextual — shortwave and FM windows choose different products', () => {
  const sw = pickFeedProduct(SW_ROWS, FEED_GEAR_INTERVAL);
  const fm = pickFeedProduct(FM_ROWS, FEED_GEAR_INTERVAL);
  assert.ok(sw, 'no product for a shortwave window');
  assert.ok(fm, 'no product for an FM window');
  assert.notEqual(sw, fm);
  assert.ok(FEED_GEAR_BY_BAND[0].productIds.includes(sw), 'shortwave window did not pick the HF bucket');
  assert.ok(FEED_GEAR_BY_BAND[1].productIds.includes(fm), 'FM window did not pick the VHF bucket');
});

// MEDIAN — not the mean, not the first row, not the extremes.
//
// A MUTANT SURVIVED THE FIRST RUN OF THIS CHECK and the corpus was fixed, not
// the claim. The two single-outlier fixtures below cannot tell a median from a
// mean: nine 6 MHz rows plus one 100 MHz row average 15.5 MHz (HF, agreeing),
// and one 6 MHz row plus nine 94.5 MHz rows average 85.7 MHz (VHF, agreeing).
// Swapping `median` for the arithmetic mean passed all 118 assertions. The
// third fixture is what separates them: six shortwave rows against four FM
// ones is a majority-shortwave screen, so the median says HF, while the mean
// (46.8 MHz) and the maximum both say VHF. `mixedMajoritySw` is therefore
// load-bearing, and the guard at the end of this check fails if the corpus
// ever stops discriminating: a test can be defanged without being deleted.
check('pickFeedProduct takes the median band, not an outlier, a mean or the first row', () => {
  const swWithFmOutlier = [...Array.from({ length: 9 }, () => hzRow(6_075_000)), hzRow(100_000_000)];
  const fmWithSwOutlier = [hzRow(6_075_000), ...Array.from({ length: 9 }, () => hzRow(94_500_000))];
  const mixedMajoritySw = [
    ...Array.from({ length: 6 }, () => hzRow(6_075_000)),
    ...Array.from({ length: 4 }, () => hzRow(108_000_000)),
  ];

  // One FM row does not move a shortwave screen…
  const sw = pickFeedProduct(swWithFmOutlier, FEED_GEAR_INTERVAL);
  assert.ok(FEED_GEAR_BY_BAND[0].productIds.includes(sw), 'one FM row moved a shortwave window');
  // …and one shortwave row does not move an FM screen (this is also the case
  // that separates the median from `entries[0]`, which would answer HF).
  const fm = pickFeedProduct(fmWithSwOutlier, FEED_GEAR_INTERVAL);
  assert.ok(FEED_GEAR_BY_BAND[1].productIds.includes(fm), 'one shortwave row moved an FM window');
  // The majority wins even when the minority is large and far away.
  const majority = pickFeedProduct(mixedMajoritySw, FEED_GEAR_INTERVAL);
  assert.ok(
    FEED_GEAR_BY_BAND[0].productIds.includes(majority),
    'a 6-to-4 shortwave majority did not choose the HF bucket'
  );

  // THE GUARD. At least one fixture must put the median and the mean in
  // DIFFERENT buckets, and likewise the median and the maximum — otherwise
  // this check proves nothing about which statistic is used.
  const bucketOf = hz => FEED_GEAR_BY_BAND.findIndex(b => hz <= b.maxHz);
  const stats = rows => {
    const hzs = rows.map(r => r.freqHz).sort((a, b) => a - b);
    return {
      median: bucketOf(hzs[Math.floor(hzs.length / 2)]),
      mean: bucketOf(hzs.reduce((a, b) => a + b, 0) / hzs.length),
      max: bucketOf(hzs[hzs.length - 1]),
      first: bucketOf(rows[0].freqHz),
    };
  };
  const corpus = [swWithFmOutlier, fmWithSwOutlier, mixedMajoritySw].map(stats);
  for (const rival of ['mean', 'max', 'first']) {
    assert.ok(
      corpus.some(s => s.median !== s[rival]),
      `no fixture distinguishes the median from the ${rival} — the corpus has been defanged`
    );
  }
});

// The window is the rows BEFORE the card — what the reader has just scrolled
// past — not the rows after it. Slicing forwards inverts both answers here.
check('pickFeedProduct reads the rows before the card, not after it', () => {
  const mixed = [
    ...Array.from({ length: FEED_GEAR_INTERVAL }, () => hzRow(6_075_000)),
    ...Array.from({ length: FEED_GEAR_INTERVAL }, () => hzRow(94_500_000)),
  ];
  const first = pickFeedProduct(mixed, FEED_GEAR_INTERVAL);
  const second = pickFeedProduct(mixed, FEED_GEAR_INTERVAL * 2);
  assert.ok(FEED_GEAR_BY_BAND[0].productIds.includes(first), 'the first card did not read the shortwave rows above it');
  assert.ok(FEED_GEAR_BY_BAND[1].productIds.includes(second), 'the second card did not read the FM rows above it');
});

// THE PLAN'S SNIPPET IS WRONG HERE and this is the assertion that says so.
// Indexing a bucket with `startIndex % productIds.length` is 10%2, 20%2, 30%2
// … = 0 forever, because cards only ever sit at multiples of the interval — so
// the second product in a two-id bucket could never appear. The ordinal
// (which card this is) alternates.
//
// EVERY multi-id bucket is exercised, not just index 0. An earlier version
// guarded on "some bucket has two ids" and then tested FEED_GEAR_BY_BAND[0]
// regardless — so a second multi-id bucket added later would have been covered
// by a guard that never looked at it. The check fails, loudly, if NO bucket
// carries two ids, because then it is proving nothing.
check('every product in every multi-id bucket is reachable across consecutive cards', () => {
  const multi = FEED_GEAR_BY_BAND.filter(bucket => bucket.productIds.length > 1);
  assert.ok(multi.length > 0, 'no bucket carries more than one product — this assertion proves nothing');
  for (const bucket of multi) {
    // A window inside this bucket's band: just under its ceiling, and above the
    // previous bucket's, so pickFeedProduct is forced to select this bucket.
    const index = FEED_GEAR_BY_BAND.indexOf(bucket);
    const floorHz = index === 0 ? 0 : FEED_GEAR_BY_BAND[index - 1].maxHz;
    const inBand = Math.floor((floorHz + bucket.maxHz) / 2);
    const rows = Array.from({ length: FEED_GEAR_INTERVAL * 4 }, () => hzRow(inBand));
    const seen = new Set();
    for (let card = 1; card <= bucket.productIds.length; card++) {
      seen.add(pickFeedProduct(rows, FEED_GEAR_INTERVAL * card));
    }
    assert.deepEqual(
      [...seen].sort(),
      [...bucket.productIds].sort(),
      `bucket ${bucket.maxHz} Hz does not reach all of its products`
    );
  }
});

// The window is FEED_GEAR_INTERVAL rows, not "everything above the card".
// Nothing else here can tell the two apart: with a homogeneous feed a
// whole-prefix window gives the same median, so `.slice(0, startIndex)`
// survived every other assertion. It matters because the recommendation is
// meant to follow what the reader is looking at NOW — with a whole-prefix
// window, an old band at the top of a long feed keeps voting forever.
check('pickFeedProduct reads exactly FEED_GEAR_INTERVAL rows, not the whole prefix', () => {
  // Enough shortwave at the top to dominate any whole-prefix median, then a
  // full window of FM immediately above the card.
  const rows = [
    ...Array.from({ length: FEED_GEAR_INTERVAL * 3 }, () => hzRow(6_075_000)),
    ...Array.from({ length: FEED_GEAR_INTERVAL }, () => hzRow(94_500_000)),
  ];
  const picked = pickFeedProduct(rows, rows.length);
  assert.ok(
    FEED_GEAR_BY_BAND[1].productIds.includes(picked),
    'the card read further back than FEED_GEAR_INTERVAL rows'
  );
  // The complement: the same rows one interval earlier are all shortwave.
  const earlier = pickFeedProduct(rows, FEED_GEAR_INTERVAL * 3);
  assert.ok(FEED_GEAR_BY_BAND[0].productIds.includes(earlier));
});

// The documented tie-break, and the numeric comparator that makes it mean
// anything. An exact half-and-half window straddles the 30 MHz boundary with
// its two middle ranks, so the upper-middle convention is what decides it —
// feedGear.js says so in as many words, and this is what stops that from
// becoming a comment about code that does the opposite. Both the lower-median
// mutant and a default lexicographic `.sort()` (which orders 100000000 before
// 6075000 as strings) survived every other assertion.
check('an even split ties toward the higher band, and the window sorts numerically', () => {
  const half = FEED_GEAR_INTERVAL / 2;
  const evenSplit = [
    ...Array.from({ length: half }, () => hzRow(6_075_000)),
    ...Array.from({ length: half }, () => hzRow(94_500_000)),
  ];
  assert.ok(
    FEED_GEAR_BY_BAND[1].productIds.includes(pickFeedProduct(evenSplit, FEED_GEAR_INTERVAL)),
    'an even split did not tie toward the higher band'
  );
  // Interleaved, to prove the answer comes from the sort and not the input order.
  const interleaved = Array.from({ length: FEED_GEAR_INTERVAL }, (_, i) =>
    hzRow(i % 2 === 0 ? 6_075_000 : 94_500_000)
  );
  assert.equal(
    pickFeedProduct(interleaved, FEED_GEAR_INTERVAL),
    pickFeedProduct(evenSplit, FEED_GEAR_INTERVAL)
  );
  // THE COMPARATOR, and the fixture has to be chosen with care: 6_075_000 and
  // 94_500_000 sort identically as numbers and as strings ('6…' < '9…'), so
  // the even split above cannot see a broken comparator at all. 100_000_000
  // can: as a string '100000000' sorts BELOW '6075000'. An even split of
  // 6.075 MHz and 100 MHz therefore lands on 100 MHz (VHF) under a numeric
  // comparator and on 6.075 MHz (HF) under the default one — a real
  // disagreement rather than a coincidence, which is what an assertion about
  // sorting needs.
  const lexTrap = [
    ...Array.from({ length: half }, () => hzRow(6_075_000)),
    ...Array.from({ length: half }, () => hzRow(100_000_000)),
  ];
  assert.ok(
    FEED_GEAR_BY_BAND[1].productIds.includes(pickFeedProduct(lexTrap, FEED_GEAR_INTERVAL)),
    'the window is not sorted numerically'
  );
  // Guard: if the two fixture frequencies ever stop disagreeing under the two
  // comparators, the assertion above proves nothing about sorting.
  const numeric = [6_075_000, 100_000_000].sort((a, b) => a - b);
  const lexical = [6_075_000, 100_000_000].sort();
  assert.notDeepEqual(numeric, lexical, 'the comparator fixture no longer distinguishes the two sorts');
});

// `median <= b.maxHz`: a frequency exactly ON a bucket ceiling belongs to that
// bucket. 30 MHz is the top of the HF amateur/broadcast range and a perfectly
// ordinary value to log, so which side of it lands where is a real question and
// not a pedantic one. `<` instead of `<=` survived every other assertion.
check('a frequency exactly on a bucket ceiling belongs to that bucket', () => {
  for (let i = 0; i < FEED_GEAR_BY_BAND.length; i++) {
    const bucket = FEED_GEAR_BY_BAND[i];
    const onCeiling = Array.from({ length: FEED_GEAR_INTERVAL }, () => hzRow(bucket.maxHz));
    const picked = pickFeedProduct(onCeiling, FEED_GEAR_INTERVAL);
    assert.ok(
      bucket.productIds.includes(picked),
      `${bucket.maxHz} Hz did not select the bucket it is the ceiling of (got ${picked})`
    );
  }
});

// Deterministic by position: scrolling back must not shuffle the page, and two
// readers looking at the same feed must see the same card in the same place.
check('pickFeedProduct is deterministic for a given feed position', () => {
  for (const startIndex of [FEED_GEAR_INTERVAL, FEED_GEAR_INTERVAL * 2, FEED_GEAR_INTERVAL * 3]) {
    const first = pickFeedProduct(SW_ROWS, startIndex);
    for (let i = 0; i < 5; i++) assert.equal(pickFeedProduct(SW_ROWS, startIndex), first);
  }
});

check('pickFeedProduct answers null rather than a wrong recommendation', () => {
  // Nothing to read.
  assert.equal(pickFeedProduct([], FEED_GEAR_INTERVAL), null);
  assert.equal(pickFeedProduct(null, FEED_GEAR_INTERVAL), null);
  assert.equal(pickFeedProduct(SW_ROWS, 0), null);
  assert.equal(pickFeedProduct(SW_ROWS, -10), null);
  assert.equal(pickFeedProduct(SW_ROWS, NaN), null);
  // Above the top bucket: no product in this catalogue suits it.
  const top = FEED_GEAR_BY_BAND[FEED_GEAR_BY_BAND.length - 1].maxHz;
  assert.equal(pickFeedProduct(Array.from({ length: 10 }, () => hzRow(top + 1)), FEED_GEAR_INTERVAL), null);
  // External data: a window of non-finite frequencies has no median to read.
  assert.equal(pickFeedProduct(Array.from({ length: 10 }, () => hzRow(NaN)), FEED_GEAR_INTERVAL), null);
  assert.equal(pickFeedProduct(Array.from({ length: 10 }, () => ({})), FEED_GEAR_INTERVAL), null);
  // …but one usable frequency among unusable ones is still read.
  const mostlyBad = [...Array.from({ length: 9 }, () => hzRow(NaN)), hzRow(6_075_000)];
  assert.ok(FEED_GEAR_BY_BAND[0].productIds.includes(pickFeedProduct(mostlyBad, FEED_GEAR_INTERVAL)));
});

// The property that matters most about the interleave: a card is INSERTED, so
// no arrangement of gear data can cost the reader a reception.
//
// EVERY ROW IS CHECKED BY IDENTITY, not by value. `SW_ROWS` is 30 rows that are
// deepEqual-distinct only because `hzRow` counts `utc` up (see the fixture
// comment); before that, they were 30 structurally identical objects and
// `assert.deepEqual(rows, SW_ROWS)` could not see a reorder, a duplication or a
// substitution at all — three mutants of buildFeedItems survived the whole
// suite. `assert.equal` on each element compares references, which no amount of
// fixture uniformity can weaken.
check('buildFeedItems never replaces a reception', () => {
  const gear = Object.fromEntries(
    FEED_GEAR_BY_BAND.flatMap(b => b.productIds).map(id => [id, { label: id, description: '', href: '/gear/antennas' }])
  );
  const items = buildFeedItems(SW_ROWS, gear);
  const rows = items.filter(i => i.kind === 'row').map(i => i.row);
  assert.equal(rows.length, SW_ROWS.length);
  rows.forEach((row, i) => assert.equal(row, SW_ROWS[i], `row ${i} is not the very object the feed supplied`));
  // Order preserved, and every card follows a row rather than opening the list.
  assert.equal(items[0].kind, 'row');
  items.forEach((item, i) => {
    if (item.kind === 'card') assert.equal(items[i - 1].kind, 'row');
  });
});

check('buildFeedItems places one card every FEED_GEAR_INTERVAL rows', () => {
  const gear = Object.fromEntries(
    FEED_GEAR_BY_BAND.flatMap(b => b.productIds).map(id => [id, { label: id, description: '', href: '/gear/antennas' }])
  );
  // 30 rows -> a card after row 10, 20 and 30.
  const cardsAt = buildFeedItems(SW_ROWS, gear)
    .map((item, i) => (item.kind === 'card' ? i : -1))
    .filter(i => i >= 0);
  assert.equal(cardsAt.length, 3);
  // Position i in `items` counts the cards already inserted above it.
  assert.deepEqual(cardsAt, [10, 21, 32]);
  // Fewer rows than the interval: no card at all.
  assert.equal(buildFeedItems(SW_ROWS.slice(0, FEED_GEAR_INTERVAL - 1), gear).filter(i => i.kind === 'card').length, 0);
  assert.equal(buildFeedItems([], gear).length, 0);
  assert.deepEqual(buildFeedItems(null, gear), []);
});

// The affiliate layer is optional by construction: page.js resolves the map
// from src/content, and an empty or partial one must render a feed with no
// cards rather than a dead link or a crash.
check('buildFeedItems skips a card whose product is missing from the map', () => {
  assert.equal(buildFeedItems(SW_ROWS, {}).filter(i => i.kind === 'card').length, 0);
  assert.equal(buildFeedItems(SW_ROWS, undefined).filter(i => i.kind === 'card').length, 0);
  assert.equal(buildFeedItems(SW_ROWS, {}).length, SW_ROWS.length);
  // A map holding only ONE of the HF bucket's products still renders that one.
  const onlyFirst = { [FEED_GEAR_BY_BAND[0].productIds[0]]: { label: 'x', description: '', href: '/gear/antennas' } };
  const cards = buildFeedItems(SW_ROWS, onlyFirst).filter(i => i.kind === 'card');
  assert.ok(cards.length > 0 && cards.length < 3, `expected a partial card set, got ${cards.length}`);
  for (const card of cards) assert.equal(card.productId, FEED_GEAR_BY_BAND[0].productIds[0]);
});

// The page must not gain a KV read for the cards: that is what would flip it
// to force-dynamic, the documented exceededCpu vector, and the render-mode
// guard above cannot see it because a KV read forces dynamic rendering with no
// `export const dynamic` line to grep for.
//
// WHAT THIS DOES NOT COVER, stated because the check is a denylist and a
// denylist always looks broader than it is: it greps four identifiers plus
// `fetch(`. `cookies()`, `headers()`, `draftMode()`, `connection()`, a
// `no-store` fetch reached through a helper, or a KV read moved into an
// imported module would all flip the route and pass this check. It is one
// specific tripwire on the mechanism this task introduced, not a proof of
// staticness — the build table and prerender-manifest checks are that.
check('the /recently-heard page resolves its gear cards without reading KV', () => {
  const pagePath = path.join('src', 'app', '[locale]', 'recently-heard', 'page.js');
  const code = fs.readFileSync(pagePath, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/getGearKv|readAllGearSnapshots|getCloudflareContext/.test(code), false, 'page reads the KV snapshot');
  assert.equal(/\bfetch\s*\(/.test(code), false, 'page fetches at render time');
  // And the card component itself must not reach for one either.
  const cardPath = path.join('src', 'components', 'RecentlyHeard', 'FeedGearCard.js');
  const cardCode = fs.readFileSync(cardPath, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/getGearKv|readAllGearSnapshots|getCloudflareContext/.test(cardCode), false, 'card reads the KV snapshot');
});

// --- Coverage gaps and small defects closed late ----------------------------
//
// Everything below closes an item that was PARKED earlier as
// "real, but nothing downstream builds on it". Several of these pin code that was already CORRECT and simply
// had no coverage — that distinction is stated per assertion, because "the
// mutant survives" means something different for a missing test than for a
// missing defence.

// The shipped anti-URL guard has always
// carried /i. Nothing pinned it: deleting the flag left all 123 assertions
// green while the mutant stored 'HTTPS://SPAM.EXAMPLE', 'WWW.Spam.Example' and
// 'Spam.COM/x' verbatim on the public feed. Coverage gap, not a defect.
check('validateHeardPayload drops a station name whose URL is upper-cased', () => {
  for (const spam of ['BUY AT HTTPS://SPAM.EXAMPLE', 'WWW.Spam.Example', 'Radio Spam.COM/x']) {
    const r = validateHeardPayload({ ...HEARD_VALID, station: spam }, HEARD_NOW);
    assert.equal(r.ok, true);
    assert.equal(r.value.station, '', spam);
  }
  // The lowercase forms too, so this assertion cannot be satisfied by a guard
  // that only ever matched upper case.
  for (const spam of ['buy at https://spam.example', 'www.spam.example', 'radio spam.com/x']) {
    assert.equal(validateHeardPayload({ ...HEARD_VALID, station: spam }, HEARD_NOW).value.station, '');
  }
});

// The suite covered a lone LOW surrogate in
// the interior of a short name; a lone HIGH surrogate there was untested, and
// deleting that branch of scrubStationChars stored ill-formed UTF-16. Shipped
// code correct, coverage missing.
check('validateHeardPayload strips a lone HIGH surrogate inside a short name', () => {
  // Well inside the 64-character cap, so the truncation-boundary repair in
  // truncateStationName cannot be what cleans this up — only the whole-string
  // scan can.
  const name = 'Radio' + String.fromCharCode(0xd83d) + 'Praha';
  const r = validateHeardPayload({ ...HEARD_VALID, station: name }, HEARD_NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value.station, 'RadioPraha');
  assert.ok(
    ![...r.value.station].some(ch => {
      const code = ch.charCodeAt(0);
      return code >= 0xd800 && code <= 0xdfff;
    }),
    r.value.station
  );
  // A well-formed pair in the same position is untouched, so the rule is
  // "unpaired", not "any surrogate code unit".
  const pair = 'Radio' + String.fromCharCode(0xd83d, 0xde00) + 'Praha';
  assert.equal(validateHeardPayload({ ...HEARD_VALID, station: pair }, HEARD_NOW).value.station, pair);
});

// Unlike the two above this one WAS a
// defect, not a coverage gap. U+0085 (NEL) is a line separator that happens to
// live inside the C1 range, so it was dropped where U+000A, U+000B, U+2028 and
// U+2029 all became a space: "Radio" + NEL + "Praha" stored as "RadioPraha",
// silently joining two words.
check('validateHeardPayload turns NEXT LINE (U+0085) into a space, like every other line separator', () => {
  const nel = String.fromCharCode(0x0085);
  assert.equal(
    validateHeardPayload({ ...HEARD_VALID, station: 'Radio' + nel + 'Praha' }, HEARD_NOW).value.station,
    'Radio Praha'
  );
  // Consistency is the claim, so assert it against the separators it was
  // inconsistent with rather than on its own.
  for (const code of [0x0a, 0x0b, 0x2028, 0x2029]) {
    assert.equal(
      validateHeardPayload(
        { ...HEARD_VALID, station: 'Radio' + String.fromCharCode(code) + 'Praha' },
        HEARD_NOW
      ).value.station,
      'Radio Praha',
      `U+${code.toString(16)}`
    );
  }
  // The rest of C1 stays DROPPED — NEL is the exception, not a re-opening of
  // the range. U+009B is the control sequence introducer the C1 rule exists
  // for.
  assert.equal(
    validateHeardPayload(
      { ...HEARD_VALID, station: 'Radio' + String.fromCharCode(0x9b) + 'Praha' },
      HEARD_NOW
    ).value.station,
    'RadioPraha'
  );
});

// gridCenter indexed into the string
// unconditionally, so any malformed locator produced {lat: NaN, lon: NaN} and
// distanceKm turned that into NaN — which `d <= radius` answers false to,
// dropping the row with no signal that its locator was unreadable.
check('gridCenter answers null for a malformed locator instead of NaN coordinates', () => {
  for (const bad of ['', 'nonsense', 'JN5', 'JN58t', 'JN58!!', 'ZZ99xx', 'JN58tdxx', null, undefined, 42]) {
    assert.equal(gridCenter(bad), null, String(bad));
  }
  // Valid shapes still resolve, in either case, at both precisions.
  assert.ok(gridCenter('JN58'));
  assert.ok(gridCenter('JN58td'));
  assert.ok(gridCenter('jn58TD'));
});

check('distanceKm answers null for an unreadable locator, and nearbyEntries excludes rather than includes it', () => {
  assert.equal(distanceKm('JN58', 'garbage'), null);
  assert.equal(distanceKm('garbage', 'JN58'), null);
  assert.equal(distanceKm('JN58td', 'JN58td'), 0); // still a number, not null

  // The null MUST be tested before the comparison. `null <= 100` coerces to
  // `0 <= 100` and is TRUE, so a filter that skipped the check would place
  // every unreadable row at the reader's own doorstep — the worst available
  // answer, since it is both wrong and reassuring.
  assert.equal(null <= 100, true); // the coercion this guards against, pinned
  const rows = [
    { utc: 2, grid4: 'JO91', station: 'near' },
    { utc: 1, grid4: '????', station: 'unreadable' },
  ];
  const near = nearbyEntries(rows, 'JO91', 100);
  assert.deepEqual(near.map(r => r.station), ['near']);
});

// Both are ADIF-conformance items on the
// export nobody reads until an importer rejects it.
check('toAdif emits no trailing blank line for an empty log', () => {
  const empty = toAdif([], Date.UTC(2026, 0, 1));
  assert.ok(empty.endsWith('<EOH>\n'), JSON.stringify(empty.slice(-12)));
  assert.equal(/\n\n$/.test(empty), false, 'blank line after <EOH>');
  // One record still ends with exactly one newline after <EOR>.
  const one = toAdif([SAMPLE[0]], Date.UTC(2026, 0, 1));
  assert.ok(one.endsWith('<EOR>\n'), JSON.stringify(one.slice(-12)));
});

check('the application-defined ADIF fields carry a numeric data-type indicator', () => {
  const adif = toAdif([SAMPLE[0]], Date.UTC(2026, 0, 1));
  // <NAME:BYTES:TYPE> — the byte length still comes first, and N is Number.
  assert.match(adif, /<APP_ATSMINI_RSSI:2:N>34/);
  assert.match(adif, /<APP_ATSMINI_SNR:2:N>12/);
  // The spec's own enumerated fields keep the two-part form: the indicator is
  // optional there and adding one everywhere would be noise.
  assert.match(adif, /<SWL:1>Y/);
  assert.match(adif, /<MODE:2>AM/);
  assert.equal(/<CALL:\d+:/.test(adif), false, 'CALL grew a data-type indicator');
});

// An unrecognised firmware `desc` reached
// the CSV and ADIF exports looking exactly like a label this build knows.
check('bandwidthLabel marks an unrecognised firmware desc instead of passing it through unchanged', () => {
  assert.equal(bandwidthLabel('AM', '6.0k'), '6.0 kHz'); // a desc the table knows
  assert.equal(bandwidthLabel('AM', '99.9k'), '~99.9k'); // one it does not
  assert.equal(bandwidthLabel('FM', 'wat'), '~wat');
  // Empty stays empty: a marker on nothing is worse than nothing.
  assert.equal(bandwidthLabel('AM', ''), '');
});

// Several defences whose silent-removal path is unwarned. Same shape as the GET
// assertion and for the same reason: this file cannot be imported here, so
// nothing about POST was exercised by running code and every one of these
// defences could be deleted for a green build and a green suite.
//
// A grep pins PRESENCE, not behaviour. That ceiling is stated in route.js too,
// so nobody reads a pass here as proof the defence works.
check('POST /api/heard keeps its origin, content-type, body-size and grid6 defences', () => {
  const routePath = path.join('src', 'app', 'api', 'heard', 'route.js');
  const code = fs
    .readFileSync(routePath, 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const post = code.slice(code.indexOf('export async function POST'));
  assert.ok(post.length > 200, 'POST handler not found');

  assert.ok(/isForeignOrigin\(request\)/.test(post), 'the cross-origin check is gone');
  assert.ok(/status:\s*403/.test(post), 'a foreign origin is no longer refused');
  assert.ok(/isJsonContentType\(request\)/.test(post), 'the content-type check is gone');
  assert.ok(/status:\s*415/.test(post), 'a non-JSON content type is no longer refused');
  assert.ok(/readBoundedBodyText\(request,\s*MAX_BODY_BYTES\)/.test(post), 'the body size bound is gone');

  // The EiBi allowlist lookup used to answer a THROWN query
  // the same way it answers "no such row": strip the name and insert anyway.
  // A transient D1 error therefore published a legitimate reception with its
  // station silently and permanently removed. A failed query is not a verdict;
  // it must fall through to the same 503 a failed INSERT gives.
  assert.equal(
    /catch\s*\{\s*station\s*=\s*''/.test(post),
    false,
    'a failed allowlist lookup silently strips the station name again'
  );
  // Scoped to the LOOKUP REGION, not counted across the whole handler. The first draft
  // asserted `>= 2` occurrences of `status: 503` anywhere in POST: there are
  // three (db-unavailable, lookup, insert), so deleting the lookup's own 503
  // left two behind and the assertion passed. A count cannot say WHICH branch
  // answers; slicing the region between the query and the verdict can.
  const lookup = post.slice(post.indexOf('eibi_channel'), post.indexOf('if (row)'));
  assert.ok(lookup.length > 40 && lookup.length < 600, `lookup region not located (${lookup.length})`);
  assert.ok(
    /catch\s*\{\s*return new Response\(null,\s*\{\s*status:\s*503/.test(lookup),
    'a failed allowlist lookup no longer answers 503'
  );

  // The privacy invariant, on the read side of the same file.
  assert.equal(/PUBLIC_COLUMNS\s*=\s*'[^']*grid6/.test(code), false, 'a GET selects grid6');
  assert.equal(/\.\.\.row/.test(code), false, 'publicRow spreads the database row');
});

// The guides HUB never set
// dynamicParams, so /xx/guides rendered the App Router on the Worker instead of
// 404ing at the edge — the CPU vector guides/[slug] closes one segment down.
//
// The layout is what covers the four siblings
// (/[locale], /about, /gear, /resources), which have no line of their
// own; /[locale]/page.js could not have been given one, because it is 'use
// client', where Next SILENTLY ignores the export (build exit 0, no warning,
// manifest fallback stays `null`) — a per-page grep would have passed on a file
// where the line does nothing.
//
// The three page-level paths stay in the list because their pins are
// INDEPENDENT of the layout's: each of those three segments carries its own
// export, so dropping the layout line would leave them pinned and regress only
// the four that inherit. Both halves are checked here, so neither loss is
// silent.
check('the guides hub pins its locale params like every other enumerable route', () => {
  for (const p of [
    path.join('src', 'app', '[locale]', 'layout.js'),
    path.join('src', 'app', '[locale]', 'guides', 'page.js'),
    path.join('src', 'app', '[locale]', 'guides', '[slug]', 'page.js'),
    path.join('src', 'app', '[locale]', 'recently-heard', 'page.js'),
  ]) {
    const code = fs.readFileSync(p, 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(/export\s+const\s+dynamicParams\s*=\s*false/.test(code), `${p} must set dynamicParams = false`);
  }
});

// The drawer's feed link leaves the SPA, and the SPA is what
// holds the Web Serial / BLE port — so it opens in a new tab, like the two hint
// links that already do this for the same reason. That makes it a context
// change the user did not ask for, which the accessible name has to announce;
// and because aria-label REPLACES the visible text as the accessible name, the
// name must still contain that text or SC 2.5.3 (Label in Name, AA) fails. The
// locale half is real logic, not a grep: a translator can satisfy "mentions a
// new tab" while breaking the containment, in a language nobody here reads.
//
// BOTH halves are asserted, because the comment above claims both and a check
// that only proved containment would leave the announcement unenforced — a
// locale could drop "opens in new tab" entirely and still pass. The per-locale
// phrase below is deliberately brittle: it fails loudly when someone rewords an
// accessibility-critical string, which is the one place a silent reword is
// worse than a broken build.
const NEW_TAB_PHRASE = {
  en: 'opens in new tab',
  pl: 'otwiera się w nowej karcie',
  de: 'öffnet in einem neuen Tab',
  it: 'si apre in una nuova scheda',
};

check('the feed link opens in a new tab and keeps its visible label in its name', () => {
  // The link lives in the drawer's feed tab (FeedTab.js) since the tab
  // started rendering the feed itself rather than only pointing at the page.
  const src = fs.readFileSync(
    path.join('src', 'components', 'LogbookPanel', 'FeedTab.js'),
    'utf8'
  );
  const linkIdx = src.indexOf("href='/recently-heard'");
  assert.ok(linkIdx >= 0, 'FeedTab must link to /recently-heard');
  const link = src.slice(linkIdx);
  const tag = link.slice(0, link.indexOf('>'));
  assert.ok(/target='_blank'/.test(tag), 'the feed link must open in a new tab');
  assert.ok(/rel='noopener'/.test(tag), "a _blank link must set rel='noopener'");
  assert.ok(/aria-label=\{tPanel\('feedLinkAria'\)\}/.test(tag), 'the feed link must name the new tab');

  for (const locale of ['en', 'pl', 'de', 'it']) {
    const m = JSON.parse(
      fs.readFileSync(path.join('src', 'i18n', 'messages', locale, 'LogbookPanel.json'), 'utf8')
    );
    assert.ok(m.feedLinkAria, `${locale} is missing feedLinkAria`);
    assert.ok(
      m.feedLinkAria.startsWith(m.feedLink),
      `${locale}: feedLinkAria must open with feedLink (SC 2.5.3), got "${m.feedLinkAria}"`
    );
    assert.ok(
      m.feedLinkAria.includes(NEW_TAB_PHRASE[locale]),
      `${locale}: feedLinkAria must announce the new tab ("${NEW_TAB_PHRASE[locale]}"), got "${m.feedLinkAria}"`
    );
  }
});

// The third shared-constant module. `heardRetention.js` and
// `signalThresholds.js` each already have a "declared in exactly one module"
// assertion; `gridSquare.js` had none, and it is the one whose drift is worst.
// SharingSettings.js calls gridFromLatLon to derive the locator that gets
// PUBLISHED, and the feed has no account, no edit and no delete — a hand-rolled
// second copy there mislocates a reception permanently. heardFeed.js's copy
// would instead mis-answer "within 100 km", which reads as a plausible list.
// Both are silent: a wrong locator is still a well-formed locator.
//
// Source-level, because three of the five consumers are React client modules
// plain node cannot import — two components and one hook, all reached through
// the '@/' alias node does not resolve.
//
// WHAT THIS DOES NOT CATCH, stated because the check's name is broader than its
// reach. It fingerprints a PASTED copy: the two Maidenhead alphabets, the
// sphere radius and haversine's arcsine. An independent reimplementation that
// generates the alphabets from char codes, carries the radius in another unit,
// or measures distance with atan2 or the law of cosines evades all four and
// passes. Widening the fingerprint set is not the answer — the space of
// rewrites is unbounded, and every added pattern buys false positives on
// innocent code. A paste is the realistic duplication, and a paste is what this
// catches. It also pins presence, not correctness: checks 1-15 above are what
// say gridSquare.js computes the right answer.
check('the Maidenhead maths is declared in exactly one module', () => {
  const strip = src => src.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const read = p => strip(fs.readFileSync(path.join(...p), 'utf8'));

  // The four literals a re-grown copy cannot avoid: the two Maidenhead
  // alphabets, the sphere radius, and haversine's closing arcsine.
  const COPIED = [
    [/ABCDEFGHIJKLMNOPQR/, 'the Maidenhead field alphabet'],
    [/abcdefghijklmnopqrstuvwx/, 'the Maidenhead subsquare alphabet'],
    [/\b6371\b/, 'an Earth radius'],
    [/Math\.asin\(/, 'a haversine'],
  ];

  // Guard against a vacuous pass: if gridSquare.js itself stopped declaring
  // these, every consumer below would be "clean" for the wrong reason.
  const owner = read(['src', 'functions', 'gridSquare.js']);
  for (const [re, what] of COPIED) {
    assert.ok(re.test(owner), `gridSquare.js no longer declares ${what}`);
  }

  const consumers = [
    [['src', 'components', 'LogbookPanel', 'SharingSettings.js'], /from '@\/functions\/gridSquare'/],
    [['src', 'components', 'RecentlyHeard', 'RecentlyHeard.js'], /from '@\/functions\/gridSquare'/],
    [['src', 'hooks', 'useLogbook.js'], /from '@\/functions\/gridSquare'/],
    [['src', 'functions', 'heardValidation.js'], /from '\.\/gridSquare\.js'/],
    [['src', 'functions', 'heardFeed.js'], /from '\.\/gridSquare\.js'/],
  ];
  for (const [p, importRe] of consumers) {
    const name = p[p.length - 1];
    const code = read(p);
    assert.match(code, importRe, `${name} no longer imports gridSquare`);
    for (const [re, what] of COPIED) {
      assert.equal(re.test(code), false, `${name} declares ${what} of its own`);
    }
  }
});

// Every internal link must land on a page that exists. This shipped broken
// once: the welcome modal linked /guides/custom-firmwares while the article
// had been written at /guides/alternative-firmware — two files, one slug,
// nothing comparing them. A dead link inside the app is invisible until a
// user clicks it, and the 404 is the first thing a new arrival sees.
await checkAsync('every internal link resolves to a real route', async () => {
  const repo = new URL('../', import.meta.url);
  const { GUIDE_ARTICLES } = await import('../src/content/en/guide.js');
  const { GEAR_ITEMS } = await import('../src/content/en/gear.js');
  const guideSlugs = new Set(GUIDE_ARTICLES.map(a => a.slug));
  const gearSlugs = new Set(GEAR_ITEMS.map(g => g.slug));

  // Static routes come from the filesystem, so adding or removing a page
  // updates this check without anyone remembering to.
  const staticRoutes = new Set(['/']);
  const collectRoutes = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('[')) continue; // dynamic — checked by slug below
      const route = `${prefix}/${entry.name}`;
      const child = new URL(`${entry.name}/`, dir);
      if (fs.existsSync(new URL('page.js', child))) staticRoutes.add(route);
      collectRoutes(child, route);
    }
  };
  collectRoutes(new URL('src/app/[locale]/', repo), '');
  // API routes are real targets too (e.g. the webhook URL quoted in a setup
  // comment); a directory counts when it holds a route.js.
  const collectApiRoutes = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('[')) continue;
      const child = new URL(`${entry.name}/`, dir);
      if (fs.existsSync(new URL('route.js', child))) staticRoutes.add(`${prefix}/${entry.name}`);
      collectApiRoutes(child, `${prefix}/${entry.name}`);
    }
  };
  collectApiRoutes(new URL('src/app/api/', repo), '/api');

  const publicFiles = new Set(fs.readdirSync(new URL('public/', repo)).map(f => '/' + f));

  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
      if (entry.isDirectory()) { walk(child); continue; }
      if (/\.(js|jsx|json|md|txt)$/.test(entry.name)) files.push({ rel: entry.name, url: child });
    }
  };
  walk(new URL('src/', repo));
  walk(new URL('public/', repo));

  const LINK = /(?:href=["'`]|\]\()(\/[A-Za-z0-9\-._/#?=]*)/g;
  const ABS = /https?:\/\/(?:www\.)?atsminiradio\.com(\/[A-Za-z0-9\-._/#?=]*)/g;
  const broken = [];
  for (const f of files) {
    const text = fs.readFileSync(f.url, 'utf8');
    for (const re of [LINK, ABS]) {
      re.lastIndex = 0;
      let hit;
      while ((hit = re.exec(text))) {
        // A locale prefix is added by the i18n navigation wrapper, so strip it.
        const target = (hit[1].split('#')[0].split('?')[0].replace(/^\/(en|pl|de|it)(?=\/|$)/, '').replace(/\/$/, '')) || '/';
        if (staticRoutes.has(target) || publicFiles.has(target)) continue;
        // Cache API keys, not routes — they never reach a router.
        if (target.startsWith('/__cache/')) continue;
        // The link-syntax example in the guide file's own header comment.
        if (target === '/internal-link') continue;
        const guide = target.match(/^\/guides\/(.+)$/);
        if (guide) { if (!guideSlugs.has(guide[1])) broken.push(`${target} <- ${f.rel}`); continue; }
        const gear = target.match(/^\/gear\/(.+)$/);
        if (gear) { if (!gearSlugs.has(gear[1])) broken.push(`${target} <- ${f.rel}`); continue; }
        broken.push(`${target} <- ${f.rel} (no such route)`);
      }
    }
  }
  assert.deepEqual(broken, [], `links pointing at pages that do not exist:\n  ${broken.join('\n  ')}`);
});

console.log(`\n${passed} assertions passed`);
