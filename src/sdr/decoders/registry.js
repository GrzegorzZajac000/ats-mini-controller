// App code (not a port).
// The decoder registry: data
// only, light, imports nothing but ./legal.js and ./channelSet.js. Each decoder is one entry
// whose `load` is the ONE way into its lazy module (`load: () =>
// import('./<id>/load.js')`, no named loader, no prefetch).
import { MAX_RUN_CHANNELS } from './channelSet.js';
import { LEGAL_RULES } from './legal.js';

// `fm`: an NFM VFO's discriminator output at 48 kHz, before the
// CTCSS probe, NR, the notches, the high-pass and the squelch gate.
// `capture`: the corrected capture block itself at the
// effective rate, as magnitude (no DecoderChannel; ADS-B at 1090 MHz).
// `captureIq`: the same corrected block as complex I/Q,
// borrowed, at EXACTLY the entry's rateHz; Worker entries only (DAB+).
export const DECODER_TAPS = Object.freeze(['audio', 'composite', 'iq', 'fm', 'capture', 'captureIq']);
// `pulses`: the ISM analyser's last pulse train, a lazy view.
// `audio`: the now-playing panel; it reads `snapshot().nowPlaying`.
// `passes`: the pass table (a table view of its own, lazy). An
// `image` view whose output carries `planes` renders as the lazy LRPT
// view; without planes it stays the static ImageView (SSTV, WEFAX).
export const DECODER_VIEWS = Object.freeze(['list', 'table', 'image', 'map', 'pulses', 'audio', 'passes']);
export const DECODER_EXPORTS = Object.freeze(['csv', 'kml', 'gpx', 'adif', 'json', 'png']);
export const DECODER_FAMILIES = Object.freeze(['aviation', 'maritime', 'amateur', 'paging', 'professional', 'broadcast', 'weather', 'ism', 'utility', 'test']);
export const DECODER_RUNS_IN = Object.freeze(['main', 'worker']);
/** The kinds of an entry's `settings` rows. */
export const DECODER_SETTING_KINDS = Object.freeze(['enum', 'number', 'bool']);
export const MAX_DECODER_RUNS = 4;
/** The most frequencies one multi-channel run decodes (channelSet.js). */
export { MAX_RUN_CHANNELS };

const ENTRY_FIELDS = Object.freeze(['id', 'family', 'titleKey', 'legalClass', 'needs', 'runsIn', 'views', 'exports', 'settings', 'hintHz', 'slotMs', 'load']);
const SETTING_FIELDS = Object.freeze(['key', 'kind', 'labelKey', 'default', 'values', 'min', 'max', 'step', 'hidden']);
const SETTING_KEY_RE = /^[a-z][a-zA-Z0-9]{0,31}$/;
const NEEDS_FIELDS = Object.freeze(['tap', 'rateHz', 'bwHz', 'modes', 'fixedHz', 'minCaptureRateHz', 'channels', 'orbit', 'cleanAudio', 'passbandHz']);
const CHANNELS_FIELDS = Object.freeze(['max', 'spanHz']);
const ID_RE = /^[a-z][a-zA-Z0-9]{1,31}$/;

/**
 * @typedef {{
 *   id: string, family: string, titleKey: string,
 *   legalClass: 'L0',
 *   needs: { tap: 'audio'|'composite'|'iq'|'fm'|'capture'|'captureIq', rateHz: number, bwHz?: number, modes?: string[], fixedHz?: number, minCaptureRateHz?: number,
 *     channels?: { max: number, spanHz: number }, orbit?: true },
 *   runsIn: 'main'|'worker', views: string[], exports: string[],
 *   settings?: DecoderSetting[],
 *   hintHz?: number[],
 *   slotMs?: number,
 *   load: () => Promise<object>,
 * }} DecoderEntry
 * `titleKey` is read under SdrDecoders.names.*. `hintHz`: the
 * frequencies near which "Decode here" offers the entry (`fixedHz` covers
 * one fixed frequency). `slotMs`: the entry's rows land once a time slot,
 * all together (FT8, FT4): the card's status and rate look back over whole
 * slots (publisher.js). A `capture` entry REQUIRES `fixedHz` and
 * `minCaptureRateHz`; its decoder gets magnitude blocks (±1 scale) at the
 * capture's effective rate.
 * A `captureIq` entry runs in a Worker only, takes no
 * `fixedHz` or `channels`, and is fed `{ I, Q }` only while the capture's
 * effective rate is its `rateHz` within 1 Hz; its run target is a
 * frequency (the VFO's, or "Decode here"'s), which the decoder snaps to
 * the nearest `hintHz` itself. The host sends the worker `{ type:
 * 'capture', rateHz, centreHz }` (transport.control(), with the block it
 * applies to) on the first block and whenever either changes.
 * `needs.cleanAudio` (an `audio` tap): the run reads the demodulator's output
 * before AGC, noise reduction, the notches, the high-pass and the squelch
 * (FT8 and FT4 want it linear and never gated). `needs.passbandHz`: the VFO
 * is widened to at least this while the run lasts (SdrService).
 * `needs.channels` (main thread or Worker): an `iq` entry, without
 * `fixedHz`, whose run decodes up to `max` (2..MAX_RUN_CHANNELS)
 * frequencies through one shared wide stage; its run target is
 * `{ kind: 'freqs', freqsHz }` with (max − min) + bwHz ≤ `spanHz`, and a
 * capture narrower than `spanHz` cannot feed it.
 * `needs.orbit`: `true` on an `iq` Worker entry only. Such a
 * run is handed the stored TLE text as its `tle` setting (at start, and
 * through setSettings whenever SdrService.setDecoderTle changes it; never
 * in the run list's settings view), next to `receiverGrid`, which every
 * run gets.
 * A decoder may also expose `takeRows()` → `Array<{ plane,
 * width, from, rows, data: Uint8Array }>` (grey, one byte a pixel,
 * `data.length === width × rows`): the image rows made since the last
 * call, handed over (a Worker transfers each `data.buffer`). The transport
 * assembles them into planes; snapshots never carry pixels.
 *
 * @typedef {{
 *   key: string, kind: 'enum'|'number'|'bool', labelKey?: string,
 *   default: string|number|boolean,
 *   values?: (string|number)[], min?: number, max?: number, step?: number,
 *   hidden?: boolean,
 * }} DecoderSetting
 * A `hidden` setting is never shown by the settings form (so
 * it needs no labelKey); the run keeps and validates it like any other.
 * A table row's `action: { key, value, labelKey }` sets one (DecoderTable).
 * What the settings form shows. An `enum`'s default is one of
 * its `values`; a `number`'s lies in min..max; a `bool`'s is a boolean.
 * Start passes `{ settings }`; changes go through setDecoderSettings. Not
 * stored. A `labelKey` starting `SdrDecoder<Upper>` is read from
 * the messages' root, any other under SdrDecoderViews.
 *
 * The decoder module behind `load()` (each `<id>/load.js`) exports
 * `createDecoder({ rateHz, settings, now })` → `{ process(block, rateHz,
 * atMs), snapshot(), stats(), setSettings(s), reset(), dispose() }`, plus
 * `createWorker()` for a worker entry. `atMs` is stream time, epoch
 * ms: the wall clock on a stick, a file's start plus its position.
 */

const finite = v => typeof v === 'number' && Number.isFinite(v);

function validateSettings(settings, fail) {
  if (!Array.isArray(settings)) fail('settings');
  const keys = new Set();
  for (const row of settings) {
    const key = typeof row?.key === 'string' ? row.key : '?';
    const bad = field => fail(`settings.${key}.${field}`);
    if (!row || typeof row !== 'object') fail('settings');
    for (const field of Object.keys(row)) if (!SETTING_FIELDS.includes(field)) bad(field);
    if (!SETTING_KEY_RE.test(key)) fail('settings.key');
    if (keys.has(key)) bad('duplicate');
    keys.add(key);
    if (!DECODER_SETTING_KINDS.includes(row.kind)) bad('kind');
    if (row.hidden !== undefined && typeof row.hidden !== 'boolean') bad('hidden');
    if (row.hidden !== true || row.labelKey !== undefined) {
      if (typeof row.labelKey !== 'string' || row.labelKey === '') bad('labelKey');
    }
    if (row.kind === 'enum') {
      if (!Array.isArray(row.values) || row.values.length === 0
        || row.values.some(v => typeof v !== 'string' && !finite(v))
        || new Set(row.values).size !== row.values.length) bad('values');
      if (!row.values.includes(row.default)) bad('default');
      if (row.min !== undefined || row.max !== undefined || row.step !== undefined) bad('range');
    } else if (row.kind === 'number') {
      if (row.values !== undefined) bad('values');
      if (!finite(row.min) || !finite(row.max) || row.min > row.max) bad('range');
      if (row.step !== undefined && !(finite(row.step) && row.step > 0)) bad('step');
      if (!finite(row.default) || row.default < row.min || row.default > row.max) bad('default');
    } else {
      if (row.values !== undefined || row.min !== undefined || row.max !== undefined || row.step !== undefined) bad('range');
      if (typeof row.default !== 'boolean') bad('default');
    }
  }
}

const positive = v => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Throws `Error('decoder <id>: <field>')` on the first thing wrong with an entry; returns the entry. */
export function validateDecoderEntry(entry) {
  const id = typeof entry?.id === 'string' ? entry.id : '?';
  const fail = field => { throw new Error(`decoder ${id}: ${field}`); };
  if (!entry || typeof entry !== 'object') fail('entry');
  for (const key of Object.keys(entry)) if (!ENTRY_FIELDS.includes(key)) fail(key);
  if (!ID_RE.test(id)) fail('id');
  if (!DECODER_FAMILIES.includes(entry.family)) fail('family');
  if (typeof entry.titleKey !== 'string' || entry.titleKey === '') fail('titleKey');
  // L2 (and anything else) is never registered: only the classes with rules.
  if (!Object.hasOwn(LEGAL_RULES, entry.legalClass ?? '')) fail('legalClass');
  const needs = entry.needs;
  if (!needs || typeof needs !== 'object') fail('needs');
  for (const key of Object.keys(needs)) if (!NEEDS_FIELDS.includes(key)) fail(`needs.${key}`);
  if (!DECODER_TAPS.includes(needs.tap)) fail('needs.tap');
  if (!positive(needs.rateHz)) fail('needs.rateHz');
  for (const key of ['bwHz', 'fixedHz', 'minCaptureRateHz']) {
    if (needs[key] !== undefined && !positive(needs[key])) fail(`needs.${key}`);
  }
  if (needs.modes !== undefined && (!Array.isArray(needs.modes) || needs.modes.length === 0
    || needs.modes.some(m => typeof m !== 'string'))) fail('needs.modes');
  if (needs.fixedHz !== undefined && needs.tap !== 'iq' && needs.tap !== 'capture') fail('needs.fixedHz');
  // The complex capture is copied to a Worker; nothing decodes it on main.
  if (needs.tap === 'captureIq' && entry.runsIn !== 'worker') fail('needs.tap');
  if (needs.tap === 'capture') {
    if (needs.fixedHz === undefined) fail('needs.fixedHz');
    if (needs.minCaptureRateHz === undefined) fail('needs.minCaptureRateHz');
  }
  if (!DECODER_RUNS_IN.includes(entry.runsIn)) fail('runsIn');
  // The orbit (TLE + locator) is for an iq decoder in a Worker only.
  if (needs.orbit !== undefined && (needs.orbit !== true || needs.tap !== 'iq' || entry.runsIn !== 'worker')) fail('needs.orbit');
  if (needs.channels !== undefined) {
    const ch = needs.channels;
    if (!ch || typeof ch !== 'object') fail('needs.channels');
    for (const key of Object.keys(ch)) if (!CHANNELS_FIELDS.includes(key)) fail(`needs.channels.${key}`);
    // The capture is split for several frequencies only on the iq tap,
    // never at one fixed frequency. On the main thread or in a
    // Worker (multiRuntime.js); a worker entry's load.js must then export
    // `workerTransport` (checked when the run starts: the module is lazy).
    if (needs.tap !== 'iq' || needs.fixedHz !== undefined) fail('needs.channels');
    if (!Number.isInteger(ch.max) || ch.max < 2 || ch.max > MAX_RUN_CHANNELS) fail('needs.channels.max');
    if (!positive(ch.spanHz) || ch.spanHz <= (needs.bwHz ?? needs.rateHz)) fail('needs.channels.spanHz');
  }
  if (!Array.isArray(entry.views) || entry.views.length === 0
    || entry.views.some(v => !DECODER_VIEWS.includes(v))
    || new Set(entry.views).size !== entry.views.length) fail('views');
  // The map is never the only way to read the data (WCAG 1.1.1): a table twin.
  if (entry.views.includes('map') && !entry.views.includes('table')) fail('views.map');
  if (!Array.isArray(entry.exports) || entry.exports.some(x => !DECODER_EXPORTS.includes(x))
    || new Set(entry.exports).size !== entry.exports.length) fail('exports');
  if (!LEGAL_RULES[entry.legalClass].export && entry.exports.length > 0) fail('exports.legal');
  if (entry.settings !== undefined) validateSettings(entry.settings, fail);
  if (entry.slotMs !== undefined && !positive(entry.slotMs)) fail('slotMs');
  if (entry.hintHz !== undefined && (!Array.isArray(entry.hintHz) || entry.hintHz.length === 0
    || entry.hintHz.some(hz => !positive(hz)))) fail('hintHz');
  if (typeof entry.load !== 'function') fail('load');
  return entry;
}

function freezeEntry(entry) {
  validateDecoderEntry(entry);
  const needs = { ...entry.needs };
  if (needs.modes) needs.modes = Object.freeze([...needs.modes]);
  if (needs.channels) needs.channels = Object.freeze({ ...needs.channels });
  return Object.freeze({
    ...entry,
    needs: Object.freeze(needs),
    views: Object.freeze([...entry.views]),
    exports: Object.freeze([...entry.exports]),
    ...(entry.hintHz ? { hintHz: Object.freeze([...entry.hintHz]) } : {}),
    ...(entry.settings ? {
      settings: Object.freeze(entry.settings.map(row => Object.freeze(row.values ? { ...row, values: Object.freeze([...row.values]) } : { ...row }))),
    } : {}),
  });
}

/** An entry's settings at their defaults, `{ key: default }` ({} without settings). */
export function defaultDecoderSettings(entry) {
  const out = {};
  for (const row of entry?.settings ?? []) out[row.key] = row.default;
  return out;
}

/** SSTV's fixed-mode choices: `auto` plus the ATS decoder's mode keys (src/decoders/sstv/modes.js; pinned equal by a test, so this file imports nothing). */
export const SSTV_MODE_KEYS = Object.freeze(['MARTIN_M1', 'MARTIN_M2', 'SCOTTIE_S1', 'SCOTTIE_S2']);

// The signalling decoders
// (DTMF, POCSAG, ACARS, VDL2, selcall, DMR, TETRA, dPMR, D-STAR) were the L1
// group (live only, no export, e2e build only). They are now production
// entries like every other: L0, with exports. Encrypted traffic stays
// flagged only and no voice is decoded (their own modules).
const SIGNALLING_DECODERS = Object.freeze(
  [
    {
      // Own code (ITU-T Q.23/Q.24, Goertzel): DTMF digits.
      id: 'dtmf',
      family: 'utility',
      titleKey: 'dtmf',
      legalClass: 'L0',
      needs: { tap: 'audio', rateHz: 48_000, modes: ['nfm', 'am', 'usb', 'lsb'] },
      runsIn: 'main',
      views: ['list'],
      exports: ['csv', 'json'],
      load: () => import('./dtmf/load.js'),
    },
    {
      id: 'pocsag',
      family: 'utility',
      titleKey: 'pocsag',
      legalClass: 'L0',
      needs: { tap: 'fm', rateHz: 48_000 },
      runsIn: 'main',
      views: ['list'],
      exports: ['csv', 'json'],
      settings: [
        { key: 'baud', kind: 'enum', labelKey: 'SdrDecoderPocsag.settings.baud', default: 'auto', values: ['auto', 512, 1200, 2400] },
        { key: 'invert', kind: 'enum', labelKey: 'SdrDecoderPocsag.settings.invert', default: 'auto', values: ['auto', 'normal', 'inverted'] },
        { key: 'content', kind: 'enum', labelKey: 'SdrDecoderPocsag.settings.content', default: 'auto', values: ['auto', 'numeric', 'alpha'] },
      ],
      // DAPNET's national frequencies (as listed by resellers; 439.9875 MHz in most countries) and two public networks.
      hintHz: [439_987_500, 466_075_000, 466_230_000, 144_862_500, 438_025_000, 433_625_000, 144_512_500, 144_937_500, 144_975_000],
      load: () => import('./pocsag/load.js'),
    },
    {
      id: 'acars',
      family: 'aviation',
      titleKey: 'acars',
      legalClass: 'L0',
      // Up to four frequencies in one run (131.525–131.825 MHz
      // plus 20 kHz fits a 480 kS/s capture); acars/** itself is unchanged.
      needs: { tap: 'iq', rateHz: 24_000, bwHz: 20_000, channels: { max: 4, spanHz: 400_000 } },
      runsIn: 'main',
      views: ['list'],
      exports: ['csv', 'json'],
      hintHz: [129_125_000, 130_025_000, 130_450_000, 131_125_000, 131_525_000, 131_550_000, 131_725_000, 131_825_000],
      load: () => import('./acars/load.js'),
    },
    {
      // Clean room: VDL Mode 2 on up to four channels in ONE
      // Worker run; 105 kS/s = 10 samples a symbol.
      id: 'vdl2',
      family: 'aviation',
      titleKey: 'vdl2',
      legalClass: 'L0',
      needs: { tap: 'iq', rateHz: 105_000, bwHz: 25_000, channels: { max: 4, spanHz: 1_000_000 } },
      runsIn: 'worker',
      views: ['list'],
      exports: ['csv', 'json'],
      hintHz: [136_975_000, 136_725_000, 136_775_000, 136_875_000],
      load: () => import('./vdl2/load.js'),
    },
    {
      // Own code (two-source tone tables, Goertzel): five-tone
      // selcall sequences.
      id: 'selcall',
      family: 'utility',
      titleKey: 'selcall',
      legalClass: 'L0',
      needs: { tap: 'audio', rateHz: 48_000, modes: ['nfm', 'am'] },
      runsIn: 'main',
      views: ['list'],
      exports: ['csv', 'json'],
      // The cleared tone tables (group, reset and spare tones are cut).
      settings: [
        { key: 'standard', kind: 'enum', labelKey: 'SdrDecoderSelcall.settings.standard', default: 'auto', values: ['auto', 'zvei1', 'zvei2', 'zvei3', 'ccir1', 'ccir2', 'eea', 'eia', 'natel', 'euro', 'modat'] },
      ],
      load: () => import('./selcall/load.js'),
    },
    {
      // Clean room: DMR Tier II/III
      // signalling, no voice. 4FSK at 4 800 sym/s from a 24 kS/s iq tap;
      // both timeslots, filtered by colour code and slot. Rows: list { key, atMs,
      // slot: 1|2, cc, kind /* call|csbk|dataHeader|system|data */, group:
      // bool|null, src, dst, encrypted, direct: bool, durationMs?, text };
      // `direct` marks a burst from a radio in direct mode (no repeater
      // slot); table columns [slot, cc, kind, src, dst, group, encrypted,
      // lastAtMs, count]. No hintHz: there is no band to point at.
      // Clean room: Tier I continuous
      // transmission reports mode 'tier1' on its calls; rate-3/4 (DT 8) and
      // rate-1 (DT 10) blocks are decoded and CRC-judged, metadata only.
      id: 'dmr',
      family: 'professional',
      titleKey: 'dmr',
      legalClass: 'L0',
      needs: { tap: 'iq', rateHz: 24_000, bwHz: 12_500 },
      runsIn: 'worker',
      views: ['list', 'table'],
      exports: ['csv', 'json'],
      settings: [
        { key: 'colourCode', kind: 'enum', labelKey: 'SdrDecoderDmr.settings.colourCode', default: 'any', values: ['any', 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
        { key: 'slot', kind: 'enum', labelKey: 'SdrDecoderDmr.settings.slot', default: 'both', values: ['both', 1, 2] },
      ],
      load: () => import('./dmr/load.js'),
    },
    {
      // Clean room:
      // TETRA V+D signalling, no voice. A 72 kS/s iq tap
      // (fs ≥ 72 000 S/s) across the 25 kHz CA; one carrier,
      // MCCH + FN18 only. Rows: list and table.
      // Encrypted blocks are flagged only. No hintHz:
      // TETRA has no single carrier; the cell table shows each cell's own
      // downlink/uplink from its SYSINFO (TS 100 392-15).
      id: 'tetra',
      family: 'professional',
      titleKey: 'tetra',
      legalClass: 'L0',
      needs: { tap: 'iq', rateHz: 72_000, bwHz: 25_000 },
      runsIn: 'worker',
      views: ['list', 'table'],
      exports: ['csv', 'json'],
      load: () => import('./tetra/load.js'),
    },
    {
      // Clean room: dPMR FDMA signalling, no
      // voice, no payload. 4FSK at 2 400 sym/s from a 24 kS/s iq tap
      // across one 6.25 kHz channel; headers, CCH slow-data framing and
      // end frames become calls and control rows (rows.js). Rows: list { key, atMs,
      // kind /* call|control|status|data|end|beacon */, src, dst, group,
      // encrypted, text }; table columns [kind, src, dst, group,
      // encrypted, lastAtMs, count]. Encrypted/stopped blocks are flagged
      // only. No hintHz: the channel-code table needs a band
      // table first.
      id: 'dpmr',
      family: 'professional',
      titleKey: 'dpmr',
      legalClass: 'L0',
      needs: { tap: 'iq', rateHz: 24_000, bwHz: 6_250 },
      runsIn: 'main',
      views: ['list', 'table'],
      exports: ['csv', 'json'],
      load: () => import('./dpmr/load.js'),
    },
    {
      // Clean room: D-STAR DV signalling, no
      // voice. GMSK at 4 800 bit/s from a 24 kS/s iq tap across one 6 kHz
      // channel; the radio header, the slow-data carriage and the
      // terminator become calls and control rows (rows.js). Callsigns are
      // opaque display strings: never resolved or looked up.
      // No encryption indicator
      // exists in the document, so there is no E-flag to set. No hintHz:
      // the repeater list needs a band table first.
      id: 'dstar',
      family: 'amateur',
      titleKey: 'dstar',
      legalClass: 'L0',
      needs: { tap: 'iq', rateHz: 24_000, bwHz: 6_000 },
      runsIn: 'main',
      views: ['list', 'table'],
      exports: ['csv', 'json'],
      load: () => import('./dstar/load.js'),
    },
  ].map(freezeEntry));

/** NAVTEX station letters (B1, ITU-R M.540-2): the `stations` setting's values after `all`. */
export const NAVTEX_STATIONS = Object.freeze('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));

/**
 * NAVTEX, DSC, weather fax, PSK31 and FT4. An entry whose module is
 * still a stub, or whose UI copy is not in yet, stays PENDING:
 * `decoderById()` finds it (the host, the service and their tests
 * run it), but it is not in DECODERS and `visibleDecoders()` never offers
 * it (features not built yet are hidden). Its id leaves
 * PENDING_DECODER_IDS once it is ready.
 */
export const PENDING_DECODER_IDS = Object.freeze([]); // Every entry is offered: none is pending.

const MARINE_TEXT_DECODERS = Object.freeze([
  {
    // NAVTEX / SITOR-B FEC, 518 + 490 kHz in one run, and 4209.5 kHz.
    id: 'navtex',
    family: 'maritime',
    titleKey: 'navtex',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 2_000, bwHz: 400, channels: { max: 3, spanHz: 60_000 } },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    settings: [
      { key: 'stations', kind: 'enum', labelKey: 'SdrDecoderNavtex.settings.stations', default: 'all', values: ['all', ...NAVTEX_STATIONS] },
      // 'warnings' keeps the subjects M.540 never lets a receiver
      // reject (A, B, D, L); the decoder owns the mapping and the copy.
      { key: 'subjects', kind: 'enum', labelKey: 'SdrDecoderNavtex.settings.subjects', default: 'all', values: ['all', 'warnings'] },
    ],
    hintHz: [518_000, 490_000, 4_209_500],
    load: () => import('./navtex/load.js'),
  },
  {
    // DSC VHF channel 70, 1200 Bd AFSK on the `fm` tap; every call shown.
    id: 'dsc',
    family: 'maritime',
    titleKey: 'dsc',
    legalClass: 'L0',
    needs: { tap: 'fm', rateHz: 48_000 },
    runsIn: 'main',
    views: ['list', 'table', 'map'],
    exports: ['csv', 'json'],
    hintHz: [156_525_000],
    load: () => import('./dsc/load.js'),
  },
  {
    // MF/HF DSC, 100 Bd 170 Hz FSK; single-channel (the frequencies are too far apart).
    id: 'dscHf',
    family: 'maritime',
    titleKey: 'dscHf',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 2_000, bwHz: 400 },
    runsIn: 'main',
    views: ['list', 'table', 'map'],
    exports: ['csv', 'json'],
    hintHz: [2_187_500, 4_207_500, 6_312_000, 8_414_500, 12_577_000, 16_804_500],
    load: () => import('./dscHf/load.js'),
  },
  {
    // HF radio fax, 120 lpm, IOC 576.
    id: 'wefax',
    family: 'weather',
    titleKey: 'wefax',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb'] },
    runsIn: 'main',
    views: ['image'],
    exports: ['png'],
    settings: [
      { key: 'lpm', kind: 'enum', labelKey: 'SdrDecoderWefax.settings.lpm', default: 120, values: [120] },
      // false: a picture starts only on the start tone; true: at once (a manual start).
      { key: 'manualStart', kind: 'bool', labelKey: 'SdrDecoderWefax.settings.manualStart', default: false },
    ],
    // USB dial frequencies: DWD's assigned 3855 / 7880 / 13882.5 kHz minus
    // 1.9 kHz, the fax subcarrier centre (NWS radiofax convention).
    // Dial = assigned − 1.9 kHz (NWS/NOAA schedules): Hamburg, Boston, Point Reyes, Honolulu, Tokyo.
    hintHz: [3_853_100, 7_878_100, 13_880_600, 4_233_100, 6_338_600, 9_108_100, 12_748_100, 4_344_100, 8_680_100, 12_784_100, 17_149_300, 22_525_100, 9_980_600, 11_088_100, 16_133_100, 3_620_600, 7_793_100, 13_986_600],
    load: () => import('./wefax/load.js'),
  },
  {
    // BPSK31/63/125 with varicode, one signal with AFC.
    id: 'psk31',
    family: 'amateur',
    titleKey: 'psk31',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb', 'lsb'] },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv'],
    settings: [
      { key: 'rate', kind: 'enum', labelKey: 'SdrDecoderPsk31.settings.rate', default: 31, values: [31, 63, 125] },
      { key: 'audioHz', kind: 'number', labelKey: 'SdrDecoderPsk31.settings.audioHz', default: 1000, min: 200, max: 3000, step: 10 },
    ],
    load: () => import('./psk31/load.js'),
  },
  {
    // FT4, 7.5 s UTC slots, in a Worker; ported from kgoba/ft8_lib (MIT).
    id: 'ft4',
    family: 'amateur',
    titleKey: 'ft4',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb'], cleanAudio: true, passbandHz: 3_000 },
    runsIn: 'worker',
    views: ['list', 'table', 'map'],
    exports: ['adif', 'csv', 'json'],
    hintHz: [3_575_000, 7_047_500, 10_140_000, 14_080_000, 18_104_000, 21_140_000, 24_919_000, 28_180_000, 50_318_000, 144_170_000],
    slotMs: 7_500,
    load: () => import('./ft4/load.js'),
  },
].map(freezeEntry));

/**
 * ISM sensors and WSPR (`vdl2` sits in the signalling group).
 * `rs41` is NOT added (RS41 stopped, no allowed
 * source describes its frame).
 */
export const ISM_PROTOCOL_IDS = Object.freeze(['oregon']);

const ISM_WSPR_DECODERS = Object.freeze([
  {
    // The analyser is own code, the protocols clean room: OOK/FSK pulse
    // trains at 433.92 / 868.3 MHz.
    id: 'ism',
    family: 'ism',
    titleKey: 'ism',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 250_000, bwHz: 200_000 },
    runsIn: 'main',
    views: ['list', 'pulses'],
    exports: ['csv', 'json'],
    settings: [
      { key: 'modulation', kind: 'enum', labelKey: 'SdrDecoderIsm.settings.modulation', default: 'auto', values: ['auto', 'ook', 'fsk'] },
      // The protocol ids are literal here (the table in
      // ism/protocols/index.js loads with the decoder, never the engine).
      { key: 'protocols', kind: 'enum', labelKey: 'SdrDecoderIsm.settings.protocols', default: 'all', values: ['all', 'none', ...ISM_PROTOCOL_IDS] },
    ],
    hintHz: [433_920_000, 868_300_000, 315_000_000, 345_000_000, 915_000_000],
    load: () => import('./ism/load.js'),
  },
  {
    // Clean room: WSPR-2, even-minute UTC slots, in a Worker.
    id: 'wspr',
    family: 'amateur',
    titleKey: 'wspr',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb'] },
    runsIn: 'worker',
    views: ['table'],
    exports: ['csv', 'adif'],
    // The WSPR dial frequencies of the public IARU band plans.
    hintHz: [1_836_600, 3_568_600, 7_038_600, 10_138_700, 14_095_600, 18_104_600, 21_094_600, 24_924_600, 28_124_600],
    load: () => import('./wspr/load.js'),
  },
].map(freezeEntry));

/**
 * The Band III block centres of ETSI EN 300 401 (5A–13F with
 * 10N, 11N, 12N), the `dab` entry's hintHz: "Decode here" offers it near
 * them and the decoder snaps its target to the nearest within ±100 kHz.
 * In block order.
 */
const DAB_BAND_III_HZ = [
  174_928_000, 176_640_000, 178_352_000, 180_064_000, // 5A–5D
  181_936_000, 183_648_000, 185_360_000, 187_072_000, // 6A–6D
  188_928_000, 190_640_000, 192_352_000, 194_064_000, // 7A–7D
  195_936_000, 197_648_000, 199_360_000, 201_072_000, // 8A–8D
  202_928_000, 204_640_000, 206_352_000, 208_064_000, // 9A–9D
  209_936_000, 210_096_000, 211_648_000, 213_360_000, 215_072_000, // 10A, 10N, 10B–10D
  216_928_000, 217_088_000, 218_640_000, 220_352_000, 222_064_000, // 11A, 11N, 11B–11D
  223_936_000, 224_096_000, 225_648_000, 227_360_000, 229_072_000, // 12A, 12N, 12B–12D
  230_784_000, 232_496_000, 234_208_000, 235_776_000, 237_488_000, 239_200_000, // 13A–13F
];

/** The DAB group. */
const DAB_DECODERS = Object.freeze([
  {
    // DAB+ Mode I from the complex capture in a Worker
    // only; audio through Listen, the now-playing panel, "Listen to
    // this service" sets the hidden `service` (0 = none).
    id: 'dab',
    family: 'broadcast',
    titleKey: 'dab',
    legalClass: 'L0',
    needs: { tap: 'captureIq', rateHz: 2_048_000, bwHz: 1_536_000 },
    runsIn: 'worker',
    views: ['table', 'audio'],
    exports: ['csv', 'json'],
    settings: [
      { key: 'service', kind: 'number', hidden: true, min: 0, max: 4_294_967_295, step: 1, default: 0 },
    ],
    hintHz: DAB_BAND_III_HZ,
    load: () => import('./dab/load.js'),
  },
].map(freezeEntry));

/**
 * Meteor-M LRPT, L0, Worker only (no main fallback), on the iq tap
 * at ≥ 150 kS/s, with the orbit. hintHz: 137.900 then 137.100 MHz,
 * UNVERIFIED satellite status facts (they order hints only). The 80k interleaved mode (`oqpsk80i`) is
 * cut (no non-code source), so the mode setting does not offer it.
 */
const METEOR_DECODERS = Object.freeze([
  {
    id: 'meteor',
    family: 'weather',
    titleKey: 'meteor',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 150_000, bwHz: 140_000, orbit: true },
    runsIn: 'worker',
    views: ['image', 'passes'],
    exports: ['png', 'csv'],
    settings: [
      { key: 'mode', kind: 'enum', labelKey: 'SdrDecoderMeteor.settings.mode', default: 'auto', values: ['auto', 'qpsk72', 'oqpsk72'] },
    ],
    hintHz: [137_900_000, 137_100_000],
    load: () => import('./meteor/load.js'),
  },
].map(freezeEntry));

/**
 * The next group (`selcall` sits in the signalling group). All L0:
 * navaids, distress beacons and amateur traffic. `vor` is Worker only
 * (no main fallback, so aviation/query.js stays out of every
 * main-thread graph).
 * `ncdxf`: the five IBP frequencies;
 * `packet9600` has no hintHz (no public source for a 9600 frequency).
 */
const NAVAID_BEACON_DECODERS = Object.freeze([
  {
    id: 'vor',
    family: 'aviation',
    titleKey: 'vor',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 32_000, bwHz: 25_000 },
    runsIn: 'worker',
    views: ['table', 'map'],
    exports: ['csv', 'json'],
    load: () => import('./vor/load.js'),
  },
  {
    id: 'sarsat',
    family: 'utility',
    titleKey: 'sarsat',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 120_000, bwHz: 100_000, fixedHz: 406_050_000 },
    runsIn: 'worker',
    views: ['list', 'table', 'map'],
    exports: ['csv', 'kml', 'json'],
    load: () => import('./sarsat/load.js'),
  },
  {
    id: 'elt',
    family: 'aviation',
    titleKey: 'elt',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['am'] },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv'],
    hintHz: [121_500_000, 243_000_000],
    load: () => import('./elt/load.js'),
  },
  {
    id: 'packet9600',
    family: 'amateur',
    titleKey: 'packet9600',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 48_000, bwHz: 25_000 },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    load: () => import('./packet9600/load.js'),
  },
  {
    id: 'ncdxf',
    family: 'amateur',
    titleKey: 'ncdxf',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['cw'] },
    runsIn: 'main',
    views: ['table'],
    exports: ['csv'],
    settings: [
      { key: 'pitchHz', kind: 'number', labelKey: 'SdrDecoderCw.settings.pitchHz', default: 700, min: 300, max: 1200, step: 10 },
    ],
    hintHz: [14_100_000, 18_110_000, 21_150_000, 24_930_000, 28_200_000],
    load: () => import('./ncdxf/load.js'),
  },
].map(freezeEntry));

// Worldwide utility and broadcast services, own code from public documents
// (the 2026-11-08 batch; each decoder's header names its sources).
const WORLD_DECODERS = Object.freeze([
  {
    id: 'aviationSelcal',
    family: 'aviation',
    titleKey: 'aviationSelcal',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb', 'lsb', 'am'], cleanAudio: true },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    load: () => import('./aviationSelcal/load.js'),
  },
  {
    id: 'twoTone',
    family: 'paging',
    titleKey: 'twoTone',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['nfm', 'am'] },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    load: () => import('./twoTone/load.js'),
  },
  {
    // NOAA Weather Radio's seven channels; EAS headers are on broadcast audio too.
    id: 'same',
    family: 'weather',
    titleKey: 'same',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['nfm', 'am', 'wfm'], cleanAudio: true },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    hintHz: [162_400_000, 162_425_000, 162_450_000, 162_475_000, 162_500_000, 162_525_000, 162_550_000],
    load: () => import('./same/load.js'),
  },
  {
    id: 'timeSignal',
    family: 'utility',
    titleKey: 'timeSignal',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 2_000, bwHz: 600 },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    settings: [
      { key: 'station', kind: 'enum', labelKey: 'SdrDecoderTimeSignal.settings.station', default: 'auto', values: ['auto', 'dcf77', 'msf', 'wwvb', 'jjy', 'wwv', 'eczas'] },
    ],
    hintHz: [77_500, 60_000, 40_000, 225_000, 2_500_000, 5_000_000, 10_000_000, 15_000_000, 20_000_000, 25_000_000],
    load: () => import('./timeSignal/load.js'),
  },
].map(freezeEntry));

/**
 * The product decoders: the first seven entries and
 * `adsb`, then the later groups and the signalling group (all L0). A `load` is the
 * ONE way into its folder.
 */
export const DECODERS = Object.freeze([
  {
    id: 'cw',
    family: 'amateur',
    titleKey: 'cw',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['cw'] },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    settings: [
      { key: 'pitchHz', kind: 'number', labelKey: 'SdrDecoderCw.settings.pitchHz', default: 700, min: 300, max: 1200, step: 10 },
    ],
    load: () => import('./cw/load.js'),
  },
  {
    id: 'rtty',
    family: 'amateur',
    titleKey: 'rtty',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb', 'lsb'] },
    runsIn: 'main',
    views: ['list'],
    exports: ['csv', 'json'],
    settings: [
      { key: 'baud', kind: 'enum', labelKey: 'SdrDecoderRtty.settings.baud', default: 45.45, values: [45.45, 50, 75] },
      { key: 'shiftHz', kind: 'enum', labelKey: 'SdrDecoderRtty.settings.shiftHz', default: 170, values: [170, 425, 850] },
      { key: 'centreHz', kind: 'number', labelKey: 'SdrDecoderRtty.settings.centreHz', default: 1000, min: 500, max: 2500, step: 10 },
      { key: 'reverse', kind: 'bool', labelKey: 'SdrDecoderRtty.settings.reverse', default: false },
    ],
    load: () => import('./rtty/load.js'),
  },
  {
    id: 'sstv',
    family: 'amateur',
    titleKey: 'sstv',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb', 'lsb', 'nfm'] },
    runsIn: 'main',
    views: ['image'],
    exports: ['png'],
    settings: [
      { key: 'mode', kind: 'enum', labelKey: 'SdrDecoderSstv.settings.mode', default: 'auto', values: ['auto', ...SSTV_MODE_KEYS] },
    ],
    load: () => import('./sstv/load.js'),
  },
  {
    id: 'ft8',
    family: 'amateur',
    titleKey: 'ft8',
    legalClass: 'L0',
    needs: { tap: 'audio', rateHz: 48_000, modes: ['usb'], cleanAudio: true, passbandHz: 3_000 },
    runsIn: 'worker',
    views: ['list', 'table', 'map'],
    exports: ['adif', 'csv', 'json'],
    hintHz: [1_840_000, 3_573_000, 5_357_000, 7_074_000, 10_136_000, 14_074_000, 18_100_000, 21_074_000, 24_915_000, 28_074_000, 50_313_000, 144_174_000],
    slotMs: 15_000,
    load: () => import('./ft8/load.js'),
  },
  {
    id: 'tones',
    family: 'utility',
    titleKey: 'tones',
    legalClass: 'L0',
    needs: { tap: 'fm', rateHz: 48_000 },
    runsIn: 'main',
    views: ['table'],
    exports: ['csv', 'json'],
    load: () => import('./tones/load.js'),
  },
  {
    id: 'aprs',
    family: 'amateur',
    titleKey: 'aprs',
    legalClass: 'L0',
    needs: { tap: 'fm', rateHz: 48_000 },
    runsIn: 'main',
    views: ['list', 'table', 'map'],
    exports: ['csv', 'kml', 'gpx', 'json'],
    // The APRS frequency (Region 1) and the ISS's 145.825 MHz
    // (no Doppler correction: ±3.5 kHz sits in the NFM passband).
    // Region frequencies (Europe and South Africa; ISS; North America; New Zealand; Japan, two in use; Argentina; Australia).
    hintHz: [144_800_000, 145_825_000, 144_390_000, 144_575_000, 144_640_000, 144_660_000, 144_930_000, 145_175_000],
    load: () => import('./aprs/load.js'),
  },
  {
    id: 'ais',
    family: 'maritime',
    titleKey: 'ais',
    legalClass: 'L0',
    needs: { tap: 'iq', rateHz: 96_000, bwHz: 80_000, fixedHz: 162_000_000 },
    runsIn: 'worker',
    views: ['table', 'map', 'list'],
    exports: ['csv', 'kml', 'gpx', 'json'],
    load: () => import('./ais/load.js'),
  },
  {
    // ADS-B / Mode S on 1090 MHz from the capture itself. With
    // bwHz 1.6 MHz the centre may sit ±400 kHz off at 2.4 MS/s.
    id: 'adsb',
    family: 'aviation',
    titleKey: 'adsb',
    legalClass: 'L0',
    needs: { tap: 'capture', rateHz: 2_400_000, minCaptureRateHz: 2_000_000, fixedHz: 1_090_000_000, bwHz: 1_600_000 },
    runsIn: 'worker',
    views: ['table', 'map', 'list'],
    exports: ['csv', 'kml', 'gpx', 'json'],
    settings: [
      { key: 'fixOneBit', kind: 'bool', labelKey: 'SdrDecoderAdsb.settings.fixOneBit', default: true },
      { key: 'modeAC', kind: 'bool', labelKey: 'SdrDecoderAdsb.settings.modeAC', default: false },
    ],
    load: () => import('./adsb/load.js'),
  },
].map(freezeEntry)
  .concat(MARINE_TEXT_DECODERS, ISM_WSPR_DECODERS, DAB_DECODERS, METEOR_DECODERS, NAVAID_BEACON_DECODERS, WORLD_DECODERS, SIGNALLING_DECODERS)
  .filter(e => !PENDING_DECODER_IDS.includes(e.id)));

const PENDING = Object.freeze([...MARINE_TEXT_DECODERS, ...ISM_WSPR_DECODERS, ...DAB_DECODERS, ...METEOR_DECODERS, ...NAVAID_BEACON_DECODERS, ...WORLD_DECODERS, ...SIGNALLING_DECODERS].filter(e => PENDING_DECODER_IDS.includes(e.id)));

// The probe decoders exist only in a build with the flag (the e2e
// build and the Vitest helper). An inline ternary on the literal, so a
// production build never loads them (the
// module is still emitted as a dead chunk, never fetched).
const PROBE_DECODERS = Object.freeze(process.env.NEXT_PUBLIC_SDR_DECODER_PROBE === '1'
  ? [
    {
      id: 'probe',
      family: 'test',
      titleKey: 'probe',
      legalClass: 'L0',
      needs: { tap: 'audio', rateHz: 48_000 },
      runsIn: 'main',
      views: ['list', 'table', 'image', 'map'],
      exports: ['csv', 'kml', 'gpx', 'adif', 'json', 'png'],
      load: () => import('./probe/load.js'),
    },
    {
      id: 'probeWorker',
      family: 'test',
      titleKey: 'probeWorker',
      legalClass: 'L0',
      needs: { tap: 'iq', rateHz: 48_000, bwHz: 12_500 },
      runsIn: 'worker',
      views: ['list'],
      exports: [],
      load: () => import('./probe/loadWorker.js'),
    },
  ].map(freezeEntry)
  : []);

const VISIBLE = Object.freeze([...DECODERS, ...PROBE_DECODERS]);

/** Every entry the UI may offer: the product ones plus the probes under the flag. */
export function visibleDecoders() {
  return VISIBLE;
}

/** An entry by id (a PENDING one too), or null. */
export function decoderById(id) {
  return VISIBLE.find(e => e.id === id) ?? PENDING.find(e => e.id === id) ?? null;
}

/**
 * Can the capture feed this entry now? `vfo` is the target VFO for an
 * audio or composite tap ({ freqHz, mode } or null); `freqHz` the target
 * of an iq tap (its `needs.fixedHz` wins). Judged in this order: the
 * capture's rate, a VFO to read, its mode, the capture holding it.
 * `hopping`: a hopping scan runs: an iq tap is not fed while
 * the capture hops (and the centre the menu sees is the scan's, not the
 * one a start would judge), so it says `hopping` ("paused while
 * scanning") instead of offering a start that then refuses.
 * A multi-channel entry is judged at `freqsHz` (else
 * `[freqHz]`, else the VFO's): `outside` only when every channel is, and
 * `{ ok: true, reason: 'partlyOutside' }` when some are (the run is fed,
 * those channels are not). Its capture must hold `channels.spanHz`.
 * @returns {{ ok: true, reason?: 'partlyOutside' } | { ok: false, reason: 'rate'|'mode'|'outside'|'noVfo'|'hopping' }}
 */
export function feedability(entry, { caps = null, captureRateHz = 0, vfo = null, freqHz = null, freqsHz = null, captureCentreHz = 0, hopping = false } = {}) {
  void caps;
  const needs = entry.needs;
  const required = Math.max(needs.minCaptureRateHz ?? 0, needs.tap === 'iq' ? Math.max(needs.rateHz, needs.bwHz ?? 0, needs.channels?.spanHz ?? 0) : 0);
  if (!(captureRateHz > 0) || captureRateHz < required) return { ok: false, reason: 'rate' };
  const half = captureRateHz / 2;
  // The complex capture at exactly the rate the decoder runs at (DAB's
  // 2.048 MS/s: no resampler), at a target frequency across its bwHz.
  if (needs.tap === 'captureIq') {
    if (Math.abs(captureRateHz - needs.rateHz) >= 1) return { ok: false, reason: 'rate' };
    if (hopping) return { ok: false, reason: 'hopping' };
    const target = freqHz ?? vfo?.freqHz ?? null;
    if (target === null || !Number.isFinite(target)) return { ok: false, reason: 'noVfo' };
    if (Math.abs(target - captureCentreHz) + (needs.bwHz ?? needs.rateHz) / 2 > half) return { ok: false, reason: 'outside' };
    return { ok: true };
  }
  // The capture tap reads the block itself, judged like iq (rate,
  // hopping, outside) at its fixed frequency across its bwHz.
  if (needs.tap === 'capture') {
    if (hopping) return { ok: false, reason: 'hopping' };
    if (Math.abs(needs.fixedHz - captureCentreHz) + (needs.bwHz ?? 0) / 2 > half) return { ok: false, reason: 'outside' };
    return { ok: true };
  }
  if (needs.tap === 'iq' && needs.channels) {
    if (hopping) return { ok: false, reason: 'hopping' };
    const single = freqHz ?? vfo?.freqHz ?? null;
    const list = Array.isArray(freqsHz) && freqsHz.length > 0 ? freqsHz : (single === null ? [] : [single]);
    if (list.length === 0 || list.some(hz => !Number.isFinite(hz))) return { ok: false, reason: 'noVfo' };
    const edge = (needs.bwHz ?? needs.rateHz) / 2;
    const out = list.filter(hz => Math.abs(hz - captureCentreHz) + edge > half).length;
    if (out === list.length) return { ok: false, reason: 'outside' };
    return out > 0 ? { ok: true, reason: 'partlyOutside' } : { ok: true };
  }
  if (needs.tap === 'iq') {
    if (hopping) return { ok: false, reason: 'hopping' };
    const target = needs.fixedHz ?? freqHz ?? vfo?.freqHz ?? null;
    if (target === null || !Number.isFinite(target)) return { ok: false, reason: 'noVfo' };
    const edge = (needs.bwHz ?? needs.rateHz) / 2;
    if (Math.abs(target - captureCentreHz) + edge > half) return { ok: false, reason: 'outside' };
    return { ok: true };
  }
  if (!vfo) return { ok: false, reason: 'noVfo' };
  if (needs.tap === 'composite' && vfo.mode !== 'wfm') return { ok: false, reason: 'mode' };
  if (needs.tap === 'fm' && vfo.mode !== 'nfm') return { ok: false, reason: 'mode' };
  if (needs.modes && !needs.modes.includes(vfo.mode)) return { ok: false, reason: 'mode' };
  if (Math.abs(vfo.freqHz - captureCentreHz) > half) return { ok: false, reason: 'outside' };
  return { ok: true };
}

// --- A multi-channel run's frequency set: channelSet.js (re-exported) ---
export { checkChannels, groupCentreHz, spanOf } from './channelSet.js';
