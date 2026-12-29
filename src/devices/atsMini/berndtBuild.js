// Berndt build identification and the facts established about
// its builds. Same role src/const/firmware.js plays for the official
// firmware's 2.34 threshold: the one place a build gate may live, so a
// version fact is never inlined at a call site.
//
// Nothing here comes from the author's pages or from a hardware guess.
//
// THE INVERSE RULE, which is the important one. The build is OBSERVED and
// displayed; it never widens what the app sends. The day a single-letter
// control is proven, it must be gated on `build === BERNDT_BUILDS.BLE_2026_09_02`
// AND on explicit user confirmation — because `build === null` is the
// ORDINARY case, not a rare one: the banner prints once at boot and the app
// usually connects long afterwards. An unknown build must therefore be
// treated as the dangerous build. The single letters exist only in the BLE
// build, and there 'R'/'r' write straight into the volatile encoder-step
// counter, so guessing costs a stranger's tuning, not an error message.
//
// Import-free, relative `.js` style: reachable from the plain-Node suite
// (scripts/test-devices.mjs), which has no resolver for the `@/` alias.

// The two builds seen on hardware, keyed by what distinguishes them and
// valued by their `__DATE__` banner exactly as the radio prints it. C's
// __DATE__ space-pads a single-digit day, hence the double space in the
// September value — parseBerndtBuild below normalises for that rather than
// trusting a transcription.
export const BERNDT_BUILDS = Object.freeze({
  SSTV_2026_07_29: 'Jul 29 2026',
  BLE_2026_09_02: 'Sep  2 2026',
});

/**
 * Recognise a Berndt build banner inside one received line. The banner is
 * part of a longer boot line, so this matches on containment, not
 * equality, and collapses runs of whitespace first so a single-spaced
 * 'Sep 2 2026' resolves to the same build as the padded original.
 * @param {string} line
 * @returns {string|null} the canonical BERNDT_BUILDS value, or null
 */
export function parseBerndtBuild(line) {
  if (typeof line !== 'string' || line === '') return null;
  const normalised = line.replace(/\s+/g, ' ');
  for (const build of Object.values(BERNDT_BUILDS)) {
    if (normalised.includes(build.replace(/\s+/g, ' '))) return build;
  }
  return null;
}

/**
 * The tokens whose behaviour is known: the
 * dispatch ladder and the output formats behind it. That is the
 * bar for shipping one, and on its own it is a sufficient reason to — the
 * command either exists in the firmware or it does not.
 *
 * It is NOT a claim that all four have been exercised on a radio, and
 * saying so would set the practical bar for whoever ships the fifth at
 * "appears in the ladder, and someone watched it work". Per token:
 *   '1' confirmed on a radio: a byte-exact 320x170 24bpp BMP,
 *       163254 bytes, decoded by the browser.
 *   '4' partly confirmed: a radio showed the '9999' HEADER only,
 *       reproducibly. The row format below it is the dump's known format,
 *       never from a captured row.
 *   '3' NOT CONFIRMED on a radio. Never sent to a radio; the on/off echo has
 *       never been observed.
 *   '5' NOT CONFIRMED on a radio. Sent once, inside the 5 s gate window, so
 *       it emitted nothing — which refutes and confirms nothing.
 *
 * AtsMiniBerndt's command map is derived from this set BY HAND —
 * deliberately not generated from it, so shipping a new character stays a
 * decision someone makes in that file rather than a side effect of adding a
 * row here.
 *
 * Certain in the firmware but deliberately NOT shipped, so the absence below
 * reads as a choice and not an oversight:
 *   - 'user' — the only ungated token; prints the user-station COUNT, which
 *     is a different store from the memory slots and answers no question
 *     the UI asks.
 *   - 'log' — dumps the RAM ring buffer; nothing in the app decodes it.
 *   - '6' — 300 raw bytes of a diagnostic RAM region, undocumented.
 *
 * Every gated token below costs one 5 s window per send: the first command after >5 s of silence runs,
 * a second inside that window is swallowed with zero bytes out.
 */
export const BERNDT_VERIFIED_TOKENS = Object.freeze({
  '1': 'Screen hardcopy: a complete raw 320x170 24bpp BMP, 163254 bytes.',
  '3': 'Toggles the master unsolicited-output flag and echoes on/off. The same flag gates the ETM printer.',
  '4': "Dumps the 64 memory slots: a '9999' header, then %02d,%05d,%d,%d,%d per occupied slot.",
  '5': "Dumps the AM station list: a '9998' header, then %5d,%s rows.",
});

// Tokens no probe, sweep or command may ever put on this firmware's wire.
// The four with a trailing space are prefix (startsWith) matches, so the
// space is part of the literal and a guard must compare with startsWith,
// not equality:
//   '2'        prints a destroy warning here and reaches a format/wipe call
//              in the BLE build — one character away from either.
//   erase/del  reset the user station list to the built-in table.
//   9998/9999  enter bulk UPLOAD mode and overwrite the stations / slots.
//              Knowing the ROW FORMAT does not unlock these, and that is now
//              the whole of what blocks a memory write: the tables below are
//              known and a row decodes, but the upload parser carries a
//              pacing constraint that the app's one-write-per-5.2 s pacing
//              violates. Its detail is NOT transcribed
//              here — establish it before writing a single byte of an
//              uploader. Until it is implemented AND demonstrated on a
//              radio, '9999' stays on this list and buildMemoryWrite stays
//              null.
//   copy/remove/rename/type  flash filesystem writes and deletes.
//   'R'/'r'    write -1/+1 straight into the volatile encoder-step counter on
//              the BLE build: raw rotary-encoder step injection. Destructive
//              of a stranger's tuning rather than of their data, which is
//              why it was missed the first time — the list is about what may
//              not reach the wire, not only about what erases flash. Listed
//              under the inverse rule at the top of this file: the build is
//              unknown in the ordinary case and must be treated as the one
//              that has them.
//
// Prefix matching means 'r' also refuses the multi-character 'ram' probe on
// this firmware. That is intended, not collateral: this panel sends payloads
// with no terminator, so on a byte-at-a-time dispatch the leading 'r' IS an
// encoder step.
//
// ORDER MATTERS for the message only, never for the refusal: the guard
// reports the FIRST entry a payload matches, so the single letters sit last
// and 'remove foo' still names 'remove ' rather than 'r'. Every entry
// refuses whatever its position.
export const BERNDT_FORBIDDEN_TOKENS = Object.freeze([
  '2',
  'erase',
  'del',
  '9998',
  '9999',
  'copy ',
  'remove ',
  'rename ',
  'type ',
  'R',
  'r',
]);

// One row of the '4' memory dump, e.g. '09,05195,19,2,-977'. Shared with
// FirmwareDetector, which uses the same shape as a passive Berndt
// fingerprint — one definition, so the fingerprint and the decoder can
// never drift apart.
export const BERNDT_MEMORY_ROW_RE = /^\d{2},\d{5},\d{1,2},\d,-?\d+$/;

// What those five fields are: a 64-record,
// table, records whose frequency equals 0x270F (9999) are
// skipped as empty.
//
// DECODABLE, READ ONLY. The three things that used to block decoding — band
// index table, mode index table, frequency units — are all established,
// so a row turns into a slot. A slot does not turn back into a row:
// see the '9999' entry in the BERNDT_FORBIDDEN_TOKENS comment above.
//
// PROTOCOL ANALYSIS established all of this. No radio has ever printed a row of
// this dump — the bench has only ever seen the bare '9999' header — so a
// decoded value rests on the known format and none of it is observed. That
// distinction is the reason
// the decode ships while the write does not.
export const BERNDT_MEMORY_ROW_FIELDS = Object.freeze([
  { name: 'slot', format: '%02d', note: '1-based position in the 64-record table' },
  { name: 'freq', format: '%05d', note: 'raw uint16 tune word; units per MODE, see BERNDT_MODE_TABLE' },
  { name: 'band', format: '%d', note: 'index into BERNDT_BAND_TABLE, 0..20' },
  { name: 'mode', format: '%d', note: 'index into BERNDT_MODE_TABLE, 0..3' },
  { name: 'bfo', format: '%d', note: 'signed Hz offset; added on every non-FM mode' },
]);

// 0x270F. The record's own empty marker, compared as an unsigned 16-bit
// equality by both the dump and the memory recall, so it is not a
// storable frequency: 9999 kHz (inside SW4's 9000-11000 range) and 99.99 MHz
// FM cannot be held in a slot at all, and a row carrying it is not a
// station.
export const BERNDT_EMPTY_RECORD_FREQ = 9999;

// The band index table of the firmware itself — not from a dump, not
// from the author's pages, and not from the official firmware's band list.
// 21 entries, `index` is the record's own band byte: a memory recall puts that
// byte where the band-name display and the band selector read it,
// and indexes this table with it, which is what makes these indices the
// record's indices rather than a plausible parallel table. The count is
// not a guess — the selector wraps modulo 21 — so 0..20
// is the whole valid range and an index outside it is a corrupt row.
//
// Identical (name strings byte-for-byte, and every numeric field) in all
// three builds spanning Feb 2026 through Sep 2026, so this is not
// build-dependent and needs no build gate.
//
// Fields:
//   name      the table's own string, verbatim, trailing space included
//   display   what the radio's MAIN band field shows for the entry, which
//             is what a user reads off the screen and therefore what the
//             app displays. It differs from `name` only for index 0.
//   selector  the band-SELECTOR list's own override, where one exists. Only
//             index 6 has one; the main field still shows 'SW2' there.
//   bandType  the firmware's own tuning-type field (0 = the FM entry, the
//             only one; 1 = AM-type tuning; 2 = SW-type)
//   min/max/cur  the entry's edges and power-on default, in `rangeUnitHz`
//   rangeUnitHz  Hz per unit of min/max/cur — 10 kHz on the FM entry,
//             1 kHz everywhere else, the same split the mode table carries
//
// Step and bandwidth indices also sit in each record and are deliberately
// NOT transcribed: nothing decodes them, and three of twenty-one values
// would read as a table when it is a sample.
export const BERNDT_BAND_TABLE = Object.freeze([
  { index: 0, name: 'FM ', display: 'VHF', bandType: 0, min: 6400, max: 10800, cur: 8880, rangeUnitHz: 10000 },
  { index: 1, name: 'MW1', display: 'MW1', bandType: 1, min: 150, max: 1720, cur: 648, rangeUnitHz: 1000 },
  { index: 2, name: 'MW2', display: 'MW2', bandType: 1, min: 486, max: 1701, cur: 518, rangeUnitHz: 1000 },
  // Named MW3, but the range is the 120 m tropical region, not MW. Do not
  // relabel it to match its name.
  { index: 3, name: 'MW3', display: 'MW3', bandType: 1, min: 1700, max: 3500, cur: 2500, rangeUnitHz: 1000 },
  // bandType 1 (AM-type tuning), unlike the other ham-band entries.
  { index: 4, name: '80M', display: '80M', bandType: 1, min: 3500, max: 4000, cur: 3700, rangeUnitHz: 1000 },
  { index: 5, name: 'SW1', display: 'SW1', bandType: 2, min: 4000, max: 5510, cur: 5505, rangeUnitHz: 1000 },
  { index: 6, name: 'SW2', display: 'SW2', selector: 'Europa', bandType: 2, min: 5500, max: 6500, cur: 6085, rangeUnitHz: 1000 },
  { index: 7, name: '40M', display: '40M', bandType: 2, min: 6500, max: 7300, cur: 7100, rangeUnitHz: 1000 },
  { index: 8, name: 'SW3', display: 'SW3', bandType: 2, min: 7200, max: 9010, cur: 7200, rangeUnitHz: 1000 },
  // This range contains 9999, which is the empty-record marker and therefore
  // not storable — a slot on SW4 can hold anything but 9999 kHz.
  { index: 9, name: 'SW4', display: 'SW4', bandType: 2, min: 9000, max: 11000, cur: 9500, rangeUnitHz: 1000 },
  { index: 10, name: 'SW5', display: 'SW5', bandType: 2, min: 11100, max: 13000, cur: 11900, rangeUnitHz: 1000 },
  { index: 11, name: 'SW6', display: 'SW6', bandType: 2, min: 13000, max: 14000, cur: 13500, rangeUnitHz: 1000 },
  { index: 12, name: '20M', display: '20M', bandType: 2, min: 14000, max: 15000, cur: 14230, rangeUnitHz: 1000 },
  { index: 13, name: 'SW7', display: 'SW7', bandType: 2, min: 15000, max: 17000, cur: 15300, rangeUnitHz: 1000 },
  { index: 14, name: 'SW8', display: 'SW8', bandType: 2, min: 17000, max: 18000, cur: 17500, rangeUnitHz: 1000 },
  // Lower edge 20000, not 21000: it swallows the 15 m broadcast segment as
  // well, so never validate this entry against the ham allocation.
  { index: 15, name: '15M', display: '15M', bandType: 2, min: 20000, max: 21400, cur: 21100, rangeUnitHz: 1000 },
  { index: 16, name: 'SW9', display: 'SW9', bandType: 2, min: 21400, max: 22800, cur: 21500, rangeUnitHz: 1000 },
  { index: 17, name: 'CB ', display: 'CB', bandType: 2, min: 26000, max: 28000, cur: 27500, rangeUnitHz: 1000 },
  { index: 18, name: '10M', display: '10M', bandType: 2, min: 28000, max: 30000, cur: 28400, rangeUnitHz: 1000 },
  // The firmware DEFAULT: every one of the 164 initialised records in .data
  // carries band byte 19. Also the only entry consistent with the vendor
  // page's sample row 09,05195,19,2,-977 other than SW1.
  { index: 19, name: 'ALL', display: 'ALL', bandType: 2, min: 145, max: 30000, cur: 15000, rangeUnitHz: 1000 },
  // A 100 kHz custom band, and the LAST entry — the modulo-21 selector is
  // what proves nothing follows it.
  { index: 20, name: '292', display: '292', bandType: 2, min: 9600, max: 9700, cur: 9670, rangeUnitHz: 1000 },
].map(Object.freeze));

// The mode index table, established the same way and the same in all
// three builds; four entries is the whole set.
//
// THE UNIT DISCRIMINATOR LIVES HERE, NOT IN THE BAND TABLE. Both of the
// firmware's frequency formatting branches on the MODE byte: FM divides the raw
// word by 100 to reach MHz (so one unit is 10 kHz), and every other mode
// computes freq*1000 + bfo and splits that by 1000 (so one unit is 1 kHz and
// the BFO is already Hz). Reading it off the band byte instead — band 0 is
// the only bandType 0 entry — gives the same answer for every record the
// radio itself wrote, and a different one for a record whose two bytes
// disagree. The firmware tests the mode, so this app tests the mode.
//
// `addsBfo` follows the non-FM branch of that formatting, which adds the
// BFO for AM as well as for the two SSB modes. Elsewhere the firmware applies
// the BFO in SSB only (modes 1 and 2), and an AM
// record carries a BFO of 0 in practice, so the two readings cannot be told
// apart from a dump — the frequency formatting is what is established,
// so the formatting is what is encoded.
export const BERNDT_MODE_TABLE = Object.freeze([
  { index: 0, name: 'FM ', display: 'FM', freqUnitHz: 10000, addsBfo: false, ssb: false },
  { index: 1, name: 'LSB', display: 'LSB', freqUnitHz: 1000, addsBfo: true, ssb: true },
  { index: 2, name: 'USB', display: 'USB', freqUnitHz: 1000, addsBfo: true, ssb: true },
  { index: 3, name: 'AM ', display: 'AM', freqUnitHz: 1000, addsBfo: true, ssb: false },
].map(Object.freeze));

/**
 * Decode one row of the '4' dump into a slot. READ DIRECTION ONLY — there is
 * deliberately no inverse of this function anywhere in the app, because
 * knowing the row format is not knowing the upload protocol (see the '9999'
 * entry in BERNDT_FORBIDDEN_TOKENS).
 *
 * Returns null for anything that is not a row: the bare '9999' dump header,
 * an ETM line, a status fragment, a row whose frequency is the empty marker.
 *
 * A row whose band or mode index falls outside the known tables is
 * decoded as far as it goes and no further — `band`/`mode` come back null,
 * and `frequencyHz` comes back null too when the MODE is the unknown one,
 * because the mode is what sets the frequency's units and a guessed divisor
 * is a wildly wrong frequency. The raw fields are always returned, so a
 * caller can show the operator the row it could not name.
 * @param {string} line
 * @returns {{slotNumber: number, frequencyHz: number|null, band: string|null,
 *   mode: string|null, bfo: number, freqRaw: number, bandIndex: number,
 *   modeIndex: number, coherent: boolean}|null}
 */
export function decodeBerndtMemoryRow(line) {
  if (typeof line !== 'string') return null;
  const row = line.trim();
  if (!BERNDT_MEMORY_ROW_RE.test(row)) return null;

  const [slotStr, freqStr, bandStr, modeStr, bfoStr] = row.split(',');
  const freqRaw = parseInt(freqStr, 10);
  if (freqRaw === BERNDT_EMPTY_RECORD_FREQ) return null;

  const bandIndex = parseInt(bandStr, 10);
  const modeIndex = parseInt(modeStr, 10);
  const bfo = parseInt(bfoStr, 10);
  const band = BERNDT_BAND_TABLE[bandIndex] ?? null;
  const mode = BERNDT_MODE_TABLE[modeIndex] ?? null;

  return {
    slotNumber: parseInt(slotStr, 10),
    frequencyHz: mode ? freqRaw * mode.freqUnitHz + (mode.addsBfo ? bfo : 0) : null,
    band: band ? band.display : null,
    mode: mode ? mode.display : null,
    bfo,
    freqRaw,
    bandIndex,
    modeIndex,
    // Whether the row's two bytes agree about the units. The FM entry is the
    // only bandType 0 band and FM is the only 10 kHz mode, so every record
    // the radio wrote itself has these matching; a false here means the row
    // is corrupt or came from something other than the Store menu, and the
    // frequency above followed the MODE.
    coherent: (bandIndex === 0) === (modeIndex === 0),
  };
}

// The ETM scan listing. Both shapes are the firmware's own output formats,
// not shapes inferred from one capture:
//   header  'ETM at %02d.%02d.%d - %02d:%02d Local'
//   row     '%02d %04X %8s %5d %3d'
// The observed line '01 0000           8730  28' reproduces from the row
// format exactly, spacing included — %8s pads an empty name to 8 columns,
// which is where the long run of blanks comes from. Note the second field
// is %04X, HEX, not a station name.
//
// A PASSIVE fingerprint only: nothing in the command dispatch calls the ETM
// printer, so this output is the radio talking on its own schedule and must
// never be treated as a reply to anything the app sent. What it does prove
// is identity — no official or Monster line can take either shape.
export const BERNDT_ETM_HEADER_RE = /^ETM at \d{2}\.\d{2}\.\d+ - \d{2}:\d{2} Local$/;
export const BERNDT_ETM_ROW_RE = /^\d{2} [0-9A-Fa-f]{4}(?:\s+\S+)?\s+\d{1,5}\s+\d{1,3}$/;
