// The RTL-SDR session: owns the Radio engine, one VfoChannel per VFO, the
// audio graph, and the persisted receiver settings. Module-level singleton
// (like ConnectionService and the bridge hostController), so a share — and
// here, a running receiver — survives client-side navigation and the
// language switch's remount.
//
// This module is NOT light: it statically imports the recording engine, the
// VFO channels (and through them every demodulator), the spectrum, the
// capture corrector and the master bus. So nothing in a page's initial load
// may import it: SdrProvider (locale layout), the device switcher and the
// ATS status bar read src/sdr/sdrStore.js instead, and this module arrives
// in a lazy chunk (SdrSessionHost, the SDR strip, the workspace) that
// registers it there (bottom of this file). Pinned by
// tests/unit/sdrLazyService.test.js. The device side (for an RTL stick: the
// session shell, the RTL2832U, the tuners) loads later still, on the first
// connect, through the driver catalog's load() (sources/catalog.js), the
// one import() that reaches it (tests/unit/sdrDriverBoundary.test.js).
//
// Data flow, by rate:
// - USB blocks → Radio 'samples' events → each VfoChannel demodulates → the
//   unmuted channels mix into the AudioWorklet. Synchronous in the event
//   handler (the IQConverter buffers are borrowed, not owned).
// - The display spectrum is this service's own analyser on the corrected
//   stream (tapDisplaySpectrum → 'sdrSpectrum', frame-throttled); the
//   Radio's FFT stays off. The auto dB range ticks on 'sdrDbRange'.
// - VFO levels publish on EventBus ('sdrLevels') throttled to 10 Hz for the
//   S-meter; the stream health (transfer stats, drop and throughput
//   verdicts, the ADC overload share when the source counts it) is this
//   service's own 2 Hz poll, on 'sdrHealth'.
// - RDS: the active VFO's WFM composite feeds one RdsDecoder per block
//   (trackRds); its decode and whether the capture can carry it publish on
//   their own channel ('sdrRds'), at most twice a second by the decoder's
//   own throttle. Not through 'sdrSettings': that re-rendered every SDR
//   panel at the RDS rate (the same rule as 'sdrDbRange').
// - Everything else (status, VFOs, settings, device info, errors) publishes
//   on change ('sdrStatus', 'sdrVfos', 'sdrSettings').

import eventBus from '../class/EventBus.js';
import config from '../const/config.js';
import { getSdrAudioWorkletUrl, SDR_AUDIO_WORKLET_NAME } from '../functions/sdrAudioWorklet.js';
import { CaptureCorrector } from './dsp/corrections.js';
import { SpectrumAnalyzer } from './dsp/spectrum.js';
import { RdsDecoder } from './rds/rdsDecoder.js';
import { csvCell, csvText } from './csv.js';
import { DecoderHost } from './decoders/DecoderHost.js';
import { NOTICE_VERSION, needsNotice } from './decoders/legal.js';
import { MAX_DECODER_RUNS, checkChannels, decoderById, defaultDecoderSettings, feedability, visibleDecoders } from './decoders/registry.js';
import { checkTleText } from './decoders/tleText.js';
import { levelNoiseBandwidthHz } from './scan/channelPower.js';
import { ScanEngine } from './scan/scanEngine.js';
import { MAX_SCAN_CHANNELS, buildChannels, planWindows } from './scan/scanPlan.js';
import { RecordingEngine } from './recording/engine.js';
import { renderFileName, sanitizeTemplate } from './recording/fileNames.js';
import { VfoChannel, VFO_AUDIO_RATE } from './vfo/vfo-channel.js';
import { DEFAULT_VFO_MODE, defaultBandwidthFor, isVfoMode } from './vfo/demod-factory.js';
import {
  AGC_CUSTOM_DEFAULTS,
  AGC_DECAY_OPTIONS_MS,
  AGC_HANG_OPTIONS_MS,
  AGC_PRESET_IDS,
  AGC_THRESHOLD_MAX_DBFS,
  AGC_THRESHOLD_MIN_DBFS,
  AUDIO_FILTERS,
  AUDIO_FORMAT_DEFAULT,
  AUDIO_FORMATS,
  AUDIO_SPECTRUM_BINS,
  AUDIO_SPECTRUM_FFT,
  AVERAGING_DEFAULT,
  AVERAGING_MAX,
  AVERAGING_MIN,
  COLOUR_MAP_DEFAULT,
  COLOUR_MAPS,
  CTCSS_TONES,
  DB_AUTO_MARGIN_DB,
  DB_BOTTOM_DEFAULT,
  DB_BOTTOM_MAX,
  DB_BOTTOM_MIN,
  DB_RANGE_DEFAULT,
  DB_RANGE_MIN_SPAN,
  DB_RANGE_MODES,
  DB_TOP_DEFAULT,
  DB_TOP_MAX,
  DB_TOP_MIN,
  DBM_OFFSET_DEFAULT_DB,
  DBM_OFFSET_MAX_DB,
  DBM_OFFSET_MIN_DB,
  DECIMATION_OPTIONS,
  DEEMPHASIS_OPTIONS_US,
  DEFAULT_STEP_HZ,
  DEVIATION_OPTIONS_KHZ,
  DIRECT_SAMPLING_MAX_HZ,
  BOOKMARK_COLOURS,
  BOOKMARK_DEFAULT_GROUP,
  FFT_SIZE_DEFAULT,
  FFT_SIZE_OPTIONS,
  FFT_WINDOW_DEFAULT,
  FFT_WINDOWS,
  FILTER_SHAPES,
  FRAME_RATE_DEFAULT,
  FRAME_RATE_OPTIONS,
  IARU_REGION_DEFAULT,
  IARU_REGIONS,
  MAX_MANUAL_NOTCHES,
  MAX_TUNE_HZ,
  MIN_TUNE_HZ,
  NR_PROFILES,
  RAW_OUTPUTS,
  RDS_REGIONS,
  RECORD_MODE_DEFAULT,
  RECORD_MODES,
  SCHEDULE_MINUTES_OPTIONS,
  SPECTRUM_HEIGHT_DEFAULT_PCT,
  SPECTRUM_HEIGHT_OPTIONS_PCT,
  SQUELCH_OPEN_ON,
  STEP_OPTIONS_HZ,
  STOP_AFTER_DEFAULT_MIN,
  STOP_AFTER_OPTIONS_MIN,
  TAIL_OPTIONS_MS,
  TONE_MAX_DB,
  TONE_MIN_DB,
  TUNING_MODES,
  VIEW_MIN_WIDTH_HZ,
  VIEW_ZOOM_STEP,
  WATERFALL_DEFAULT_ROWS,
  WATERFALL_MAX_ROWS,
  WATERFALL_MIN_ROWS,
  SQUELCH_OFF_DBFS,
  SQUELCH_OFF_SNR_DB,
  clampSquelchDbfs,
  clampSquelchSnrDb,
  legacySquelchToDb,
} from './tuning.js';
import {
  BUILTIN_PRESETS,
  MAX_PRESETS,
  PRESET_PARTS,
  builtinPreset,
  presetDemodFor,
  presetName,
  sanitizePart,
  sanitizePreset,
} from './presets.js';
import { MasterChain } from './dsp/master.js';
import { FFT } from './dsp/fft.js';
import { hann } from './dsp/window-functions.js';
import { SITE_NAME } from '../const/site.js';
import { formatFreqMhz } from '../functions/sdrFormat.js';
import { SDR_STATUS } from './status.js';
import { registerService } from './sdrStore.js';
// The RTL stick's own rules: the service methods keep their names and call these pure
// functions with the service's state. Light files, no tuner driver
// (tests/unit/sdrDriverBoundary.test.js).
import { sanitizeConverterOffsetMhz } from './sources/frequencyMap.js';
import { RTLSDR_DRIVER_ID } from './sources/rtlsdr/rtlsdrCapabilities.js';
import {
  canCentreOn as rtlCanCentreOn,
  coerceHfMode,
  directMethodFor as rtlDirectMethodFor,
  hfRuleSettings,
  isV4Device,
  isV4LiteDevice,
  lowestCentreHz as rtlLowestCentreHz,
  stickHzFor as rtlStickHzFor,
} from './sources/rtlsdr/rtlsdrPaths.js';
import { HARDWARE_DEFAULTS, HARDWARE_KEYS, RATE_PROFILE_VERSION, migrateLegacyRate, sanitizeHardware } from './sources/rtlsdr/rtlsdrSettings.js';
import { preStartDeviceInfo } from './sources/rtlsdr/rtlsdrIdentity.js';
// The driver catalog: light data and one import() closure per driver;
// connect finds the picked device's driver and loads it only then.
import { DRIVERS, driverById, driverForUsb } from './sources/catalog.js';
import { connectErrorFor } from './sources/sourceErrors.js';
// The class a picker rejection carried (the driver notes it, connectOnce
// swallows it as a cancel): handed to the analytics on the IDLE that follows.
import { takePickerRejection } from './sources/pickerRejection.js';
// The IQ file driver's light half: its id and the rates it opens; the
// parsers and the source come through the catalog's load() only.
import { IQFILE_DRIVER_ID, IQFILE_MAX_RATE, IQFILE_MIN_RATE } from './sources/file/iqFileCapabilities.js';
// The IQ containers a source's native sample format can be written in, and
// the default one (cu8, an RTL stick: every container, wav-u8 by default).
import { bytesPerSample, defaultIqFormatFor, iqFormatsFor } from './sources/formats.js';
// The RTL device tools (USB sweep, EEPROM, filter measurement) over a radio
// that is not an IqSource (the bare shells below): the code a running
// RtlSdrSource's tool(id) gives, the radio passed in.
import { createRtlsdrTools } from './sources/rtlsdr/rtlsdrTools.js';
// The stored filter table's rules (versions, sanitiser, widths, the Source
// panel's options), handed on by the driver's own light settings file, not
// read from the tuner folder (tests/unit/sdrDriverBoundary.test.js).
import {
  FILTER_ALGO_VERSION,
  FILTER_TABLE_VERSION,
  describeBandwidthOptions,
  sanitizeFilterTable,
  widthOf,
} from './sources/rtlsdr/rtlsdrSettings.js';

const EMPTY_DECODER_SETTINGS = Object.freeze([]);
/** This long without a block (a paused file), decoding runs read listening again. */
export const DECODER_STALL_MS = 2000;

// Six demodulator chains plus the spectrum FFT stay within a phone-class
// CPU budget; the Tune card disables "Add VFO" at the cap.
export const MAX_VFOS = 6;

// Scenes kept at most: each holds up to six VFOs with every
// tuning field, and the whole settings key is written on every bookmark
// change. A scene past it is refused (addBookmark null, scenesFull() says
// so first; an import counts the row as scenesFull).
export const MAX_SCENES = 100;

// Recent frequencies kept: the tunes the user typed (the phone
// keypad, the VFO field's typed entry, ⌘K), newest first, each with its
// mode. Global like bookmarks: a frequency is not a stick's property.
export const MAX_RECENT_TUNES = 6;
// A stored entry above every driver's top is damage, not a tune.
// The list is global, so a load judges by the highest top any
// driver has; rememberRecentTune by the open source's own.
const RECENT_TUNE_MAX_HZ = Math.max(...DRIVERS.map(d => d.staticCapabilities.maxTuneHz));

// Moved to ./status.js (the layout's light pieces name the states without
// this module); re-exported so engine-side imports keep working.
export { SDR_STATUS };

// dBFS meters publish at most this often; faster would re-render the
// S-meter and status bar for no visible gain.
const LEVELS_INTERVAL_MS = 100;

// Auto squelch: the level this far over the channel's live noise
// floor, or this SNR margin when the squelch opens on SNR.
const AUTO_SQUELCH_MARGIN_DB = 6;
const AUTO_SQUELCH_SNR_DB = 10;

// The meter entry of a VFO outside the capture (handleSamples): no level,
// squelch shut, and `outside` for the VFO bar's "Out of view" state.
const OUTSIDE_LEVEL = Object.freeze({ dbfs: -120, open: false, floor: -100, stereo: false, outside: true });

// Profile writes (the whole settings key, bookmarks included, through
// JSON.stringify) trail the last change by this much: a spinbutton drag or a
// wheel tune wrote it on every step. Flushed on pagehide, on a tab going to
// the background and on disconnect, so nothing is lost on a close.
const SAVE_DEBOUNCE_MS = 500;

// Stream health, polled while streaming (the status strip's "Stream OK · N
// dropped"). Two signs of loss: transfers that failed (the engine counts
// those), and a bus that delivers less than the programmed rate, which no
// transfer reports (the RTL's FIFO overruns silently, a slow main
// thread too). The second is the bytes of the last 2 s against
// sampleRate × 2 (8-bit I + Q), after a 2 s warm-up following a connect or
// a rate change; below 97 % it is loss.
const HEALTH_INTERVAL_MS = 500;
const THROUGHPUT_WINDOW_MS = 2000;
const THROUGHPUT_WARMUP_MS = 2000;
const THROUGHPUT_FLOOR = 0.97;
const IDLE_HEALTH = Object.freeze({ dropping: false, dropped: 0, pct: 0, lostPerSec: 0 });

// "Measure tuner filter" owns the stick for minutes (exclusive
// mode; tunables): it does not start when a scheduled recording begins
// within 10 minutes, gives the stream loop 2 s to park, and a disconnect
// waits up to 5 s for its restore.
const SCHEDULE_CLEARANCE_MS = 10 * 60_000;
const PARK_TIMEOUT_MS = 2000;
const EXCLUSIVE_EXIT_TIMEOUT_MS = 5000;

// The IQ file session: the native formats a recording may hold, the
// position clock's rate while it plays (4 Hz, on its own event), the
// transport's skip (J / L, the Media Session's seek buttons) and the
// Media Session's artist line (the title is the file's name).
const FILE_SAMPLE_FORMATS = Object.freeze(['cu8', 'cs8', 'cs16', 'cf32']);
const PLAYBACK_CLOCK_MS = 250;
const PLAYBACK_SKIP_SEC = 10;
const FILE_MEDIA_ARTIST = 'IQ recording';
// The tuner's reasons for not accepting a stored table (acceptFilterTable).
const TABLE_VERDICTS = ['none', 'version', 'invalid', 'tuner', 'fingerprint', 'calibration'];

// Ids for bookmarks, recordings, markers and schedule entries. Random
// UUIDs: `${Date.now()}-${random 0..1e6}` collided on a 2000-entry
// bookmark import in one millisecond (updateBookmark then edited the
// first match, removeBookmark dropped both). WebUSB needs a secure
// context, and so does crypto.randomUUID, so it is always there.
function newId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

// A feature the person used (scanner, recording, a decoder's registry id...),
// said once per use on the bus with its fixed word and nothing else. The
// analytics listener (src/analytics/sdrTracker.js) decides whether anything
// is sent; the engine imports nothing of it. Never on a hot path: a start the
// engine accepted, not a tune, a step or a block.
function featureUsed(name) {
  try {
    eventBus.emit('sdrFeature', name);
  } catch {
    // A listener's problem, not the feature's.
  }
}

// An event from a path that must never reject (the scanner's): a listener
// that throws is the listener's problem, not the scan's (m5).
function safeEmit(event, data) {
  try {
    eventBus.emit(event, data);
  } catch {
    // See above.
  }
}

// `promise`, or a rejection with `timedOut: true` after `ms`: the timer is
// cleared either way (a scan's hop must always settle).
function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Timed out'), { timedOut: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The dB range fields refuse to cross (top stays a span above bottom) and
// to leave their rails; garbage falls back to the design's −40/−112 pair.
function clampDbTop(top, bottom) {
  if (!Number.isFinite(top)) return DB_TOP_DEFAULT;
  const lo = (Number.isFinite(bottom) ? bottom : DB_BOTTOM_DEFAULT) + DB_RANGE_MIN_SPAN;
  return Math.min(DB_TOP_MAX, Math.max(Math.max(DB_TOP_MIN, lo), Math.round(top)));
}

function clampDbBottom(bottom, top) {
  if (!Number.isFinite(bottom)) return DB_BOTTOM_DEFAULT;
  const hi = (Number.isFinite(top) ? top : DB_TOP_DEFAULT) - DB_RANGE_MIN_SPAN;
  return Math.max(DB_BOTTOM_MIN, Math.min(Math.min(DB_BOTTOM_MAX, hi), Math.round(bottom)));
}

// Bookmarks are global (device-independent): keep shaped entries with a
// name, a positive frequency and — when set — a known mode.
function shapeBookmarkExtras(input) {
  const b = input && typeof input === 'object' ? input : {};
  return {
    bandwidthHz: Number.isFinite(b.bandwidthHz) && b.bandwidthHz > 0 ? Math.round(b.bandwidthHz) : null,
    squelchDb: Number.isFinite(b.squelchDb) ? Math.max(-120, Math.min(0, b.squelchDb)) : null,
    group: typeof b.group === 'string' && b.group.trim() !== '' ? b.group.trim().slice(0, 40) : BOOKMARK_DEFAULT_GROUP,
    tags: Array.isArray(b.tags)
      ? b.tags.filter(tag => typeof tag === 'string' && tag.trim() !== '').map(tag => tag.trim().slice(0, 24)).slice(0, 8)
      : [],
    // A theme token, or a "#rrggbb" picked in the editor;
    // anything else, including CSS that is not a plain hex, is 'accent'.
    colour: BOOKMARK_COLOURS.includes(b.colour) ? b.colour
      : typeof b.colour === 'string' && /^#[0-9a-f]{6}$/i.test(b.colour) ? b.colour.toLowerCase() : 'accent',
    notes: typeof b.notes === 'string' ? b.notes.slice(0, 500) : '',
    showOnSpectrum: b.showOnSpectrum !== false,
    includeInScan: b.includeInScan !== false,
  };
}

// A scene keeps the whole receiver, so the fields a frequency
// bookmark tunes with mean nothing on it: no mode, width or squelch of its
// own (each of its VFOs carries its own), never drawn on the spectrum and
// never scanned (its centre must not name a VFO either: matchingBookmark).
const SCENE_FIXED = Object.freeze({
  mode: null,
  bandwidthHz: null,
  squelchDb: null,
  showOnSpectrum: false,
  includeInScan: false,
});

/**
 * One bookmark from loose input (storage, the dialogs, an import draft),
 * without its id: null when its core is unusable (no name; a frequency
 * bookmark without a positive frequency or with an unknown mode; a scene
 * whose receiver is damaged, sanitizeScene). `kind` is 'scene', or
 * 'frequency' for anything else, storage from before scenes included. A
 * scene's frequency is its capture centre.
 */
function shapeBookmark(input) {
  const b = input && typeof input === 'object' ? input : {};
  if (typeof b.name !== 'string' || b.name.trim() === '') return null;
  const name = b.name.trim().slice(0, 80);
  if (b.kind === 'scene') {
    const scene = sanitizeScene(b.scene);
    if (!scene) return null;
    return { kind: 'scene', freqHz: scene.centerHz, mode: null, name, ...shapeBookmarkExtras(b), ...SCENE_FIXED, scene };
  }
  if (!Number.isFinite(b.freqHz) || b.freqHz <= 0) return null;
  if (b.mode !== undefined && b.mode !== null && !isVfoMode(b.mode)) return null;
  return { kind: 'frequency', freqHz: Math.round(b.freqHz), mode: b.mode ?? null, name, ...shapeBookmarkExtras(b) };
}

function sanitizeBookmarks(stored) {
  if (!Array.isArray(stored)) return [];
  // Ids from before randomUUID could repeat: a repeat gets a new id,
  // or updateBookmark would edit the first match and removeBookmark drop both.
  const seen = new Set();
  const kept = [];
  let scenes = 0;
  for (const b of stored) {
    if (!b || typeof b.id !== 'string' || b.id === '') continue;
    const entry = shapeBookmark(b);
    if (!entry) continue;
    // A hand-edited file past the cap keeps its first MAX_SCENES scenes.
    if (entry.kind === 'scene' && ++scenes > MAX_SCENES) continue;
    kept.push({ id: seen.has(b.id) ? newId('bm') : (seen.add(b.id), b.id), ...entry });
  }
  return kept;
}

// One recent tune from loose input (storage, a caller): whole Hz above 0
// and up to 2 GHz, a known mode; null otherwise.
function shapeRecentTune(freqHz, mode, maxHz = RECENT_TUNE_MAX_HZ) {
  if (typeof freqHz !== 'number' || !Number.isFinite(freqHz) || !isVfoMode(mode)) return null;
  const hz = Math.round(freqHz);
  return hz > 0 && hz <= maxHz ? { freqHz: hz, mode } : null;
}

// The stored list, item by item: a damaged entry goes, the rest stay in
// order; the first of a repeated frequency (the newest) wins; at most
// MAX_RECENT_TUNES.
function sanitizeRecentTunes(stored) {
  if (!Array.isArray(stored)) return [];
  const kept = [];
  for (const item of stored) {
    const entry = item && typeof item === 'object' ? shapeRecentTune(item.freqHz, item.mode) : null;
    if (!entry || kept.some(k => k.freqHz === entry.freqHz)) continue;
    kept.push(entry);
    if (kept.length === MAX_RECENT_TUNES) break;
  }
  return kept;
}

// The stored presets, entry by entry (sanitizePreset: a bad field goes, the
// preset stays): at most MAX_PRESETS, the first of a repeated id keeps it
// (a repeat gets a new one, as bookmarks do).
function sanitizePresets(stored) {
  if (!Array.isArray(stored)) return [];
  const seen = new Set();
  const kept = [];
  for (const item of stored) {
    const preset = sanitizePreset(item);
    if (!preset || preset.id.startsWith('builtin:')) continue;
    kept.push(seen.has(preset.id) ? { ...preset, id: newId('preset') } : (seen.add(preset.id), preset));
    if (kept.length === MAX_PRESETS) break;
  }
  return kept;
}

// A preset as the snapshot hands it out: a copy throughout (the built-ins
// are frozen, a saved one is the service's own), `builtIn` set either way.
function copyPreset(preset) {
  const parts = {};
  for (const part of PRESET_PARTS) parts[part] = preset.parts[part] ? { ...preset.parts[part] } : null;
  return { ...preset, parts, builtIn: preset.builtIn === true };
}

// The import's duplicate key (the key the import always had): the
// frequency in whole Hz and the trimmed, lower-cased name. A scene's
// frequency is its centre.
function bookmarkKey(bm) {
  return `${Math.round(bm.freqHz)}|${String(bm.name).trim().toLowerCase()}`;
}

// The import dialog's policy for an entry that repeats a kept bookmark or
// an earlier row of the file: add it anyway, overwrite the match, or skip.
const IMPORT_DUPLICATES = ['keep', 'replace', 'skip'];

// The one option an import takes: `duplicates`, 'skip' unless it
// names another policy. There is no whole-list replace on
// purpose; the old `mode`, `skipDuplicates` and `replaceAll` names went
// with the last dialog that sent them and mean nothing now.
function importPolicy(options) {
  const o = options && typeof options === 'object' ? options : {};
  return { duplicates: IMPORT_DUPLICATES.includes(o.duplicates) ? o.duplicates : 'skip' };
}

// The fields an import draft knows. A key the file does not have is
// undefined in the draft (an SDR++ list has no colours, tags or notes), and
// a parser fills an empty one for a cell the file left blank: CSV and SDR#
// drafts always carry notes '', mode null, and CSV group '' and tags [].
// "Replace mine" overwrites a field only with a value the file states, so
// neither wipes the user's (a file cannot clear a field this way).
function carriedFields(draft) {
  const known = value => value !== undefined && value !== null
    && !(typeof value === 'string' && value.trim() === '')
    && !(Array.isArray(value) && value.length === 0);
  return Object.fromEntries(Object.entries(draft ?? {}).filter(([, value]) => known(value)));
}

// Scheduled recordings: keep shaped entries whose end has not passed (an
// entry from a dead session can never fire, so it is pruned, not kept).
function sanitizeSchedule(stored) {
  if (!Array.isArray(stored)) return [];
  const now = Date.now();
  return stored
    .filter(e => e
      && typeof e.id === 'string' && e.id !== ''
      && Number.isFinite(Date.parse(e.startUtc))
      && SCHEDULE_MINUTES_OPTIONS.includes(e.minutes)
      && Number.isFinite(e.freqHz) && e.freqHz > 0
      && isVfoMode(e.mode))
    .filter(e => Date.parse(e.startUtc) + e.minutes * 60000 > now)
    .map(e => ({ id: e.id, startUtc: e.startUtc, minutes: e.minutes, freqHz: e.freqHz, mode: e.mode }));
}

// The design's first-run receiver: 2 m calling, NFM, manual gain off (auto).
// The Radio section's per-VFO state lives here (defaults mirror the "Radio —
// all controls" frame: tail 200 ms, AGC medium, snap on, sticky tuning,
// de-emphasis 50 µs, deviation 5 kHz, high-pass on, stereo on, CW pitch
// 700 Hz, RAW out I/Q). The squelch is off, at −60 dBFS / 10 dB SNR: the
// factory VFO always had the old level 0, which the squelch migration reads as off
// (so a stored factory VFO and a fresh one are the same receiver).
const DEFAULT_VFO_EXTRA = Object.freeze({
  squelchEnabled: false,
  squelchDbfs: SQUELCH_OFF_DBFS,
  squelchSnrDb: SQUELCH_OFF_SNR_DB,
  squelchOpenOn: 'level',
  squelchTailMs: 200,
  ctcssHz: 0,
  agcPreset: 'medium',
  agcThresholdDbfs: AGC_CUSTOM_DEFAULTS.thresholdDbfs,
  agcDecayMs: AGC_CUSTOM_DEFAULTS.decayMs,
  agcHangMs: AGC_CUSTOM_DEFAULTS.hangMs,
  nrEnabled: false,
  nrProfile: 'normal',
  nbEnabled: false,
  autoNotch: false,
  manualNotches: Object.freeze([]),
  filterShape: 'normal',
  passbandHz: 0,
  stepSnap: true,
  tuningMode: 'sticky',
  deEmphasisUs: 50,
  deviationKhz: 5,
  highpass: true,
  stereo: true,
  rdsRegion: 'europe',
  cwPitchHz: 700,
  rawOutput: 'iq',
  solo: false,
});
const DEFAULT_VFOS = Object.freeze([
  Object.freeze({
    id: 'A',
    freqHz: 145500000,
    mode: 'nfm',
    bandwidth: 12500,
    stepHz: DEFAULT_STEP_HZ,
    muted: false,
    ...DEFAULT_VFO_EXTRA,
  }),
]);

function defaultVfoFields() {
  return { ...DEFAULT_VFO_EXTRA, manualNotches: [] };
}

// A VFO that shares nothing with the receiver's own object (removeVfo hands
// one to the Undo toast, reinsertVfo takes one back). VFOs are plain data
// (they persist as JSON), so structuredClone copies every field.
function copyVfo(vfo) {
  return structuredClone(vfo);
}

/**
 * The squelch fields of a VFO from loose input: the whole-dB
 * fields when it has them (clamped, rounded; a missing one at its off
 * value), else the 0–100 level it was stored with, migrated
 * (legacySquelchToDb; no level at all is the old default 0, i.e. off). A
 * stored switch-off stays off whatever the old level. Profiles, scenes and
 * the Undo copy of a removed VFO all come through here.
 */
function squelchFieldsOf(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  if (Number.isFinite(s.squelchDbfs) || Number.isFinite(s.squelchSnrDb)) {
    return {
      squelchEnabled: s.squelchEnabled === true,
      squelchDbfs: Number.isFinite(s.squelchDbfs) ? clampSquelchDbfs(s.squelchDbfs) : SQUELCH_OFF_DBFS,
      squelchSnrDb: Number.isFinite(s.squelchSnrDb) ? clampSquelchSnrDb(s.squelchSnrDb) : SQUELCH_OFF_SNR_DB,
    };
  }
  const old = legacySquelchToDb(s.squelch);
  return { squelchEnabled: old.enabled && s.squelchEnabled !== false, squelchDbfs: old.dbfs, squelchSnrDb: old.snrDb };
}

/** Validate the Radio-section fields of a stored VFO (defaults on garbage). */
function sanitizeVfoExtra(stored) {
  const clean = defaultVfoFields();
  if (!stored || typeof stored !== 'object') return clean;
  const pick = (value, list, fallback) => (list.includes(value) ? value : fallback);
  const clampNum = (value, min, max, fallback) => (
    Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
  );
  Object.assign(clean, squelchFieldsOf(stored));
  clean.squelchOpenOn = pick(stored.squelchOpenOn, SQUELCH_OPEN_ON, 'level');
  clean.squelchTailMs = pick(stored.squelchTailMs, TAIL_OPTIONS_MS, 200);
  clean.ctcssHz = stored.ctcssHz === 0 || CTCSS_TONES.includes(stored.ctcssHz) ? stored.ctcssHz : 0;
  clean.agcPreset = pick(stored.agcPreset, AGC_PRESET_IDS, 'medium');
  clean.agcThresholdDbfs = clampNum(
    stored.agcThresholdDbfs, AGC_THRESHOLD_MIN_DBFS, AGC_THRESHOLD_MAX_DBFS, AGC_CUSTOM_DEFAULTS.thresholdDbfs,
  );
  clean.agcDecayMs = pick(stored.agcDecayMs, AGC_DECAY_OPTIONS_MS, AGC_CUSTOM_DEFAULTS.decayMs);
  clean.agcHangMs = pick(stored.agcHangMs, AGC_HANG_OPTIONS_MS, AGC_CUSTOM_DEFAULTS.hangMs);
  clean.nrEnabled = stored.nrEnabled === true;
  clean.nrProfile = pick(stored.nrProfile, NR_PROFILES, 'normal');
  clean.nbEnabled = stored.nbEnabled === true;
  clean.autoNotch = stored.autoNotch === true;
  if (Array.isArray(stored.manualNotches)) {
    clean.manualNotches = stored.manualNotches
      .map(n => (typeof n === 'number' ? n : n?.freqHz))
      .filter(f => Number.isFinite(f) && f > 0 && f < 24000)
      .slice(0, MAX_MANUAL_NOTCHES);
  }
  clean.filterShape = pick(stored.filterShape, FILTER_SHAPES, 'normal');
  clean.passbandHz = clampNum(stored.passbandHz, -9500, 9500, 0);
  clean.stepSnap = stored.stepSnap !== false;
  clean.tuningMode = pick(stored.tuningMode, TUNING_MODES, 'sticky');
  clean.deEmphasisUs = pick(stored.deEmphasisUs, DEEMPHASIS_OPTIONS_US, 50);
  clean.deviationKhz = pick(stored.deviationKhz, DEVIATION_OPTIONS_KHZ, 5);
  clean.highpass = stored.highpass !== false;
  clean.stereo = stored.stereo !== false;
  clean.rdsRegion = pick(stored.rdsRegion, RDS_REGIONS, 'europe');
  clean.cwPitchHz = clampNum(stored.cwPitchHz, 200, 2000, 700);
  clean.rawOutput = pick(stored.rawOutput, RAW_OUTPUTS, 'iq');
  clean.solo = stored.solo === true;
  return clean;
}

// One VFO of a scene: every tuning field the receiver's VFOs carry, without
// the id (applyScene numbers them A… in order). Shaped like a stored VFO
// (loadProfile), but strict on the core: a VFO without a usable frequency
// or mode is null, and damages the whole scene. A new object throughout
// (sanitizeVfoExtra builds the notch list afresh), so a scene shares
// nothing with the receiver it was captured from.
function sceneVfoFields(stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (!Number.isFinite(stored.freqHz) || stored.freqHz <= 0 || !isVfoMode(stored.mode)) return null;
  return {
    freqHz: Math.round(stored.freqHz),
    mode: stored.mode,
    bandwidth: Number.isFinite(stored.bandwidth) && stored.bandwidth > 0
      ? stored.bandwidth
      : defaultBandwidthFor(stored.mode),
    stepHz: STEP_OPTIONS_HZ.includes(stored.stepHz) ? stored.stepHz : DEFAULT_STEP_HZ,
    muted: stored.muted === true,
    ...sanitizeVfoExtra(stored),
  };
}

/**
 * A scene's receiver: the capture centre, the sample rate (one of the
 * Source panel's, within 1 Hz like loadProfile), the decimation (one of its
 * factors), 1…MAX_VFOS VFOs and the index of the active one (the first when
 * out of range). Null when any of the rest is damaged: a scene that cannot
 * be applied whole is not kept, in storage or from a file.
 */
function sanitizeScene(stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (!Number.isFinite(stored.centerHz) || stored.centerHz <= 0) return null;
  const sampleRate = config.sdr.sampleRates.find(rate => Math.abs(rate - stored.sampleRate) < 1);
  if (sampleRate === undefined) return null;
  if (!DECIMATION_OPTIONS.includes(stored.decimation)) return null;
  if (!Array.isArray(stored.vfos) || stored.vfos.length === 0 || stored.vfos.length > MAX_VFOS) return null;
  const vfos = stored.vfos.map(sceneVfoFields);
  if (vfos.some(vfo => vfo === null)) return null;
  const activeIndex = Number.isInteger(stored.activeIndex) && stored.activeIndex >= 0 && stored.activeIndex < vfos.length
    ? stored.activeIndex
    : 0;
  return { centerHz: Math.round(stored.centerHz), sampleRate, decimation: stored.decimation, activeIndex, vfos };
}

// What a hold's release or a stop puts back on the scan VFO (restoreScanHold),
// as { freqHz, mode, bandwidth }, or null when nothing would move: each field
// only while the VFO still holds what the hold set (a mode the user picked
// during the hold is theirs and stays, and the width with it).
function heldVfoRestore(hold, vfo) {
  const back = { freqHz: vfo.freqHz, mode: vfo.mode, bandwidth: vfo.bandwidth };
  let moved = false;
  if (hold.set.mode !== null && vfo.mode === hold.set.mode) {
    back.mode = hold.prev.mode;
    back.bandwidth = hold.prev.bandwidth;
    moved = true;
  } else if (hold.set.mode === null && hold.set.bandwidth !== null && vfo.bandwidth === hold.set.bandwidth) {
    back.bandwidth = hold.prev.bandwidth;
    moved = true;
  }
  if (vfo.freqHz === hold.set.freqHz) {
    back.freqHz = hold.prev.freqHz;
    moved = true;
  }
  return moved ? back : null;
}

// --- the scanner's settings -----------------------------------------
// App code (not a port). The Scanner tab's choices, kept in the stick's
// profile (lockouts belong to a place and an antenna). Hits, the activity
// and a pause are session state and never stored.

export const SCAN_DWELL_OPTIONS_MS = Object.freeze([50, 100, 200, 500, 1000]);
export const SCAN_RESUME_OPTIONS_MS = Object.freeze([1000, 2000, 3000, 5000, 10000]);
export const MAX_SCAN_LOCKOUTS = 500;
const SCAN_SOURCES = ['range', 'bookmarks', 'list'];
const SCAN_ON_SIGNAL = ['listen', 'stay', 'log'];
const SCAN_THRESHOLDS = ['auto', 'squelch', 'manual'];
// The plan's own keys: a running scan keeps the plan it started with.
const SCAN_PLAN_KEYS = ['source', 'fromHz', 'toHz', 'stepHz', 'group', 'list'];
const SCAN_THRESHOLD_MIN_DBFS = -120;
// Stops whose trigger moves the capture itself, or that leave no stick: the
// capture is not taken back where the scan found it.
const SCAN_STOPS_THAT_MOVE = ['recentred', 'scene', 'schedule', 'lost', 'disconnected', 'profile'];
// A hop the stick never answers must not park the scan for good: past this
// the hop counts as refused (the engine stops with 'tuneFailed').
const SCAN_HOP_TIMEOUT_MS = 2000;
// Meter widths measured on real channels (one per rate, mode and width): a
// handful per plan, bounded for a bookmark list of many widths.
const LEVEL_BW_CACHE_MAX = 64;

// The range a fresh profile scans: 144.700–146.000
// MHz (APRS 144.800, simplex and the repeaters) is one capture window at
// the 1.8 MS/s default rate and at 2.4 MS/s with the measured 0.75
// usable share (hardware campaign 2026-10-16, SH2); 144.500 hopped at
// 1.8 MS/s, and the whole 144–146 MHz band hopped at every rate but
// 3.2 MS/s and so paused the display. A stored range is kept.
const DEFAULT_SCANNER = Object.freeze({
  source: 'range',
  fromHz: 144_700_000,
  toHz: 146_000_000,
  stepHz: 12_500,
  group: null,
  list: Object.freeze([]),
  dwellMs: 100,
  resumeMs: 3000,
  onSignal: 'listen',
  threshold: 'auto',
  thresholdDbfs: -62,
  lockouts: Object.freeze([]),
});

// What the scan hooks read before any scan ran (and the server snapshot of
// useScan): idle, no plan. The service replaces `scan` on every publish.
export const SCAN_IDLE = Object.freeze({
  state: 'idle',
  reason: null,
  channels: 0,
  windows: 0,
  hops: false,
  recentre: false,
  window: 0,
  sweep: 0,
  sweepMs: null,
  progress: 0,
  hold: null,
  vfoId: null,
  fromHz: null,
  toHz: null,
  stepHz: null,
  thresholdNote: null,
});
const NO_SCAN_HITS = Object.freeze([]);
const NO_ACTIVITY = Object.freeze({ since: null, elapsedMs: 0, rows: Object.freeze([]) });
const SCAN_STATUS_IDLE = Object.freeze({
  state: 'idle', vfoId: null, holdFreqHz: null, hops: false, fromHz: null, toHz: null, stepHz: null, thresholdNote: null,
});

// `maxHz`: the source's top (capabilities.maxTuneHz; the RTL clamp by default).
// The highest centre a file session takes (the open dialog's MAX_CENTRE_HZ).
const FILE_CENTRE_MAX_HZ = 2e9;
const isTunableHz = (hz, maxHz = MAX_TUNE_HZ) => Number.isFinite(hz) && hz > 0 && hz >= MIN_TUNE_HZ && hz <= maxHz;

/**
 * One scanner option, cleaned: the stored value, or undefined when it is not
 * one (setScannerOption refuses it, sanitizeScanner falls back to the
 * default). From and to are checked one by one; a range whose from is above
 * its to is the plan's 'invalid' at Start, so a user can type either first.
 * Frequencies up to `maxHz`, the source's top.
 */
function cleanScanOption(key, value, maxHz = MAX_TUNE_HZ) {
  switch (key) {
    case 'source': return SCAN_SOURCES.includes(value) ? value : undefined;
    case 'fromHz':
    case 'toHz': return isTunableHz(value, maxHz) ? Math.round(value) : undefined;
    case 'stepHz': return STEP_OPTIONS_HZ.includes(value) ? value : undefined;
    case 'group':
      if (value === null) return null;
      return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 40) : undefined;
    case 'list': {
      // The tab's own edit: all of it valid, or none of it taken.
      if (!Array.isArray(value) || value.length > MAX_SCAN_CHANNELS) return undefined;
      const list = value.map(entry => cleanScanListEntry(entry, maxHz));
      return list.includes(null) ? undefined : list;
    }
    case 'dwellMs': return SCAN_DWELL_OPTIONS_MS.includes(value) ? value : undefined;
    case 'resumeMs': return SCAN_RESUME_OPTIONS_MS.includes(value) ? value : undefined;
    case 'onSignal': return SCAN_ON_SIGNAL.includes(value) ? value : undefined;
    case 'threshold': return SCAN_THRESHOLDS.includes(value) ? value : undefined;
    case 'thresholdDbfs':
      return Number.isFinite(value) ? Math.max(SCAN_THRESHOLD_MIN_DBFS, Math.min(0, Math.round(value))) : undefined;
    default: return undefined;
  }
}

// A typed list's channel: a tunable frequency and, when given, a width of at
// most SCAN_MAX_BANDWIDTH_HZ (a WFM station's 200 kHz with room to spare).
const SCAN_MAX_BANDWIDTH_HZ = 500_000;
function cleanScanListEntry(entry, maxHz = MAX_TUNE_HZ) {
  if (!entry || typeof entry !== 'object' || !isTunableHz(entry.freqHz, maxHz)) return null;
  const bw = entry.bandwidthHz;
  if (bw !== undefined && bw !== null && !(Number.isFinite(bw) && bw > 0 && bw <= SCAN_MAX_BANDWIDTH_HZ)) return null;
  return { freqHz: Math.round(entry.freqHz), bandwidthHz: bw ? Math.round(bw) : null };
}

// Channel keys (scanPlan's channelKey: whole Hz as a string), each once, the
// newest MAX_SCAN_LOCKOUTS kept.
function cleanLockouts(value) {
  if (!Array.isArray(value)) return [];
  const keys = [...new Set(value.filter(key => typeof key === 'string' && /^\d{1,10}$/.test(key)))];
  return keys.slice(-MAX_SCAN_LOCKOUTS);
}

/** A stored `scanner`, shaped: each option cleaned on its own, the default where one is damaged. */
function sanitizeScanner(stored, maxHz = MAX_TUNE_HZ) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const clean = { ...DEFAULT_SCANNER };
  for (const key of Object.keys(DEFAULT_SCANNER)) {
    if (key === 'lockouts') continue;
    const value = cleanScanOption(key, s[key], maxHz);
    if (value !== undefined) clean[key] = value;
  }
  // A stored list keeps what is good in it (m4), at most MAX_SCAN_CHANNELS:
  // one damaged entry must not cost the user the rest.
  if (Array.isArray(s.list)) {
    clean.list = s.list.map(entry => cleanScanListEntry(entry, maxHz)).filter(Boolean).slice(0, MAX_SCAN_CHANNELS);
  }
  clean.lockouts = cleanLockouts(s.lockouts);
  return clean;
}

// A scan hits list as CSV (exportScanHits), through the SDR exports' cell
// rules (./csv.js: the logbook's quoting, and a formula guard on TEXT cells,
// never on the numbers).

// The decoders' stored preferences, global like the presets: the
// responsibility notice's acknowledgement (NOTICE_VERSION once read;
// the ISM "mine" list is gone, a stored one is forgotten) and the receiver's
// Maidenhead locator (4 or 6 characters, set only by the user). Runs are
// never stored.
const GRID_RE = /^[A-R]{2}[0-9]{2}([a-x]{2})?$/;

/** A locator as stored: `AA00` or `AA00aa` (letters cased the usual way), else null. */
export function normalizeGrid(grid) {
  if (typeof grid !== 'string') return null;
  const g = grid.trim();
  if (g.length !== 4 && g.length !== 6) return null;
  const clean = g.slice(0, 4).toUpperCase() + g.slice(4).toLowerCase();
  return GRID_RE.test(clean) ? clean : null;
}

export function sanitizeDecoders(stored) {
  const s = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  return {
    noticeAck: s.noticeAck === NOTICE_VERSION ? NOTICE_VERSION : 0,
    receiverGrid: normalizeGrid(s.receiverGrid),
    // The pasted (or fetched) TLE text, public orbital data, ≤ 8 KB.
    tle: sanitizeTle(s.tle),
  };
}

/** A stored `{ text, savedAt }` TLE, checked again (tleText.js); anything else null. */
function sanitizeTle(stored) {
  if (!stored || typeof stored !== 'object') return null;
  const check = checkTleText(stored.text);
  if (!check.ok) return null;
  const savedAt = typeof stored.savedAt === 'string' && Number.isFinite(Date.parse(stored.savedAt)) ? stored.savedAt : null;
  // A text fetched from CelesTrak also keeps its catalogue set and time (the 2 h rule).
  const f = stored.fetched;
  if (f && typeof f === 'object' && typeof f.set === 'string' && /^\d{1,5}(,\d{1,5}){0,7}$/.test(f.set) && typeof f.at === 'string' && Number.isFinite(Date.parse(f.at))) {
    return { text: check.text, savedAt, fetched: { set: f.set, at: f.at } };
  }
  return { text: check.text, savedAt };
}

/** `time_utc,frequency_hz,frequency_mhz,level_dbfs,name`, one row per hit, CRLF lines. */
export function scanHitsCsv(hits) {
  const rows = (Array.isArray(hits) ? hits : []).map(hit => [
    csvText(hit.at),
    String(Math.round(hit.freqHz)),
    (hit.freqHz / 1e6).toFixed(6),
    String(hit.dbfs),
    csvText(hit.label ?? ''),
  ].join(','));
  return ['time_utc,frequency_hz,frequency_mhz,level_dbfs,name', ...rows].join('\r\n');
}

const DEFAULT_SETTINGS = Object.freeze({
  // The stick's hardware keys first, in their old order (the stored JSON
  // keeps its shape): sample rate, gain mode and value, stage gains, HF
  // mode, ppm, tuner width, the measured filter table, RTL AGC, offset
  // tuning, the bias-T "don't ask again" (sources/rtlsdr/rtlsdrSettings.js,
  // which documents each). The rest is the session's own.
  ...HARDWARE_DEFAULTS,
  converterOffsetMhz: 0,
  dcRemove: true,
  iqCorrect: true,
  swapIQ: false,
  decimation: 1,
  fftSize: 8192,
  // Display section: spectrum engine prefs
  // plus the waterfall/scale/overlay rows. dbTop/dbBottom are the MANUAL
  // fields; auto/once resolve through effectiveDbRange().
  fftWindow: 'blackman-harris',
  averaging: 0.3,
  frameRate: 30,
  lowCpu: false,
  peakHold: true,
  minHold: false,
  dbMode: 'auto',
  dbTop: -40,
  dbBottom: -112,
  heldDbTop: -40,
  heldDbBottom: -112,
  dbmOffset: 0,
  colourMap: 'ionosphere',
  waterfallRows: 25,
  timestamps: true,
  spectrumHeightPct: SPECTRUM_HEIGHT_DEFAULT_PCT,
  bandPlan: true,
  region: 'region1',
  bookmarksOnSpectrum: true,
  grid: true,
  showMarkers: false,
  // Recording section: capture mode,
  // containers, the name template, the squelch gate, the stop timer and the
  // scheduled entries. Persisted prefs, like the
  // Display rows.
  recordMode: 'audio',
  audioFormat: 'wav16',
  iqFormat: 'wav-u8',
  nameTemplate: '{freq}_{mode}_{utc}',
  squelchGate: true,
  stopAfterMin: 0,
  schedule: Object.freeze([]),
  volume: 60,
  // Master bus (Audio section): output device ('default' = system), filter
  // preset, tone shelves, background play (Media Session) and Wake Lock.
  outputDeviceId: 'default',
  audioFilter: 'voice',
  bassDb: 0,
  trebleDb: 2,
  backgroundPlay: true,
  screenAwake: false,
  // "Always re-centre without asking" (the outside-capture alertdialog).
  autoRecentre: false,
  // The Scanner tab (sanitizeScanner): its plan, timing, threshold
  // and lockouts. Replaced, never mutated (the default is shared).
  scanner: DEFAULT_SCANNER,
});

// The keys loadProfile hands to the RTL rules instead of copying them.
const HARDWARE_SET = new Set(HARDWARE_KEYS);

const VFO_ID_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function loadJson(key, fallback) {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: the session still runs, nothing persists.
  }
}

// A stored profile's VFO list (letters A… in order) and its active VFO; the
// factory VFO A when it has none.
function profileVfos(stored) {
  let vfos;
  let activeVfoId;
  const storedVfos = Array.isArray(stored?.vfos) ? stored.vfos : null;
  if (storedVfos && storedVfos.length > 0) {
    vfos = storedVfos
      .filter(v => v && Number.isFinite(v.freqHz) && isVfoMode(v.mode))
      .map((v, i) => ({
        id: VFO_ID_LETTERS[i] ?? `V${i + 1}`,
        freqHz: v.freqHz,
        mode: v.mode,
        bandwidth: v.bandwidth ?? defaultBandwidthFor(v.mode),
        stepHz: STEP_OPTIONS_HZ.includes(v.stepHz) ? v.stepHz : DEFAULT_STEP_HZ,
        muted: v.muted ?? false,
        ...sanitizeVfoExtra(v),
      }));
    if (stored.activeVfoId && vfos.some(v => v.id === stored.activeVfoId)) {
      activeVfoId = stored.activeVfoId;
    } else {
      activeVfoId = vfos[0].id;
    }
  } else {
    vfos = DEFAULT_VFOS.map(v => ({ ...v }));
    activeVfoId = 'A';
  }
  return { vfos, activeVfoId };
}

// What a file session opens with (openIqFile): the probe's facts, each one
// the dialog gave instead (a typed centre, a typed rate, a raw file's
// datatype) winning; null when the rate, centre or datatype is not usable
// (48 kS/s … 3.2 MS/s).
function fileChoices(probe, { centreHz = null, sampleRate = null, sampleFormat = null } = {}) {
  if (!probe || typeof probe !== 'object') return null;
  const typedCentre = typeof centreHz === 'number' && Number.isFinite(centreHz);
  const rate = typeof sampleRate === 'number' && Number.isFinite(sampleRate) ? sampleRate : probe.sampleRate;
  const centre = typedCentre ? centreHz : probe.centreHz;
  const format = FILE_SAMPLE_FORMATS.includes(sampleFormat) ? sampleFormat : probe.sampleFormat;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < IQFILE_MIN_RATE || rate > IQFILE_MAX_RATE) return null;
  if (typeof centre !== 'number' || !Number.isFinite(centre) || centre < 0) return null;
  if (!FILE_SAMPLE_FORMATS.includes(format)) return null;
  return {
    sampleRate: Math.round(rate),
    centreHz: Math.round(centre),
    sampleFormat: format,
    // A typed centre is the user's, no longer a guess.
    centreApprox: typedCentre ? false : probe.centreApprox === true,
    startedAt: typeof probe.startedAt === 'string' ? probe.startedAt : null,
  };
}

// A file session's identity (memory only): the data file's name and
// what the session plays.
function fileDeviceInfo(probe, file) {
  const bytes = Number.isFinite(probe.data?.bytes) ? probe.data.bytes : probe.sizeBytes;
  const frames = Number.isFinite(probe.frames) && probe.sampleFormat === file.sampleFormat
    ? probe.frames
    : Math.floor((Number.isFinite(bytes) ? bytes : 0) / bytesPerSample(file.sampleFormat));
  return {
    driverId: IQFILE_DRIVER_ID,
    label: typeof probe.name === 'string' && probe.name !== '' ? probe.name : 'IQ file',
    file: {
      container: probe.container ?? 'raw',
      sampleFormat: file.sampleFormat,
      sampleRate: file.sampleRate,
      centreHz: file.centreHz,
      centreApprox: file.centreApprox,
      startedAt: file.startedAt,
      durationSec: frames / file.sampleRate,
      sizeBytes: Number.isFinite(probe.sizeBytes) ? probe.sizeBytes : bytes ?? 0,
    },
  };
}

class SdrService {
  constructor() {
    this.status = SDR_STATUS.IDLE;
    this.error = null;
    // What the 30 MHz auto-switch changed, to put back on the way up
    // (hfAutoCrossing): the HF path it set, and per VFO the mode and width
    // it replaced. Memory only, forgotten with the profile.
    this.hfAuto = { path: null, modes: new Map() };
    // The driver of the source (its catalog entry, sources/catalog.js) and
    // the running source itself. `radio` keeps its name:
    // the service tests assign it; `source` is its alias for new code.
    this.driver = DEFAULT_DRIVER;
    this.radio = null;
    this.deviceInfo = null;
    // What the reports and analytics may know about the attempt, ids only:
    // { kind: 'usb'|'file', driverId, vendorId, productId, tuner }. Never the
    // serial number, the product string or a file name (sdrFacts.js picks).
    this.attemptFacts = { kind: null };
    this.pendingDevice = null;
    this.basicMode = false;
    this.captureCenterHz = 0;
    this.vfos = DEFAULT_VFOS.map(v => ({ ...v }));
    this.activeVfoId = 'A';
    this.settings = { ...DEFAULT_SETTINGS };
    // Source settings with a stick write in flight (writeSetting): key →
    // { base, pending, seq, profileKey }, `base` being the value to go back
    // to when the stick refuses, `seq` the newest call's number.
    this.settingWrites = new Map();
    // The spectrum engine's live auto-range measurement (Display → dB
    // range). Session-only: loadProfile never restores it.
    this.measuredDbRange = null;
    // The recording folder handle (File System Access, Chromium-only).
    // Session-only too: a handle cannot survive a reload, and a persisted
    // name without one would lie about where files go.
    this.recordingFolder = null;
    this.channels = new Map();
    this.decimator = null;
    // The factor `decimator` runs at (rebuildDecimator), null with no chain
    // built yet: effectiveRate() follows it, not the setting.
    this.chainDecimation = null;
    this.corrector = new CaptureCorrector({
      sampleRate: this.settings.sampleRate,
      dcRemove: this.settings.dcRemove,
      iqCorrect: this.settings.iqCorrect,
      swapIQ: this.settings.swapIQ,
    });
    this.audioCtx = null;
    this.workletNode = null;
    this.masterGain = null;
    this.master = new MasterChain({
      sampleRate: VFO_AUDIO_RATE,
      filter: this.settings.audioFilter,
      bassDb: this.settings.bassDb,
      trebleDb: this.settings.trebleDb,
    });
    this.mixL = new Float32Array(0);
    this.mixR = new Float32Array(0);
    // An audio capture's silence while nothing is audible (handleSamples),
    // and the fraction of a frame the last block left over.
    this.silence = new Float32Array(0);
    this.silenceCarry = 0;
    // The fraction of a frame of decoder audio the last block left over.
    this.decoderAudioCarry = 0;
    this.lastLevelsAt = 0;
    // Audio mini-spectrum: a 512-sample history of the post-master mono
    // sum, FFT'd at ~20 fps into 24 log bars for the Audio canvas.
    this.specHist = new Float32Array(AUDIO_SPECTRUM_FFT);
    this.specFft = FFT.ofLength(AUDIO_SPECTRUM_FFT);
    this.specReal = new Float32Array(AUDIO_SPECTRUM_FFT);
    this.specImag = new Float32Array(AUDIO_SPECTRUM_FFT);
    this.specWindow = new Float32Array(AUDIO_SPECTRUM_FFT);
    for (let i = 0; i < AUDIO_SPECTRUM_FFT; i++) this.specWindow[i] = hann(i, AUDIO_SPECTRUM_FFT);
    this.specPeak = 1e-6;
    this.lastSpectrumAt = 0;
    // Media Session + Wake Lock (Audio switches; all browser-guarded).
    this.mediaTitle = null;
    // The page's language, for the one text the service writes itself (the
    // media title): SdrSessionHost passes it in (setUiLocale), so the engine
    // never imports next-intl. English until it does.
    this.uiLocale = 'en';
    this.wakeSentinel = null;
    this.wakePending = null;
    this.wakeListening = false;
    // Per-stick settings profiles:
    // { sticks: { [vendorId:productId:serial]: profile } }.
    // State starts at factory defaults; a stick's profile loads on connect.
    this.profiles = loadJson(config.sdr.settingsStorageKey, { sticks: {} });
    if (!this.profiles.sticks) this.profiles.sticks = {};
    this.profileKey = null;
    // The stick whose profile was loaded last, kept across a Disconnect
    // (profileKey goes null then, the VFO list stays that stick's): the
    // Undo of a removed VFO is checked against it (reinsertVfo).
    this.lastProfileKey = null;
    // Bookmarks ride the same file but outside the per-stick profiles (a
    // bookmark is a frequency, not a stick's property).
    this.bookmarks = sanitizeBookmarks(this.profiles.bookmarks);
    // The recent frequencies too (global for the same reason). A
    // stored list is replaced by its sanitised copy, so the next write of
    // the key (a profile change) does not carry the damage back.
    this.recentTunes = sanitizeRecentTunes(this.profiles.recentTunes);
    if (this.profiles.recentTunes !== undefined) this.profiles.recentTunes = this.recentTunes;
    // The saved presets, global too: a named set of settings is
    // the user's, not a stick's. Sanitised field by field, and the stored
    // list replaced by the clean copy, as above.
    this.presets = sanitizePresets(this.profiles.presets);
    if (this.profiles.presets !== undefined) this.profiles.presets = this.presets;
    // The decoders' preferences, global too, sanitised the same way.
    this.decoderPrefs = sanitizeDecoders(this.profiles.decoders);
    if (this.profiles.decoders !== undefined) this.profiles.decoders = this.decoderPrefs;
    // Measurement markers + channel-power probes (session state: they mark
    // the live capture, not a stored frequency). `armed` is the pending
    // placement the Display buttons requested ('marker' | 'power' | null).
    this.markers = [];
    this.armed = null;
    // The spectrum view (session state): full capture until the user zooms.
    this.view = { widthHz: this.settings.sampleRate, centerHz: this.captureCenterHz };
    // The display spectrum (Display prefs; the canvases read sdrSpectrum).
    this.spectrum = new SpectrumAnalyzer({
      fftSize: this.settings.fftSize,
      window: this.settings.fftWindow,
      averaging: this.settings.averaging,
    });
    this.lastDisplaySpectrumAt = 0;
    this.lastMeasuredAt = 0;
    // The Output bar's live state (session-only: no decoder output or
    // recording survives a reload). `rds` is the active VFO's decode or
    // null; `recordings` lists finished and in-progress captures;
    // `recordingEngine` owns capture, playback and file bytes.
    this.rds = null;
    // One decoder for the active VFO (it allocates nothing until fed), and
    // what it last decoded for: { vfoId, freqHz, mode, region, inside }. A
    // change of VFO, frequency, mode or capture clears the station
    // (trackRds).
    this.rdsDecoder = new RdsDecoder({ onChange: rds => this.onRdsDecode(rds) });
    this.rdsTrack = null;
    // The decoder runs (src/sdr/decoders/): none until the user starts
    // one; while none runs handleSamples calls nothing of it. Its
    // output goes out on its own events, never through sdrSettings.
    this.decoderHost = new DecoderHost({
      emit: (event, payload) => {
        // The stall watchdog goes with the last run, whichever way it ended.
        if (event === 'sdrDecoders' && payload.length === 0) this.disarmDecoderStall();
        eventBus.emit(event, payload);
      },
      wallNow: () => this.fileClockMs() ?? Date.now(),
    });
    this.decoderPassbands = new Map();
    this.syncingPassbands = false;
    this.decoderList = null;
    this.decoderStallTimer = null;
    this.decoderLastBlockAt = 0;
    // False while the active WFM VFO's composite rate is below what the
    // 57 kHz subcarrier needs (a narrow capture: 960 kS/s ÷ 8, say); the
    // RDS tab then says so instead of listening forever.
    this.rdsSupported = true;
    this.recordings = [];
    this.recordingEngine = new RecordingEngine({
      now: () => performance.now(),
      addEntry: ({ fileName, format, kind }) => {
        // A start whose files were still opening when its stream ended (a
        // loss, a disconnect) never goes live: the throw makes the engine
        // abandon it (no row, its files removed), so no REC shows over a
        // dead stream and the lost banner's "saved" stays true.
        if (this.recordingEpoch !== this.streamEpoch) throw new Error('The stream ended while the files opened');
        return this.addRecording({ fileName, format, kind });
      },
      progressEntry: (id, tick) => this.updateRecordingProgress(id, tick),
      finishEntry: (id, final) => this.finishRecording(id, final),
      // Stopped, its file still being finished: the row stays 'active'
      // (no new capture starts over it) and says "Saving…".
      setSaving: id => this.patchRecording(id, { saving: true }),
      setPaused: (id, paused) => this.setRecordingPaused(id, paused),
      setPlaying: (id, playing) => this.setRecordingPlaying(id, playing),
      getFolder: () => this.recordingFolder,
      getSampleRate: () => this.radio?.getSampleRate() ?? this.settings.sampleRate,
      getAudioRate: () => VFO_AUDIO_RATE,
      getCenterHz: () => this.captureCenterHz,
      isSquelchOpen: () => {
        const vfo = this.getActiveVfo();
        // Outside the capture, or while a hopping scan sweeps, the
        // channel is not demodulated, so its gate holds whatever it last
        // was: silent means shut, and a gated capture shows paused.
        if (!vfo || this.hoppingSweep() || !this.isVfoInCapture(vfo.id)) return false;
        return this.channels.get(vfo.id)?.isSquelchOpen() ?? false;
      },
      downloadBlob: (blob, fileName) => this.downloadBlob(blob, fileName),
      createAudio: url => new Audio(url),
      createUrl: blob => URL.createObjectURL(blob),
      revokeUrl: url => URL.revokeObjectURL(url),
      onAutoStop: reason => eventBus.emit('sdrRecordingAutoStopped', reason),
      onScheduleFire: entry => this.fireScheduleEntry(entry),
      onScheduleExpired: entry => this.expireScheduleEntry(entry),
      // A finished audio row that will not play (the element refused it):
      // the Recordings row says so.
      onPlayError: reason => eventBus.emit('sdrRecordingPlayError', reason),
    });
    // The USB throughput sweep (one at a time; the dialog cancels it by
    // closing).
    this.usbTestRunning = false;
    this.usbTestCancel = false;
    // "Measure tuner filter": { kind, cancel, done, reapplying } while it
    // owns the stick (exclusive mode, runTunerFilterMeasurement), the
    // capture centre a tune asked for meanwhile, and the tuner's verdict on
    // the stored table since the last connect (null: not judged yet).
    this.exclusive = null;
    this.pendingRecenterHz = null;
    this.tunerFilterInfo = null;
    this.filterSummaryCache = null;
    this.filterOptionsCache = null;
    // The stream-loss clean-up in flight (connect waits for it), a loss
    // the radio reported while connect was still awaiting, and the connect
    // in flight (a second call gets the same promise).
    this.streamLoss = null;
    this.connectLoss = null;
    this.connecting = null;
    // The stream's generation (a loss or a teardown ends one) and the one
    // the last recording start began in: a start still opening its files
    // when its stream ends is abandoned (the engine's addEntry dep).
    this.streamEpoch = 0;
    this.recordingEpoch = 0;
    // The lost banner's Reconnect in flight (reconnectLost: a second press
    // gets the same one) and the Record toggle in flight (toggleRecording).
    this.lostReconnect = null;
    this.recordToggle = null;
    // A scene being applied (applyScene: a second one is 'busy', or two
    // rollbacks would undo each other's steps).
    this.sceneApplying = false;
    // The scanner (the engine is src/sdr/scan/). It allocates
    // nothing until a scan starts. `scanRun` is the running scan's own state
    // (null when none runs): the scan VFO, the plan's span, whether it hops,
    // the centre it found, a hold's moves to undo. `scan`, `scanStatus`,
    // `scanHits` and `activity` are what the hooks read (useScan.js): each is
    // replaced on publish, never edited.
    this.scanEngine = new ScanEngine({
      hop: centreHz => this.scanHop(centreHz),
      onHold: channel => this.onScanHold(channel),
      onRelease: () => this.onScanRelease(),
      onState: snapshot => this.onScanState(snapshot),
      onHits: hits => this.onScanHits(hits),
      onActivity: activity => this.onScanActivity(activity),
      // The stream a hop discards: the driver's figure (the RTL one before
      // any stick connects, the only driver there is).
      retuneSettleMs: this.driver.staticCapabilities.retuneSettleMs,
    });
    this.scanRun = null;
    // The scan's hold on the source's IF loop, sent on a change only.
    this.scanGainHeld = false;
    this.scanGainRadio = null;
    this.scanStarting = null;
    // A stopped scan's tail (endScanRun), kept while it runs (`scanTail`),
    // and the last hop still waiting on the stick (scanHop): no new scan
    // and no move of the capture starts over them.
    this.scanEnding = null;
    this.scanTail = null;
    this.pendingScanHop = null;
    this.scan = SCAN_IDLE;
    this.scanStatus = SCAN_STATUS_IDLE;
    this.scanHits = NO_SCAN_HITS;
    this.activity = NO_ACTIVITY;
    this.levelBwCache = new Map();
    // The last live meter entries (handleSamples), what a hopping sweep freezes.
    this.lastLevels = null;
    // VFOs the last block found outside the capture (handleSamples): their
    // meter snaps once when the capture has them again.
    this.outsideVfos = new Set();
    // The debounced profile write (persistSettings).
    this.saveTimer = null;
    // Stream health (pollHealth): the 500 ms poll, the 2 s byte window
    // and the drop-counter state machine.
    this.healthTimer = null;
    this.lastHealth = null;
    // A reason the stream is not judged: a rate change in flight (the USB
    // sweep has usbTestRunning). A file counts no transfers, so it is never
    // judged at all (getStats() is null).
    this.rateChangeHold = false;
    this.resetHealth(0);
    // A disconnect while a connect is pending (connect checks it before
    // going live).
    this.connectCancelled = false;
    // The IQ file session: the opened file's facts and its
    // transport's discontinuity count (null with a stick or nothing), the
    // open in flight, the 4 Hz position clock, the last structural
    // playback state published ('sdrPlayback' only on a change), and a
    // count that names each file session's VFO list (reinsertVfo).
    this.file = null;
    this.fileOpening = null;
    this.playbackClock = null;
    this.lastPlaybackKey = 'null';
    this.fileSessionSeq = 0;
    this.mediaFileHandlers = false;
    // A tab back from the background (or a machine back from sleep):
    // re-read the clock now rather than when the next chunked schedule
    // timer happens to wake, so a start that fell inside the sleep is
    // not late by up to a timer chunk.
    // Going to the background is also the last moment a mobile browser
    // promises: the pending profile write goes out then.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flushSettings();
        else if (this.settings.schedule.length > 0) this.rearmSchedule();
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.flushSettings());
    }
  }

  /**
   * What the open device is (the strip, the panels, Reconnect read it):
   * every identity carries the id of the driver it came through
   * (`driverId`; memory only, never stored), stamped here so each
   * path that sets it (connect's pre-start and post-start identity, the
   * file session) says it without repeating it.
   */
  get deviceInfo() {
    return this.currentDeviceInfo ?? null;
  }

  set deviceInfo(info) {
    this.currentDeviceInfo = info && typeof info === 'object' && info.driverId === undefined
      ? { ...info, driverId: this.driver.id }
      : info;
  }

  // --- support + paired sticks -------------------------------------------

  static isSupported() {
    return isSdrSupported();
  }

  /**
   * Devices the browser already granted, with our stored labels merged in,
   * each with the driver that claims it (`driverId`, by vid:pid through the
   * catalog). A granted USB device no driver claims (another page's
   * grant to this origin) is not listed: there is nothing to open it with.
   * The driver is derived here, never stored.
   */
  async getPairedDevices() {
    if (!SdrService.isSupported()) return [];
    const granted = await navigator.usb.getDevices();
    const stored = loadJson(config.sdr.pairedStorageKey, { sticks: [] }).sticks ?? [];
    const byKey = new Map(stored.map(s => [pairedKey(s), s]));
    const rows = [];
    for (const device of granted) {
      const driver = driverForUsb(device);
      if (!driver) continue;
      const key = pairedKey(device);
      const known = byKey.get(key);
      rows.push({
        key,
        vendorId: device.vendorId,
        productId: device.productId,
        serialNumber: device.serialNumber ?? null,
        label: device.productName || known?.label || driver.staticCapabilities.label,
        tuner: known?.tuner ?? null,
        lastUsed: known?.lastUsed ?? null,
        pluggedIn: true,
        device,
        driverId: driver.id,
      });
    }
    return rows;
  }

  /**
   * Stored devices that are NOT currently granted (the "not plugged in"
   * rows), each with its driver; a stored row no driver claims is left out
   * (and left in storage as it is).
   */
  /**
   * The sample rate a stick's stored profile holds (null for a stick never
   * connected, or a rate the source does not offer): what the connect card
   * preselects, so a known stick is not silently moved to the default.
   */
  storedSampleRate(entry) {
    // A legacy profile's old factory 2.4 MS/s reads as today's default
    // (migrateLegacyRate), as loadProfile will open it.
    const rate = migrateLegacyRate(this.profiles.sticks?.[pairedKey(entry)])?.sampleRate;
    return config.sdr.sampleRates.find(r => Math.abs(r - rate) < 1) ?? null;
  }

  getRememberedDevices(pluggedKeys) {
    const stored = loadJson(config.sdr.pairedStorageKey, { sticks: [] }).sticks ?? [];
    const rows = [];
    for (const entry of stored) {
      const driver = driverForUsb(entry);
      if (!driver || pluggedKeys.has(pairedKey(entry))) continue;
      rows.push({ ...entry, pluggedIn: false, device: null, driverId: driver.id });
    }
    return rows;
  }

  // --- lifecycle ----------------------------------------------------------

  /**
   * Connect and start streaming. Resolves the USBDevice here (not inside
   * Radio.start) so a paired stick opens WITHOUT the browser picker, and a
   * picker cancel returns to idle instead of surfacing as an error.
   * @param {USBDevice|null} usbDevice a granted stick, null to prompt, or
   *   the string 'pending' to reuse the device a failed attempt already
   *   resolved (the "Continue with basic mode" path never re-prompts).
   * @param {Object} options { basicMode } — open an unrecognised tuner for
   *   spectrum + recording without tuning or gain; { sampleRate } — the rate
   *   the connect card chose, applied over the stick's stored
   *   profile when the source offers it, ignored otherwise.
   */
  connect(usbDevice = null, options = {}) {
    // Single flight: a second press, a Reconnect or a scheduled path while
    // one connect is pending gets that connect, never a second radio.
    if (this.connecting) return this.connecting;
    // A running stick is the receiver asked for; a running file is not
    // (a stick connect closes the file, as connectOnce tears down any source).
    if (this.status === SDR_STATUS.RUNNING && !this.isFileSession()) return Promise.resolve(true);
    this.connecting = this.connectOnce(usbDevice, options).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  async connectOnce(usbDevice, { basicMode = false, sampleRate = null }) {
    this.attemptFacts = { kind: 'usb' };
    if (!SdrService.isSupported()) {
      this.setStatus(SDR_STATUS.ERROR, { code: 'no-usb' });
      return false;
    }
    // From a lost stream (or anything a radio is left over from): tear the
    // dead chain down first, so nothing of the old session survives into
    // the new one.
    const stale = this.status === SDR_STATUS.ERROR || Boolean(this.radio);
    // A stream that dies while connect still awaits (gains, the decimator,
    // the audio worklet) lands here; connect checks it before going live.
    this.connectLoss = null;
    this.connectCancelled = false;
    let lostAfterStart = false;
    // Whether radio.start() resolved: only a failure after it is a stream
    // that died. A failing start dispatches 'error' before it throws (that
    // error lands in connectLoss too), and it is the open/claim failure the
    // WinUSB and busy-device advice is for.
    let started = false;
    // STARTING at once, before any wait: the card shows progress and its
    // buttons stay disabled while a lost stream still finalises.
    this.setStatus(SDR_STATUS.STARTING, null);
    // A loss still finalising its files finishes first: its clean-up must
    // not land in the middle of the new session (and its own failure is
    // not this connect's).
    if (this.streamLoss) await this.streamLoss.catch(() => {});
    if (stale || this.radio) await this.teardownRadio();
    try {
      // The picker, when no device was handed in: with one USB driver in the
      // catalog it is that driver's own (RTL2832U.requestDevice, which the
      // service tests mock); a second USB driver brings one picker over the
      // catalog's usbFilters(). Its load() is the first time
      // the driver's code is fetched.
      const pickerDriver = DEFAULT_DRIVER;
      const picker = await pickerDriver.load();
      const target = (usbDevice === 'pending' ? this.pendingDevice : usbDevice) ?? await picker.requestDevice();
      this.pendingDevice = target;
      // The driver of the device picked, by vid:pid. One that no driver
      // claims opens as an RTL stick, as every device did before the
      // catalog.
      const driver = driverForUsb(target) ?? DEFAULT_DRIVER;
      const { createSource } = driver === pickerDriver ? picker : await driver.load();
      this.driver = driver;
      this.attemptFacts = { kind: 'usb', driverId: driver.id, vendorId: target.vendorId, productId: target.productId };
      this.loadProfile(target);
      // The connect card's rate choice wins over the stored profile, but
      // only a rate the source offers (config.sdr.sampleRates).
      const chosen = config.sdr.sampleRates.find(rate => Math.abs(rate - sampleRate) < 1);
      if (chosen !== undefined) this.settings.sampleRate = chosen;
      // The stick's own receiver, said at once (controller item 10): a
      // returning user's saved VFOs replaced the list, and without this the
      // VFO bar kept showing the one it had while all of them played.
      this.emitVfos();
      // Pre-start identity (tuner unknown yet), so the strip and the media
      // title can name the stick while it opens; describeDevice() replaces
      // it with the full info, tuner included, after start. Set before the
      // settings go out: their capabilities are built from it, and through
      // STARTING (~650 ms, a Reconnect too) the panels must already see
      // this stick (a SMArTee's hard-wired bias-T, its label).
      this.deviceInfo = preStartDeviceInfo(target);
      eventBus.emit('sdrSettings', this.snapshotSettings());
      const active = this.getActiveVfo();
      // The tuner is not known before start, so the V4 choices below go by
      // what the driver reads from the USB strings (catalog preStart);
      // deviceInfo carries the tuner from describeDevice.
      const v4 = driver.preStart?.(target)?.v4 === true;
      // The capture follows the active VFO a quarter of the rate off DC
      // (connect is a follow too, m10), at the rate the
      // channels will see (decimation included). A centre the stored HF
      // path cannot reach (HF off below the 24 MHz floor) would fail the
      // start: begin at the lowest one it reaches; the VFO keeps its
      // frequency and shows as outside the capture.
      const reachable = this.canCentreOn(active.freqHz, v4);
      const centreHz = reachable
        ? this.followCentreFor(active.freqHz, {
          rateHz: this.settings.sampleRate / Math.max(1, this.settings.decimation),
          v4,
          fromHz: 0,
        })
        : this.lowestCentreHz();
      // The source, stopped: the rate, the centre and the composite gain go
      // in here; the device picked and its stored HF path let it choose the
      // HF branch itself (RtlSdrSource).
      const radio = createSource({
        sampleRate: this.settings.sampleRate,
        frequency: this.stickHzFor(centreHz),
        gain: this.settings.gainMode === 'auto' ? null : this.settings.gain,
        fftSize: this.settings.fftSize,
        device: target,
        hfMode: this.settings.hfMode,
      });
      this.radio = radio;
      // The engine's own FFT stays off: the display spectrum is the
      // service's analyser (tapDisplaySpectrum), so the radio computing a
      // second one per block was CPU for nothing. Before start: not one
      // frame of it is computed.
      radio.setSpectrumEnabled(false);
      // The profile's receiver settings (for an RTL stick: ppm, RTL AGC, the
      // HF path and the tuner bandwidth): stored by the source now, applied
      // by its start before the rate and the first tune.
      await this.applyReceiverSettings(radio, { centreHz, v4 });
      // Bias-T always starts OFF (never persisted): the dialog asks every time.
      // Only THIS radio's events, and only while it is the service's: a
      // dead radio's late samples must never feed a later session.
      radio.addEventListener('radio', event => {
        if (this.radio === radio) this.handleRadioEvent(event.detail);
      });
      await radio.start(target, { basicMode });
      started = true;
      this.captureCenterHz = Math.max(0, Math.round(centreHz));
      this.resetView();
      // What the open found: basic mode holds only when no tuner was, and
      // the identity now names the tuner (the source's describeDevice).
      this.basicMode = radio.capabilities.basicMode;
      this.settings.sampleRate = radio.getSampleRate();
      this.deviceInfo = radio.deviceInfo;
      this.attemptFacts = { ...this.attemptFacts, tuner: this.deviceInfo?.tuner ?? null };
      if (this.settings.gainMode === 'manual') {
        // Composite gain went in through the constructor; the stored stage
        // gains (identical when the composite slider was last) re-apply any
        // Advanced-gain tweaks on top, in the source's stage order.
        const stages = this.settings.stageGain;
        for (const { id } of radio.capabilities.gain.stages) await radio.setStageGain(id, stages[id]);
      }
      // The stick's measured IF filter, judged by the tuner now that its
      // calibration code is known (a stored manual width met no table at
      // start and ran on the default filter until here).
      await this.applyStoredFilterTable(radio);
      await this.rebuildDecimator();
      this.rebuildChannels();
      await this.ensureAudio();
      this.recordPaired(target);
      this.pendingDevice = null;
      // Never RUNNING over a dead stream: an error or a stop the radio
      // reported after start resolved ends this connect as a failure.
      if (this.connectLoss || radio.isRunning?.() === false) {
        // The stick opened and streamed: this is a lost stream, not a
        // driver problem, so no Zadig / busy-device advice.
        lostAfterStart = true;
        throw this.connectLoss ?? Object.assign(new Error('The stream stopped while connecting'), { type: 'UsbTransferError' });
      }
      // Disconnected while this was pending (Disconnect, or the family
      // switched back to ATS): release the stick instead of going live.
      if (this.connectCancelled) throw Object.assign(new Error('Connect cancelled'), { type: 'Cancelled' });
      this.setStatus(SDR_STATUS.RUNNING, null);
      this.startHealthMonitor();
      this.setupMediaSession();
      eventBus.emit('sdrSettings', this.snapshotSettings());
      // Started below the floor the stored HF path reaches: say where the
      // capture is (the workspace toasts it).
      if (!reachable) eventBus.emit('sdrHfRecentred', { centerHz: centreHz });
      // An entry whose window opened while the stick was starting waited
      // (fireScheduleEntry); now it records.
      this.rearmSchedule();
      return true;
    } catch (e) {
      await this.teardownRadio();
      // A picker cancel (or a prompt-less open that found nothing granted)
      // is a no-op, not an error state: back to idle, silently. The
      // pending device is kept only for the basic-mode retry path.
      if (e?.type === 'NoDeviceSelected' || e?.name === 'NotFoundError' || e?.type === 'Cancelled') {
        this.pendingDevice = null;
        this.setStatus(SDR_STATUS.IDLE, null);
      } else {
        // Driver advice only for a stick that never started (open, claim,
        // init). Once start resolved, a loss is a stream that died, whatever
        // threw last: the plain transfer error, no WinUSB / busy hint.
        this.setStatus(SDR_STATUS.ERROR, this.connectError(e, { duringConnect: !started && !lostAfterStart }));
      }
      // A waiting entry now reports itself missed (no stick runs).
      this.rearmSchedule();
      return false;
    }
  }

  /**
   * The device a failed attempt resolved (`pendingDevice`, what connect's
   * 'pending' reuses), as the browser holds it NOW: the very object while
   * the browser still lists it; after a replug or a driver swap (Zadig
   * re-enumerates the stick) Chromium hands out a new USBDevice and the old
   * one only throws NotFoundError at open(), wrapped as a transfer error,
   * which on Windows reads as the WinUSB advice again even when the fix
   * worked. Then the granted device with the same vid:pid:serial
   * (findLostStick: a serial-less stick only when exactly one such is
   * granted). Null when there is none, or nothing is pending: connect(null)
   * then opens the picker, as the driver help says. The error banner's "Try
   * again" and "Continue with basic mode" call it right before connect.
   * Outside connectOnce on purpose (byte-locked with its call log). One
   * getDevices() call: fast, so a picker that may follow still has the
   * click's transient activation. Never rejects.
   */
  async resolvePendingDevice() {
    const pending = this.pendingDevice;
    if (!pending || !SdrService.isSupported()) return null;
    let granted;
    try {
      granted = await navigator.usb.getDevices();
    } catch {
      return null;
    }
    if (granted.includes(pending)) return pending;
    return findLostStick(granted, pending) ?? null;
  }

  /**
   * The lost banner's Reconnect: open the stick that was lost again,
   * without the picker (WebUSB keeps the grant across a replug), in the
   * mode it ran in (a basic-mode stick, unknown tuner, opens in basic mode
   * again: a full open refuses it). Only from the lost state. Resolves
   * { ok: true }, or { ok: false, reason }:
   * - 'notLost': nothing is lost (idle, running, or Disconnect came
   *   first); the banner has nothing to say.
   * - 'notPlugged': the browser has no such stick granted now; the banner
   *   says "plug it back in" and stays.
   * - 'failed': the stick opened and failed; status is ERROR and its
   *   error (no longer 'lost') says why.
   * - 'cancelled': the reopen ended without a stick and without an error
   *   (Disconnect or the switch to ATS during it, or a connect this one
   *   joined whose picker was dismissed); status is IDLE.
   * - 'unsupported': the lost source is not a WebUSB device (a file, a
   *   network stream): there is nothing to find again.
   * A second press while one runs gets that one.
   */
  reconnectLost() {
    if (this.lostReconnect) return this.lostReconnect;
    if (this.status !== SDR_STATUS.ERROR || this.error?.code !== 'lost') {
      return Promise.resolve({ ok: false, reason: 'notLost' });
    }
    // Only a WebUSB device is found again by vid:pid:serial (the grant
    // survives a replug); a file or a network source has no Reconnect.
    if (this.capabilities.transport !== 'webusb') return Promise.resolve({ ok: false, reason: 'unsupported' });
    this.lostReconnect = this.reconnectLostOnce().finally(() => {
      this.lostReconnect = null;
    });
    return this.lostReconnect;
  }

  async reconnectLostOnce() {
    // The lost stick's identity, read before any wait: a connect that
    // starts meanwhile replaces deviceInfo with the stick it opens.
    const lost = this.deviceInfo;
    // The lost stream's files finalise first (connect would wait too; the
    // device list is read after, when a replug has had its moment).
    if (this.streamLoss) await this.streamLoss.catch(() => {});
    let granted = [];
    try {
      granted = await this.getPairedDevices();
    } catch {
      // No device list: the same as no stick.
    }
    // Disconnect, or another way in (the connect card, the strip), while
    // this looked: that one decides, never a second open behind it.
    if (this.connecting) return this.reconnectOutcome(await this.connecting);
    if (this.status !== SDR_STATUS.ERROR || this.error?.code !== 'lost') return { ok: false, reason: 'notLost' };
    const target = lost && findLostStick(granted, lost);
    if (!target) return { ok: false, reason: 'notPlugged' };
    const ok = await this.connect(target.device, { basicMode: lost.basicMode === true });
    return this.reconnectOutcome(ok);
  }

  /** A connect's boolean, as reconnectLost reports it: a false with no error is a cancel, not a failure. */
  reconnectOutcome(ok) {
    if (ok) return { ok: true };
    return { ok: false, reason: this.status === SDR_STATUS.ERROR ? 'failed' : 'cancelled' };
  }

  async disconnect() {
    // A connect still pending ends without going live (it checks the flag
    // before RUNNING and releases the stick itself).
    if (this.connecting) {
      this.connectCancelled = true;
      await this.connecting;
    }
    if (this.status !== SDR_STATUS.RUNNING && this.status !== SDR_STATUS.ERROR) return;
    // The receiver goes away (a Reconnect does not resume the scan).
    this.stopScanFor('disconnected');
    this.setStatus(SDR_STATUS.STOPPING, this.error);
    await this.teardownRadio();
    // The stick's last changes go out before it is forgotten.
    this.flushSettings();
    this.profileKey = null;
    if (this.audioCtx && this.audioCtx.state === 'running') {
      try {
        await this.audioCtx.suspend();
      } catch {
        // Already closed under us (a language switch mid-stop).
      }
    }
    this.teardownMediaSession();
    this.setStatus(SDR_STATUS.IDLE, null);
  }

  async teardownRadio() {
    // A filter measurement ends first, with its restore (bounded: a stick
    // that stopped answering must not hold the teardown up).
    if (this.exclusive) {
      const run = this.exclusive;
      run.cancel = true;
      let timer = null;
      const outcome = await Promise.race([
        run.done.then(() => 'done'),
        new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), EXCLUSIVE_EXIT_TIMEOUT_MS); }),
      ]);
      clearTimeout(timer);
      // Still running after the bound: let go of it, so a next connect
      // starts free; its late exit touches nothing it no longer owns.
      if (outcome === 'timeout' && this.exclusive === run) {
        run.detached = true;
        this.exclusive = null;
      }
    }
    this.stopHealthMonitor();
    // A scan nothing stopped yet (the engine tore its pipe down itself):
    // the stream is gone, which says itself, so no scan toast. A hop and a
    // scan's tail still waiting on this stick wait on nothing now:
    // whatever comes next must not wait for them.
    this.stopScanFor('lost');
    this.dropScanWaits();
    // A new session starts from its own meters.
    this.lastLevels = null;
    // The stream ends here: a start still opening its files never goes live.
    this.streamEpoch++;
    // A capture outlives nothing: finalize what landed (partial files
    // stay playable) and stop any playback before the chain is gone.
    for (const id of this.recordingEngine.activeEntryIds()) {
      try { await this.recordingEngine.stop(id); } catch { /* teardown */ }
    }
    this.recordingEngine.stopPlayback();
    this.channels.clear();
    this.decimator = null;
    this.chainDecimation = null;
    this.basicMode = false;
    if (this.radio) {
      const radio = this.radio;
      this.radio = null;
      try {
        await radio.stop();
      } catch {
        // Best effort: the stick may already be unplugged.
      }
    }
    this.deviceInfo = null;
    this.captureCenterHz = 0;
    // A file session ends with its source (its transport, clock, media
    // handlers; the driver goes back to the stick's).
    this.endFileSession();
    // No stream, no decode: the RDS tab falls back to its empty state, and
    // the next session's station starts from nothing. The decoder's own
    // null for this reset is dropped (onRdsDecode): rds is null already and
    // the emit below says so once. The recordings list stays (finished
    // files are files either way).
    this.rds = null;
    this.rdsTrack = null;
    this.rdsSupported = true;
    this.rdsDecoder.reset();
    this.emitRds();
    // Every decoder run ends with the session: one run-list event.
    this.decoderHost.stopAll('disconnected');
    this.syncDecoderPassbands();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  // --- the IQ file session --------------------------------------------
  //
  // A recorded capture instead of a stick:
  // the file driver's source feeds the same chain at the
  // file's rate, the capture centre is the file's (nothing tunes: VFOs move
  // inside it), the transport (play, pause, seek, loop, speed) goes
  // through the façade below, and nothing of the session is stored
  // (the settings are an in-memory copy, profileKey stays null).

  /** A file is the open source (running, starting or lost; its identity says so). */
  isFileSession() {
    return this.driver?.transport === 'file' && this.deviceInfo !== null;
  }

  /**
   * What the chosen files are (the file driver's probeIqFile, loaded
   * through the catalog: the UI never imports the driver). `known` is the
   * recording engine's metadata for one of our own rows. Never rejects.
   */
  async probeIqFile(files, { known } = {}) {
    const driver = driverById(IQFILE_DRIVER_ID);
    if (!driver) return { ok: false, reason: 'unsupported' };
    try {
      const { probeIqFile } = await driver.load();
      return await probeIqFile(files, { known });
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
  }

  /**
   * Open a probed file as the source. Single flight with connect():
   * a second open while one runs gets that one, an open while a stick
   * connects is 'busy', and a connect() meanwhile gets this open's outcome
   * as its boolean. `choices` are what the open dialog asked for (a guessed
   * or missing centre, a missing rate, a raw file's datatype); each one
   * given wins over the probe. Resolves { ok: true } or { ok: false, reason }:
   * 'recording' (a capture records: the user stops it first), 'busy' (the
   * filter measurement, a stick connecting), 'invalid' (no usable rate,
   * centre or datatype), 'failed' (the file would not stream; status ERROR
   * says why), 'cancelled' (Disconnect or the family switch during the
   * open; status IDLE). Never rejects.
   */
  openIqFile(probe, choices = {}) {
    if (this.fileOpening) return this.fileOpening;
    if (this.connecting) return Promise.resolve({ ok: false, reason: 'busy' });
    const opening = this.openFileOnce(probe, choices).catch(() => ({ ok: false, reason: 'failed' }));
    this.fileOpening = opening.finally(() => {
      this.fileOpening = null;
    });
    this.connecting = opening.then(result => result.ok === true).finally(() => {
      this.connecting = null;
    });
    return this.fileOpening;
  }

  async openFileOnce(probe, choices) {
    // Refused before anything moves: a capture is the user's to stop (no
    // silent stop), and the filter measurement owns the stick.
    if (this.recordingEngine.active || this.recordingEngine.busy) return { ok: false, reason: 'recording' };
    if (this.exclusive) return { ok: false, reason: 'busy' };
    const file = fileChoices(probe, choices);
    const driver = driverById(IQFILE_DRIVER_ID);
    if (!file || !driver) return { ok: false, reason: 'invalid' };
    // connectOnce's discipline: STARTING at once, a finalising loss first,
    // the old session torn down, never RUNNING over a dead stream.
    const stale = this.status === SDR_STATUS.ERROR || Boolean(this.radio);
    this.connectLoss = null;
    this.connectCancelled = false;
    this.attemptFacts = { kind: 'file', driverId: IQFILE_DRIVER_ID };
    this.setStatus(SDR_STATUS.STARTING, null);
    if (this.streamLoss) await this.streamLoss.catch(() => {});
    if (stale || this.radio) {
      // A stick session ends as Disconnect ends it: the scan stops,
      // the stick is released, its last changes go out.
      this.stopScanFor('disconnected');
      await this.teardownRadio();
    }
    this.flushSettings();
    try {
      const { createSource } = await driver.load();
      if (this.connectCancelled) throw Object.assign(new Error('Open cancelled'), { type: 'Cancelled' });
      this.driver = driver;
      this.loadFileProfile(file, probe.hint ?? {});
      this.deviceInfo = fileDeviceInfo(probe, file);
      this.file = {
        name: this.deviceInfo.label,
        centreHz: file.centreHz,
        sampleRate: file.sampleRate,
        startedAtMs: Number.isFinite(Date.parse(file.startedAt)) ? Date.parse(file.startedAt) : 0,
        seekEpoch: 0,
      };
      this.emitVfos();
      eventBus.emit('sdrSettings', this.snapshotSettings());
      const source = createSource({
        probe,
        sampleRate: file.sampleRate,
        centreHz: file.centreHz,
        sampleFormat: file.sampleFormat,
      });
      this.radio = source;
      source.addEventListener('radio', event => {
        if (this.radio === source) this.handleRadioEvent(event.detail);
      });
      await source.start(probe.data?.file ?? null, {});
      this.captureCenterHz = file.centreHz;
      this.resetView();
      await this.rebuildDecimator();
      this.rebuildChannels();
      await this.ensureAudio();
      if (this.connectLoss || source.isRunning?.() === false) {
        throw this.connectLoss ?? Object.assign(new Error('The file stopped while opening'), { type: 'UsbTransferError' });
      }
      if (this.connectCancelled) throw Object.assign(new Error('Open cancelled'), { type: 'Cancelled' });
      // The source has played since start() while the chain was built (the
      // audio worklet's load can take a few hundred ms), and the chain
      // dropped those blocks (not RUNNING yet): "opening plays from 0"
      // starts over here. Its 'seek' event lands before RUNNING.
      if (source.playbackState?.().positionSec > 0) source.seek?.(0);
      this.setStatus(SDR_STATUS.RUNNING, null);
      this.startHealthMonitor();
      this.setupMediaSession();
      this.applyOutputGate();
      eventBus.emit('sdrSettings', this.snapshotSettings());
      this.emitPlayback();
      // The schedule of the copied profile: an entry due now goes through
      // the not-running path (fireScheduleEntry).
      this.rearmSchedule();
      featureUsed('iq_file');
      return { ok: true };
    } catch (e) {
      await this.teardownRadio();
      this.rearmSchedule();
      if (e?.type === 'Cancelled') {
        this.setStatus(SDR_STATUS.IDLE, null);
        return { ok: false, reason: 'cancelled' };
      }
      // A file has no driver advice: it opened or it did not.
      this.setStatus(SDR_STATUS.ERROR, this.connectError(e, { duringConnect: false }));
      return { ok: false, reason: 'failed' };
    }
  }

  /**
   * One of our own finished IQ rows as the source: the engine's files
   * and the metadata the capture started with, so no dialog asks anything.
   * The same result as openIqFile; 'failed' (with `probeReason` when the
   * probe refused) when the row has no readable files.
   */
  async openRecordingAsSource(recordingId) {
    if (this.recordingEngine.active || this.recordingEngine.busy) return { ok: false, reason: 'recording' };
    let found = null;
    try {
      found = await this.recordingEngine.finishedSource(recordingId);
    } catch {
      found = null;
    }
    if (!found || !Array.isArray(found.files) || found.files.length === 0) return { ok: false, reason: 'failed' };
    const probed = await this.probeIqFile(found.files, { known: found.known });
    if (!probed?.ok) return { ok: false, reason: 'failed', probeReason: probed?.reason ?? null };
    return this.openIqFile(probed.probe);
  }

  /**
   * The settings of a file session: a copy, in
   * memory, of the most recently used stick's profile (factory defaults
   * without one), with no hardware keys (no gain, PPM, HF path, bias-T or
   * converter offset), the file's rate and no decimation (the chain runs at
   * the file's rate). profileKey stays null, so nothing of it is written.
   * VFOs inside the file's band are kept; with none inside, VFO A goes to
   * the name hint's frequency when the band has it, else a quarter of the
   * rate above the centre (off DC), in the hint's mode or the copied
   * active VFO's.
   */
  loadFileProfile(file, hint = {}) {
    this.stopScanFor('profile');
    this.flushSettings();
    this.profileKey = null;
    // Another antenna: the hits and the activity start over, and a VFO
    // removed in another session cannot be put back into this one.
    this.fileSessionSeq += 1;
    this.lastProfileKey = `${IQFILE_DRIVER_ID}:${this.fileSessionSeq}`;
    this.scanEngine.clearHits();
    this.scanEngine.resetActivity();
    this.tunerFilterInfo = null;
    const stored = this.lastUsedStickProfile();
    const settings = this.settingsFromProfile(stored, {
      hardware: false,
      sampleFormat: file.sampleFormat,
      maxTuneHz: MAX_TUNE_HZ,
    });
    settings.sampleRate = file.sampleRate;
    settings.decimation = 1;
    settings.converterOffsetMhz = 0;
    this.settings = settings;
    this.applyProfileDsp(settings);
    const { vfos, activeVfoId } = profileVfos(stored);
    const inside = hz => Number.isFinite(hz) && Math.abs(hz - file.centreHz) <= file.sampleRate / 2;
    const kept = vfos.filter(v => inside(v.freqHz));
    if (kept.length > 0) {
      this.vfos = kept;
      this.activeVfoId = kept.some(v => v.id === activeVfoId) ? activeVfoId : kept[0].id;
    } else {
      const template = vfos.find(v => v.id === activeVfoId) ?? vfos[0];
      const mode = isVfoMode(hint?.mode) ? hint.mode : template.mode;
      const freqHz = inside(hint?.vfoHz) ? hint.vfoHz : file.centreHz + file.sampleRate / 4;
      this.vfos = [{
        ...copyVfo(template),
        id: 'A',
        freqHz: Math.max(0, Math.round(freqHz)),
        mode,
        bandwidth: mode === template.mode ? template.bandwidth : defaultBandwidthFor(mode),
      }];
      this.activeVfoId = 'A';
    }
    this.rearmSchedule();
  }

  /** The stored profile of the stick used last (the paired list's `lastUsed`, newest first on a tie), or null. */
  lastUsedStickProfile() {
    const paired = loadJson(config.sdr.pairedStorageKey, { sticks: [] }).sticks;
    let best = null;
    for (const entry of Array.isArray(paired) ? paired : []) {
      if (!entry || typeof entry !== 'object') continue;
      if (!best || String(entry.lastUsed ?? '') > String(best.lastUsed ?? '')) best = entry;
    }
    return best ? this.profiles.sticks[pairedKey(best)] ?? null : null;
  }

  /** The file's band: centre ± rate/2, whole Hz (the source's `ranges`). */
  fileBand() {
    const { centreHz, sampleRate } = this.file;
    return { fromHz: Math.max(0, Math.round(centreHz - sampleRate / 2)), toHz: Math.round(centreHz + sampleRate / 2) };
  }

  /** The tune refusal outside the recording, thrown before anything moves. */
  outsideRecording() {
    const { fromHz, toHz } = this.fileBand();
    return Object.assign(new Error('Outside the recording'), { code: 'outsideRecording', fromHz, toHz });
  }

  /**
   * Correct a guessed centre: the capture is relabelled, every VFO
   * keeps its offset (it stays on the signal it was on), the band follows.
   * Nothing is stored. { ok: true } or { ok: false, reason: 'notFile' | 'invalid' }.
   */
  setFileCentre(hz) {
    if (!this.isFileSession() || !this.file) return { ok: false, reason: 'notFile' };
    // 0 < Hz <= FILE_CENTRE_MAX_HZ, the open dialog's and the Source field's
    // bounds: a 0 Hz centre put the VFOs below 0 Hz.
    if (!Number.isFinite(hz) || hz <= 0 || hz > FILE_CENTRE_MAX_HZ) return { ok: false, reason: 'invalid' };
    const centre = Math.round(hz);
    const delta = centre - this.captureCenterHz;
    // A scan's channels and hits are the old labels: it stops
    // first, as for "Re-centre here", so a held scan VFO goes back before
    // the shift below moves it with the others.
    if (delta !== 0) this.stopScanFor('recentred');
    this.captureCenterHz = centre;
    this.file.centreHz = centre;
    for (const vfo of this.vfos) vfo.freqHz += delta;
    this.view = { ...this.view, centerHz: this.view.centerHz + delta };
    this.deviceInfo = { ...this.deviceInfo, file: { ...this.deviceInfo.file, centreHz: centre, centreApprox: false } };
    this.radio?.setCentreHz?.(centre);
    this.clampView();
    this.setStatus(this.status, this.error);
    this.emitVfos();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return { ok: true };
  }

  // The transport façade. Each resolves { ok: true } or { ok: false,
  // reason }: 'notFile' (no file streams), 'recording' / 'scanning' (what a
  // capture or a scan holds still), 'speed' (refused at a speed other than
  // 1×), 'invalid' (a speed not offered, a position that is no number).
  // Never rejects.

  /** The running file source with its transport, or null. */
  fileSource() {
    const radio = this.radio;
    if (!this.file || !radio || this.status !== SDR_STATUS.RUNNING || typeof radio.playbackState !== 'function') return null;
    return radio;
  }

  /** What holds the transport still now: a capture holds seek and speed, a scan holds speed. */
  playbackReasons() {
    const recording = this.recordingEngine.active || this.recordingEngine.busy;
    return {
      seekReason: recording ? 'recording' : null,
      speedReason: recording ? 'recording' : this.scanRun ? 'scanning' : null,
    };
  }

  /** The playing speed of a file session, 1 otherwise. */
  playbackSpeed() {
    return this.fileSource()?.playbackState().speed ?? 1;
  }

  /** The playback's structural state plus the position, or null outside a running file session. */
  getPlaybackState() {
    const source = this.fileSource();
    if (!source) return null;
    const state = source.playbackState();
    const playback = this.capabilities.playback ?? { seek: false, speeds: [1] };
    const { seekReason, speedReason } = this.playbackReasons();
    return {
      playing: state.playing === true,
      ended: state.ended === true,
      durationSec: state.durationSec,
      loop: state.loop === true,
      speed: state.speed,
      speeds: [...playback.speeds],
      canSeek: playback.seek === true && seekReason === null,
      seekReason,
      speedReason,
      seekEpoch: this.file.seekEpoch,
      positionSec: state.positionSec,
    };
  }

  /**
   * Publish the structural state on 'sdrPlayback' when it changed (never
   * per block: the position ticks on 'sdrPlaybackClock'), and follow it with
   * the Media Session and the position clock. Null once no file plays.
   */
  emitPlayback() {
    const state = this.getPlaybackState();
    let structural = null;
    if (state) {
      const { positionSec: _position, ...rest } = state;
      structural = rest;
    }
    const key = JSON.stringify(structural);
    if (key !== this.lastPlaybackKey) {
      this.lastPlaybackKey = key;
      eventBus.emit('sdrPlayback', structural);
      if (state) this.updateMediaPlaying();
    }
    this.syncPlaybackClock(state);
  }

  /** The 4 Hz position clock runs exactly while a file plays. */
  syncPlaybackClock(state = this.getPlaybackState()) {
    const playing = state?.playing === true;
    if (playing && !this.playbackClock) {
      this.playbackClock = setInterval(() => {
        const source = this.fileSource();
        if (!source) {
          this.syncPlaybackClock(null);
          return;
        }
        eventBus.emit('sdrPlaybackClock', { positionSec: source.playbackState().positionSec });
      }, PLAYBACK_CLOCK_MS);
    } else if (!playing && this.playbackClock) {
      clearInterval(this.playbackClock);
      this.playbackClock = null;
    }
  }

  async playPlayback() {
    const source = this.fileSource();
    if (!source) return { ok: false, reason: 'notFile' };
    // Play after the end starts over from 0: the waterfall's history and
    // the decoders see a jump, as after a seek.
    const fromEnd = source.playbackState().ended === true;
    source.play();
    if (fromEnd) this.fileDiscontinuity();
    this.emitPlayback();
    return { ok: true };
  }

  async pausePlayback() {
    const source = this.fileSource();
    if (!source) return { ok: false, reason: 'notFile' };
    source.pause();
    this.emitPlayback();
    return { ok: true };
  }

  async togglePlayback() {
    const source = this.fileSource();
    if (!source) return { ok: false, reason: 'notFile' };
    return source.playbackState().playing ? this.pausePlayback() : this.playPlayback();
  }

  async seekPlayback(sec) {
    const source = this.fileSource();
    if (!source) return { ok: false, reason: 'notFile' };
    if (typeof sec !== 'number' || !Number.isFinite(sec)) return { ok: false, reason: 'invalid' };
    const { seekReason } = this.playbackReasons();
    if (seekReason) return { ok: false, reason: seekReason };
    if (this.capabilities.playback?.seek !== true) return { ok: false, reason: 'invalid' };
    const { durationSec } = source.playbackState();
    source.seek(Math.max(0, Math.min(sec, durationSec)));
    this.fileDiscontinuity();
    this.emitPlayback();
    this.markMediaLive();
    return { ok: true };
  }

  /** Seek by `deltaSec` from where the file is (J / L, the Media Session's skip buttons). */
  async skipPlayback(deltaSec = PLAYBACK_SKIP_SEC) {
    const source = this.fileSource();
    if (!source) return { ok: false, reason: 'notFile' };
    return this.seekPlayback(source.playbackState().positionSec + (Number.isFinite(deltaSec) ? deltaSec : 0));
  }

  async setPlaybackLoop(on) {
    const source = this.fileSource();
    if (!source) return { ok: false, reason: 'notFile' };
    source.setLoop(on === true);
    this.emitPlayback();
    return { ok: true };
  }

  async setPlaybackSpeed(speed) {
    const source = this.fileSource();
    if (!source) return { ok: false, reason: 'notFile' };
    const { speedReason } = this.playbackReasons();
    if (speedReason) return { ok: false, reason: speedReason };
    if (!(this.capabilities.playback?.speeds ?? []).includes(speed)) return { ok: false, reason: 'invalid' };
    try {
      await source.setSpeed(speed);
    } catch {
      return { ok: false, reason: 'invalid' };
    }
    if (this.radio !== source) return { ok: false, reason: 'notFile' };
    this.applyOutputGate();
    this.emitPlayback();
    this.markMediaLive();
    return { ok: true };
  }

  /**
   * The source's structural playback events: a wrap or an end stops a
   * running capture first (auto-stop 'fileEnded': a file states one pass),
   * a wrap is a discontinuity like a seek; then the state goes out.
   */
  onFilePlayback(detail) {
    if (!this.file || this.status !== SDR_STATUS.RUNNING) return;
    if (detail.cause === 'wrap' || detail.cause === 'end') this.endFileCapture();
    if (detail.cause === 'wrap') this.fileDiscontinuity();
    this.emitPlayback();
  }

  /** Stop the running capture at the file's end (synchronously ends the session; its files finish after). */
  endFileCapture() {
    const [id] = this.recordingEngine.activeEntryIds();
    if (id === undefined) return;
    this.recordingEngine.stop(id).catch(() => {});
    eventBus.emit('sdrRecordingAutoStopped', 'fileEnded');
  }

  /**
   * A jump in the file's time (a seek, a loop's wrap, play from the end):
   * the display analyser, the RDS decode, the decoders and the meters start
   * over, and the epoch the marks feed resets on moves on.
   */
  fileDiscontinuity() {
    if (!this.file) return;
    this.file.seekEpoch += 1;
    this.spectrum.reset();
    this.rdsTrack = null;
    this.resetRds();
    // The decoders start over too (another moment of the file).
    if (this.decoderHost.active) this.decoderHost.resetAll();
    for (const channel of this.channels.values()) channel.snapSignalLevel();
  }

  /** The file's own time of what plays now (its start + the position), null on a live source. */
  fileClockMs() {
    if (!this.file) return null;
    const position = this.radio?.playbackState?.()?.positionSec ?? 0;
    return this.file.startedAtMs + Math.round(position * 1000);
  }

  /** Audio plays at 1× only: at another speed the master output is held at 0, the user's mutes untouched. */
  outputGated() {
    return this.playbackSpeed() !== 1;
  }

  applyOutputGate() {
    if (!this.masterGain || !this.audioCtx) return;
    this.masterGain.gain.setTargetAtTime(this.outputGated() ? 0 : this.settings.volume / 100, this.audioCtx.currentTime, 0.02);
  }

  /** A file session's Media Session: its name, the transport's state, its position and the seek handlers. */
  setupFileMediaSession(session) {
    try {
      session.setActionHandler('play', () => {
        this.audioCtx?.resume().catch(() => {});
        this.playPlayback();
      });
      session.setActionHandler('pause', () => this.pausePlayback());
      session.setActionHandler('seekto', details => this.seekPlayback(details?.seekTime));
      session.setActionHandler('seekbackward', details => this.skipPlayback(-(details?.seekOffset ?? PLAYBACK_SKIP_SEC)));
      session.setActionHandler('seekforward', details => this.skipPlayback(details?.seekOffset ?? PLAYBACK_SKIP_SEC));
    } catch {
      // Actions not supported here; the metadata still names the file.
    }
    this.mediaFileHandlers = true;
    this.mediaTitle = null;
    this.updateMediaTitle();
    this.updateMediaPlaying();
  }

  /** The seek handlers a file session set, cleared when it ends (a stick never sets them). */
  clearFileMediaHandlers() {
    if (!this.mediaFileHandlers) return;
    this.mediaFileHandlers = false;
    const session = globalThis.navigator?.mediaSession;
    if (!session) return;
    for (const action of ['seekto', 'seekbackward', 'seekforward']) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // Already gone.
      }
    }
  }

  /** A file session ends (teardown): its transport, clock, media handlers and driver go with it. */
  endFileSession() {
    if (!this.file && this.driver.transport !== 'file') return;
    this.file = null;
    this.syncPlaybackClock(null);
    this.clearFileMediaHandlers();
    this.driver = DEFAULT_DRIVER;
    this.emitPlayback();
  }

  // --- settings ------------------------------------------------------------

  // Load a stick's profile into state (factory defaults for a stick never
  // seen — one stick's gain never leaks into another's).
  loadProfile(usbDevice) {
    // A scan runs on the receiver this replaces (reason 'profile'); it stops
    // first, so its scan VFO goes back into the profile it came from.
    this.stopScanFor('profile');
    // The 30 MHz auto-switch's memory is the old receiver's.
    this.hfAuto = { path: null, modes: new Map() };
    // The previous stick's pending change belongs to the previous stick.
    this.flushSettings();
    const previousKey = this.lastProfileKey;
    this.profileKey = pairedKey({
      vendorId: usbDevice.vendorId,
      productId: usbDevice.productId,
      serialNumber: usbDevice.serialNumber ?? null,
    });
    this.lastProfileKey = this.profileKey;
    // Hits and the activity are what this session heard on one antenna:
    // another stick starts them over; the same stick again (a
    // Reconnect) keeps them.
    if (previousKey !== null && previousKey !== this.profileKey) {
      this.scanEngine.clearHits();
      this.scanEngine.resetActivity();
    }
    const stored = this.profiles.sticks[this.profileKey];
    const settings = this.settingsFromProfile(stored);
    this.settings = settings;
    this.applyProfileDsp(settings);
    const { vfos, activeVfoId } = profileVfos(stored);
    this.vfos = vfos;
    this.activeVfoId = activeVfoId;
    // The stick's plan arms with its profile: nothing else ever armed a
    // stored schedule, so after a reload or a reconnect it never fired.
    this.rearmSchedule();
  }

  /**
   * A stored profile's settings, sanitised (loadProfile's rules, and the
   * file session's copy). `hardware: false` keeps the hardware keys
   * at their defaults (a recording has no gain, PPM or HF path); the IQ
   * container is judged by `sampleFormat` and the scanner's range by
   * `maxTuneHz`, the driver's static figures unless given.
   */
  /** The audio chain and the capture corrector follow a loaded profile. */
  applyProfileDsp(settings) {
    this.master.setFilter(settings.audioFilter);
    this.master.setBassDb(settings.bassDb);
    this.master.setTrebleDb(settings.trebleDb);
    this.corrector.setDcRemove(settings.dcRemove);
    this.corrector.setIqCorrect(settings.iqCorrect);
    this.corrector.setSwapIQ(settings.swapIQ);
  }

  settingsFromProfile(stored, {
    hardware = true,
    sampleFormat = this.driver.staticCapabilities.sampleFormat,
    maxTuneHz = this.driver.staticCapabilities.maxTuneHz,
  } = {}) {
    const settings = { ...DEFAULT_SETTINGS };
    if (stored) {
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (!HARDWARE_SET.has(key) && stored[key] !== undefined) settings[key] = stored[key];
      }
    }
    // The stick's hardware keys, judged by the RTL rules against what the
    // driver offers before a stick is open (rtlsdrSettings.js: only the
    // Source panel's rates, a width it offers, the measured filter table,
    // the pre-HF-select migration, the stage gains, the flags). Assigned
    // over keys DEFAULT_SETTINGS already has, so the order stays.
    // A profile from before the 1.8 MS/s default that still holds the old
    // factory 2.4 MS/s opens at the new default (migrateLegacyRate, inside
    // sanitizeHardware; a marked profile, or any other rate, is the user's).
    Object.assign(settings, sanitizeHardware(hardware ? stored : null, hardware ? this.driver.staticCapabilities : DEFAULT_DRIVER.staticCapabilities));
    // Not judged for this stick until it connects.
    this.tunerFilterInfo = null;
    settings.converterOffsetMhz = sanitizeConverterOffsetMhz(settings.converterOffsetMhz);
    if (typeof settings.dcRemove !== 'boolean') settings.dcRemove = true;
    if (typeof settings.iqCorrect !== 'boolean') settings.iqCorrect = true;
    if (typeof settings.swapIQ !== 'boolean') settings.swapIQ = false;
    if (!AUDIO_FILTERS.includes(settings.audioFilter)) settings.audioFilter = 'voice';
    if (!Number.isFinite(settings.bassDb)) settings.bassDb = 0;
    else settings.bassDb = Math.max(TONE_MIN_DB, Math.min(TONE_MAX_DB, Math.round(settings.bassDb)));
    if (!Number.isFinite(settings.trebleDb)) settings.trebleDb = 2;
    else settings.trebleDb = Math.max(TONE_MIN_DB, Math.min(TONE_MAX_DB, Math.round(settings.trebleDb)));
    if (typeof settings.outputDeviceId !== 'string' || settings.outputDeviceId === '') {
      settings.outputDeviceId = 'default';
    }
    if (typeof settings.backgroundPlay !== 'boolean') settings.backgroundPlay = true;
    if (typeof settings.screenAwake !== 'boolean') settings.screenAwake = false;
    if (typeof settings.autoRecentre !== 'boolean') settings.autoRecentre = false;
    if (!FFT_SIZE_OPTIONS.includes(settings.fftSize)) settings.fftSize = FFT_SIZE_DEFAULT;
    if (!FFT_WINDOWS.includes(settings.fftWindow)) settings.fftWindow = FFT_WINDOW_DEFAULT;
    if (!Number.isFinite(settings.averaging)) settings.averaging = AVERAGING_DEFAULT;
    else settings.averaging = Math.min(AVERAGING_MAX, Math.max(AVERAGING_MIN, settings.averaging));
    if (!FRAME_RATE_OPTIONS.includes(settings.frameRate)) settings.frameRate = FRAME_RATE_DEFAULT;
    if (typeof settings.lowCpu !== 'boolean') settings.lowCpu = false;
    if (typeof settings.peakHold !== 'boolean') settings.peakHold = true;
    if (typeof settings.minHold !== 'boolean') settings.minHold = false;
    if (!DB_RANGE_MODES.includes(settings.dbMode)) settings.dbMode = DB_RANGE_DEFAULT;
    settings.dbTop = clampDbTop(settings.dbTop, settings.dbBottom);
    settings.dbBottom = clampDbBottom(settings.dbBottom, settings.dbTop);
    settings.heldDbTop = clampDbTop(settings.heldDbTop, settings.heldDbBottom);
    settings.heldDbBottom = clampDbBottom(settings.heldDbBottom, settings.heldDbTop);
    if (!Number.isFinite(settings.dbmOffset)) settings.dbmOffset = DBM_OFFSET_DEFAULT_DB;
    else settings.dbmOffset = Math.min(DBM_OFFSET_MAX_DB, Math.max(DBM_OFFSET_MIN_DB, Math.round(settings.dbmOffset)));
    if (!COLOUR_MAPS.includes(settings.colourMap)) settings.colourMap = COLOUR_MAP_DEFAULT;
    if (!Number.isFinite(settings.waterfallRows)) settings.waterfallRows = WATERFALL_DEFAULT_ROWS;
    else settings.waterfallRows = Math.min(WATERFALL_MAX_ROWS, Math.max(WATERFALL_MIN_ROWS, Math.round(settings.waterfallRows)));
    if (typeof settings.timestamps !== 'boolean') settings.timestamps = true;
    if (!SPECTRUM_HEIGHT_OPTIONS_PCT.includes(settings.spectrumHeightPct)) {
      settings.spectrumHeightPct = SPECTRUM_HEIGHT_DEFAULT_PCT;
    }
    if (typeof settings.bandPlan !== 'boolean') settings.bandPlan = true;
    if (!IARU_REGIONS.includes(settings.region)) settings.region = IARU_REGION_DEFAULT;
    if (typeof settings.bookmarksOnSpectrum !== 'boolean') settings.bookmarksOnSpectrum = true;
    if (typeof settings.grid !== 'boolean') settings.grid = true;
    if (typeof settings.showMarkers !== 'boolean') settings.showMarkers = false;
    if (!RECORD_MODES.includes(settings.recordMode)) settings.recordMode = RECORD_MODE_DEFAULT;
    if (!AUDIO_FORMATS.includes(settings.audioFormat)) settings.audioFormat = AUDIO_FORMAT_DEFAULT;
    // A container the driver's native format cannot be written in (a cu8
    // profile's wav-u8 on a cs16 source) falls back to that format's default;
    // a stored choice the format takes is kept. The static descriptor: the
    // format is the driver's, known before the device opens.
    if (!iqFormatsFor(sampleFormat).includes(settings.iqFormat)) settings.iqFormat = defaultIqFormatFor(sampleFormat);
    settings.nameTemplate = sanitizeTemplate(settings.nameTemplate);
    if (typeof settings.squelchGate !== 'boolean') settings.squelchGate = true;
    if (!STOP_AFTER_OPTIONS_MIN.includes(settings.stopAfterMin)) settings.stopAfterMin = STOP_AFTER_DEFAULT_MIN;
    settings.schedule = sanitizeSchedule(settings.schedule);
    // The driver's top (static: the device has not opened yet).
    settings.scanner = sanitizeScanner(settings.scanner, maxTuneHz);
    return settings;
  }

  /**
   * The stick's profile, at once in memory, on disk 500 ms after the last
   * change (SAVE_DEBOUNCE_MS; flushSettings writes it sooner). `key` is the
   * loaded stick's; applyScene names the stick it began on, whose profile a
   * Disconnect mid-apply has already stopped tracking.
   */
  persistSettings(key = this.profileKey) {
    if (!key) return;
    this.profiles.sticks[key] = {
      ...this.settings,
      vfos: this.vfos,
      activeVfoId: this.activeVfoId,
      // From here on the stored rate is the user's (migrateLegacyRate).
      profileVersion: RATE_PROFILE_VERSION,
    };
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSettings(), SAVE_DEBOUNCE_MS);
  }

  /** Write a pending profile change now (pagehide, background, disconnect, another stick's profile). */
  flushSettings() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    saveJson(config.sdr.settingsStorageKey, this.profiles);
  }

  snapshotSettings() {
    // The table stays out (a few KB on every settings event); the panel
    // reads its summary, the tuner's state and the options it allows.
    const { tunerFilterCal: _table, ...settings } = this.settings;
    const tunerFilter = this.tunerFilterSummary();
    return {
      ...settings,
      // The open stick's capabilities: frozen, and the same
      // object until an input changes, so the panels gating rows on them
      // do not re-render on every settings event.
      capabilities: this.capabilities,
      tunerFilter,
      tunerBandwidthState: this.hardwareReady() ? readSourceSetting(this.radio, 'bandwidth') : null,
      tunerBandwidthOptions: this.tunerBandwidthOptions(tunerFilter),
      exclusive: this.exclusive?.kind ?? null,
      // The centre the user sees (the scan's own while a hopping sweep runs).
      captureCenterHz: this.displayCentreHz(),
      biasT: this.radio?.isBiasTeeEnabled?.() ?? false,
      folderName: this.recordingFolder?.name ?? null,
      view: { ...this.view },
      bookmarks: this.bookmarks.map(b => ({ ...b })),
      recentTunes: this.recentTunes.map(r => ({ ...r })),
      // Built-ins first, then the saved ones, as copies.
      presets: [...BUILTIN_PRESETS, ...this.presets].map(copyPreset),
      decoders: { ...this.decoderPrefs },
      markers: this.markers.map(m => ({ ...m })),
      armed: this.armed,
      recordings: this.recordings.map(r => ({ ...r })),
    };
  }

  /**
   * What the device can do now (sources/capabilities.js): the descriptor
   * its driver gives for the device's identity under this profile (for an
   * RTL stick, the two settings that move its ranges, hfMode and
   * converterOffsetMhz; display-domain ranges, which the running source's
   * own descriptor, in device Hz, is not). The driver memoises by value, so
   * the same facts give the same frozen object. With no device (none
   * opened yet, or after a Disconnect) the driver's static descriptor
   *, whatever HF path the last profile left in state.
   */
  get capabilities() {
    if (!this.deviceInfo) return this.driver.staticCapabilities;
    return this.driver.capabilitiesFor(this.deviceInfo, this.settings);
  }

  /**
   * True for an RTL-SDR Blog V4 (upconverter HF + TCXO + notch row): its
   * exact USB strings AND an R828D (rtlsdrCapabilities.js#isV4Device). A
   * loose /v4/ match also caught other sticks ("NESDR SMArt v4") and took
   * their direct sampling away; the R828D appears in sticks with no
   * upconverter, so the strings alone are not enough either. Before start
   * the tuner is unknown, so this is false then (connect decides the
   * pre-start direct-sampling branch from the strings itself).
   */
  isV4Stick() {
    return isV4Device(this.deviceInfo);
  }

  /**
   * True for an RTL-SDR Blog V4L (basic support): its exact
   * USB strings and the R828S its identity names (rtlsdrCapabilities.js
   * #isV4LiteDevice); before start the strings alone. Never a V4: the HF
   * rules below see its HF path off (rtlsdrPaths.js#hfRuleSettings).
   */
  isV4LiteStick() {
    return isV4LiteDevice(this.deviceInfo);
  }

  /**
   * Display (antenna) Hz → the frequency the stick tunes: only an external
   * converter's shift (Ham It Up's −125 MHz). A V4's own upconverter is the
   * tuner's business. captureCenterHz stays in the display domain; only
   * this mapping and the engine see hardware Hz (rtlsdrPaths.js).
   */
  stickHzFor(displayHz) {
    // A recording has no converter and no PPM: its Hz are the file's.
    if (this.isFileSession()) return displayHz;
    return rtlStickHzFor(this.settings, displayHz);
  }

  /**
   * The sampling branch the engine should engage below the tuner floor:
   * 'off' (never), 'i' or 'q' (rtlsdrPaths.js). The engine's own
   * maybeSetDirectSampling does the engaging per tune; this only picks it.
   */
  directMethodFor(centerHz, v4 = this.isV4Stick()) {
    return rtlDirectMethodFor(hfRuleSettings(this.settings, this.isV4LiteStick()), centerHz, v4);
  }

  /**
   * Whether the stick can centre on displayHz with the current HF path
   * (rtlsdrPaths.js): above the R8xx floor always, below it only through a
   * V4's upconverter or direct sampling.
   */
  canCentreOn(displayHz, v4 = this.isV4Stick()) {
    return rtlCanCentreOn(hfRuleSettings(this.settings, this.isV4LiteStick()), displayHz, v4);
  }

  /** The lowest display centre the current path reaches: the tuner floor through any converter. */
  lowestCentreHz() {
    return rtlLowestCentreHz(this.settings);
  }

  /**
   * A bare RTL shell's direct-sampling branch for a display centre (an
   * IqSource picks its own inside setFrequency): what recenter engages
   * around the tune.
   */
  async applyShellBranch(centerHz) {
    if (!this.radio || this.status !== SDR_STATUS.RUNNING) return;
    await this.radio.setDirectSamplingMethod(SHELL_BRANCH[this.directMethodFor(centerHz)]);
  }

  /**
   * HF path change. The V4's upconverter is on for 'auto' only (the radio
   * retunes it in place when it can); then the hardware centre is
   * re-programmed, because the mapping or the direct-sampling branch moved.
   *
   * A centre the new path cannot reach (a V4 or any stick with HF off,
   * parked below the tuner's 24 MHz floor) is not left as a capture the
   * stick is not on: the capture moves to the lowest centre it reaches,
   * the VFOs keep their frequencies (and now show as outside the
   * capture), and the result says where it went so the Source panel can
   * tell the user. Resolves { recentredHz } (null when nothing moved).
   */
  async setHfMode(mode) {
    // A recording has no HF path: nothing to switch, nothing recentres.
    if (this.isFileSession()) return { recentredHz: null };
    // A Blog V4L has no HF path yet (basic support): nothing to switch, the
    // stored mode left as it is (the 30 MHz auto-switch never gets here:
    // its HF options hold no 'auto').
    if (this.isV4LiteStick()) return { recentredHz: null };
    // An unknown mode is refused; direct sampling is pointless on a V4
    // (unconnected Q branch): the UI hides those options, and a stale
    // profile value coerces back to auto (rtlsdrPaths.js).
    mode = coerceHfMode(mode, this.isV4Stick());
    if (mode === null) return { recentredHz: null };
    // Another HF path is another capture ('rate': what the stick delivers changed).
    if (mode !== this.settings.hfMode) this.stopScanFor('rate');
    const previous = this.settings.hfMode;
    // In state for the mapping below; stored only once the stick took it.
    this.settings.hfMode = mode;
    let recentredHz = null;
    // The capture home first, and a later change after this one.
    await this.scanSettled();
    if (this.hardwareReady()) {
      try {
        // The new path to the source (an RTL stick: the V4's upconverter,
        // retuned in place when it can); the branch follows with the tune.
        await applySourceSetting(this.radio, 'hfPath', mode);
        let centre = this.captureCenterHz;
        if (!this.canCentreOn(centre)) {
          centre = this.lowestCentreHz();
          recentredHz = centre;
        }
        await this.recenter(centre);
      } catch (error) {
        // Refused: the select must not show a mode the toast says failed.
        this.settings.hfMode = previous;
        // Put the stick back on the old path and centre (best effort), so
        // the mode the UI shows is the one the stick is on. Always, not only
        // when the switch call returned: the device retunes inside its own
        // lock and can fail there after flipping the upconverter, and it
        // answers 'unchanged' when the old path is still set.
        try {
          if (this.radio) await applySourceSetting(this.radio, 'hfPath', previous);
          await this.recenter(this.captureCenterHz);
        } catch {
          // The stick refuses everything now; the stream's error path reports it.
        }
        eventBus.emit('sdrSettings', this.snapshotSettings());
        throw error;
      }
    }
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    if (recentredHz !== null) eventBus.emit('sdrHfRecentred', { centerHz: recentredHz });
    return { recentredHz };
  }

  /**
   * A Source setting the stick must take (sample rate, decimation, gain,
   * RTL AGC, PPM, tuner bandwidth, converter offset). It is stored at once,
   * so the panel follows the hand (a slider drag), then `write` runs. A
   * write the stick refuses (a USB error rejects it) is not kept: the
   * setting goes back to the value the stick last took, in memory and in
   * the profile, `restore` re-programs what the write may have moved (best
   * effort), and the error goes on to the caller, whose toast says the
   * change failed (settingFailure.js). The settings are published either
   * way, so every control shows the value the service holds, never one a
   * toast has just called failed.
   *
   * Bursts: `base` is the value from before the first write still in
   * flight, moved on by each one the stick takes, so a drag the stick
   * refuses throughout lands where it started. Only the newest call owns
   * the setting: a refused write goes back only when no later call was made
   * (`seq`, the call order, not the value: a drag 5 → 6 → 5 whose first 5
   * fails after the later 5 was asked must not undo the 5 the stick then
   * takes), and never on a profile that is no longer this stick's. `write` may resolve the value the stick really
   * took (the sample rate; undefined means `value`), and `then` runs after a
   * write that landed: what it throws is not the stick refusing, so nothing
   * goes back for it.
   */
  async writeSetting(key, value, write, { restore = null, then = null } = {}) {
    const profileKey = this.profileKey;
    let track = this.settingWrites.get(key);
    if (!track || track.profileKey !== profileKey) {
      track = { base: this.settings[key], pending: 0, seq: 0, profileKey };
      this.settingWrites.set(key, track);
    }
    track.pending += 1;
    const seq = ++track.seq;
    this.settings[key] = value;
    this.persistSettings();
    let wrote = false;
    try {
      const taken = await write();
      wrote = true;
      track.base = taken === undefined ? value : taken;
      if (then) await then(taken);
      return taken;
    } catch (error) {
      if (!wrote && this.profileKey === profileKey && this.settingWrites.get(key) === track && seq === track.seq) {
        this.settings[key] = track.base;
        this.persistSettings();
        if (restore) {
          try {
            await restore();
          } catch {
            // The stick refuses everything now; the stream's error path reports it.
          }
        }
      }
      throw error;
    } finally {
      track.pending -= 1;
      if (track.pending === 0 && this.settingWrites.get(key) === track) this.settingWrites.delete(key);
      eventBus.emit('sdrSettings', this.snapshotSettings());
    }
  }

  /**
   * Change the device rate. Only the rates the source offers are accepted
   * (capabilities.sampleRates, the Source panel's list): a rate the device rejects, once persisted,
   * failed every later connect of that stick. An IQ capture recorded at
   * the old rate stops first (its header states one rate). The capture
   * centre does not move: a rate change leaves the LO where it is, and
   * captureCenterHz is display Hz while radio.getFrequency() is stick Hz
   * (they differ only through an external converter now; a V4's 28.8 MHz
   * hop happens inside the tuner, which reports RF). Resolves false for a
   * refused rate, true otherwise; rejects when the stick refuses it (the
   * old rate stays: writeSetting).
   */
  async setSampleRate(rate) {
    if (!this.capabilities.sampleRates.includes(rate)) return false;
    // Another rate is another capture (the plan was laid out for this one).
    if (Math.abs(rate - this.settings.sampleRate) >= 1) this.stopScanFor('rate');
    await this.writeSetting('sampleRate', rate, async () => {
      // The capture goes home first, so the new rate starts from the
      // user's centre. Inside the write: the value is in memory at
      // once, and a later call waits on the same tail, so the writes reach
      // the stick in call order.
      await this.scanSettled();
      if (!this.hardwareReady()) return undefined;
      // No verdict while the rate moves (the device drains and refills at
      // the new rate inside the change), and a fresh warm-up after it:
      // judged against the new rate from scratch.
      this.rateChangeHold = true;
      this.resetHealth();
      // Said at once, not at the next poll: a strip still holding the old
      // rate's "dropping" would otherwise warn about the new rate before it
      // was ever measured.
      this.publishSteadyHealth();
      try {
        await this.recordingEngine.handleSampleRateChange(rate);
        return await this.radio.setSampleRate(rate);
      } finally {
        this.rateChangeHold = false;
        this.resetHealth();
        this.publishSteadyHealth();
      }
    }, {
      then: async real => {
        if (real === undefined) return;
        this.settings.sampleRate = real;
        this.clampView();
        await this.rebuildDecimator();
        for (const channel of this.channels.values()) {
          channel.setSampleRate(this.effectiveRate());
        }
        this.persistSettings();
      },
    });
    return true;
  }

  async setGainMode(mode) {
    if (mode !== 'auto' && mode !== 'manual') return;
    await this.writeSetting('gainMode', mode, async () => {
      if (this.hardwareReady()) {
        await this.radio.setGain(mode === 'auto' ? null : this.settings.gain);
      }
    });
  }

  async setGain(gainDb) {
    await this.writeSetting('gain', gainDb, async () => {
      if (!this.hardwareReady() || this.settings.gainMode !== 'manual') return;
      await this.radio.setGain(gainDb);
      // The composite slider re-programs every stage: read the actual
      // values back so the Advanced-gain summary keeps telling the truth
      // (null when the device reports nothing whole: it still took the gain).
      const stages = readSourceStageGains(this.radio);
      if (stages) {
        this.settings.stageGain = stages;
        this.persistSettings();
      }
    });
  }

  async setPpm(ppm) {
    await this.writeSetting('ppm', ppm, async () => {
      if (this.hardwareReady()) await applySourceSetting(this.radio, 'ppm', ppm);
    });
  }

  async setTunerBandwidth(hz) {
    // Only the source's options (0 = Auto; none without a tuner-bandwidth
    // row): a stored width outside them would fail the next connect's re-apply.
    if (!(this.capabilities.bandwidth?.optionsHz ?? []).includes(hz)) return;
    await this.writeSetting('tunerBandwidth', hz, async () => {
      if (this.hardwareReady()) await applySourceSetting(this.radio, 'bandwidth', hz);
    });
  }

  /**
   * Offset tuning (E4000/FC tuners only): persisted, but the engine programs
   * no offset — the R8xx tuners it supports are low-IF and the switch stays
   * disabled for them. Wired through when those tuners land.
   */
  setOffsetTuning(enabled) {
    this.settings.offsetTuning = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * Bias-T (4.5 V on GPIO0 for an LNA). The UI confirms first through the
   * alertdialog unless this stick's profile already holds biasTConfirmed.
   * Session-only: nothing here persists. Refuses on a forced stick and
   * reports a GPIO failure (true/false) — never a silent no-op.
   */
  async setBiasT(enabled) {
    if (this.deviceInfo?.biasTForced) return false;
    // A terminator on a powered input during "Measure tuner filter": no.
    if (this.exclusive) return enabled !== true && !this.radio?.isBiasTeeEnabled?.();
    try {
      if (this.radio) await applySourceSetting(this.radio, 'biasT', enabled === true);
    } catch {
      return false;
    }
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return true;
  }

  /** Remember "don't ask again" for this stick (per-stick profile). */
  setBiasTConfirmed() {
    this.settings.biasTConfirmed = true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * External converter shift, MHz (re-programs the hardware center). A
   * centre the stick refuses through the new shift keeps the old shift, and
   * the old centre is programmed again: the mapping and the stick agree.
   */
  async setConverterOffset(mhz) {
    if (!Number.isFinite(mhz)) return;
    // A recording's Hz are the file's: no converter shifts them.
    if (this.isFileSession()) return;
    // m7: a scan's window centres were checked against the old shift.
    if (mhz !== this.settings.converterOffsetMhz) this.stopScanFor('rate');
    const live = () => this.radio && this.status === SDR_STATUS.RUNNING;
    await this.writeSetting('converterOffsetMhz', mhz, async () => {
      // The capture home first, the writes in call order.
      await this.scanSettled();
      if (live()) await this.recenter(this.captureCenterHz);
    }, {
      restore: async () => {
        if (live()) await this.recenter(this.captureCenterHz);
      },
    });
  }

  setDcRemove(enabled) {
    this.settings.dcRemove = enabled === true;
    this.persistSettings();
    this.corrector.setDcRemove(this.settings.dcRemove);
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setIqCorrect(enabled) {
    this.settings.iqCorrect = enabled === true;
    this.persistSettings();
    this.corrector.setIqCorrect(this.settings.iqCorrect);
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setSwapIQ(enabled) {
    this.settings.swapIQ = enabled === true;
    this.persistSettings();
    this.corrector.setSwapIQ(this.settings.swapIQ);
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  async setRtlAgc(enabled) {
    await this.writeSetting('rtlAgc', enabled, async () => {
      if (this.hardwareReady()) await applySourceSetting(this.radio, 'digitalAgc', enabled);
    });
  }

  /**
   * The decimation factor. Nothing on the stick changes: the decimator is
   * DSP, and the import inside rebuildDecimator cannot fail on a missing
   * chunk, because dsp/filters.js is already in the engine's own graph (the
   * radio, the VFO channels and every demodulator import it statically), so
   * it resolves from memory. It goes through writeSetting for the rule
   * every setter shares (stored at once, published either way); a rebuild
   * that threw anyway would keep the old factor and the rate the chain
   * runs at.
   */
  async setDecimation(factor) {
    // A recording plays at its own rate (the band and the
    // tune limits are centre ± rate/2), so a file session refuses the
    // decimator: nothing changes, nothing is stored, the scan keeps
    // running, and 'sdrSettings' goes out so a select that moved snaps back
    // (writeSetting's "published either way"). Resolves, never rejects.
    if (this.isFileSession()) {
      eventBus.emit('sdrSettings', this.snapshotSettings());
      return { ok: false, reason: 'fileSession' };
    }
    const next = Math.max(1, Math.floor(factor));
    // The effective rate changes, and with it the capture.
    if (next !== this.settings.decimation) this.stopScanFor('rate');
    await this.writeSetting('decimation', next, async () => {
      // The capture home first, the writes in call order.
      await this.scanSettled();
      if (this.status !== SDR_STATUS.RUNNING) return;
      // The decimator first: channels switched to the new rate before it
      // existed demodulated a few blocks at the wrong assumed rate.
      await this.rebuildDecimator();
      for (const channel of this.channels.values()) {
        channel.setSampleRate(this.effectiveRate());
      }
    }, {
      // rebuildDecimator told the IQ corrector the new rate before its load.
      restore: async () => this.corrector.setSampleRate(this.effectiveRate()),
    });
  }

  setVolume(volume) {
    this.settings.volume = Math.max(0, Math.min(100, volume));
    this.persistSettings();
    if (this.masterGain && this.audioCtx) {
      // A file playing at another speed than 1× keeps the output at 0.
      this.masterGain.gain.setTargetAtTime(this.outputGated() ? 0 : this.settings.volume / 100, this.audioCtx.currentTime, 0.02);
    }
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /** One Advanced-gain stage (capabilities.gain.stages: an RTL stick's LNA, mixer, VGA), rounded into its range. */
  async setStageGain(stage, value) {
    const row = this.capabilities.gain.stages.find(s => s.id === stage);
    if (!row) return;
    const clamped = Math.max(row.min, Math.min(row.max, Math.round(value)));
    await this.writeSetting('stageGain', { ...this.settings.stageGain, [stage]: clamped }, async () => {
      if (!this.hardwareReady()) return;
      await setSourceStageGain(this.radio, stage, clamped);
    });
  }

  // --- VFOs -----------------------------------------------------------------

  getVfos() {
    return this.vfos.map(v => ({ ...v }));
  }

  getActiveVfo() {
    return this.vfos.find(v => v.id === this.activeVfoId) ?? this.vfos[0];
  }

  emitVfos() {
    // A run on a VFO follows it: gone → stopped, a mode it cannot use → unsupported.
    if (this.decoderHost.active) this.decoderHost.syncVfos(this.vfos);
    this.syncDecoderPassbands();
    eventBus.emit('sdrVfos', { vfos: this.getVfos(), activeVfoId: this.activeVfoId });
    this.updateMediaTitle();
  }

  /**
   * Tune a VFO (Radio → Tuning decides how the capture follows): 'free'
   * never moves the capture (the VFO may tune out of it — the Tune card
   * says so), 'sticky' recenters past 90% of the edge so the spectrum view
   * stays put while tuning around, 'centre' keeps the VFO centered.
   * Inside the capture every mode is a glitchless NCO move (no USB traffic).
   */
  async tune(vfoId, freqHz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Number.isFinite(freqHz)) return;
    const target = Math.max(0, Math.round(freqHz));
    // A recording's capture never moves; a frequency outside it is
    // refused before anything changes (no VFO move, no write, no event),
    // and inside it every tune is an NCO move (the follow modes are moot).
    const fileSession = this.isFileSession() && this.file !== null;
    if (fileSession) {
      const band = this.fileBand();
      if (target < band.fromHz || target > band.toHz) throw this.outsideRecording();
    }
    const live = Boolean(this.radio) && this.status === SDR_STATUS.RUNNING;
    const follow = fileSession ? 'free' : vfo.tuningMode ?? 'sticky';
    // The channels see the decimated rate, so that is the capture.
    const stickyEdge = this.effectiveRate() / 2 * 0.9;
    // The user moved the scan VFO, or a tune that moves the capture: the
    // scan stops first, so a refused tune still stopped it (the user acted).
    // Before `before` is read: the stop puts a held scan VFO back.
    if (this.scanRun) {
      // A free tune leaves the capture where the scan put it: it goes home.
      if (vfoId === this.scanRun.vfoId) this.stopScanFor('tuned', { returnCapture: follow === 'free' });
      else if (live && (follow === 'centre' || (follow === 'sticky' && Math.abs(target - this.displayCentreHz()) > stickyEdge))) {
        this.stopScanFor('recentred');
      }
    }
    // A stopped scan's tail (a hop still landing, the trip home) moves the
    // capture: this tune waits for it, and so does one asked during
    // the wait, so they land in the order they were asked.
    if (this.scanTail) {
      await this.scanSettled();
      // The receiver this tune was asked of is gone meanwhile (a profile
      // loaded, the VFO removed): there is nothing left to tune.
      if (!this.vfos.includes(vfo)) return;
    }
    const before = vfo.freqHz;
    // Down through 30 MHz the HF path goes on first, so the tune below
    // can reach the frequency (hfAutoCrossing). Not on a
    // Blog V4L: no HF path yet, so nothing switches and nothing is said (a
    // tune below its 24 MHz floor is refused as on any stick with HF off).
    const crossing = fileSession || this.isV4LiteStick() ? null : hfCrossingOf(before, target);
    const pathSwitch = crossing === 'down' ? await this.hfAutoPathOn() : null;
    vfo.freqHz = target;
    this.persistSettings();
    if (this.radio && this.status === SDR_STATUS.RUNNING) {
      try {
        if (follow === 'centre') {
          await this.recenter(vfo.freqHz);
        } else if (follow === 'free') {
          this.channels.get(vfoId)?.setOffset(vfo.freqHz - this.captureCenterHz);
        } else {
          // Against the centre the user sees: mid-sweep, a tune inside
          // the scan's capture is an NCO move whatever window a hop is on.
          if (Math.abs(vfo.freqHz - this.displayCentreHz()) > stickyEdge) {
            await this.recenter(this.followCentreFor(vfo.freqHz));
          } else {
            this.channels.get(vfoId)?.setOffset(vfo.freqHz - this.captureCenterHz);
          }
        }
      } catch (error) {
        // The stick refused the centre: the VFO goes back to
        // where it was, on disk too, and the UI hears it (the field shows
        // the old frequency, and now the service holds it as well). A later
        // tune that landed while this one waited is the newer truth and
        // stays. The caller still gets the error.
        if (vfo.freqHz === target) vfo.freqHz = before;
        // The path the switch set for a tune that never landed goes back.
        if (pathSwitch !== null) await this.hfAutoPathBack(pathSwitch);
        await this.restoreCentre();
        this.channels.get(vfoId)?.setOffset(vfo.freqHz - this.captureCenterHz);
        this.persistSettings();
        this.emitVfos();
        throw error;
      }
      this.channels.get(vfoId)?.snapSignalLevel();
    }
    if (crossing !== null) await this.hfAutoCrossing(vfo, crossing, pathSwitch);
    this.emitVfos();
  }

  /**
   * The 30 MHz auto-switch, after a tune that crossed
   * HF_AUTO_SWITCH_HZ. Down: the HF path is on (hfAutoPathOn, before the
   * tune) and an NFM or WFM VFO becomes AM at AM's default width, the old
   * mode and width remembered. Up: the remembered mode and width come back,
   * and the path the switch set returns to the one the user had (above the
   * tuner floor every path is the tuner's, so the stick is on its tuner
   * path either way). Only what the switch changed is put back; a change
   * the user makes in between (another mode, another HF setting) is theirs
   * until the next crossing. One `sdrHfAutoSwitched` { band, vfoId, mode }
   * when anything changed (`mode`: the VFO's new mode, or null when only
   * the path moved), for one polite toast (useSdrNews).
   */
  async hfAutoCrossing(vfo, crossing, pathSwitch) {
    let mode = null;
    if (crossing === 'down') {
      if (HF_AUTO_FROM_MODES.has(vfo.mode)) {
        this.hfAuto.modes.set(vfo.id, { mode: vfo.mode, bandwidth: vfo.bandwidth });
        this.setVfoMode(vfo.id, 'am');
        mode = 'am';
      }
    } else {
      const saved = this.hfAuto.modes.get(vfo.id);
      this.hfAuto.modes.delete(vfo.id);
      if (saved && saved.mode !== vfo.mode) {
        this.setVfoMode(vfo.id, saved.mode, saved.bandwidth);
        mode = saved.mode;
      }
    }
    let pathMoved = pathSwitch !== null;
    if (crossing === 'up' && this.hfAuto.path !== null) {
      const back = this.hfAuto.path;
      // Only while no VFO is left below 30 MHz, and only the path it set.
      if (!this.vfos.some(v => v.freqHz < HF_AUTO_SWITCH_HZ) && this.settings.hfMode === back.to) {
        pathMoved = await this.hfAutoPathBack(back);
      } else if (this.settings.hfMode !== back.to) {
        this.hfAuto.path = null;
      }
    }
    if (mode !== null || pathMoved) {
      eventBus.emit('sdrHfAutoSwitched', { band: crossing === 'down' ? 'hf' : 'vhf', vfoId: vfo.id, mode });
    }
  }

  /**
   * HF path on for a tune down through 30 MHz: 'auto' (a Blog V4's
   * upconverter; a classic stick's direct sampling, Q branch, below the
   * tuner floor), through setHfMode, when the stick has it and the path
   * is 'off'. A converter or a manual direct-sampling branch is already an
   * HF path the user chose: left alone. Resolves the change ({ from, to })
   * or null; a stick that refuses it keeps its path (the tune then says why).
   */
  async hfAutoPathOn() {
    if (this.isFileSession()) return null;
    const options = this.capabilities.hf?.options ?? [];
    if (!options.includes('auto') || this.settings.hfMode !== 'off') return null;
    const from = this.settings.hfMode;
    try {
      await this.setHfMode('auto');
    } catch {
      return null;
    }
    if (this.settings.hfMode !== 'auto') return null;
    this.hfAuto.path = { from, to: 'auto' };
    return this.hfAuto.path;
  }

  /** The path hfAutoPathOn set, back as it was (best effort); true when it moved. */
  async hfAutoPathBack(change) {
    this.hfAuto.path = null;
    if (this.settings.hfMode !== change.to) return false;
    try {
      await this.setHfMode(change.from);
    } catch {
      return false;
    }
    return this.settings.hfMode === change.from;
  }

  /**
   * After a refused recentre: program the centre the capture still has.
   * Below the tuner floor recenter() switches the sampling branch BEFORE
   * the tune it then fails, so the stick may be on a branch for a centre it
   * never reached. Best effort: a stick that refuses this too is a dead
   * one, which the stream's own error path reports.
   */
  async restoreCentre(options = {}) {
    try {
      await this.recenter(this.captureCenterHz, options);
    } catch {
      // See above.
    }
  }

  /**
   * The centre a capture that FOLLOWS a VFO moves to: a
   * quarter of the effective rate off the VFO, toward the side the capture
   * came from, so the VFO sits well inside the capture and away from DC
   * (the DC remover's notch and the stick's own spike; the fake stick found
   * VFOs landing exactly on it). Sticky tuning past the edge, "Re-centre
   * here" and the recapture dialog, a scheduled recording and every tune
   * from Signals, Stations or a bookmark go through here. 'centre' tuning
   * keeps the VFO on the centre (the user chose it), a scene keeps the
   * centre it stored, and connect starts on the active VFO. The other side
   * when that one cannot be tuned (the tuner floor with HF off, the top of
   * the range), else the VFO itself, as before.
   */
  followCentreFor(freqHz, { rateHz = this.effectiveRate(), v4 = this.isV4Stick(), fromHz = this.captureCenterHz } = {}) {
    // A recording's capture stays where it is.
    if (this.isFileSession() && this.file) return this.captureCenterHz;
    const quarter = rateHz / 4;
    const toward = fromHz >= freqHz ? 1 : -1;
    for (const side of [toward, -toward]) {
      const centre = Math.round(freqHz + side * quarter);
      if (centre > 0 && this.stickHzFor(centre) <= this.capabilities.maxTuneHz && this.canCentreOn(centre, v4)) return centre;
    }
    return Math.round(freqHz);
  }

  /**
   * Move the capture center (display Hz); every VFO keeps its absolute
   * frequency. Programs the translated stick frequency and refreshes the
   * direct-sampling branch first (HF auto: the Q branch). `quiet` is a
   * scan's hop: no 'sdrSettings' (the display stands still while a
   * hopping scan sweeps) and the display analyser starts over, so its
   * average does not smear one window into the next.
   */
  async recenter(freqHz, { quiet = false, run = null } = {}) {
    if (!this.radio || this.status !== SDR_STATUS.RUNNING) return;
    // A recording has one centre; nothing recentres it.
    if (this.isFileSession()) return;
    // "Measure tuner filter" owns the stick: the centre is programmed
    // after it (reapplyRadioSettings). Tunes, bookmark jumps and the
    // keyboard all come through here.
    if (!this.hardwareReady()) {
      this.pendingRecenterHz = Math.max(0, Math.round(freqHz));
      return;
    }
    // An IqSource tunes with whatever its path needs (an RTL stick: the
    // direct-sampling branch, in the order below). A bare RTL shell gets
    // that order from here. Order matters on
    // a classic stick: a method change re-tunes the OLD centre with the new
    // method. Leaving direct sampling while parked below 24 MHz (HF → off /
    // converter) would ask the tuner for that old HF centre and be refused.
    // So a target the tuner takes is tuned first (the device leaves direct
    // sampling by itself there) and the method follows; a target below the
    // floor gets its method first.
    const stickHz = this.stickHzFor(freqHz);
    const radio = this.radio;
    if (isSource(radio)) {
      await radio.setFrequency(stickHz);
    } else if (stickHz >= DIRECT_SAMPLING_MAX_HZ) {
      await radio.setFrequency(stickHz);
      await this.applyShellBranch(freqHz);
    } else {
      await this.applyShellBranch(freqHz);
      await radio.setFrequency(stickHz);
    }
    // The stick was lost or torn down while it tuned: that session is over,
    // and its centre must not land on the state the loss or the teardown
    // left (teardown zeroes the centre; a lost stick keeps the last real one).
    if (this.radio !== radio) return;
    const said = !(quiet && (run === null || this.scanRun === run));
    // The first quiet move since the display last showed the real
    // capture keeps that centre as the one shown (the display stood live on
    // it until now); a move that is said shows the real capture again.
    if (!said && run && run.shownCentreHz === null) run.shownCentreHz = this.captureCenterHz;
    if (said && this.scanRun) this.scanRun.shownCentreHz = null;
    this.captureCenterHz = Math.max(0, Math.round(freqHz));
    for (const vfo of this.vfos) {
      const channel = this.channels.get(vfo.id);
      channel?.setOffset(vfo.freqHz - this.captureCenterHz);
      channel?.snapSignalLevel();
    }
    // A hop whose scan ended while the stick tuned is said: the capture
    // moved, and nothing else will tell the panels. A quiet one leaves the
    // view alone: it stays the one last shown, round the centre shown.
    if (!said) {
      this.spectrum.reset();
      return;
    }
    this.clampView();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * The capture centre the user sees and acts on: while a
   * hopping scan has the capture away quietly (its hops and a pause's
   * trips), the centre the display last showed: where the scan found the
   * capture, or the hold or pause a sweep went on from; otherwise the real
   * one. Never an older centre than the one last shown. The snapshot, the view's
   * clamp, the capture checks (and so requestVfo and the recapture
   * dialog's left-behind list), a tune's sticky edge and a scene read this,
   * so what a click or a tune does never depends on which window a sweep
   * happens to be on.
   */
  displayCentreHz() {
    return this.scanRun?.shownCentreHz ?? this.captureCenterHz;
  }

  // The source's software IF loop stands still for a scan's whole
  // run, one-window or hopping, sweeping or holding: channel dBFS
  // must compare across sweeps against an absolute threshold, and a code
  // moving mid-run would read as a signal. Released once, at the run's end;
  // only a change is sent to the source.
  holdScanGainLoop() {
    const held = Boolean(this.scanRun) && this.scanEngine.state !== 'idle';
    if (held === this.scanGainHeld && this.radio === this.scanGainRadio) return;
    if (this.scanGainHeld && this.scanGainRadio && this.scanGainRadio !== this.radio) holdSourceGainLoop(this.scanGainRadio, 'scan', false);
    holdSourceGainLoop(this.radio, 'scan', held);
    this.scanGainHeld = held;
    this.scanGainRadio = this.radio;
  }

  /** A hopping scan sweeps: no VFO is demodulated or heard, and the display stands still. */
  hoppingSweep() {
    return Boolean(this.scanRun?.hops) && this.scanEngine.state === 'sweeping';
  }

  /** True when the VFO sits inside the capture (displayCentreHz; else the "outside the capture" dialog owns the activation). */
  isVfoInCapture(vfoId) {
    if (!this.radio || this.status !== SDR_STATUS.RUNNING) return true;
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return false;
    // Decimated: a VFO past ±rate/(2N) aliases even inside ±rate/2.
    return Math.abs(vfo.freqHz - this.displayCentreHz()) <= this.effectiveRate() / 2;
  }

  setActiveVfo(vfoId) {
    if (!this.vfos.some(v => v.id === vfoId)) return 'unknown';
    if (!this.isVfoInCapture(vfoId)) return 'outside';
    this.activeVfoId = vfoId;
    this.persistSettings();
    this.emitVfos();
    return 'ok';
  }

  /**
   * Activate a VFO from any entry point (tab click, spectrum click,
   * PgUp/PgDn): 'outside' recentres silently when nobody is left behind
   * or "always re-centre" is set, else asks through the alertdialog the
   * Tune card hosts (sdrRecaptureAsk).
   */
  requestVfo(vfoId) {
    if (this.setActiveVfo(vfoId) !== 'outside') return;
    const leftBehind = this.vfos.filter(v => v.id !== vfoId && this.isVfoInCapture(v.id));
    if (this.settings.autoRecentre || leftBehind.length === 0) {
      // Not awaited (this stays synchronous for its callers): it never
      // rejects, and a refused centre says so on 'sdrRecenterFailed'.
      this.activateVfoWithRecenter(vfoId);
      return;
    }
    eventBus.emit('sdrRecaptureAsk', { vfoId });
  }

  /** Remember "always re-centre" (the outside-capture alertdialog). */
  setAutoRecentre(enabled) {
    this.settings.autoRecentre = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * The dialog's confirm path (and requestVfo's silent one): recenter the
   * capture onto the VFO, then activate it. Resolves true, or false when
   * there is no such VFO or the stick refused the centre. It never
   * rejects: neither caller awaits it. On a refusal nothing
   * moved: the active VFO and the capture stay, the old centre is
   * programmed again (restoreCentre), and 'sdrRecenterFailed'
   * { vfoId, freqHz } names the frequency that failed (the Tune card
   * toasts it).
   */
  async activateVfoWithRecenter(vfoId) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return false;
    let freqHz = vfo.freqHz;
    try {
      // The capture moves (and a held scan VFO goes back first).
      this.stopScanFor('recentred');
      freqHz = vfo.freqHz;
      await this.recenter(this.followCentreFor(freqHz));
    } catch {
      await this.restoreCentre();
      eventBus.emit('sdrRecenterFailed', { vfoId, freqHz });
      return false;
    }
    this.activeVfoId = vfoId;
    this.persistSettings();
    this.emitVfos();
    return true;
  }

  /**
   * Add a VFO at freqHz and make it active; its id, or null at MAX_VFOS.
   * Options: `copyFrom`, the id of a VFO whose demodulator fields the
   * new one copies (a preset's demodulator part: mode, bandwidth,
   * step, squelch thresholds and the rest, but never the squelch switch:
   * a new VFO's squelch is off; never its frequency, mute, solo, notches or
   * tuning mode), so the copied mode wins over `mode`; `bandwidth` and
   * `stepHz` override either (a step off STEP_OPTIONS_HZ, a bandwidth that
   * is not a positive number, and an unknown `copyFrom` are ignored).
   * Without options it is the factory VFO in `mode` at freqHz.
   */
  addVfo(freqHz, mode = DEFAULT_VFO_MODE, { copyFrom = null, bandwidth, stepHz } = {}) {
    if (this.vfos.length >= MAX_VFOS) return null;
    const used = new Set(this.vfos.map(v => v.id));
    const id = VFO_ID_LETTERS.split('').find(letter => !used.has(letter)) ?? `V${this.vfos.length + 1}`;
    const validMode = isVfoMode(mode) ? mode : DEFAULT_VFO_MODE;
    const source = copyFrom === null ? null : this.vfos.find(v => v.id === copyFrom) ?? null;
    const copied = source ? sanitizePart('demod', source) ?? {} : {};
    const vfo = {
      id,
      freqHz: Math.max(0, Math.round(freqHz)),
      mode: validMode,
      bandwidth: defaultBandwidthFor(copied.mode ?? validMode),
      stepHz: DEFAULT_STEP_HZ,
      muted: false,
      ...defaultVfoFields(),
      ...copied,
    };
    if (Number.isFinite(bandwidth) && bandwidth > 0) vfo.bandwidth = Math.round(bandwidth);
    if (STEP_OPTIONS_HZ.includes(stepHz)) vfo.stepHz = stepHz;
    // A new VFO starts with the squelch off, even when it
    // copies one whose squelch is on: the thresholds come along, ready for
    // the switch, the switch does not.
    vfo.squelchEnabled = false;
    this.vfos.push(vfo);
    if (this.status === SDR_STATUS.RUNNING) {
      this.channels.set(id, this.createChannel(vfo));
    }
    this.activeVfoId = id;
    this.persistSettings();
    this.emitVfos();
    return id;
  }

  /**
   * Remove a VFO. Returns what the Undo toast needs to put it back
   * (reinsertVfo): { vfo: a deep copy, index, wasActive, profileKey }. Null
   * for an unknown id, and for the last VFO: the designs never show a
   * VFO-less receiver. `profileKey` is the stick whose list it left, the
   * last one loaded (an Undo never puts one stick's VFO into
   * another's; a plain Disconnect keeps the list, and the Undo with it).
   */
  removeVfo(vfoId) {
    if (this.vfos.length <= 1) return null;
    const index = this.vfos.findIndex(v => v.id === vfoId);
    if (index < 0) return null;
    // The scan VFO goes.
    if (this.scanRun?.vfoId === vfoId) this.stopScanFor('removed');
    const [vfo] = this.vfos.splice(index, 1);
    const wasActive = this.activeVfoId === vfoId;
    this.channels.delete(vfoId);
    this.outsideVfos.delete(vfoId);
    if (wasActive) {
      this.activeVfoId = this.vfos[Math.max(0, index - 1)].id;
    }
    this.persistSettings();
    this.emitVfos();
    return { vfo: copyVfo(vfo), index, wasActive, profileKey: this.lastProfileKey };
  }

  /**
   * Undo a removeVfo: the same VFO (id, frequency, every Radio field) at
   * the same place, active again when it was, with a channel while the
   * stick streams. Returns the id, or null when the id is taken again,
   * the receiver is at MAX_VFOS by now, or another stick's profile was
   * loaded since it was removed: its list is not the one the VFO came
   * from. A Disconnect in between loads nothing, so the Undo stands (like
   * any edit while idle, it lives in memory until the stick's next
   * connect reloads its stored profile).
   * (Not `restoreVfo`: the schedule's tune rollback has that name.)
   */
  reinsertVfo(removed) {
    const vfo = removed?.vfo;
    if (!vfo || typeof vfo.id !== 'string' || !Number.isFinite(vfo.freqHz) || !isVfoMode(vfo.mode)) return null;
    if ((removed.profileKey ?? null) !== this.lastProfileKey) return null;
    if (this.vfos.length >= MAX_VFOS || this.vfos.some(v => v.id === vfo.id)) return null;
    // An older copy carries the 0–100 level: it comes back in dB.
    const { squelch: _level, ...fields } = copyVfo(vfo);
    const restored = { ...fields, ...squelchFieldsOf(vfo) };
    const index = Number.isInteger(removed.index) ? Math.min(Math.max(0, removed.index), this.vfos.length) : this.vfos.length;
    this.vfos.splice(index, 0, restored);
    if (this.status === SDR_STATUS.RUNNING) {
      this.channels.set(restored.id, this.createChannel(restored));
    }
    if (removed.wasActive) this.activeVfoId = restored.id;
    this.persistSettings();
    this.emitVfos();
    return restored.id;
  }

  // --- Presets (global) ---------------------------------------
  // A named set of settings (src/sdr/presets.js): the built-ins are code
  // data, the saved ones ride the settings key beside the bookmarks, saved
  // at once like them. Never a frequency, never a capture setting.

  persistPresets() {
    this.profiles.presets = this.presets;
    this.saveProfilesNow();
  }

  /** A built-in or a saved preset by id, or null. */
  findPreset(id) {
    return builtinPreset(id) ?? this.presets.find(p => p.id === id) ?? null;
  }

  /**
   * Save the receiver's settings as a preset: the parts asked for in
   * `parts` ({ demod, audio, display }, booleans), the demodulator part
   * from `fromVfoId` (the active VFO by default), audio and display from
   * the settings. Returns the new id, or null for an empty name, no part,
   * an unknown VFO, or past MAX_PRESETS. One 'sdrSettings'.
   */
  savePreset({ name, parts = {}, fromVfoId = this.activeVfoId } = {}) {
    const clean = presetName(name);
    if (clean === null || this.presets.length >= MAX_PRESETS) return null;
    const vfo = this.vfos.find(v => v.id === (fromVfoId ?? this.activeVfoId));
    if (parts?.demod === true && !vfo) return null;
    const sources = { demod: vfo, audio: this.settings, display: this.settings };
    const stored = {};
    for (const part of PRESET_PARTS) stored[part] = parts?.[part] === true ? sanitizePart(part, sources[part]) : null;
    if (PRESET_PARTS.every(part => stored[part] === null)) return null;
    const preset = { id: newId('preset'), name: clean, parts: stored };
    this.presets = [...this.presets, preset];
    this.persistPresets();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return preset.id;
  }

  /** Rename a saved preset (a built-in keeps its name); false for an unknown id or an empty name. */
  renamePreset(id, name) {
    const at = this.presets.findIndex(p => p.id === id);
    const clean = presetName(name);
    if (at < 0 || clean === null) return false;
    this.presets = this.presets.map((p, i) => (i === at ? { ...p, name: clean } : p));
    this.persistPresets();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return true;
  }

  /** Delete a saved preset (never a built-in); false when there is no such saved preset. */
  deletePreset(id) {
    if (!this.presets.some(p => p.id === id)) return false;
    this.presets = this.presets.filter(p => p.id !== id);
    this.persistPresets();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return true;
  }

  /**
   * Apply a preset in one call: its demodulator part to `vfoId` (the
   * active VFO by default), its audio and display parts to the receiver.
   * Resolves { ok: true }, or { ok: false, reason } and never rejects:
   * 'unknown' (no such preset), 'noVfo' (no such VFO), 'failed' (a channel
   * setter threw part way: what landed is published, no
   * 'sdrPresetApplied'; nothing known does this); 'notRunning' is
   * reserved and returned by nothing today: a preset applies idle too, the
   * stored VFOs and settings change as with any setter. One 'sdrVfos', one
   * 'sdrSettings', then 'sdrPresetApplied' { presetId, vfoId }. A running
   * scan keeps running (mode, width and squelch changes never stopped it):
   * its meter and its squelch threshold follow the VFO. Airband's
   * "squelch on at Auto" measures the VFO's channel when it can (Auto's own
   * rule); otherwise the squelch goes on at the threshold it has.
   */
  async applyPreset(id, vfoId = this.activeVfoId) {
    const preset = this.findPreset(id);
    if (!preset) return { ok: false, reason: 'unknown' };
    const vfo = this.vfos.find(v => v.id === (vfoId ?? this.activeVfoId));
    if (!vfo) return { ok: false, reason: 'noVfo' };
    try {
      const demod = presetDemodFor(preset, vfo);
      if (demod) {
        const before = { mode: vfo.mode, bandwidth: vfo.bandwidth };
        this.applyPresetDemod(vfo, demod);
        if (preset.parts.demod.squelchAuto === true) {
          // The channel's floor is still the old mode's (it is switched
          // below, and a new chain has measured nothing yet): moved onto the
          // new meter's width, the noise power scaling with its noise
          // bandwidth (WFM → Airband once landed ~13 dB over the
          // AM noise instead of 6).
          const rate = this.effectiveRate();
          const moved = before.mode !== vfo.mode || before.bandwidth !== vfo.bandwidth;
          const offsetDb = moved
            ? 10 * Math.log10(this.meterWidth(rate, vfo.mode, vfo.bandwidth) / this.meterWidth(rate, before.mode, before.bandwidth))
            : 0;
          this.applyAutoSquelch(vfo.id, { floorOffsetDb: Number.isFinite(offsetDb) ? offsetDb : 0 });
        }
        this.driveChannelDemod(vfo);
        if (this.scanRun?.vfoId === vfo.id) this.followScanMeter();
        this.followScanSquelch(vfo.id);
      }
      if (preset.parts.audio) this.applyPresetAudio(preset.parts.audio);
      if (preset.parts.display) this.applyPresetDisplay(preset.parts.display);
    } catch {
      // A channel that could not take the fields (nothing known does this):
      // what landed is published below like the rest, so the UI shows the
      // receiver as it is, and the caller hears it did not apply cleanly.
      this.persistSettings();
      this.emitVfos();
      eventBus.emit('sdrSettings', this.snapshotSettings());
      return { ok: false, reason: 'failed' };
    }
    this.persistSettings();
    this.emitVfos();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    eventBus.emit('sdrPresetApplied', { presetId: preset.id, vfoId: vfo.id });
    return { ok: true };
  }

  /** The demodulator fields onto the VFO (no channel, no publish); a new mode without a width takes the mode's default. */
  applyPresetDemod(vfo, fields) {
    const modeChanged = fields.mode !== undefined && fields.mode !== vfo.mode;
    Object.assign(vfo, fields);
    if (modeChanged && fields.bandwidth === undefined) vfo.bandwidth = defaultBandwidthFor(vfo.mode);
  }

  /**
   * Every demodulator field of the VFO onto its live channel (applyPreset):
   * the per-row setters' calls in one pass, the mode last when it changed
   * (setMode rebuilds the chain and re-applies the mode-scoped fields).
   */
  driveChannelDemod(vfo) {
    const channel = this.channels.get(vfo.id);
    if (!channel) return;
    channel.setSquelchEnabled(vfo.squelchEnabled);
    channel.setSquelchDbfs(vfo.squelchDbfs);
    channel.setSquelchSnrDb(vfo.squelchSnrDb);
    channel.setSquelchOpenOn(vfo.squelchOpenOn);
    channel.setSquelchTailMs(vfo.squelchTailMs);
    channel.setCtcssHz(vfo.ctcssHz);
    channel.setHighpass(vfo.highpass);
    channel.setNrEnabled(vfo.nrEnabled);
    channel.setNrProfile(vfo.nrProfile);
    channel.setNbEnabled(vfo.nbEnabled);
    channel.setAutoNotch(vfo.autoNotch);
    channel.setFilterShape(vfo.filterShape);
    channel.setPassbandHz(vfo.passbandHz);
    channel.setDeviationKhz(vfo.deviationKhz);
    channel.setDeEmphasisUs(vfo.deEmphasisUs);
    channel.setStereo(vfo.stereo);
    channel.setCwPitchHz(vfo.cwPitchHz);
    channel.setRawOutput(vfo.rawOutput);
    // setAgcCustom selects 'custom' itself; the preset's own choice follows.
    channel.setAgcCustom({ thresholdDbfs: vfo.agcThresholdDbfs, decayMs: vfo.agcDecayMs, hangMs: vfo.agcHangMs });
    channel.setAgcPreset(vfo.agcPreset);
    if (channel.getMode() !== vfo.mode) channel.setMode(vfo.mode, vfo.bandwidth);
    else channel.setBandwidth(vfo.bandwidth);
  }

  /** The Audio part onto the settings and the master bus (no publish). */
  applyPresetAudio(audio) {
    if (audio.audioFilter !== undefined) {
      this.settings.audioFilter = audio.audioFilter;
      this.master.setFilter(audio.audioFilter);
    }
    if (audio.bassDb !== undefined) {
      this.settings.bassDb = audio.bassDb;
      this.master.setBassDb(audio.bassDb);
    }
    if (audio.trebleDb !== undefined) {
      this.settings.trebleDb = audio.trebleDb;
      this.master.setTrebleDb(audio.trebleDb);
    }
  }

  /** The Display part onto the settings (no publish), with the Display setters' rules. */
  applyPresetDisplay(display) {
    const s = this.settings;
    if (display.fftSize !== undefined && display.fftSize !== s.fftSize) {
      s.fftSize = display.fftSize;
      this.radio?.setFFTSize?.(display.fftSize);
    }
    for (const key of ['fftWindow', 'averaging', 'colourMap', 'waterfallRows']) {
      if (display[key] !== undefined) s[key] = display[key];
    }
    // The manual range keeps its span whichever field lands first.
    if (display.dbTop !== undefined) s.dbTop = clampDbTop(display.dbTop, display.dbBottom ?? s.dbBottom);
    if (display.dbBottom !== undefined) s.dbBottom = clampDbBottom(display.dbBottom, s.dbTop);
    if (display.dbMode !== undefined) {
      if (display.dbMode === 'once') {
        // setDbMode's rule: 'once' holds the latest measurement.
        const measured = this.measuredDbRange ?? { top: DB_TOP_DEFAULT, bottom: DB_BOTTOM_DEFAULT };
        s.heldDbTop = clampDbTop(Math.round(measured.top), Math.round(measured.bottom));
        s.heldDbBottom = clampDbBottom(Math.round(measured.bottom), s.heldDbTop);
      }
      s.dbMode = display.dbMode;
    }
  }

  // --- Bookmarks (global) ------------------------------------------------

  persistBookmarks() {
    this.profiles.bookmarks = this.bookmarks;
    this.saveProfilesNow();
  }

  /** The whole key goes out now, any pending profile change with it. */
  saveProfilesNow() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    saveJson(config.sdr.settingsStorageKey, this.profiles);
  }

  /**
   * Add a bookmark (the dialog, the VFO bar, the B key) and return it, or
   * null for an unusable core (shapeBookmark). `kind: 'scene'` saves the
   * receiver as it is now instead (captureScene: the rate and decimation
   * from the settings, the capture centre, every VFO and the active one):
   * only the name, group, colour, notes and tags come from the caller, its
   * frequency is the centre. Past MAX_SCENES a scene is refused (null; the
   * UI asks scenesFull() first, to say why). Anything else is a frequency
   * bookmark.
   */
  addBookmark(input) {
    const b = input && typeof input === 'object' ? input : {};
    if (b.kind === 'scene' && this.scenesFull()) return null;
    const shaped = b.kind === 'scene'
      ? shapeBookmark({ ...b, scene: this.captureScene() })
      : shapeBookmark({ ...b, kind: 'frequency' });
    if (!shaped) return null;
    const entry = { id: newId('bm'), ...shaped };
    this.bookmarks = [...this.bookmarks, entry];
    this.persistBookmarks();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return entry;
  }

  /** True when another scene would pass MAX_SCENES (the "Save scene" control's reason). */
  scenesFull() {
    return this.bookmarks.filter(b => b.kind === 'scene').length >= MAX_SCENES;
  }

  /**
   * The receiver as it is now, as a scene (sanitizeScene's shape), or null
   * when something in it could not be stored. Not streaming there is no
   * capture: the scene takes the centre a connect would (the active VFO
   * a quarter of the rate off DC), so applying it later does
   * not put the VFO on DC. While a scan runs it is the receiver
   * Stop returns to, not a moment of the scan: the centre the scan found and
   * the scan VFO as the hold's release puts it back (heldVfoRestore); the
   * other VFOs as they are. A hold's window or frequency stored instead
   * could put the scan VFO outside its own capture once applied.
   */
  captureScene() {
    const active = this.getActiveVfo();
    const idleCentre = active && this.followCentreFor(active.freqHz, {
      rateHz: this.settings.sampleRate / Math.max(1, this.settings.decimation),
      fromHz: 0,
    });
    const run = this.scanRun;
    const running = this.radio && this.status === SDR_STATUS.RUNNING;
    const vfos = run?.hold
      ? this.vfos.map(vfo => {
        const back = vfo.id === run.vfoId ? heldVfoRestore(run.hold, vfo) : null;
        return back ? { ...vfo, ...back } : vfo;
      })
      : this.vfos;
    return sanitizeScene({
      centerHz: running ? (run ? run.startCentreHz : this.displayCentreHz()) : idleCentre,
      sampleRate: this.settings.sampleRate,
      decimation: this.settings.decimation,
      activeIndex: Math.max(0, this.vfos.indexOf(active)),
      vfos,
    });
  }

  /**
   * Patch a bookmark (the edit dialog). Core fields validate strictly —
   * a bad frequency, name or mode rejects the whole patch (null, no
   * partial write); extras shape the same way as on add. A scene's
   * frequency and mode are not editable (they come from the receiver it
   * captured; a patch's freqHz and mode are ignored), it stays hidden from
   * the spectrum and the scan, and `recapture: true` takes the receiver
   * again (the scene keeps its id and place). `kind` never changes here.
   */
  updateBookmark(id, patch) {
    const at = this.bookmarks.findIndex(b => b.id === id);
    if (at < 0) return null;
    const { freqHz, mode, name, recapture = false, kind: _kind, scene: _scene, ...extras } = patch ?? {};
    const prev = this.bookmarks[at];
    const isScene = prev.kind === 'scene';
    if (!isScene && freqHz !== undefined && (!Number.isFinite(freqHz) || freqHz <= 0)) return null;
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) return null;
    if (!isScene && mode !== undefined && mode !== null && !isVfoMode(mode)) return null;
    let next;
    if (isScene) {
      const scene = recapture === true ? this.captureScene() : prev.scene;
      if (!scene) return null;
      next = {
        ...prev,
        ...shapeBookmarkExtras({ ...prev, ...extras }),
        ...SCENE_FIXED,
        freqHz: scene.centerHz,
        ...(name !== undefined ? { name: name.trim().slice(0, 80) } : {}),
        scene,
      };
    } else {
      next = {
        ...prev,
        kind: 'frequency',
        ...shapeBookmarkExtras({ ...prev, ...extras }),
        ...(freqHz !== undefined ? { freqHz: Math.round(freqHz) } : {}),
        ...(mode !== undefined ? { mode } : {}),
        ...(name !== undefined ? { name: name.trim().slice(0, 80) } : {}),
      };
    }
    this.bookmarks = [...this.bookmarks.slice(0, at), next, ...this.bookmarks.slice(at + 1)];
    this.persistBookmarks();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return next;
  }

  /**
   * "Tune to" a bookmark: the active VFO takes its frequency, mode,
   * bandwidth and squelch (each only when the bookmark sets one). A scene
   * is the whole receiver, not a frequency for the active VFO: it is
   * applied (applyScene), and this resolves whether that worked.
   */
  async applyBookmark(id) {
    const bm = this.bookmarks.find(b => b.id === id);
    if (!bm) return false;
    if (bm.kind === 'scene') return (await this.applyScene(id)).ok;
    const vfo = this.getActiveVfo();
    await this.tune(vfo.id, bm.freqHz);
    if (bm.mode) this.setVfoMode(vfo.id, bm.mode);
    if (bm.bandwidthHz) this.setVfoBandwidth(vfo.id, bm.bandwidthHz);
    // A bookmark's squelch is a dBFS threshold (1:1, no conversion
    // left), and a bookmark that names one means the squelch on.
    if (Number.isFinite(bm.squelchDb)) {
      vfo.squelchDbfs = clampSquelchDbfs(bm.squelchDb);
      vfo.squelchEnabled = true;
      this.driveSquelch(vfo.id);
    }
    return true;
  }

  /**
   * Apply a scene (only to a running
   * stick): the whole receiver it saved, or nothing of it. Resolves
   * { ok: true } or { ok: false, reason } and never rejects (the side panel
   * fires it and forgets):
   * - 'unknown': no scene with that id (a frequency bookmark is not one);
   * - 'busy': the filter measurement or the USB test owns the stick, a
   *   connect or disconnect is under way, or another scene is applying;
   * - 'notRunning': no stick streams (idle, or lost), or it was lost or
   *   disconnected while the apply ran;
   * - 'rateFailed': the stick refused the sample rate or the decimation;
   * - 'tuneFailed': the stick refused the centre, the HF path set now
   *   cannot reach it (refused before anything moves), or the new chain
   *   could not be built (the receiver is put back).
   * In order: the rate and the decimation where they differ (their
   * setters, so writeSetting's rollback applies to each, and each
   * publishes its own 'sdrSettings', as every setter must), the centre,
   * then the VFO list is replaced (replaceVfos). A refusal never touches
   * the VFO list, and puts back what the apply set that still holds the
   * scene's value (a decimation the user picked while the stick tuned
   * stays): the centre, then the decimation and the rate through the same
   * setters, then the view.
   */
  async applyScene(id) {
    const bm = this.bookmarks.find(b => b.id === id && b.kind === 'scene');
    if (!bm) return { ok: false, reason: 'unknown' };
    if (this.exclusive || this.usbTestRunning || this.sceneApplying || this.connecting
      || this.status === SDR_STATUS.STARTING || this.status === SDR_STATUS.STOPPING) {
      return { ok: false, reason: 'busy' };
    }
    if (!this.radio || this.status !== SDR_STATUS.RUNNING) return { ok: false, reason: 'notRunning' };
    this.sceneApplying = true;
    try {
      // A scene moves the capture; the scan stops before anything moves
      // (its held VFO back and a hop still on its way landed, so `before`
      // in applySceneOnce is the user's receiver).
      if (this.stopScanFor('scene')) await this.scanSettled();
      return await this.applySceneOnce(bm.scene);
    } catch {
      // applySceneOnce answers for every step and puts the receiver back
      // itself; this only keeps the promise from ever rejecting.
      return { ok: false, reason: 'tuneFailed' };
    } finally {
      this.sceneApplying = false;
    }
  }

  async applySceneOnce(scene) {
    // The session the apply began on: a loss drops the radio, a teardown
    // drops it and ends the stream's epoch, a new connect brings another.
    const radio = this.radio;
    const epoch = this.streamEpoch;
    const profileKey = this.profileKey;
    const live = () => this.radio === radio && this.status === SDR_STATUS.RUNNING && this.streamEpoch === epoch;
    const sameRate = (a, b) => Math.abs(a - b) < 1;
    // A recording takes a scene only as it is (its centre and rate,
    // ±1 Hz, no decimation); the receiver's own scenes need the receiver.
    if (this.isFileSession()) {
      if (Math.abs(scene.centerHz - this.captureCenterHz) > 1 || !sameRate(scene.sampleRate, this.settings.sampleRate)
        || scene.decimation !== this.settings.decimation) {
        return { ok: false, reason: 'sceneNeedsReceiver' };
      }
      this.replaceVfos(scene);
      return { ok: true };
    }
    if (!this.canCentreOn(scene.centerHz)) return { ok: false, reason: 'tuneFailed' };
    const before = {
      sampleRate: this.capabilities.sampleRates.find(rate => sameRate(rate, this.settings.sampleRate)) ?? this.settings.sampleRate,
      decimation: this.settings.decimation,
      centerHz: this.captureCenterHz,
      view: { ...this.view },
    };
    // What the apply asked for (set before each await: a setter whose
    // follow-up threw still changed the value), and whether that value is
    // still the scene's. Only those go back: a change the user made while
    // the apply waited is the newer truth (writeSetting's `seq` rule).
    const asked = { rate: false, decimation: false, centre: false };
    const holds = {
      rate: () => asked.rate && sameRate(this.settings.sampleRate, scene.sampleRate),
      decimation: () => asked.decimation && this.settings.decimation === scene.decimation,
      centre: () => asked.centre && this.captureCenterHz === scene.centerHz,
    };
    // The session ended under the apply (a loss, a Disconnect): nothing
    // more goes to the stick. What the apply set goes back in memory and in
    // that stick's profile, so its Reconnect or next connect starts from the
    // receiver as it was; unless a new session has begun since (a connect
    // under way, or one that loaded a profile), which owns the state now.
    const ended = () => {
      if (!this.radio && !this.connecting && this.status !== SDR_STATUS.STARTING
        && (this.profileKey === null || this.profileKey === profileKey)) {
        if (holds.centre()) this.captureCenterHz = before.centerHz;
        if (holds.decimation()) this.settings.decimation = before.decimation;
        if (holds.rate()) this.settings.sampleRate = before.sampleRate;
        this.view = { ...before.view };
        this.persistSettings(profileKey);
        // A Disconnect has written the profile already and let go of it.
        if (this.profileKey === null) this.flushSettings();
        eventBus.emit('sdrSettings', this.snapshotSettings());
      }
      return { ok: false, reason: 'notRunning' };
    };
    const putBack = async ({ refusedCentre }) => {
      if (holds.centre()) {
        try {
          await this.recenter(before.centerHz);
        } catch {
          await this.restoreCentre();
        }
      } else if (refusedCentre) {
        // The refused recenter may have switched the sampling branch first.
        await this.restoreCentre();
      }
      try {
        if (holds.decimation()) await this.setDecimation(before.decimation);
      } catch {
        // Its own writeSetting kept the factor the chain runs at.
      }
      try {
        if (holds.rate()) await this.setSampleRate(before.sampleRate);
      } catch {
        // The stick refuses its old rate too: a dead stick, which the stream's error path reports.
      }
      // A narrower rate clamped the view on the way; it comes back as it was.
      this.view = { ...before.view };
      this.clampView();
      eventBus.emit('sdrSettings', this.snapshotSettings());
    };
    try {
      try {
        if (!sameRate(scene.sampleRate, this.settings.sampleRate)) {
          asked.rate = true;
          if (!(await this.setSampleRate(scene.sampleRate))) throw new Error('rate');
        }
        if (!live()) return ended();
        if (scene.decimation !== this.settings.decimation) {
          asked.decimation = true;
          await this.setDecimation(scene.decimation);
        }
      } catch {
        // A step that failed because the stick went away is the loss, not a refusal.
        if (!live()) return ended();
        await putBack({ refusedCentre: false });
        return { ok: false, reason: 'rateFailed' };
      }
      if (!live()) return ended();
      try {
        asked.centre = true;
        await this.recenter(scene.centerHz);
      } catch {
        if (!live()) return ended();
        await putBack({ refusedCentre: true });
        return { ok: false, reason: 'tuneFailed' };
      }
      if (!live()) return ended();
      this.replaceVfos(scene);
      return { ok: true };
    } catch {
      // A fault in the chain (a channel that cannot be built): every step
      // above answered for itself, so the receiver goes back as it was.
      if (!live()) return ended();
      await putBack({ refusedCentre: asked.centre });
      return { ok: false, reason: 'tuneFailed' };
    }
  }

  /**
   * The receiver's VFOs become a scene's (applyScene, on a running stick):
   * copies, ids A… in order, the active one by its index, fresh channels at
   * the rate and centre now set, the view on the active VFO inside the
   * capture; then the profile, one 'sdrVfos' and one 'sdrSettings'. The
   * list and its channels are built first and committed together: a
   * channel that cannot be built leaves the receiver's own as they were.
   */
  replaceVfos(scene) {
    const vfos = scene.vfos.map((vfo, i) => {
      const { id: _id, ...fields } = copyVfo(vfo);
      return { id: VFO_ID_LETTERS[i] ?? `V${i + 1}`, ...fields };
    });
    const index = Number.isInteger(scene.activeIndex) ? Math.min(Math.max(0, scene.activeIndex), vfos.length - 1) : 0;
    const active = vfos[index];
    const streaming = Boolean(this.radio) && this.status === SDR_STATUS.RUNNING;
    const channels = streaming ? vfos.map(vfo => [vfo.id, this.createChannel(vfo)]) : [];
    this.vfos = vfos;
    this.activeVfoId = active.id;
    if (streaming) {
      // rebuildChannels' rule: fresh channels have no meter to snap.
      this.channels.clear();
      this.outsideVfos.clear();
      for (const [id, channel] of channels) this.channels.set(id, channel);
      this.view.centerHz = active.freqHz;
      this.clampView();
    }
    this.persistSettings();
    this.emitVfos();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  removeBookmark(id) {
    if (!this.bookmarks.some(b => b.id === id)) return false;
    this.bookmarks = this.bookmarks.filter(b => b.id !== id);
    this.persistBookmarks();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return true;
  }

  /**
   * An import worked out without doing it: importBookmarks commits the
   * plan and previewImport reports it, so the dialog's numbers are what the
   * import then does under the chosen policy. Each valid row is a repeat of
   * an earlier row of the file (`repeats`), else a match of a kept bookmark
   * (`matches`; bookmarkKey: same Hz, same name, any case), else new. Then
   * the policy:
   * - 'keep' adds every row as a bookmark of its own;
   * - 'replace' overwrites the bookmark the key names, same id and same
   *   place: a kept one (`replaced`, each counted once) or one that an
   *   earlier row of the file made or replaced (`folded`: the last copy
   *   wins). The entry's known values win and the rest stays
   *   (carriedFields); a kind change takes the entry whole;
   * - 'skip' (the default) leaves matches and repeats out (`skipped`).
   * An invalid row is skipped, and
   * so is a scene row that would pass MAX_SCENES (`skipped`, and
   * `scenesFull` says how many of them). Every row lands in exactly one of
   * added, replaced, skipped and folded.
   */
  planImport(entries, options) {
    const { duplicates } = importPolicy(options);
    const next = [...this.bookmarks];
    const keptCount = next.length;
    // Where each key lives in `next`: the first kept bookmark with it, or
    // the row of this file that brought it in.
    const where = new Map();
    next.forEach((bm, i) => {
      const key = bookmarkKey(bm);
      if (!where.has(key)) where.set(key, i);
    });
    const fileKeys = new Set();
    const replacedKept = new Set();
    const groups = new Set();
    let scenes = next.filter(bm => bm.kind === 'scene').length;
    const plan = { valid: 0, matches: 0, repeats: 0, added: 0, replaced: 0, skipped: 0, folded: 0, scenesFull: 0 };
    const refuseScene = () => {
      plan.skipped += 1;
      plan.scenesFull += 1;
    };
    for (const raw of Array.isArray(entries) ? entries : []) {
      const shaped = shapeBookmark(raw);
      if (!shaped) {
        plan.skipped += 1;
        continue;
      }
      plan.valid += 1;
      groups.add(shaped.group);
      const key = bookmarkKey(shaped);
      const repeat = fileKeys.has(key);
      fileKeys.add(key);
      const at = where.get(key);
      if (repeat) plan.repeats += 1;
      else if (at !== undefined) plan.matches += 1;
      if (at !== undefined && duplicates === 'skip') {
        plan.skipped += 1;
        continue;
      }
      if (at !== undefined && duplicates === 'replace') {
        const prev = next[at];
        const sceneDelta = (shaped.kind === 'scene' ? 1 : 0) - (prev.kind === 'scene' ? 1 : 0);
        if (scenes + sceneDelta > MAX_SCENES) {
          refuseScene();
          continue;
        }
        scenes += sceneDelta;
        const merged = (prev.kind ?? 'frequency') === shaped.kind
          ? shapeBookmark({ ...prev, ...carriedFields(raw), kind: shaped.kind })
          : null;
        next[at] = { id: prev.id, ...(merged ?? shaped) };
        if (at < keptCount && !replacedKept.has(at)) {
          replacedKept.add(at);
          plan.replaced += 1;
        } else {
          plan.folded += 1;
        }
        continue;
      }
      if (shaped.kind === 'scene') {
        if (scenes >= MAX_SCENES) {
          refuseScene();
          continue;
        }
        scenes += 1;
      }
      if (at === undefined) where.set(key, next.length);
      next.push({ id: newId('bm'), ...shaped });
      plan.added += 1;
    }
    return { next, groups: groups.size, ...plan };
  }

  /**
   * What an import of these parsed drafts holds and what it will do, for
   * the dialog before it runs, under the same options
   * importBookmarks takes: `valid` rows (validated like an add), distinct
   * `groups` among them, `matches` (rows repeating a kept bookmark: "N
   * already here"), `repeats` (rows repeating an earlier row of the file),
   * `duplicates` (the two together), and the outcome planImport works out
   * (added, replaced, skipped, folded, scenesFull). Changes nothing.
   */
  previewImport(entries, options = {}) {
    const { next: _next, ...plan } = this.planImport(entries, options);
    return { ...plan, duplicates: plan.matches + plan.repeats };
  }

  /**
   * Bulk-add parsed file drafts (the import dialog): the plan planImport
   * works out (the policy, the cap, the counting), committed with one
   * persist and one event. Resolves { added, replaced, skipped, folded,
   * scenesFull } (added + replaced + skipped + folded = rows).
   */
  importBookmarks(entries, options = {}) {
    const { next, added, replaced, skipped, folded, scenesFull } = this.planImport(entries, options);
    this.bookmarks = next;
    this.persistBookmarks();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return { added, replaced, skipped, folded, scenesFull };
  }

  /**
   * The bookmark under a VFO (half a step of tolerance, at least 1 Hz).
   * Never a scene: its centre is not a station, and a VFO that happens to
   * sit on it must not take its name.
   */
  matchingBookmark(freqHz, stepHz) {
    const tol = Math.max(1, (Number.isFinite(stepHz) ? stepHz : 0) / 2);
    return this.bookmarks.find(b => b.kind !== 'scene' && Math.abs(b.freqHz - freqHz) <= tol) ?? null;
  }

  // --- Recent frequencies (global) --------------------------------------

  /**
   * Remember a frequency the user typed or picked to tune (the keypad's
   * Tune, the VFO field's typed commit, ⌘K), with the mode it was tuned
   * in: newest first, a frequency already listed moves to the front with
   * its new mode, at most MAX_RECENT_TUNES. Saved at once, like a
   * bookmark. Only those callers use it: a drag, the wheel, a digit swipe,
   * a scan or a recentre never comes through here (no tick does). Returns the
   * entry, or null for a frequency or mode a stored list would drop
   * (shapeRecentTune), with nothing changed.
   */
  rememberRecentTune(freqHz, mode) {
    const entry = shapeRecentTune(freqHz, mode, this.capabilities.maxTuneHz);
    if (!entry) return null;
    this.recentTunes = [entry, ...this.recentTunes.filter(r => r.freqHz !== entry.freqHz)].slice(0, MAX_RECENT_TUNES);
    this.profiles.recentTunes = this.recentTunes;
    this.saveProfilesNow();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return { ...entry };
  }

  // --- Scanner (the engine is src/sdr/scan/) --------------------------------
  // App code (not a port). The engine measures windows of the capture from
  // its own FFT and asks for a hop when the plan has more than one window;
  // this side picks the plan, moves the scan VFO on a hold and
  // back on a release or a stop, keeps a hopping sweep off the display
  // and the settings channel, stops the scan for whatever the user
  // does that moves the scan VFO or the capture and keeps hopping scans
  // and IQ captures apart. A scan outlives client navigation like
  // the stick does (a guide page keeps it running).

  /**
   * One Scanner tab setting. Resolves { ok: true } or { ok: false, reason }:
   * 'invalid' for a value that is not one (lockouts have their own
   * methods), 'scanning' for the plan's own keys (source, range, step,
   * group, list) while a scan runs. The rest reach a running scan at once.
   * Stored in the stick's profile; one 'sdrSettings' (a user's edit, never
   * a tick).
   */
  setScannerOption(key, value) {
    if (!(key in DEFAULT_SCANNER) || key === 'lockouts') return { ok: false, reason: 'invalid' };
    const clean = cleanScanOption(key, value, this.capabilities.maxTuneHz);
    if (clean === undefined) return { ok: false, reason: 'invalid' };
    if (this.scanRun && SCAN_PLAN_KEYS.includes(key)) return { ok: false, reason: 'scanning' };
    this.settings.scanner = { ...this.settings.scanner, [key]: clean };
    if (this.scanRun) {
      if (key === 'threshold' || key === 'thresholdDbfs') {
        const note = this.scanRun.thresholdNote;
        this.scanEngine.setOptions({ threshold: this.scanThreshold() });
        if (this.scanRun.thresholdNote !== note) this.publishScan();
      } else this.scanEngine.setOptions({ [key]: clean });
    }
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return { ok: true };
  }

  /**
   * Start scanning with the stored plan on the active VFO (the scan
   * VFO). Resolves { ok: true } (also when a scan already runs) or
   * { ok: false, reason }, never rejects; a second press while one start
   * runs gets that start:
   * - 'notRunning', 'busy' (the filter measurement, the USB test, a scene
   *   or an IQ file playing, a connect under way);
   * - the plan's own: 'invalid', 'empty', 'tooMany' (with `count`),
   *   'stepTooFine' (with `suggestRate`, the highest effective rate the
   *   stick offers at which the step fits, or null: then only a wider step
   *   helps), 'untunable' (with `freqHz`, a window centre this stick cannot
   *   tune with its HF path now; checked here, never found mid-scan);
   * - 'recordingIq' (the plan would move the capture under an IQ
   *   capture), 'noSquelch' (a squelch threshold on a VFO whose squelch is
   *   off).
   */
  startScan() {
    if (this.scanStarting) return this.scanStarting;
    this.scanStarting = this.startScanOnce().then(result => {
      if (result?.ok) featureUsed('scanner');
      return result;
    }).finally(() => {
      this.scanStarting = null;
    });
    return this.scanStarting;
  }

  async startScanOnce() {
    try {
      // A stopped scan's trip home (or a hop of it still landing) moves the
      // capture: the new plan is laid out after it (bounded).
      await this.scanSettled();
      return this.startScanNow();
    } catch {
      // A fault in the chain (a channel that cannot be built): nothing
      // started, and the start must not reject (the tab fires and forgets).
      if (this.scanRun && !this.scanEngine.active) this.scanRun = null;
      this.holdScanGainLoop();
      return { ok: false, reason: 'unknown' };
    }
  }

  startScanNow() {
    if (!this.radio || this.status !== SDR_STATUS.RUNNING) return { ok: false, reason: 'notRunning' };
    if (this.exclusive || this.usbTestRunning || this.sceneApplying || this.connecting) {
      return { ok: false, reason: 'busy' };
    }
    // A file scans at 1× only (its levels are judged in file time).
    if (this.playbackSpeed() !== 1) return { ok: false, reason: 'speed' };
    // A hop the stick has not answered past the wait above: it holds
    // the control lock, so nothing more is asked of it.
    if (this.pendingScanHop) return { ok: false, reason: 'notAnswering' };
    if (this.scanRun) return { ok: true };
    const vfo = this.getActiveVfo();
    if (!vfo) return { ok: false, reason: 'invalid' };
    const scanner = this.settings.scanner;
    const built = buildChannels(scanner, this.bookmarks, { maxHz: this.capabilities.maxTuneHz });
    if (built.error === 'tooMany') return { ok: false, reason: 'tooMany', count: built.count };
    if (built.error) return { ok: false, reason: built.error };
    const { channels } = built;
    const rate = this.effectiveRate();
    // A recording scans in one window round its own centre, or not at all.
    const plan = planWindows(channels, {
      rateHz: rate,
      captureCentreHz: this.captureCenterHz,
      candidateRates: this.scanCandidateRates(),
      ...(this.isFileSession() ? { fixedCentreHz: this.captureCenterHz } : {}),
    });
    if (!plan.ok) return { ok: false, reason: plan.reason, suggestRate: plan.suggestRate ?? null };
    const moves = plan.hops || plan.recentre;
    if (moves) {
      const blocked = plan.windows.find(w => !this.canScanCentreOn(w.centreHz));
      if (blocked) return { ok: false, reason: 'untunable', freqHz: blocked.centreHz };
      if (this.recordingIq()) return { ok: false, reason: 'recordingIq' };
    }
    // "No squelch": the squelch switched off (a threshold in dB is always one).
    if (scanner.threshold === 'squelch' && vfo.squelchEnabled !== true) {
      return { ok: false, reason: 'noSquelch' };
    }
    const meters = this.scanMeterWidths(vfo, channels, rate);
    this.scanRun = {
      vfoId: vfo.id,
      fromHz: scanner.source === 'range' ? scanner.fromHz : channels[0].freqHz,
      toHz: scanner.source === 'range' ? scanner.toHz : channels.at(-1).freqHz,
      stepHz: scanner.source === 'range' ? scanner.stepHz : null,
      hops: plan.hops,
      recentre: plan.recentre,
      channels,
      startCentreHz: this.captureCenterHz,
      refusedHz: null,
      hold: null,
      // The hop waiting on the stick (its recenter, settled either way), a
      // pause that took the capture home, and the sweep's frozen meters.
      pendingHop: null,
      pausedAway: null,
      // Resume's trip back to the paused window, while it runs, and whether
      // it ends in a resume (a Pause meanwhile calls that off).
      resumeTrip: null,
      resuming: false,
      // The meters as they read before the run: what a hopping sweep shows,
      // frozen once for the whole run.
      preSweepLevels: this.lastLevels,
      frozenLevels: null,
      frozenAtHz: null,
      // The centre the display last showed, while the capture is away from
      // it quietly (a sweep's hops, the trips of a pause); null while
      // the display shows the real capture (recenter, showScanView).
      shownCentreHz: null,
      thresholdNote: null,
    };
    const threshold = this.scanThreshold();
    // The whole plan (its own FFT size included: the engine's 2N retry), with its
    // channels.
    const started = this.scanEngine.start({ ...plan, channels }, {
      dwellMs: scanner.dwellMs,
      resumeMs: scanner.resumeMs,
      onSignal: scanner.onSignal,
      threshold,
      lockouts: scanner.lockouts,
      // The scan VFO's own width: a channel opens only as the local maximum
      // within it, so a WFM station's sidebands are not hits of their own
      // (hardware campaign 2026-10-16, bug 3).
      bandwidthHz: vfo.bandwidth,
      ...meters,
    });
    if (!started) {
      // The engine refused the plan itself (an FFT size it does not take).
      this.scanRun = null;
      return { ok: false, reason: 'invalid' };
    }
    // A file's speed is held while a scan runs.
    if (this.file) this.emitPlayback();
    return { ok: true };
  }

  /**
   * Pause. On a hold the scan VFO stays where it is, audible. Over a
   * hopping sweep (m6) the capture goes back where the scan found it, so
   * the scan VFO is heard and the view makes sense; Resume hops back to the
   * window the sweep paused in and goes on from there.
   */
  pauseScan() {
    const run = this.scanRun;
    // Paused again while Resume's trip back is on its way: the
    // resume is called off; the scan stays paused and goes home again once
    // the hop has landed (resumeAway).
    if (run?.resumeTrip) {
      run.resuming = false;
      return true;
    }
    const away = Boolean(run?.hops) && this.scanEngine.state === 'sweeping';
    // Marked before the engine says 'paused', so its publish does not also
    // show the view (the trip home publishes once).
    if (away) run.pausedAway = true;
    if (!this.scanEngine.pause()) {
      if (away) run.pausedAway = null;
      return false;
    }
    // It cannot reject (its recenter is guarded); the catch says so.
    if (away) run.pausedAway = this.pauseHome(run).catch(() => {});
    return true;
  }

  async pauseHome(run) {
    const radio = this.radio;
    await withTimeout(run.pendingHop ?? Promise.resolve(), SCAN_HOP_TIMEOUT_MS * 2).catch(() => {});
    if (this.scanRun !== run || this.scanEngine.state !== 'paused' || !radio || this.radio !== radio
      || this.status !== SDR_STATUS.RUNNING) return;
    const vfo = this.vfos.find(v => v.id === run.vfoId);
    if (vfo) this.view.centerHz = vfo.freqHz;
    // One 'sdrSettings' for the pause: the recentre's, or the view's when the capture is home already.
    if (this.captureCenterHz !== run.startCentreHz) await this.returnCapture(run.startCentreHz);
    else this.showScanView(vfo);
  }

  /** Go on from a pause; on a hold, the same as Skip. */
  resumeScan() {
    const run = this.scanRun;
    // The trip back is on its way: this press is its resume (also
    // after a Pause called it off), and the engine goes on only once the
    // hop has landed, never on the home capture.
    if (run?.resumeTrip) {
      run.resuming = true;
      return true;
    }
    if (run?.pausedAway && this.scanEngine.state === 'paused') {
      const home = run.pausedAway;
      run.pausedAway = null;
      run.resuming = true;
      const trip = this.resumeAway(run, home);
      run.resumeTrip = trip;
      trip.finally(() => {
        if (run.resumeTrip === trip) run.resumeTrip = null;
      });
      return true;
    }
    return this.scanEngine.resume();
  }

  // Back to the window the sweep paused in (a quiet hop, bounded like the
  // engine's own), then the engine goes on and re-measures that window from
  // a fresh frame. The engine is not told about this hop, so it drops no
  // settle samples after it; the retune resets the stick's FIFO and drops
  // transfers in flight, and at 2.4 MS/s one stale frame is a small risk. A
  // refusal stops the scan as a refused hop does; a Pause meanwhile keeps
  // it paused and takes the capture home again.
  async resumeAway(run, home) {
    const stillOurs = () => this.scanRun === run && this.scanEngine.state === 'paused';
    try {
      await home;
      if (!stillOurs()) return;
      if (run.resuming) {
        const window = this.scanEngine.plan?.windows?.[this.scanEngine.windowIndex];
        // The capture's centre is whole Hz (recenter rounds), a window's
        // may not be: already there is no hop (~120 ms on a real stick).
        if (window && this.captureCenterHz !== Math.round(window.centreHz)) await this.scanHop(window.centreHz);
        if (!stillOurs()) return;
      }
      if (!run.resuming) {
        // Called off by a Pause: home again, and a later Resume starts over.
        run.pausedAway = this.pauseHome(run);
        return;
      }
      run.resuming = false;
      this.scanEngine.resume();
    } catch {
      run.resuming = false;
      if (this.scanRun === run) this.stopScanFor('tuneFailed');
    }
  }

  /** Let go of the held channel (the scan VFO goes back) and sweep on. */
  skipScan() {
    return this.scanEngine.skip();
  }

  /** Stop. True when a scan was running. The user's own Stop ('user') raises no 'sdrScanStopped'. */
  stopScan(reason = 'user') {
    return Boolean(this.stopScanFor(typeof reason === 'string' ? reason : 'user'));
  }

  /**
   * The held channel out of every scan from now on: its key (whole Hz, a
   * string), stored in the stick's profile (at most MAX_SCAN_LOCKOUTS,
   * the oldest dropped), or null with nothing held.
   */
  lockOutScan() {
    const key = this.scanEngine.lockOut();
    if (key === null) return null;
    const lockouts = cleanLockouts([...this.settings.scanner.lockouts.filter(k => k !== key), key]);
    this.settings.scanner = { ...this.settings.scanner, lockouts };
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return key;
  }

  /** Back into the scans. False when it was not locked out. */
  unlockScanChannel(key) {
    const { lockouts } = this.settings.scanner;
    if (!lockouts.includes(key)) return false;
    return this.setScanLockouts(lockouts.filter(k => k !== key));
  }

  clearScanLockouts() {
    if (this.settings.scanner.lockouts.length === 0) return false;
    return this.setScanLockouts([]);
  }

  setScanLockouts(lockouts) {
    this.settings.scanner = { ...this.settings.scanner, lockouts };
    if (this.scanRun) this.scanEngine.setOptions({ lockouts });
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return true;
  }

  /** "Reset statistics": the activity starts over now; the hits stay. */
  resetActivity() {
    this.scanEngine.resetActivity();
  }

  /** The hits as `scan-hits-YYYY-MM-DD.csv` (scanHitsCsv), through downloadBlob. False when there are none. */
  exportScanHits() {
    if (this.scanHits.length === 0) return false;
    const blob = new Blob([scanHitsCsv(this.scanHits)], { type: 'text/csv;charset=utf-8' });
    this.downloadBlob(blob, `scan-hits-${new Date().toISOString().slice(0, 10)}.csv`);
    return true;
  }

  /**
   * Stop a running scan for `reason` (the paths that move the scan VFO
   * or the capture call this first). Returns the stopped run (its
   * `startCentreHz` is where the scan found the capture), or false when
   * none runs. `returnCapture`: whether the capture goes back to where the
   * scan found it; by default yes, unless the trigger moves it itself
   * ('recentred', 'scene', 'schedule'; a 'tuned' caller says) or there is
   * no stick ('lost', 'disconnected', 'profile'). The rest happens in
   * endScanRun, once the engine says it stopped; `scanEnding` is its tail.
   */
  stopScanFor(reason, { returnCapture } = {}) {
    const run = this.scanRun;
    if (!run) return false;
    run.returnCapture = returnCapture ?? !SCAN_STOPS_THAT_MOVE.includes(reason);
    if (!this.scanEngine.stop(reason)) this.endScanRun(reason);
    return run;
  }

  /**
   * After the engine stopped (any reason, its own 'tuneFailed' included):
   * the scan VFO goes back from a hold (the engine calls no onRelease on a
   * stop), 'sdrScanStopped' tells the workspace why at once (not for the
   * user's own Stop, nor for a lost stick, whose banner is the message), and
   * the rest waits for a hop still on its way to the stick: then the
   * capture goes back where the scan found it when it should, and a
   * hopping scan's display comes back with the view on the scan VFO,
   * in one 'sdrSettings'.
   */
  endScanRun(reason) {
    const run = this.scanRun;
    if (!run) return;
    this.scanRun = null;
    if (this.file) this.emitPlayback();
    this.restoreScanHold(run);
    const vfo = this.vfos.find(v => v.id === run.vfoId) ?? null;
    if (run.hops && vfo) this.view.centerHz = vfo.freqHz;
    if (reason !== 'user' && reason !== 'lost') {
      safeEmit('sdrScanStopped', {
        reason,
        vfoId: run.vfoId,
        freqHz: reason === 'tuneFailed' ? run.refusedHz : (vfo?.freqHz ?? null),
      });
    }
    const tail = this.finishScanRun(run, vfo);
    this.scanEnding = tail;
    // Set while the tail runs: what moves the capture next waits for it.
    this.scanTail = tail;
    tail.finally(() => {
      if (this.scanTail === tail) this.scanTail = null;
    });
  }

  async finishScanRun(run, vfo) {
    // The session this scan ran on: a tail outliving it (a reconnect
    // meanwhile) touches nothing of the next one.
    const radio = this.radio;
    const epoch = this.streamEpoch;
    // Bounded: a hop the stick never answers must not hold the tail,
    // and every caller waiting on the tail, for good.
    await withTimeout(run.pendingHop ?? Promise.resolve(), SCAN_HOP_TIMEOUT_MS * 2).catch(() => {});
    if (run.pausedAway) await withTimeout(Promise.resolve(run.pausedAway), SCAN_HOP_TIMEOUT_MS * 2).catch(() => {});
    if (!radio || this.radio !== radio || this.streamEpoch !== epoch || this.status !== SDR_STATUS.RUNNING) return;
    if (run.returnCapture !== false && (run.hops || run.recentre) && this.captureCenterHz !== run.startCentreHz) {
      if (run.hops && vfo) this.view.centerHz = vfo.freqHz;
      await this.returnCapture(run.startCentreHz);
    } else if (run.hops) {
      this.showScanView(vfo);
    }
  }

  /**
   * A stopped scan's tail (a hop still on its way to the stick, the trip
   * home), for the callers that move the capture next. Bounded: a stick
   * that never answers does not hold them up.
   */
  async scanSettled() {
    if (!this.scanTail) return;
    try {
      await withTimeout(this.scanTail, SCAN_HOP_TIMEOUT_MS * 2);
    } catch {
      // A hop the stick never answered: the caller goes on.
    }
  }

  /** The stick that would answer them is gone (teardown, a loss): nothing waits on a hop or a tail of it. */
  dropScanWaits() {
    this.pendingScanHop = null;
    this.scanTail = null;
    this.scanEnding = null;
  }

  /** Back to the centre a scan found (best effort; it never rejects). */
  async returnCapture(centreHz) {
    try {
      await this.recenter(centreHz);
    } catch {
      await this.restoreCentre();
    }
  }

  /** The display again, the view on the scan VFO (centreViewOnVfo's rule), one 'sdrSettings'. */
  showScanView(vfo) {
    if (this.scanRun) this.scanRun.shownCentreHz = null;
    if (vfo) this.view.centerHz = vfo.freqHz;
    this.clampView();
    safeEmit('sdrSettings', this.snapshotSettings());
  }

  /**
   * The engine's hop: a quiet recentre for a hopping plan, an ordinary
   * one for a one-window plan's move at Start. Always settles: bounded by
   * SCAN_HOP_TIMEOUT_MS. The recenter itself is kept as the run's
   * `pendingHop` until the stick answers (a scan that stops meanwhile
   * waits for it before it decides where the capture ends, and no new scan
   * starts over it), and it is quiet only while its run is still the
   * scan's (a late one is said).
   */
  async scanHop(centreHz) {
    const run = this.scanRun;
    const quiet = run?.hops === true;
    const moving = this.recenter(centreHz, { quiet, run });
    const settled = moving.then(() => {}, () => {});
    if (run) run.pendingHop = settled;
    this.pendingScanHop = settled;
    settled.then(() => {
      if (run && run.pendingHop === settled) run.pendingHop = null;
      if (this.pendingScanHop === settled) this.pendingScanHop = null;
    });
    try {
      await withTimeout(moving, SCAN_HOP_TIMEOUT_MS);
    } catch (error) {
      if (run) run.refusedHz = centreHz;
      // Refused: the capture goes back to the centre it had (the refused
      // recenter may have switched the sampling branch first), quietly:
      // the stop publishes once (m3). A hop that never answered asks
      // nothing more of a stick that does not answer.
      if (!error?.timedOut) {
        try {
          await withTimeout(this.restoreCentre({ quiet, run }), SCAN_HOP_TIMEOUT_MS);
        } catch {
          // The stream's own error path reports a dead stick.
        }
      }
      throw error;
    }
  }

  /**
   * A hold: the scan VFO moves to the channel once (its mode and width
   * too when the channel carries them: a bookmark, a list entry with a
   * width), its channel is offset there with its meter snapped, the profile
   * keeps it, one 'sdrVfos'. What it changed is kept, to be undone on the
   * release or the stop (restoreScanHold).
   */
  onScanHold(ch) {
    const run = this.scanRun;
    const vfo = run && this.vfos.find(v => v.id === run.vfoId);
    if (!vfo) return;
    if (run.hold) this.restoreScanHold(run, { publish: false });
    const channel = this.channels.get(vfo.id);
    const prev = { freqHz: vfo.freqHz, mode: vfo.mode, bandwidth: vfo.bandwidth };
    const set = { freqHz: ch.freqHz, mode: null, bandwidth: null };
    const mode = typeof ch.mode === 'string' && isVfoMode(ch.mode) ? ch.mode : null;
    if (mode && mode !== vfo.mode) {
      vfo.mode = mode;
      vfo.bandwidth = ch.bandwidthHz ?? defaultBandwidthFor(mode);
      set.mode = vfo.mode;
      set.bandwidth = vfo.bandwidth;
      channel?.setMode(vfo.mode, vfo.bandwidth);
    } else if (ch.bandwidthHz && ch.bandwidthHz !== vfo.bandwidth) {
      vfo.bandwidth = ch.bandwidthHz;
      set.bandwidth = vfo.bandwidth;
      channel?.setBandwidth(vfo.bandwidth);
    }
    vfo.freqHz = ch.freqHz;
    channel?.setOffset(vfo.freqHz - this.captureCenterHz);
    channel?.snapSignalLevel();
    run.hold = { prev, set };
    this.persistSettings();
    this.emitVfos();
  }

  /** The engine let go of a hold (resume after the silence, Skip, a lockout): the scan VFO goes back. */
  onScanRelease() {
    if (this.scanRun) this.restoreScanHold(this.scanRun);
  }

  /**
   * Undo a hold's moves, each only while the VFO still holds what the hold
   * set (a mode the user picked during the hold is theirs and stays, and
   * the width with it). True when anything moved.
   */
  restoreScanHold(run, { publish = true } = {}) {
    const hold = run.hold;
    run.hold = null;
    const vfo = hold && this.vfos.find(v => v.id === run.vfoId);
    if (!vfo) return false;
    const back = heldVfoRestore(hold, vfo);
    if (!back) return false;
    const channel = this.channels.get(vfo.id);
    if (back.mode !== vfo.mode) {
      vfo.mode = back.mode;
      vfo.bandwidth = back.bandwidth;
      channel?.setMode(vfo.mode, vfo.bandwidth);
    } else if (back.bandwidth !== vfo.bandwidth) {
      vfo.bandwidth = back.bandwidth;
      channel?.setBandwidth(vfo.bandwidth);
    }
    vfo.freqHz = back.freqHz;
    channel?.setOffset(vfo.freqHz - this.captureCenterHz);
    channel?.snapSignalLevel();
    this.persistSettings();
    if (publish) this.emitVfos();
    return true;
  }

  /**
   * Every engine state publish (transitions at once, progress, level and
   * countdown at most 4 times a second of stream): a new `scan` on
   * 'sdrScan', never 'sdrSettings'. `scanStatus` (state, scan
   * VFO, held frequency, hops) is replaced only when one of those changes,
   * so what shows only the state (the tune card's badges) never wakes for a
   * tick. A hopping sweep's display comes back at a hold or a pause.
   */
  onScanState(snapshot) {
    const run = this.scanRun;
    const previous = this.scan.state;
    this.publishScan(snapshot);
    if (!run) return;
    if (snapshot.state === 'idle') {
      this.endScanRun(snapshot.reason);
      this.holdScanGainLoop();
      return;
    }
    this.holdScanGainLoop();
    if (run.hops && previous === 'sweeping' && (snapshot.state === 'holding' || (snapshot.state === 'paused' && !run.pausedAway))) {
      this.showScanView(this.vfos.find(v => v.id === run.vfoId) ?? null);
    }
  }

  // A new `scan` (and, on a transition, a new `scanStatus`) on 'sdrScan'.
  publishScan(snapshot = this.scanEngine.snapshot()) {
    const run = this.scanRun;
    const keep = this.scan;
    this.scan = Object.freeze({
      ...snapshot,
      vfoId: run?.vfoId ?? keep.vfoId,
      fromHz: run?.fromHz ?? keep.fromHz,
      toHz: run?.toHz ?? keep.toHz,
      stepHz: run ? run.stepHz : keep.stepHz,
      thresholdNote: run ? run.thresholdNote : (keep.thresholdNote ?? null),
    });
    const next = {
      state: snapshot.state,
      vfoId: this.scan.vfoId,
      holdFreqHz: snapshot.hold?.freqHz ?? null,
      hops: snapshot.hops,
      fromHz: this.scan.fromHz,
      toHz: this.scan.toHz,
      stepHz: this.scan.stepHz,
      thresholdNote: this.scan.thresholdNote,
    };
    const status = this.scanStatus;
    if (Object.keys(next).some(key => status[key] !== next[key])) this.scanStatus = Object.freeze(next);
    safeEmit('sdrScan', this.scan);
  }

  /** The engine's hits (a new array each time, at most 500) on 'sdrScanHits'. */
  onScanHits(hits) {
    this.scanHits = Object.freeze(hits);
    safeEmit('sdrScanHits', this.scanHits);
  }

  /** The engine's activity ({ since, elapsedMs, rows }, at most once a second of stream) on 'sdrActivity'. */
  onScanActivity(activity) {
    this.activity = Object.freeze(activity);
    safeEmit('sdrActivity', this.activity);
  }

  /**
   * The engine's threshold from the setting: Auto, a level, or the scan
   * VFO's squelch. A squelch that cannot be a level (m2) falls back to Auto
   * and says why in the snapshot (`thresholdNote`): 'squelchOff' (switched
   * off) or 'squelchSnr' (it opens on SNR, not on a level). The level is the
   * VFO's own squelchDbfs, the same number its field shows.
   */
  scanThreshold() {
    const scanner = this.settings.scanner;
    let threshold = { auto: true };
    let note = null;
    if (scanner.threshold === 'manual') threshold = { dbfs: scanner.thresholdDbfs };
    else if (scanner.threshold === 'squelch') {
      const vfo = this.vfos.find(v => v.id === this.scanRun?.vfoId) ?? this.getActiveVfo();
      if (!vfo || vfo.squelchEnabled !== true) note = 'squelchOff';
      else if (vfo.squelchOpenOn === 'snr') note = 'squelchSnr';
      else threshold = { dbfs: vfo.squelchDbfs };
    }
    if (this.scanRun) this.scanRun.thresholdNote = note;
    return threshold;
  }

  /** The scan VFO's squelch changed under a 'squelch' threshold: the engine and the note follow it. */
  followScanSquelch(vfoId) {
    if (this.scanRun?.vfoId !== vfoId || this.settings.scanner.threshold !== 'squelch') return;
    const note = this.scanRun.thresholdNote;
    this.scanEngine.setOptions({ threshold: this.scanThreshold() });
    if (this.scanRun.thresholdNote !== note) this.publishScan();
  }

  /**
   * The meter widths the engine puts its readings on (the VFO squelch's
   * scale), each from a real channel: the scan VFO's own (its live
   * channel), each mode's in the plan, and per channel that carries a mode
   * or a width, that mode and width (a channel with neither takes the
   * scan VFO's). Sets `levelBwHz` on those channels.
   */
  scanMeterWidths(vfo, channels, rate) {
    const live = this.channels.get(vfo.id);
    const levelBwHz = live ? levelNoiseBandwidthHz(live) : this.meterWidth(rate, vfo.mode, vfo.bandwidth);
    const levelBwHzByMode = {};
    for (const ch of channels) {
      if (ch.mode && !(ch.mode in levelBwHzByMode)) levelBwHzByMode[ch.mode] = this.meterWidth(rate, ch.mode, null);
      if (ch.mode || ch.bandwidthHz) {
        ch.levelBwHz = this.meterWidth(rate, ch.mode ?? vfo.mode, ch.bandwidthHz ?? (ch.mode ? null : vfo.bandwidth));
      }
    }
    return { levelBwHz, levelBwHzByMode };
  }

  /** The scan VFO's mode or width changed: the widths that follow it (meters, the local-maximum span) go to the engine. */
  followScanMeter() {
    const run = this.scanRun;
    const vfo = run && this.vfos.find(v => v.id === run.vfoId);
    if (!vfo) return;
    const rate = this.effectiveRate();
    for (const ch of run.channels) {
      if (!ch.mode && ch.bandwidthHz) ch.levelBwHz = this.meterWidth(rate, vfo.mode, ch.bandwidthHz);
    }
    const live = this.channels.get(vfo.id);
    this.scanEngine.setOptions({
      levelBwHz: live ? levelNoiseBandwidthHz(live) : this.meterWidth(rate, vfo.mode, vfo.bandwidth),
      bandwidthHz: vfo.bandwidth,
    });
  }

  /** A real VfoChannel's meter width (levelNoiseBandwidthHz) for this rate, mode and width (null: the mode's default), cached. */
  meterWidth(rate, mode, bandwidth) {
    const key = `${rate}|${mode}|${bandwidth ?? ''}`;
    let hz = this.levelBwCache.get(key);
    if (hz === undefined) {
      if (this.levelBwCache.size >= LEVEL_BW_CACHE_MAX) this.levelBwCache.clear();
      hz = levelNoiseBandwidthHz(new VfoChannel({ sampleRate: rate, mode, bandwidth: bandwidth ?? undefined }));
      this.levelBwCache.set(key, hz);
    }
    return hz;
  }

  /** The effective rates this stick offers (every listed rate ÷ every decimation), an array (planWindows' `candidateRates`). */
  scanCandidateRates() {
    const rates = new Set();
    for (const rate of this.capabilities.sampleRates) for (const factor of DECIMATION_OPTIONS) rates.add(rate / factor);
    return [...rates].sort((a, b) => a - b);
  }

  /** A window centre this stick can tune now: inside the tuner's range and reachable by its HF path. */
  canScanCentreOn(centreHz) {
    const { maxTuneHz } = this.capabilities;
    return isTunableHz(centreHz, maxTuneHz) && this.stickHzFor(centreHz) <= maxTuneHz && this.canCentreOn(centreHz);
  }

  /** An IQ capture is running (a centre that moves would break its one-centre header). */
  recordingIq() {
    if (this.recordings.some(r => r.status === 'active' && r.kind === 'iq')) return true;
    // A Record still opening its files (its rows appear only once
    // they are open). The engine's starting session keeps no mode, so the
    // setting decides: it is the one the start read unless it changed in
    // that moment. Not `busy`, which is also true for a running audio
    // capture whose mode the user has changed since.
    const opening = this.recordingEngine.starting;
    return Boolean(opening) && (opening.mode ?? this.settings.recordMode) !== 'audio';
  }

  // --- Output: RDS + recordings (session state) ----------------------------

  /**
   * Publish the active VFO's RDS decode (or null when it drops). The
   * decoder calls this on field change only — quality ticks ride the
   * same object, throttled decoder-side, never faster than the UI needs.
   * The decode carries `vfoId`, the VFO it was decoded for (the one
   * trackRds fed, else the active one): the tab shows it only while that
   * VFO is active, so a switch never shows one VFO's station on another
   * for the moment before the next block clears it. Every publish is a
   * new object, never edited after (useRds reads it by identity).
   */
  setRds(rds) {
    this.rds = rds && typeof rds === 'object'
      ? {
        ...rds,
        af: [...(rds.af ?? [])],
        vfoId: typeof rds.vfoId === 'string' ? rds.vfoId : (this.rdsTrack?.vfoId ?? this.activeVfoId),
      }
      : null;
    this.emitRds();
  }

  /**
   * 'sdrRds' { rds, supported }: the decode (or null) and whether the
   * capture can carry the subcarrier. Their own channel, so a decode
   * re-renders the RDS tab and the VFO bar's line (useRds), not every
   * panel that reads the settings.
   */
  emitRds() {
    eventBus.emit('sdrRds', { rds: this.rds, supported: this.rdsSupported });
  }

  /** The decoder's onChange: a null over no decode says nothing new, so it emits nothing. */
  onRdsDecode(rds) {
    if (rds === null && this.rds === null) return;
    this.setRds(rds);
  }

  /**
   * Once per block, after the channels ran: decode the active VFO only,
   * only in WFM, only with its RDS region on and only while it is inside
   * the capture (outside, its channel is not demodulated, so there is no
   * composite). `composite` is that VFO's this block, or null.
   * A change of VFO, frequency or mode is another station, and so is the
   * capture losing or regaining the VFO: the decoder resets and the tab
   * clears at once (no stale PS under a new frequency). RDS turned off
   * resets once and stops feeding; Europe ↔ Americas only renames the PTY.
   */
  trackRds(vfo, composite, inside) {
    const region = vfo.rdsRegion ?? 'europe';
    const track = this.rdsTrack;
    if (!track) {
      // The session's first block: nothing to clear yet.
      this.rdsTrack = { vfoId: vfo.id, freqHz: vfo.freqHz, mode: vfo.mode, region, inside };
    } else {
      if (track.vfoId !== vfo.id || track.freqHz !== vfo.freqHz || track.mode !== vfo.mode
        || track.inside !== inside || (track.region === 'off') !== (region === 'off')) {
        this.resetRds();
      }
      // Updated in place: this runs for every USB block.
      track.vfoId = vfo.id;
      track.freqHz = vfo.freqHz;
      track.mode = vfo.mode;
      track.region = region;
      track.inside = inside;
    }
    if (region === 'off' || vfo.mode !== 'wfm' || !inside || !composite) return;
    // A no-op when unchanged; after a reset or a VFO switch it is how the
    // new station's snapshot gets its region.
    this.rdsDecoder.setRegion(region);
    this.rdsDecoder.process(composite.samples, composite.rate);
    // Known once the decoder has seen this rate; published only on a change.
    const supported = this.rdsDecoder.supported;
    if (supported !== this.rdsSupported) {
      this.rdsSupported = supported;
      this.emitRds();
    }
  }

  /** Forget the station: the decoder resets (its null is exempt from its throttle) and the tab clears now. */
  resetRds() {
    this.rdsDecoder.reset();
    if (this.rds !== null) this.setRds(null);
  }

  // --- Decoders ------------------------------------------------------
  // The registry (src/sdr/decoders/registry.js) says what exists; the host
  // runs them on this session's taps. Runs are session state: never stored,
  // stopped by every teardown. Output and the run list travel on their own
  // events ('sdrDecoder:<id>', 'sdrDecoders'), never through sdrSettings.

  /**
   * Every decoder the UI may offer, with whether the capture can feed it
   * now: audio and composite taps against the active VFO, iq taps at
   * `freqHz` (Decode here), else the active VFO's frequency. Frozen, and
   * the same array while nothing in it changed.
   */
  listDecoders({ freqHz = null } = {}) {
    const vfo = this.getActiveVfo();
    const context = {
      caps: this.capabilities,
      captureRateHz: this.effectiveRate(),
      vfo: vfo ? { freqHz: vfo.freqHz, mode: vfo.mode } : null,
      freqHz,
      captureCentreHz: this.displayCentreHz(),
      hopping: this.scanHops(),
    };
    const next = visibleDecoders().map(entry => ({ entry, feedable: feedability(entry, context) }));
    const prev = this.decoderList;
    if (prev && prev.length === next.length && next.every((n, i) => prev[i].id === n.entry.id
      && prev[i].feedable.ok === n.feedable.ok && prev[i].feedable.reason === n.feedable.reason)) return prev;
    this.decoderList = Object.freeze(next.map(({ entry, feedable }) => Object.freeze({
      id: entry.id,
      titleKey: entry.titleKey,
      family: entry.family,
      legalClass: entry.legalClass,
      tap: entry.needs.tap,
      needs: entry.needs,
      runsIn: entry.runsIn,
      views: entry.views,
      exports: entry.exports,
      // The settings form's rows (the entry's own frozen array; [] without).
      settings: entry.settings ?? EMPTY_DECODER_SETTINGS,
      // Where "Decode here" offers it (the entry's frozen array; [] without).
      hintHz: entry.hintHz ?? EMPTY_DECODER_SETTINGS,
      feedable: Object.freeze(feedable),
    })));
    return this.decoderList;
  }

  /**
   * Start a decoder on a target: `{ kind: 'vfo', vfoId }` for an audio or
   * composite tap, `{ kind: 'freq', freqHz }` for an iq tap. Never
   * rejects; a refusal changes nothing. Until the responsibility notice is
   * acknowledged (acknowledgeDecoderNotice, once for every decoder) a start
   * answers `notice`.
   */
  async startDecoder(id, target, { settings = {} } = {}) {
    if (this.status !== SDR_STATUS.RUNNING) return { ok: false, reason: 'notRunning' };
    const entry = decoderById(id);
    if (!entry) return { ok: false, reason: 'unknown' };
    const host = this.decoderHost;
    if (host.runs().some(r => r.id === id)) return { ok: false, reason: 'running' };
    if (host.runs().length >= MAX_DECODER_RUNS) return { ok: false, reason: 'limit' };
    if (needsNotice(entry, this.decoderPrefs.noticeAck)) return { ok: false, reason: 'notice' };
    const tap = entry.needs.tap;
    let vfo = null;
    let freqHz = null;
    // A multi-channel entry runs on a frequency set (`{ kind:
    // 'freqs', freqsHz }`; `{ kind: 'freq', freqHz }` is one channel).
    let freqsHz = null;
    if (entry.needs.channels) {
      freqsHz = target?.kind === 'freqs' && Array.isArray(target.freqsHz) ? [...target.freqsHz]
        : (target?.kind === 'freq' && Number.isFinite(target.freqHz) ? [target.freqHz] : null);
      if (freqsHz === null) return { ok: false, reason: 'noVfo' };
      const check = checkChannels(entry, freqsHz);
      if (!check.ok) return check;
    }
    // A capture run, like an iq one, reads the capture at a frequency (its fixedHz); a captureIq one too.
    const byFreq = tap === 'iq' || tap === 'capture' || tap === 'captureIq';
    if (freqsHz) {
      freqHz = freqsHz[0];
    } else if (byFreq) {
      freqHz = entry.needs.fixedHz ?? (target?.kind === 'freq' && Number.isFinite(target.freqHz) ? target.freqHz : null);
      if (freqHz === null) return { ok: false, reason: 'noVfo' };
    } else {
      vfo = target?.kind === 'vfo' ? this.vfos.find(v => v.id === target.vfoId) ?? null : null;
      if (!vfo) return { ok: false, reason: 'noVfo' };
    }
    const fit = feedability(entry, {
      caps: this.capabilities,
      captureRateHz: this.effectiveRate(),
      vfo: vfo ? { freqHz: vfo.freqHz, mode: vfo.mode } : null,
      freqHz,
      freqsHz,
      captureCentreHz: this.captureCenterHz,
      hopping: this.scanHops(),
    });
    if (!fit.ok) return fit;
    const runTarget = freqsHz ? { kind: 'freqs', freqsHz } : (byFreq ? { kind: 'freq', freqHz } : { kind: 'vfo', vfoId: vfo.id });
    const result = await host.start(entry, runTarget, {
      // The entry's defaults under what the caller chose.
      ...defaultDecoderSettings(entry),
      ...settings,
      freqHz: freqHz ?? vfo.freqHz,
      // The VFO's mode (rtty's sideband); the host keeps it current.
      ...(vfo ? { vfoMode: vfo.mode } : {}),
      receiverGrid: this.decoderPrefs.receiverGrid,
      // An orbit entry (meteor) gets the stored TLE text too.
      ...(entry.needs.orbit ? { tle: this.decoderPrefs.tle?.text ?? null } : {}),
    });
    if (result.ok) {
      host.syncVfos(this.vfos);
      this.syncDecoderPassbands();
      this.armDecoderStall();
      featureUsed(id);
    }
    return result;
  }

  /**
   * A running multi-channel run's new frequency set (add or
   * remove a channel; the channels that stay keep their decoder). The run
   * list goes out on 'sdrDecoders'. A channel outside the capture is taken
   * and marked, not refused.
   * @returns {{ ok: true } | { ok: false, reason: 'span'|'max'|'duplicate'|'notRunning' }}
   */
  setDecoderChannels(id, freqsHz) {
    if (this.status !== SDR_STATUS.RUNNING) return { ok: false, reason: 'notRunning' };
    return this.decoderHost.setRunChannels(id, Array.isArray(freqsHz) ? [...freqsHz] : freqsHz);
  }

  /** A hopping scan runs (any state): iq decoders are not offered. */
  scanHops() {
    return Boolean(this.scanRun?.hops);
  }

  /**
   * While runs exist, a 1 s watchdog sees whether blocks still
   * come; after DECODER_STALL_MS without one (a paused or stalled file) every
   * decoding run goes back to listening, as nothing is being decoded. It
   * goes away with the last run.
   */
  armDecoderStall() {
    if (this.decoderStallTimer) return;
    this.decoderLastBlockAt = Date.now();
    this.decoderStallTimer = setInterval(() => {
      if (!this.decoderHost.active) {
        this.disarmDecoderStall();
        return;
      }
      const now = Date.now();
      if (now - this.decoderLastBlockAt >= DECODER_STALL_MS) this.decoderHost.stalled(now);
    }, 1000);
  }

  disarmDecoderStall() {
    if (!this.decoderStallTimer) return;
    clearInterval(this.decoderStallTimer);
    this.decoderStallTimer = null;
  }

  /** Stop a run: `{ ok: true }`, or `notRunning` when it was not running. */
  stopDecoder(id) {
    const stopped = this.decoderHost.stop(id, 'user');
    this.syncDecoderPassbands();
    return stopped ? { ok: true } : { ok: false, reason: 'notRunning' };
  }

  /**
   * A run with needs.passbandHz (FT8, FT4 reach 3 kHz, USB's default is
   * 2.7): the VFO is widened once while it is in a mode the run reads, and
   * goes back when the last such run has gone, only if still at that width.
   * A later narrowing is the user's and stays; the card says while it holds.
   */
  syncDecoderPassbands() {
    if (this.syncingPassbands) return;
    this.syncingPassbands = true;
    try {
      const widened = this.decoderPassbands;
      const running = new Set();
      for (const run of this.decoderHost.runs()) {
        const entry = decoderById(run.id);
        const hz = entry?.needs.passbandHz;
        const vfo = hz && run.target?.kind === 'vfo' ? this.vfos.find(v => v.id === run.target.vfoId) : null;
        if (!vfo) continue;
        running.add(run.id);
        if (!entry.needs.modes.includes(vfo.mode)) {
          widened.delete(run.id);
          this.decoderHost.setRunPassband(run.id, null);
          continue;
        }
        if (!widened.has(run.id)) {
          const other = [...widened.values()].find(w => w.vfoId === vfo.id);
          widened.set(run.id, { vfoId: vfo.id, fromHz: other ? other.fromHz : vfo.bandwidth, toHz: other ? other.toHz : Math.max(hz, vfo.bandwidth), changed: other ? other.changed : vfo.bandwidth < hz });
          if (vfo.bandwidth < hz) this.setVfoBandwidth(vfo.id, hz);
        }
        const rec = widened.get(run.id);
        this.decoderHost.setRunPassband(run.id, rec.changed && vfo.bandwidth === rec.toHz ? rec.toHz : null);
      }
      for (const [id, rec] of widened) {
        if (running.has(id)) continue;
        widened.delete(id);
        const shared = [...widened.values()].some(w => w.vfoId === rec.vfoId);
        const vfo = this.vfos.find(v => v.id === rec.vfoId);
        if (!shared && vfo && rec.changed && vfo.bandwidth === rec.toHz) this.setVfoBandwidth(vfo.id, rec.fromHz);
      }
    } finally {
      this.syncingPassbands = false;
    }
  }

  /** New settings for a running decoder (merged into its own). */
  setDecoderSettings(id, settings = {}) {
    return this.decoderHost.patchSettings(id, settings) ? { ok: true } : { ok: false, reason: 'notRunning' };
  }

  /**
   * A run's Listen (its PCM becomes the mix; one run at a time,
   * the VFOs back when it goes off or the run stops). The run list says
   * `listen` on 'sdrDecoders'.
   * @returns {{ ok: true } | { ok: false, reason: 'notRunning'|'noAudio' }}
   */
  setDecoderListen(id, on) {
    return this.decoderHost.setListen(id, Boolean(on));
  }

  /** The run list (frozen; the same array until a value changes). */
  getDecoderRuns() {
    return this.decoderHost.runs();
  }

  /** A run's last output (frozen), or null. */
  getDecoderOutput(id) {
    return this.decoderHost.output(id);
  }

  /** The responsibility notice was read: stored at once, so every decoder start goes ahead from now on. */
  acknowledgeDecoderNotice() {
    this.decoderPrefs = { ...this.decoderPrefs, noticeAck: NOTICE_VERSION };
    this.persistDecoderPrefs();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /** The receiver's locator (4 or 6 characters, typed or from the Geolocation button), or null to clear it. */
  setDecoderReceiver(grid) {
    const clean = grid === null ? null : normalizeGrid(grid);
    if (grid !== null && clean === null) return { ok: false, reason: 'invalid' };
    this.decoderPrefs = { ...this.decoderPrefs, receiverGrid: clean };
    this.persistDecoderPrefs();
    for (const run of this.decoderHost.runs()) this.decoderHost.patchSettings(run.id, { receiverGrid: clean });
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return { ok: true };
  }

  /**
   * The TLE text (pasted, or fetched by fetchDecoderTle), shape
   * checked by tleText.js, stored at once as `decoders.tle = { text,
   * savedAt }` and handed as the `tle` setting to every running entry with
   * `needs.orbit`; null clears it. A refusal changes nothing.
   * `fetched` (`{ set, at }`, from fetchDecoderTle only) is kept with the text.
   * @returns {{ ok: true, count: number } | { ok: false, reason: 'shape'|'checksum'|'tooLong'|'tooMany' }}
   */
  setDecoderTle(text, fetched) {
    let tle = null;
    let count = 0;
    if (text !== null) {
      const check = checkTleText(text);
      if (!check.ok) return { ok: false, reason: check.reason };
      tle = { text: check.text, savedAt: new Date().toISOString(), ...(fetched && { fetched }) };
      count = check.count;
    }
    this.decoderPrefs = { ...this.decoderPrefs, tle };
    this.persistDecoderPrefs();
    for (const run of this.decoderHost.runs()) {
      if (decoderById(run.id)?.needs.orbit) this.decoderHost.patchSettings(run.id, { tle: tle?.text ?? null });
    }
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return { ok: true, count };
  }

  /**
   * Fetch the TLE text from CelesTrak, on a
   * press only, through the one import() of tleFetch.js. The set is
   * `catalogue`, else the catalogue numbers of the stored TLE, else the
   * Meteor default. A set asked within the last 2 h (an HTTP answer of any
   * status counts; a network failure does not) is not asked again:
   * `recent` with `nextAtMs`. A good text is stored through setDecoderTle,
   * with its set and time. Never rejects; two presses share one fetch.
   * @returns {Promise<{ ok: true, count: number } | { ok: false, reason: 'recent'|'catalogue'|'network'|'status'|'tooLong'|'shape'|'checksum'|'tooMany', status?: number, nextAtMs?: number }>}
   */
  fetchDecoderTle(options) {
    this.tleFetching ??= import('./tleFetch.js').then(m => m.fetchForService(this, options)).catch(() => ({ ok: false, reason: 'network' })).finally(() => {
      this.tleFetching = null;
    });
    return this.tleFetching;
  }

  persistDecoderPrefs() {
    this.profiles.decoders = this.decoderPrefs;
    this.saveProfilesNow();
  }

  emitRecordings(structural) {
    // A capture that ends lets the file's transport seek and change speed again.
    if (structural && this.file) this.emitPlayback();
    const list = this.recordings.map(r => ({ ...r }));
    eventBus.emit('sdrRecordings', list);
    // The tab count reads settings: structural changes (add, finish,
    // remove) emit there too, progress ticks stay on the fast channel.
    if (structural) eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * Register a capture the recording engine started (status 'active',
   * zeroed counters). Returns the entry, or null for a bad file name.
   */
  addRecording({ fileName, format, kind = 'audio', startedAt = new Date().toISOString() }) {
    if (typeof fileName !== 'string' || fileName.trim() === '') return null;
    const entry = {
      id: newId('rec'),
      fileName: fileName.trim(),
      format: typeof format === 'string' && format !== '' ? format : 'Audio',
      kind: kind === 'iq' ? 'iq' : 'audio',
      status: 'active',
      // Stopped, the file still being finished (the engine's setSaving).
      saving: false,
      paused: false,
      playing: false,
      durationSec: 0,
      bytes: 0,
      startedAt,
    };
    this.recordings = [...this.recordings, entry];
    this.emitRecordings(true);
    return entry;
  }

  /** A progress tick for a running capture (duration/bytes only). */
  updateRecordingProgress(id, { durationSec, bytes }) {
    const at = this.recordings.findIndex(r => r.id === id);
    if (at < 0 || this.recordings[at].status !== 'active') return false;
    const next = [...this.recordings];
    next[at] = {
      ...next[at],
      durationSec: Math.max(0, Math.floor(Number(durationSec) || 0)),
      bytes: Math.max(0, Math.round(Number(bytes) || 0)),
    };
    this.recordings = next;
    this.emitRecordings(false);
    return true;
  }

  /**
   * Close a capture with its final counters (the engine finalized it).
   * `failed`: its file could not be finished (status 'failed': nothing to
   * play or download, Delete only).
   */
  finishRecording(id, { durationSec = 0, bytes = 0, failed = false } = {}) {
    const at = this.recordings.findIndex(r => r.id === id);
    if (at < 0) return false;
    const next = [...this.recordings];
    next[at] = {
      ...next[at],
      status: failed ? 'failed' : 'done',
      saving: false,
      durationSec: Math.max(0, Math.floor(Number(durationSec) || 0)),
      bytes: Math.max(0, Math.round(Number(bytes) || 0)),
    };
    this.recordings = next;
    this.emitRecordings(true);
    return true;
  }

  /** The squelch gate's live state on an active row (fast channel). */
  setRecordingPaused(id, paused) {
    return this.patchRecording(id, { paused });
  }

  /** The row's playback state (fast channel; rare, but not structural). */
  setRecordingPlaying(id, playing) {
    return this.patchRecording(id, { playing });
  }

  patchRecording(id, patch) {
    const at = this.recordings.findIndex(r => r.id === id);
    if (at < 0) return false;
    const next = [...this.recordings];
    next[at] = { ...next[at], ...patch };
    this.recordings = next;
    this.emitRecordings(false);
    return true;
  }

  /**
   * Drop a list entry. An active one is cancelled first (no file, no
   * download — Delete is not Stop); finished bytes are discarded.
   */
  removeRecording(id) {
    const entry = this.recordings.find(r => r.id === id);
    if (!entry) return false;
    if (entry.status === 'active') {
      this.recordingEngine.cancel(id).catch(() => {});
    }
    this.recordingEngine.discard(id);
    this.recordings = this.recordings.filter(r => r.id !== id);
    this.emitRecordings(true);
    return true;
  }

  /**
   * The row actions. All three need the recording engine (capture,
   * playback, file bytes), so without it they refuse (false) and the
   * rows render them disabled with the pending reason.
   */
  stopRecording(id) {
    if (!this.recordingEngine || typeof this.recordingEngine.stop !== 'function') return false;
    return this.recordingEngine.stop(id);
  }

  playRecording(id) {
    if (!this.recordingEngine || typeof this.recordingEngine.play !== 'function') return false;
    // An IQ file plays through the stick's paused chain: not while the
    // filter measurement owns it.
    if (this.exclusive && this.recordings.find(r => r.id === id)?.kind === 'iq') return { ok: false, reason: 'busy' };
    return this.recordingEngine.play(id);
  }

  downloadRecording(id) {
    if (!this.recordingEngine || typeof this.recordingEngine.download !== 'function') return false;
    return this.recordingEngine.download(id);
  }

  /**
   * Start a capture of the active VFO with the section's settings.
   * Returns { ok: true } or { ok: false, reason } ('notRunning' with
   * no live stick, else the engine's reason). A schedule fire passes
   * its own stop-after.
   */
  async startRecording({ stopAfterMin = null } = {}) {
    if (this.status !== SDR_STATUS.RUNNING || !this.radio) return { ok: false, reason: 'notRunning' };
    if (this.exclusive) return { ok: false, reason: 'busy' };
    // The engine's own 'busy', answered here before the epoch below is
    // touched: `recordingEpoch` belongs to the one start in flight (the
    // engine runs one at a time). A refused start that re-stamped it would
    // let a start begun on a stream that has since ended go live on the
    // next one (addEntry compares the two).
    if (this.recordingEngine.busy) return { ok: false, reason: 'busy' };
    // A file plays its capture at another speed than 1× with the
    // audio held: nothing to record then.
    if (this.playbackSpeed() !== 1) return { ok: false, reason: 'speed' };
    // An IQ file states one centre, and a hopping scan moves it.
    if (this.scanRun?.hops && (this.settings.recordMode === 'iq' || this.settings.recordMode === 'both')) {
      return { ok: false, reason: 'scanning' };
    }
    const vfo = this.getActiveVfo();
    const fileBase = renderFileName(this.settings.nameTemplate, { freqHz: vfo.freqHz, mode: vfo.mode });
    const epoch = this.streamEpoch;
    this.recordingEpoch = epoch;
    const result = await this.startEngineRecording({
      fileBase,
      mode: this.settings.recordMode,
      audioFormat: this.settings.audioFormat,
      iqFormat: this.settings.iqFormat,
      // The source's native samples (the SigMF datatype; cu8 on an RTL stick).
      sampleFormat: this.capabilities.sampleFormat,
      gate: this.settings.squelchGate,
      stopAfterMin: stopAfterMin ?? this.settings.stopAfterMin,
    });
    // Abandoned because the stream ended meanwhile: say so, not the
    // engine's 'writeError' (nothing failed to write).
    if (!result?.ok && epoch !== this.streamEpoch) return { ok: false, reason: 'notRunning' };
    // A schedule's own start (it passes its stop-after) is not the person using it.
    if (result?.ok && stopAfterMin === null) featureUsed('recording');
    return result;
  }

  /** The engine's start, and a file transport told what the capture now holds still (seek, speed). */
  async startEngineRecording(options) {
    try {
      return await this.recordingEngine.start(options);
    } finally {
      if (this.file) this.emitPlayback();
    }
  }

  /**
   * Record or stop, whichever applies: the R key and the VFO bar's Record
   * button (the rail's Start and the Output row's Stop drive the same
   * session). Resolves { ok: true, started: true } after a start,
   * { ok: true, started: false } after a stop, or startRecording's
   * { ok: false, reason }. A second press while one toggle runs (the files
   * still opening, or still finalising) gets that toggle: a double press
   * is one action, not a start followed by a 'busy' refusal. A capture that
   * another surface stopped (the Output row, the time limit, a rate change)
   * is still recording until its files are finished: the engine ends the
   * session at once, but the rows stay 'active' through finalizeSink
   * (seconds for a big IQ file), and every Record control shows Stop until
   * then. A press in that window is the stop already under way: it
   * resolves as a stop and never starts a new capture. Once the
   * rows are marked saving it resolves { ok: true, started: false, saving:
   * true }, also for a second press while this toggle's own stop finishes
   * the files, so the control can say "still saving" instead of looking
   * dead (the first press resolves as the stop it is).
   */
  toggleRecording() {
    if (this.recordingSaving()) return Promise.resolve({ ok: true, started: false, saving: true });
    if (this.recordToggle) return this.recordToggle;
    this.recordToggle = this.toggleRecordingOnce().finally(() => {
      this.recordToggle = null;
    });
    return this.recordToggle;
  }

  /** A stopped capture's files are still being finished (rows 'active' and saving). */
  recordingSaving() {
    return this.recordings.some(r => r.status === 'active' && r.saving === true);
  }

  async toggleRecordingOnce() {
    if (this.recordingEngine.activeEntryIds().length > 0) {
      await this.stopActiveRecording();
      return { ok: true, started: false };
    }
    if (this.recordings.some(r => r.status === 'active')) return { ok: true, started: false };
    const result = await this.startRecording();
    return result?.ok ? { ok: true, started: true } : result;
  }

  /**
   * Stop the running session, whichever entry the caller has in hand: one
   * id stops the whole session (an audio + IQ capture's two files
   * together). True when a session was stopped.
   */
  async stopActiveRecording() {
    const [id] = this.recordingEngine.activeEntryIds();
    if (id === undefined) return false;
    return (await this.recordingEngine.stop(id)) === true;
  }

  /** The Downloads fallback: a blob out through an anchor click. */
  downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Revoke on a tick (at once breaks Firefox's download).
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /**
   * A planned recording's start: it records what was planned, the stored
   * frequency and mode, not whatever the active VFO is tuned to by now
   * (the active VFO is tuned there first, and the capture follows it if
   * it would be outside), for the minutes LEFT of its window (a fire
   * after a reload or a sleep is late). A failure toasts where the
   * section listens. While the stick is still starting the entry waits:
   * connect re-arms the schedule once it settles, so an entry already in
   * its window at connect records instead of being missed.
   */
  async fireScheduleEntry(entry) {
    if (this.status === SDR_STATUS.STARTING) return;
    // removeScheduleEntry re-arms the timer for the next entry.
    this.removeScheduleEntry(entry.id);
    // A recording is no receiver to record from; the entry is missed,
    // as with no stick running.
    if (this.isFileSession()) {
      eventBus.emit('sdrRecordingAutoStopped', 'notRunning');
      return;
    }
    // The engine's wall clock, the one the window was armed by.
    const endsAt = Date.parse(entry.startUtc) + entry.minutes * 60000;
    const minutesLeft = (endsAt - this.recordingEngine.wallNow()) / 60000;
    if (this.status === SDR_STATUS.RUNNING && this.radio) {
      // The plan's tune takes the active VFO and maybe the capture; an
      // IQ capture would also refuse a hopping scan. A hop of it still
      // on its way lands first, so the capture ends where the plan asked.
      if (this.stopScanFor('schedule')) await this.scanSettled();
      const vfo = this.getActiveVfo();
      const before = { freqHz: vfo.freqHz, mode: vfo.mode, bandwidth: vfo.bandwidth };
      if (vfo.mode !== entry.mode) this.setVfoMode(vfo.id, entry.mode);
      try {
        await this.tune(vfo.id, entry.freqHz);
        if (!this.isVfoInCapture(vfo.id)) await this.recenter(this.followCentreFor(entry.freqHz));
      } catch {
        // The stick refused the frequency: a file named after it would
        // hold something else, so nothing is recorded, the VFO goes back
        // to where the user had it, and the user is told.
        await this.restoreVfo(vfo.id, before);
        eventBus.emit('sdrRecordingAutoStopped', 'tuneFailed');
        return;
      }
    }
    const result = await this.startRecording({ stopAfterMin: minutesLeft });
    if (!result.ok) eventBus.emit('sdrRecordingAutoStopped', result.reason);
  }

  /** Put a VFO back after a refused tune (frequency, mode, bandwidth, and the hardware centre). */
  async restoreVfo(vfoId, { freqHz, mode, bandwidth }) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    if (vfo.mode !== mode || vfo.bandwidth !== bandwidth) this.setVfoMode(vfoId, mode, bandwidth);
    vfo.freqHz = freqHz;
    // The refused recenter may have switched the sampling branch first:
    // re-program the centre the stick was on.
    try {
      await this.recenter(this.captureCenterHz);
    } catch {
      // Still refused: the stream's own error path reports a dead stick.
    }
    this.channels.get(vfoId)?.setOffset(vfo.freqHz - this.captureCenterHz);
    this.persistSettings();
    this.emitVfos();
  }

  expireScheduleEntry(entry) {
    this.removeScheduleEntry(entry.id);
  }

  rearmSchedule() {
    // Suspended while "Measure tuner filter" owns the stick; its exit
    // re-arms (an entry whose window opened meanwhile fires then).
    if (this.exclusive && !this.exclusive.reapplying) {
      this.recordingEngine.disarmSchedule();
      return;
    }
    const next = this.nextScheduleEntry();
    if (next) this.recordingEngine.armSchedule(next);
    else this.recordingEngine.disarmSchedule();
  }

  // --- Spectrum view (session state) -------------------------------------

  /** The capture width the view zooms inside (post-decimation rate). */
  captureWidthHz() {
    const rate = this.radio?.getSampleRate?.() ?? this.settings.sampleRate;
    // The factor the chain runs: the view clamps to what it shows.
    return Math.max(VIEW_MIN_WIDTH_HZ, Math.round(rate / this.runningDecimation()));
  }

  clampView() {
    const capture = this.captureWidthHz();
    // Round the centre the user sees, not a hop's window.
    const centre = this.displayCentreHz();
    this.view.widthHz = Math.min(capture, Math.max(VIEW_MIN_WIDTH_HZ, Math.round(this.view.widthHz)));
    const half = Math.max(0, (capture - this.view.widthHz) / 2);
    this.view.centerHz = Math.min(centre + half, Math.max(centre - half, Math.round(this.view.centerHz)));
  }

  setViewWidth(widthHz) {
    if (!Number.isFinite(widthHz)) return;
    this.view.widthHz = widthHz;
    this.clampView();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setViewCenter(centerHz) {
    if (!Number.isFinite(centerHz)) return;
    this.view.centerHz = centerHz;
    this.clampView();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * Width and centre in one step (a pinch frame on the spectrum): the view
   * setViewWidth then setViewCenter would leave, with one sdrSettings
   * instead of two (each re-renders the SDR UI). A non-finite value is
   * ignored, as its own setter ignores it.
   */
  setViewWindow(centerHz, widthHz) {
    const width = Number.isFinite(widthHz);
    const centre = Number.isFinite(centerHz);
    if (!width && !centre) return;
    if (width) this.view.widthHz = widthHz;
    if (centre) this.view.centerHz = centerHz;
    this.clampView();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /** Zoom in/out around the view center (the toolbar buttons). */
  zoomSpectrum(direction) {
    const factor = direction === 'out' ? VIEW_ZOOM_STEP : 1 / VIEW_ZOOM_STEP;
    this.view.widthHz = this.view.widthHz * factor;
    this.clampView();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /** Centre the view on the active VFO (C), clamped into the capture. */
  centreViewOnVfo() {
    this.view.centerHz = this.getActiveVfo().freqHz;
    this.clampView();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  resetView() {
    this.view.widthHz = this.captureWidthHz();
    this.view.centerHz = this.captureCenterHz;
    this.clampView();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  // --- Display spectrum --------------------------------------------------
  // Corrected capture IQ in, dB frames out on 'sdrSpectrum' (the canvases
  // subscribe directly — React state never sees 30 fps). The auto-range
  // measurement rides along at 2 Hz (the Display fields tick, nothing more).

  tapDisplaySpectrum(I, Q) {
    // A hopping scan's display stands still while it sweeps (no frames,
    // no dB range measurement: each would be a different window); it moves
    // again at a hold, a pause and a stop.
    if (this.scanRun?.hops && this.scanEngine.state === 'sweeping') return;
    const size = this.settings.lowCpu
      ? Math.max(1024, this.settings.fftSize >> 1)
      : this.settings.fftSize;
    this.spectrum.configure({
      fftSize: size,
      window: this.settings.fftWindow,
      averaging: this.settings.averaging,
    });
    this.spectrum.feed(I, Q);
    const now = performance.now();
    if (now - this.lastDisplaySpectrumAt < 1000 / this.settings.frameRate) return;
    this.lastDisplaySpectrumAt = now;
    const frame = this.spectrum.analyze(now);
    if (!frame) return;
    const sampleRate = this.captureWidthHz();
    eventBus.emit('sdrSpectrum', {
      db: frame.db.slice(),
      peak: this.settings.peakHold ? frame.peak.slice() : null,
      min: this.settings.minHold ? frame.min.slice() : null,
      fftSize: frame.db.length,
      sampleRate,
      centerHz: this.captureCenterHz,
      rbwHz: sampleRate / frame.db.length,
      // The file's own time of this frame (null on a live source), the
      // burst marks' clock in a file session.
      fileMs: this.fileClockMs(),
    });
    if (now - this.lastMeasuredAt >= 500) {
      this.lastMeasuredAt = now;
      // Display dB (post-offset): the range, the paint, the tooltip, the
      // signals and the probes all meet in calibrated units.
      const off = this.settings.dbmOffset;
      this.setMeasuredDbRange(frame.ceilDb + DB_AUTO_MARGIN_DB + off, frame.floorDb - DB_AUTO_MARGIN_DB + off);
    }
  }

  setVfoMode(vfoId, mode, bandwidth) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !isVfoMode(mode)) return;
    vfo.mode = mode;
    vfo.bandwidth = bandwidth ?? defaultBandwidthFor(mode);
    this.channels.get(vfoId)?.setMode(mode, vfo.bandwidth);
    if (this.scanRun?.vfoId === vfoId) this.followScanMeter();
    this.persistSettings();
    this.emitVfos();
  }

  setVfoBandwidth(vfoId, bandwidth) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.bandwidth = bandwidth;
    this.channels.get(vfoId)?.setBandwidth(bandwidth);
    if (this.scanRun?.vfoId === vfoId) this.followScanMeter();
    this.persistSettings();
    this.emitVfos();
  }

  setVfoStep(vfoId, stepHz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !STEP_OPTIONS_HZ.includes(stepHz)) return;
    vfo.stepHz = stepHz;
    this.persistSettings();
    this.emitVfos();
  }

  /**
   * The "Open on: level" threshold: whole dBFS, −120…0 (rounded and
   * clamped), the number the VFO bar's field shows. Works idle like every
   * VFO setter; a 'squelch' scan threshold follows it.
   */
  setVfoSquelchDb(vfoId, dbfs) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Number.isFinite(dbfs)) return;
    vfo.squelchDbfs = clampSquelchDbfs(dbfs);
    this.driveSquelch(vfoId);
  }

  /** The "Open on: SNR" margin: whole dB over the channel's own floor, 0…40. */
  setVfoSquelchSnrDb(vfoId, db) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Number.isFinite(db)) return;
    vfo.squelchSnrDb = clampSquelchSnrDb(db);
    this.driveSquelch(vfoId);
  }

  /** A VFO's squelch fields changed: its channel, the scan's threshold, the profile, one 'sdrVfos'. */
  driveSquelch(vfoId) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    const channel = this.channels.get(vfoId);
    if (channel) {
      channel.setSquelchEnabled(vfo.squelchEnabled);
      channel.setSquelchDbfs(vfo.squelchDbfs);
      channel.setSquelchSnrDb(vfo.squelchSnrDb);
    }
    // A 'squelch' threshold means this squelch: the scan follows it.
    this.followScanSquelch(vfoId);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoMuted(vfoId, muted) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.muted = muted;
    this.persistSettings();
    this.emitVfos();
  }

  // --- Radio-section VFO fields -------------------------------------------------
  // One setter per row: validate, store, drive the live channel (when
  // running — every setter also works idle, the channel picks the values up
  // on connect), persist, emit.

  setVfoSquelchEnabled(vfoId, enabled) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.squelchEnabled = enabled === true;
    this.channels.get(vfoId)?.setSquelchEnabled(vfo.squelchEnabled);
    this.followScanSquelch(vfoId);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoSquelchOpenOn(vfoId, openOn) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !SQUELCH_OPEN_ON.includes(openOn)) return;
    vfo.squelchOpenOn = openOn;
    this.channels.get(vfoId)?.setSquelchOpenOn(openOn);
    this.followScanSquelch(vfoId);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoSquelchTailMs(vfoId, ms) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !TAIL_OPTIONS_MS.includes(ms)) return;
    vfo.squelchTailMs = ms;
    this.channels.get(vfoId)?.setSquelchTailMs(ms);
    this.persistSettings();
    this.emitVfos();
  }

  /**
   * Why Auto squelch would refuse now, or null when it would act:
   * 'unknown' (no such VFO), 'notRunning' (no channel: no stick, no
   * stream), 'sweeping' (a hopping scan sweeps: no channel is demodulated,
   * so every floor is the one from before the sweep), 'outside' (the
   * VFO is out of the capture: it hears nothing, its floor is the one from
   * before it left, or never measured at all).
   */
  autoSquelchRefusal(vfoId) {
    if (!this.vfos.some(v => v.id === vfoId)) return 'unknown';
    if (!this.channels.get(vfoId)) return 'notRunning';
    if (this.hoppingSweep()) return 'sweeping';
    if (!this.isVfoInCapture(vfoId)) return 'outside';
    return null;
  }

  /**
   * The squelch Auto button (one shot, not a mode): park the threshold
   * 6 dB above the channel's live noise floor, rounded to the whole dBFS the
   * field shows (Level), or set a 10 dB margin (SNR), and switch the squelch
   * on (an Auto that sets a threshold nothing applies would be a lie).
   * Needs a running channel inside the capture that is being demodulated —
   * idle, out of view or while a hopping scan sweeps, there is no floor to
   * measure (false, nothing changes; autoSquelchRefusal says why).
   */
  autoSquelch(vfoId) {
    if (!this.applyAutoSquelch(vfoId)) return false;
    this.driveSquelch(vfoId);
    return true;
  }

  /**
   * Auto's values on the VFO, without publishing (autoSquelch, applyPreset);
   * false when Auto refuses. `floorOffsetDb` corrects a floor measured on
   * another meter width (applyPreset: the channel's mode or width is about
   * to change).
   */
  applyAutoSquelch(vfoId, { floorOffsetDb = 0 } = {}) {
    if (this.autoSquelchRefusal(vfoId) !== null) return false;
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (vfo.squelchOpenOn === 'snr') vfo.squelchSnrDb = AUTO_SQUELCH_SNR_DB;
    else vfo.squelchDbfs = clampSquelchDbfs(this.channels.get(vfoId).getNoiseFloor() + floorOffsetDb + AUTO_SQUELCH_MARGIN_DB);
    vfo.squelchEnabled = true;
    return true;
  }

  setVfoCtcssHz(vfoId, hz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !(hz === 0 || CTCSS_TONES.includes(hz))) return;
    vfo.ctcssHz = hz;
    this.channels.get(vfoId)?.setCtcssHz(hz);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoAgcPreset(vfoId, preset) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !AGC_PRESET_IDS.includes(preset)) return;
    vfo.agcPreset = preset;
    this.channels.get(vfoId)?.setAgcPreset(preset);
    this.persistSettings();
    this.emitVfos();
  }

  /** A Custom AGC edit implicitly selects the 'custom' preset. */
  setVfoAgcCustom(vfoId, patch) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !patch) return;
    if (Number.isFinite(patch.thresholdDbfs)) {
      vfo.agcThresholdDbfs = Math.min(AGC_THRESHOLD_MAX_DBFS, Math.max(AGC_THRESHOLD_MIN_DBFS, patch.thresholdDbfs));
    }
    if (AGC_DECAY_OPTIONS_MS.includes(patch.decayMs)) vfo.agcDecayMs = patch.decayMs;
    if (AGC_HANG_OPTIONS_MS.includes(patch.hangMs)) vfo.agcHangMs = patch.hangMs;
    vfo.agcPreset = 'custom';
    this.channels.get(vfoId)?.setAgcCustom({
      thresholdDbfs: vfo.agcThresholdDbfs,
      decayMs: vfo.agcDecayMs,
      hangMs: vfo.agcHangMs,
    });
    this.persistSettings();
    this.emitVfos();
  }

  setVfoNrEnabled(vfoId, enabled) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.nrEnabled = enabled === true;
    this.channels.get(vfoId)?.setNrEnabled(vfo.nrEnabled);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoNrProfile(vfoId, profile) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !NR_PROFILES.includes(profile)) return;
    vfo.nrProfile = profile;
    this.channels.get(vfoId)?.setNrProfile(profile);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoNbEnabled(vfoId, enabled) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.nbEnabled = enabled === true;
    this.channels.get(vfoId)?.setNbEnabled(vfo.nbEnabled);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoAutoNotch(vfoId, enabled) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.autoNotch = enabled === true;
    this.channels.get(vfoId)?.setAutoNotch(vfo.autoNotch);
    this.persistSettings();
    this.emitVfos();
  }

  /** Manual notch, Hz of audio (returns false past the cap or off-band). */
  addManualNotch(vfoId, freqHz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Number.isFinite(freqHz) || freqHz <= 0 || freqHz >= 24000) return false;
    if ((vfo.manualNotches ?? []).length >= MAX_MANUAL_NOTCHES) return false;
    vfo.manualNotches = [...(vfo.manualNotches ?? []), Math.round(freqHz)];
    this.channels.get(vfoId)?.setManualNotches(vfo.manualNotches);
    this.persistSettings();
    this.emitVfos();
    return true;
  }

  removeManualNotch(vfoId, index) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Array.isArray(vfo.manualNotches)) return;
    if (index < 0 || index >= vfo.manualNotches.length) return;
    vfo.manualNotches = vfo.manualNotches.filter((_, i) => i !== index);
    this.channels.get(vfoId)?.setManualNotches(vfo.manualNotches);
    this.persistSettings();
    this.emitVfos();
  }

  updateManualNotch(vfoId, index, freqHz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Array.isArray(vfo.manualNotches)) return;
    if (index < 0 || index >= vfo.manualNotches.length) return;
    if (!Number.isFinite(freqHz) || freqHz <= 0 || freqHz >= 24000) return;
    vfo.manualNotches = vfo.manualNotches.map((hz, i) => (i === index ? Math.round(freqHz) : hz));
    this.channels.get(vfoId)?.setManualNotches(vfo.manualNotches);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoFilterShape(vfoId, shape) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !FILTER_SHAPES.includes(shape)) return;
    vfo.filterShape = shape;
    this.channels.get(vfoId)?.setFilterShape(shape);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoPassbandHz(vfoId, hz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Number.isFinite(hz)) return;
    vfo.passbandHz = Math.max(-9500, Math.min(9500, Math.round(hz)));
    this.channels.get(vfoId)?.setPassbandHz(vfo.passbandHz);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoStepSnap(vfoId, enabled) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.stepSnap = enabled === true;
    this.persistSettings();
    this.emitVfos();
  }

  setVfoTuningMode(vfoId, tuningMode) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !TUNING_MODES.includes(tuningMode)) return;
    vfo.tuningMode = tuningMode;
    this.persistSettings();
    this.emitVfos();
  }

  setVfoDeEmphasisUs(vfoId, us) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !DEEMPHASIS_OPTIONS_US.includes(us)) return;
    vfo.deEmphasisUs = us;
    this.channels.get(vfoId)?.setDeEmphasisUs(us);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoDeviationKhz(vfoId, khz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !DEVIATION_OPTIONS_KHZ.includes(khz)) return;
    vfo.deviationKhz = khz;
    this.channels.get(vfoId)?.setDeviationKhz(khz);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoHighpass(vfoId, enabled) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.highpass = enabled === true;
    this.channels.get(vfoId)?.setHighpass(vfo.highpass);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoStereo(vfoId, enabled) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.stereo = enabled === true;
    this.channels.get(vfoId)?.setStereo(vfo.stereo);
    this.persistSettings();
    this.emitVfos();
  }

  /**
   * Off, Europe (RDS) or the Americas (RBDS). The decoder follows on the
   * next block (trackRds): Off clears the station and stops decoding; the
   * two regions share a decode and differ only in the PTY names.
   */
  setVfoRdsRegion(vfoId, region) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !RDS_REGIONS.includes(region)) return;
    vfo.rdsRegion = region;
    this.persistSettings();
    this.emitVfos();
  }

  setVfoCwPitchHz(vfoId, hz) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !Number.isFinite(hz)) return;
    vfo.cwPitchHz = Math.max(200, Math.min(2000, Math.round(hz)));
    this.channels.get(vfoId)?.setCwPitchHz(vfo.cwPitchHz);
    this.persistSettings();
    this.emitVfos();
  }

  setVfoRawOutput(vfoId, output) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo || !RAW_OUTPUTS.includes(output)) return;
    vfo.rawOutput = output;
    this.channels.get(vfoId)?.setRawOutput(output);
    this.persistSettings();
    this.emitVfos();
  }

  /** Solo is mix-side (no channel call): any solo defeats other VFOs' audio. */
  setVfoSolo(vfoId, solo) {
    const vfo = this.vfos.find(v => v.id === vfoId);
    if (!vfo) return;
    vfo.solo = solo === true;
    this.persistSettings();
    this.emitVfos();
  }

  // --- master bus ---------------------------------------------------------------

  setAudioFilter(filter) {
    if (!AUDIO_FILTERS.includes(filter)) return;
    this.settings.audioFilter = filter;
    this.master.setFilter(filter);
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setBassDb(db) {
    if (!Number.isFinite(db)) return;
    this.settings.bassDb = Math.max(TONE_MIN_DB, Math.min(TONE_MAX_DB, Math.round(db)));
    this.master.setBassDb(this.settings.bassDb);
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setTrebleDb(db) {
    if (!Number.isFinite(db)) return;
    this.settings.trebleDb = Math.max(TONE_MIN_DB, Math.min(TONE_MAX_DB, Math.round(db)));
    this.master.setTrebleDb(this.settings.trebleDb);
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  // --- Display section -------------------------------------------------
  // Pure state: the canvases read these via
  // snapshotSettings() and rebuild their FFT/waterfall/scale on change.

  setFftSize(size) {
    if (!FFT_SIZE_OPTIONS.includes(size)) return;
    this.settings.fftSize = size;
    this.persistSettings();
    this.radio?.setFFTSize?.(size);
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setFftWindow(window) {
    if (!FFT_WINDOWS.includes(window)) return;
    this.settings.fftWindow = window;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setAveraging(alpha) {
    if (!Number.isFinite(alpha)) return;
    this.settings.averaging = Math.min(AVERAGING_MAX, Math.max(AVERAGING_MIN, alpha));
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setFrameRate(fps) {
    if (!FRAME_RATE_OPTIONS.includes(fps)) return;
    this.settings.frameRate = fps;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setLowCpu(enabled) {
    this.settings.lowCpu = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setPeakHold(enabled) {
    this.settings.peakHold = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setMinHold(enabled) {
    this.settings.minHold = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * dB range mode. Selecting 'once' snapshots the latest auto measurement
   * into the held pair (pre-measurement: the design's −40/−112) and stays there;
   * re-selecting it re-captures.
   */
  setDbMode(mode) {
    if (!DB_RANGE_MODES.includes(mode)) return;
    if (mode === 'once') {
      const measured = this.measuredDbRange ?? { top: DB_TOP_DEFAULT, bottom: DB_BOTTOM_DEFAULT };
      this.settings.heldDbTop = clampDbTop(Math.round(measured.top), Math.round(measured.bottom));
      this.settings.heldDbBottom = clampDbBottom(Math.round(measured.bottom), this.settings.heldDbTop);
    }
    this.settings.dbMode = mode;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setDbTop(top) {
    if (!Number.isFinite(top)) return;
    this.settings.dbTop = clampDbTop(top, this.settings.dbBottom);
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setDbBottom(bottom) {
    if (!Number.isFinite(bottom)) return;
    this.settings.dbBottom = clampDbBottom(bottom, this.settings.dbTop);
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /**
   * The live auto measurement, pushed by the spectrum engine. Never persisted: a stale measurement from a
   * dead session must not pose as the current band.
   */
  setMeasuredDbRange(top, bottom) {
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) return;
    this.measuredDbRange = { top, bottom };
    // Its own channel, twice a second: through sdrSettings this re-rendered
    // the whole SDR UI for the few components that paint the range
    // (useDbRange in src/features/sdr/SdrSpectrum).
    if (this.settings.dbMode === 'auto') {
      eventBus.emit('sdrDbRange', this.measuredDbRange);
    }
  }

  /** The range the canvases paint: auto tracks, once holds, manual obeys. */
  effectiveDbRange() {
    if (this.settings.dbMode === 'manual') {
      return { top: this.settings.dbTop, bottom: this.settings.dbBottom };
    }
    if (this.settings.dbMode === 'once') {
      return { top: this.settings.heldDbTop, bottom: this.settings.heldDbBottom };
    }
    return this.measuredDbRange ?? { top: DB_TOP_DEFAULT, bottom: DB_BOTTOM_DEFAULT };
  }

  setDbmOffset(db) {
    if (!Number.isFinite(db)) return;
    this.settings.dbmOffset = Math.min(DBM_OFFSET_MAX_DB, Math.max(DBM_OFFSET_MIN_DB, Math.round(db)));
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setColourMap(map) {
    if (!COLOUR_MAPS.includes(map)) return;
    this.settings.colourMap = map;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setWaterfallRows(rows) {
    if (!Number.isFinite(rows)) return;
    this.settings.waterfallRows = Math.min(WATERFALL_MAX_ROWS, Math.max(WATERFALL_MIN_ROWS, Math.round(rows)));
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setTimestamps(enabled) {
    this.settings.timestamps = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setSpectrumHeightPct(pct) {
    if (!SPECTRUM_HEIGHT_OPTIONS_PCT.includes(pct)) return;
    this.settings.spectrumHeightPct = pct;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setBandPlan(enabled) {
    this.settings.bandPlan = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setRegion(region) {
    if (!IARU_REGIONS.includes(region)) return;
    this.settings.region = region;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setBookmarksOnSpectrum(enabled) {
    this.settings.bookmarksOnSpectrum = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setGrid(enabled) {
    this.settings.grid = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setShowMarkers(enabled) {
    this.settings.showMarkers = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  // --- Markers (session state) -------------------------------------------
  // Placed from the Display buttons (armed → next spectrum click drops) or
  // the toolbar toggle shows/hides the layer. Power probes integrate the
  // channel at paint time; the service only stores freq + width.

  setArmed(kind) {
    if (kind !== null && kind !== 'marker' && kind !== 'power') return;
    this.armed = kind;
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  addMarker({ type, freqHz, bwHz = null }) {
    if (type !== 'marker' && type !== 'power') return null;
    if (!Number.isFinite(freqHz) || freqHz < 0) return null;
    if (bwHz !== null && (!Number.isFinite(bwHz) || bwHz <= 0)) return null;
    const entry = {
      id: newId('mk'),
      type,
      freqHz: Math.round(freqHz),
      bwHz: bwHz === null ? null : Math.round(bwHz),
    };
    this.markers = [...this.markers, entry];
    this.armed = null;
    if (!this.settings.showMarkers) {
      this.settings.showMarkers = true;
      this.persistSettings();
    }
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return entry;
  }

  removeMarker(id) {
    if (!this.markers.some(m => m.id === id)) return false;
    this.markers = this.markers.filter(m => m.id !== id);
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return true;
  }

  // --- Recording section -----------------------------------------------
  // Prefs now, the engine later (Start/Play arrive with it).

  setRecordMode(mode) {
    if (!RECORD_MODES.includes(mode)) return;
    this.settings.recordMode = mode;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setAudioFormat(format) {
    if (!AUDIO_FORMATS.includes(format)) return;
    this.settings.audioFormat = format;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setIqFormat(format) {
    // Only a container the source's format can be written in.
    if (!iqFormatsFor(this.capabilities.sampleFormat).includes(format)) return;
    this.settings.iqFormat = format;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setNameTemplate(template) {
    this.settings.nameTemplate = sanitizeTemplate(template);
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setSquelchGate(enabled) {
    this.settings.squelchGate = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  setStopAfterMin(minutes) {
    if (!STOP_AFTER_OPTIONS_MIN.includes(minutes)) return;
    this.settings.stopAfterMin = minutes;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  /** Folder picking needs showDirectoryPicker (Chromium; Firefox/Safari lack it). */
  isFolderPickSupported() {
    return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  }

  /** Ask for a recording folder; false when unavailable or dismissed. */
  async chooseFolder() {
    if (!this.isFolderPickSupported()) return false;
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      this.recordingFolder = handle;
      eventBus.emit('sdrSettings', this.snapshotSettings());
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Plan a recording of the ACTIVE VFO (freq/mode are captured now, so a
   * retune meanwhile does not rewrite the entry). Returns the entry, or
   * null for a past start.
   */
  addScheduleEntry({ startUtc, minutes }) {
    const start = Date.parse(startUtc);
    // The engine's wall clock, the one every schedule decision uses.
    if (!Number.isFinite(start) || start <= this.recordingEngine.wallNow()) return null;
    if (!SCHEDULE_MINUTES_OPTIONS.includes(minutes)) return null;
    const vfo = this.getActiveVfo();
    const entry = {
      id: newId('sch'),
      startUtc: new Date(start).toISOString(),
      minutes,
      freqHz: vfo.freqHz,
      mode: vfo.mode,
    };
    this.settings = { ...this.settings, schedule: [...this.settings.schedule, entry] };
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    this.rearmSchedule();
    return entry;
  }

  removeScheduleEntry(id) {
    this.settings = { ...this.settings, schedule: this.settings.schedule.filter(e => e.id !== id) };
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    this.rearmSchedule();
  }

  /**
   * The next entry to arm, by start time (null when none planned): any
   * entry whose END is still ahead, so one whose window is already open
   * (start passed during a reload or a sleep) still records the rest.
   */
  nextScheduleEntry() {
    const now = this.recordingEngine.wallNow();
    return this.settings.schedule
      .filter(e => Date.parse(e.startUtc) + e.minutes * 60000 > now)
      .sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc))[0] ?? null;
  }

  /** Output routing needs AudioContext.setSinkId (Chromium/Safari; Firefox lacks it). */
  isOutputRoutingSupported() {
    return typeof AudioContext !== 'undefined'
      && typeof AudioContext.prototype.setSinkId === 'function';
  }

  /** Audio outputs for the Output select (labels need mic permission; ids always work). */
  async listAudioOutputs() {
    try {
      const devices = await globalThis.navigator?.mediaDevices?.enumerateDevices?.();
      if (!Array.isArray(devices)) return [];
      return devices
        .filter(d => d.kind === 'audiooutput')
        .map(d => ({ deviceId: d.deviceId || 'default', label: d.label || '' }));
    } catch {
      return [];
    }
  }

  setOutputDeviceId(deviceId) {
    if (typeof deviceId !== 'string' || deviceId === '') return;
    this.settings.outputDeviceId = deviceId;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    this.applyOutputDevice();
  }

  applyOutputDevice() {
    if (!this.audioCtx || !this.isOutputRoutingSupported()) return;
    const id = this.settings.outputDeviceId;
    // Fire-and-forget: a failure (unplugged device) keeps the system
    // default; the next select change retries.
    this.audioCtx.setSinkId(id === 'default' ? '' : id).catch(() => {});
  }

  // --- background play (Media Session) + Wake Lock ---------------------------------
  // Same semantics as the bridge guest's playback helpers, owned here: the
  // service must not import bridge code (chunk-graph pins).

  isBackgroundPlaySupported() {
    return typeof navigator !== 'undefined' && !!navigator.mediaSession;
  }

  isWakeLockSupported() {
    return typeof navigator !== 'undefined' && typeof navigator.wakeLock?.request === 'function';
  }

  setBackgroundPlay(enabled) {
    this.settings.backgroundPlay = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    if (this.settings.backgroundPlay) this.setupMediaSession();
    else this.teardownMediaSession();
  }

  setScreenAwake(enabled) {
    this.settings.screenAwake = enabled === true;
    this.persistSettings();
    eventBus.emit('sdrSettings', this.snapshotSettings());
    this.updateWakeLock();
  }

  setupMediaSession() {
    const session = globalThis.navigator?.mediaSession;
    if (!session || !this.settings.backgroundPlay) {
      this.teardownMediaSession();
      return;
    }
    if (this.isFileSession()) {
      this.setupFileMediaSession(session);
      return;
    }
    try {
      session.setActionHandler('play', () => this.audioCtx?.resume().catch(() => {}));
      session.setActionHandler('pause', () => this.audioCtx?.suspend().catch(() => {}));
    } catch {
      // Actions not supported here; metadata still advertises the stream.
    }
    this.mediaTitle = null;
    this.updateMediaTitle();
    this.updateMediaPlaying();
  }

  teardownMediaSession() {
    const session = globalThis.navigator?.mediaSession;
    if (!session) {
      this.mediaTitle = null;
      this.mediaFileHandlers = false;
      return;
    }
    try {
      session.setActionHandler('play', null);
      session.setActionHandler('pause', null);
    } catch {
      // Already gone.
    }
    this.clearFileMediaHandlers();
    session.metadata = null;
    session.playbackState = 'none';
    this.mediaTitle = null;
  }

  /**
   * The page's locale: the media title writes its MHz in
   * it ("145,500 MHz" in German). Called by SdrSessionHost (the layout's
   * lazy session host, so a switch on a guide page counts too) on mount and
   * on a language switch; anything but a non-empty string is ignored.
   */
  setUiLocale(locale) {
    if (typeof locale !== 'string' || locale === '' || locale === this.uiLocale) return;
    this.uiLocale = locale;
    this.updateMediaTitle();
  }

  updateMediaTitle() {
    const session = globalThis.navigator?.mediaSession;
    if (!session || !this.settings.backgroundPlay) return;
    // A file session's title is the file.
    if (this.isFileSession() && this.file) {
      const title = this.file.name;
      if (title === this.mediaTitle || typeof MediaMetadata !== 'function') return;
      this.mediaTitle = title;
      session.metadata = new MediaMetadata({ title, artist: FILE_MEDIA_ARTIST });
      this.markMediaLive();
      return;
    }
    const vfo = this.vfos.find(v => v.id === this.activeVfoId) ?? this.vfos[0];
    if (!vfo) return;
    const title = `VFO ${vfo.id} · ${formatFreqMhz(vfo.freqHz, 3, this.uiLocale)} MHz`;
    if (title === this.mediaTitle || typeof MediaMetadata !== 'function') return;
    this.mediaTitle = title;
    session.metadata = new MediaMetadata({ title, artist: SITE_NAME });
    this.markMediaLive();
  }

  updateMediaPlaying() {
    const session = globalThis.navigator?.mediaSession;
    if (!session || !this.settings.backgroundPlay) return;
    const playback = this.file ? this.getPlaybackState() : null;
    if (playback) session.playbackState = playback.playing ? 'playing' : 'paused';
    else session.playbackState = this.status === SDR_STATUS.RUNNING ? 'playing' : 'paused';
    this.markMediaLive();
  }

  markMediaLive() {
    // A file has a length, a place in it and a speed; a stick is live.
    const playback = this.file ? this.getPlaybackState() : null;
    try {
      if (playback) {
        globalThis.navigator?.mediaSession?.setPositionState?.({
          duration: playback.durationSec,
          position: Math.min(playback.positionSec, playback.durationSec),
          playbackRate: playback.speed,
        });
        return;
      }
      globalThis.navigator?.mediaSession?.setPositionState?.({ duration: Infinity, playbackRate: 1, position: 0 });
    } catch {
      // Not supported here.
    }
  }

  /** Held only while audio plays (acquired on run, released on stop). */
  async updateWakeLock() {
    const want = this.settings.screenAwake
      && this.status === SDR_STATUS.RUNNING
      && this.isWakeLockSupported();
    if (!want) {
      const held = this.wakeSentinel;
      this.wakeSentinel = null;
      await held?.release?.().catch(() => {});
      return;
    }
    if (this.wakeSentinel || this.wakePending) return;
    if (typeof document !== 'undefined' && !this.wakeListening) {
      this.wakeListening = true;
      // The browser releases the lock on hide; re-acquire on return.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.updateWakeLock();
      });
    }
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    this.wakePending = (async () => {
      try {
        const next = await globalThis.navigator.wakeLock.request('screen');
        if (!this.settings.screenAwake || this.status !== SDR_STATUS.RUNNING) {
          await next.release?.().catch(() => {});
          return;
        }
        this.wakeSentinel = next;
        next.addEventListener?.('release', () => {
          if (this.wakeSentinel === next) this.wakeSentinel = null;
        });
      } catch {
        this.wakeSentinel = null;
      } finally {
        this.wakePending = null;
      }
    })();
    await this.wakePending;
  }

  // --- sample flow + audio ----------------------------------------------------

  /**
   * The rate the channels see: the device rate over the factor the chain
   * RUNS, not the stored setting. A new decimation is stored at once
   * (writeSetting) but builds only once a scan's tail has run, and until
   * then the old decimator still feeds the channels: the outside judgement
   * and the view must follow what they get.
   */
  effectiveRate() {
    if (!this.radio) return this.settings.sampleRate;
    return this.radio.getSampleRate() / this.runningDecimation();
  }

  /** The decimation the chain runs at (rebuildDecimator), else the setting. */
  runningDecimation() {
    return Math.max(1, Math.floor(this.chainDecimation ?? this.settings.decimation));
  }

  createChannel(vfo) {
    return new VfoChannel({
      sampleRate: this.effectiveRate(),
      offsetHz: vfo.freqHz - this.captureCenterHz,
      mode: vfo.mode,
      bandwidth: vfo.bandwidth,
      squelchDbfs: vfo.squelchDbfs,
      squelchSnrDb: vfo.squelchSnrDb,
      squelchEnabled: vfo.squelchEnabled,
      squelchOpenOn: vfo.squelchOpenOn,
      squelchTailMs: vfo.squelchTailMs,
      ctcssHz: vfo.ctcssHz,
      agcPreset: vfo.agcPreset,
      agcThresholdDbfs: vfo.agcThresholdDbfs,
      agcDecayMs: vfo.agcDecayMs,
      agcHangMs: vfo.agcHangMs,
      nrEnabled: vfo.nrEnabled,
      nrProfile: vfo.nrProfile,
      nbEnabled: vfo.nbEnabled,
      autoNotch: vfo.autoNotch,
      manualNotches: vfo.manualNotches,
      filterShape: vfo.filterShape,
      passbandHz: vfo.passbandHz,
      deviationKhz: vfo.deviationKhz,
      deEmphasisUs: vfo.deEmphasisUs,
      highpass: vfo.highpass,
      stereo: vfo.stereo,
      cwPitchHz: vfo.cwPitchHz,
      rawOutput: vfo.rawOutput,
    });
  }

  rebuildChannels() {
    this.channels.clear();
    // Fresh channels have no meter to snap; the next block sorts them.
    this.outsideVfos.clear();
    for (const vfo of this.vfos) {
      this.channels.set(vfo.id, this.createChannel(vfo));
    }
  }

  async rebuildDecimator() {
    const factor = Math.max(1, Math.floor(this.settings.decimation));
    const deviceRate = this.radio?.getSampleRate() ?? this.settings.sampleRate;
    this.corrector.setSampleRate(deviceRate / factor);
    if (factor <= 1 || !this.radio) {
      this.decimator = null;
      // No stick, no chain: a late follow-up after a disconnect must not leave a factor
      // the next connect from idle would read before its own rebuild.
      this.chainDecimation = this.radio ? factor : null;
      return;
    }
    const { Decimator } = await import('./dsp/filters.js');
    // The chain and its factor change together.
    this.decimator = new Decimator(this.radio.getSampleRate(), factor);
    this.chainDecimation = factor;
  }

  handleRadioEvent(detail) {
    if (!detail) return;
    if (detail.type === 'samples') {
      this.handleSamples(detail.I, detail.Q);
    } else if (detail.type === 'playback') {
      this.onFilePlayback(detail);
    } else if (detail.type === 'warning' && detail.code === 'tuner-bandwidth-reset') {
      // The stick refused the stored width at start and runs Auto: so does
      // the setting.
      this.settings.tunerBandwidth = 0;
      this.persistSettings();
      eventBus.emit('sdrSettings', this.snapshotSettings());
    } else if (detail.type === 'error') {
      // A failure while starting is connect's to report (its catch has the
      // real code; publishing 'lost' first flickered the wrong state). It
      // is recorded, so connect never goes live over the dead stream.
      if (this.status === SDR_STATUS.STARTING) {
        this.connectLoss = detail.error ?? new Error('The stream failed while connecting');
        return;
      }
      if (this.status !== SDR_STATUS.RUNNING) return;
      // A stream death mid-session is always the "lost" state,
      // whatever the
      // underlying transfer error: the workspace stays, the chip flips.
      // The banner says when (UTC, from `at`) and, only when a capture was
      // running, that its file was saved up to that moment: the finalise
      // below keeps what landed. deviceInfo stays, so Reconnect
      // (reconnectLost) knows which stick to look for.
      this.setStatus(SDR_STATUS.ERROR, {
        ...this.connectError(detail.error),
        code: 'lost',
        at: new Date().toISOString(),
        recordingSaved: this.recordingEngine.active,
      });
      this.streamLoss = this.handleStreamLoss().finally(() => { this.streamLoss = null; });
    } else if (detail.type === 'stopped' && this.status === SDR_STATUS.STARTING) {
      this.connectLoss ??= Object.assign(new Error('The stream stopped while connecting'), { type: 'UsbTransferError' });
    } else if (detail.type === 'stopped' && this.status === SDR_STATUS.RUNNING) {
      // The engine tore itself down (persistent pipe errors): mirror it so
      // the UI stops showing a live stream over a dead pipe.
      this.teardownRadio();
      if (!this.error) this.setStatus(SDR_STATUS.IDLE, null);
      else this.setStatus(SDR_STATUS.ERROR, this.error);
    }
  }

  // --- stream health ------------------------------------------------------

  /** Forget the health history (connect, a rate change): a new warm-up from `now`. */
  resetHealth(now = performance.now()) {
    this.healthSince = now;
    this.healthWindow = [];
    this.healthPrev = null;
    this.healthCleanPolls = 0;
    this.healthDrops = IDLE_HEALTH;
    this.healthSlow = null;
    this.healthSlowClean = 0;
    this.healthEpoch = null;
    this.healthSkipBase = false;
  }

  /** Publish a health and keep it: the layout's store re-reads it when it starts listening again (a remount). */
  emitHealth(health) {
    this.lastHealth = health;
    eventBus.emit('sdrHealth', health);
  }

  /** Publish "no loss known" (a rate change starting or ending): the next judged poll speaks again. */
  publishSteadyHealth() {
    const stats = this.getStats();
    this.emitHealth({ stats, streamHealth: { ...IDLE_HEALTH, dropped: stats?.droppedTransfers ?? 0 } });
  }

  /** The stream is paused or reprogrammed on purpose: what it delivers says nothing about the bus. */
  healthHeld() {
    return this.rateChangeHold || this.usbTestRunning || Boolean(this.exclusive);
  }

  startHealthMonitor() {
    this.stopHealthMonitor({ publish: false });
    this.resetHealth();
    this.healthTimer = setInterval(() => this.pollHealth(), HEALTH_INTERVAL_MS);
  }

  /** Stop polling; the strip goes back to an idle stream (no stats). */
  stopHealthMonitor({ publish = true } = {}) {
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
    if (publish) this.emitHealth({ stats: null, streamHealth: IDLE_HEALTH });
  }

  /**
   * One health poll: the transfer stats, the drop verdict, the
   * throughput verdict and (when the source counts it) `clipped`, the ADC
   * overload share of the last 2 s, published on the fast channel
   * ('sdrHealth'; the meters context carries it; never 'sdrSettings').
   * Returns what it published.
   */
  pollHealth(now = performance.now()) {
    const stats = this.getStats();
    if (this.healthHeld()) {
      // The USB sweep, the filter measurement or a rate change in flight: no
      // verdict, and the history starts over when it ends.
      this.resetHealth(now);
      const held = { stats, streamHealth: { ...IDLE_HEALTH, dropped: stats?.droppedTransfers ?? 0 } };
      this.emitHealth(held);
      return held;
    }
    // Failed transfers, against the previous poll (a two-poll state machine
    // with hysteresis). The USB sweep resets the counters: a backwards
    // counter is a reset, never negative loss.
    const prev = this.healthPrev;
    this.healthPrev = stats;
    if (!stats || !prev) {
      this.healthCleanPolls = 0;
      this.healthDrops = { ...IDLE_HEALTH, dropped: stats?.droppedTransfers ?? 0 };
    } else {
      const freshDrops = stats.droppedTransfers - prev.droppedTransfers;
      const freshTransfers = stats.totalTransfers - prev.totalTransfers;
      if (freshDrops > 0 && freshTransfers > 0) {
        this.healthCleanPolls = 0;
        const avgBytes = (stats.totalBytes - prev.totalBytes) / freshTransfers;
        const total = stats.totalTransfers + stats.droppedTransfers;
        this.healthDrops = {
          dropping: true,
          dropped: stats.droppedTransfers,
          pct: total > 0 ? (stats.droppedTransfers / total) * 100 : 0,
          lostPerSec: Math.max(0, Math.round((freshDrops * avgBytes) / 2 / (HEALTH_INTERVAL_MS / 1000))),
        };
      } else {
        this.healthCleanPolls += 1;
        if (this.healthCleanPolls >= 3 || !this.healthDrops.dropping) {
          this.healthDrops = { ...IDLE_HEALTH, dropped: stats.droppedTransfers };
        }
      }
    }
    // Throughput over the last 2 s.
    let slowNow = null;
    let judged = false;
    if (stats && Number.isFinite(stats.totalBytes)) {
      const epoch = Number.isFinite(stats.controlEpoch) ? stats.controlEpoch : null;
      if (this.healthWindow.length > 0 && stats.totalBytes < this.healthWindow.at(-1).bytes) {
        this.healthWindow = [];
        this.healthSince = now;
      } else if (epoch !== null && this.healthEpoch !== null && epoch !== this.healthEpoch) {
        // A control sequence ran since the last poll (a retune, a rate
        // change, a gain step): it drained or dropped transfers and the
        // FIFO flush emptied the chip. That gap is the app's, not loss, so
        // the window starts after it: from the NEXT poll, past the queue's
        // refill after the sequence, not from this one.
        this.healthWindow = [];
        this.healthSkipBase = true;
      }
      this.healthEpoch = epoch;
      if (this.healthSkipBase) {
        // Right after the sequence: not a base (see above).
        this.healthSkipBase = false;
      } else {
        this.healthWindow.push({ t: now, bytes: stats.totalBytes });
      }
      while (this.healthWindow.length > 1 && now - this.healthWindow[1].t >= THROUGHPUT_WINDOW_MS) this.healthWindow.shift();
      const base = this.healthWindow[0];
      const span = base ? now - base.t : 0;
      if (base && now - this.healthSince >= THROUGHPUT_WARMUP_MS && span >= THROUGHPUT_WINDOW_MS * 0.9) {
        judged = true;
        const expected = (this.radio?.getSampleRate?.() ?? this.settings.sampleRate) * 2;
        const delivered = (stats.totalBytes - base.bytes) / (span / 1000);
        if (expected > 0 && delivered < expected * THROUGHPUT_FLOOR) {
          slowNow = { pct: (1 - delivered / expected) * 100, lostPerSec: Math.round((expected - delivered) / 2) };
        }
      }
    }
    // Hysteresis, like the drop path: a slow verdict clears only after 3
    // clean judged polls in a row, so a bus hovering at the floor does not
    // flap the strip and the toast.
    if (slowNow) {
      this.healthSlow = slowNow;
      this.healthSlowClean = 0;
    } else if (this.healthSlow && judged) {
      this.healthSlowClean += 1;
      if (this.healthSlowClean >= 3) {
        this.healthSlow = null;
        this.healthSlowClean = 0;
      }
    }
    const slow = this.healthSlow;
    const drops = this.healthDrops;
    const streamHealth = slow
      ? {
        dropping: true,
        dropped: drops.dropped,
        pct: Math.max(drops.pct, slow.pct),
        lostPerSec: Math.max(drops.lostPerSec, slow.lostPerSec),
      }
      : drops;
    const health = { stats, streamHealth };
    // ADC overload (hardware campaign 2026-10-16: the manual 38.6 dB default
    // clipped 74 % of samples next to a strong FM station and the app showed
    // nothing): the share of samples at the converter's rails over the last
    // 2 s, when the source counts them (getStats().clippedFraction). Read
    // defensively: a source without the counter adds no field.
    const clipped = clippedFractionOf(stats);
    if (clipped !== null) health.clipped = clipped;
    this.emitHealth(health);
    return health;
  }

  /**
   * The stream died under a running session. What the user had keeps its
   * place (the workspace freezes in the "lost" state, the device info and
   * centre stay for it), but nothing stays half-alive: an active capture
   * is finalised with what landed (a folder file gets its real header, a
   * memory one downloads), playback stops, and the dead radio is dropped,
   * so the snapshot stops reporting its state and a reconnect starts a
   * clean chain.
   */
  async handleStreamLoss() {
    // Everything synchronous first, before the first await: a reconnect
    // that ran during the finalise rebuilt channels the late clear() used
    // to wipe (connect also waits for this promise now).
    // The lost banner's alert is the message: the scan stops without a toast.
    this.stopScanFor('lost');
    this.dropScanWaits();
    const radio = this.radio;
    this.radio = null;
    this.streamEpoch++;
    this.stopHealthMonitor();
    // A file that can no longer be read: its transport is gone (the
    // banner names the file; deviceInfo stays for it).
    if (this.file) this.emitPlayback();
    this.recordingEngine.stopPlayback();
    this.channels.clear();
    this.outsideVfos.clear();
    this.decimator = null;
    this.chainDecimation = null;
    // The decoders stop with the stream, before the first await.
    this.decoderHost.stopAll('lost');
    this.syncDecoderPassbands();
    // No stream, no levels: every meter goes idle now, not on the next
    // throttled tick (none comes; handleSamples stops at the status).
    eventBus.emit('sdrLevels', {});
    for (const id of this.recordingEngine.activeEntryIds()) {
      try { await this.recordingEngine.stop(id); } catch { /* the stream is gone either way */ }
    }
    try {
      await radio?.stop();
    } catch {
      // Already torn down by the engine, or unplugged.
    }
    eventBus.emit('sdrSettings', this.snapshotSettings());
  }

  handleSamples(I, Q) {
    if (this.status !== SDR_STATUS.RUNNING) return;
    // IQ captures tap the raw device-rate stream (the engine encodes
    // synchronously, so the borrowed USB buffers stay valid).
    if (this.recordingEngine.active) this.recordingEngine.feedIQ(I, Q);
    let inputI = I;
    let inputQ = Q;
    if (this.decimator) {
      const decimated = this.decimator.process(I, Q);
      inputI = decimated.I;
      inputQ = decimated.Q;
    }
    // DC spike / IQ imbalance / swapped branches, once per block for all
    // VFOs (the corrector copies to scratch; the borrowed USB buffers stay
    // untouched for the engine's spectrum path).
    const corrected = this.corrector.process(inputI, inputQ);
    inputI = corrected.I;
    inputQ = corrected.Q;
    // The display spectrum taps the corrected stream (frame-throttled).
    this.tapDisplaySpectrum(inputI, inputQ);
    // A scan measures the same corrected stream at the effective rate (its
    // own FFT); nothing of it runs while no scan does. A hold it finds
    // moves the scan VFO before the channels below demodulate this block.
    if (this.scanRun) this.scanEngine.feed(inputI, inputQ, this.effectiveRate());
    // While it sweeps the scan VFO is silent: left out of the mix, its
    // meter still live, the user's mute untouched.
    const silentId = this.scanRun && this.scanEngine.state === 'sweeping' ? this.scanRun.vfoId : null;
    // A hopping sweep moves the capture several times a second: RDS is
    // left alone (a hop would read as a retune and reset it) and the meters
    // publish frozen (below).
    const hopping = silentId !== null && this.scanRun.hops;
    // Demodulate every channel (muted ones too — their meters stay live),
    // then mix the audible ones. Solo defeats the mute of every other VFO
    // (a muted solo stays silent — mute always wins). A stereo-out channel
    // (RAW/IQ 'iq') contributes its true L/R pair; mono channels land
    // centered. Two passes: the buffers must be sized before any channel
    // accumulates into them, or a mid-loop realloc drops the sums.
    //
    // A VFO outside the capture is neither demodulated nor mixed: its NCO
    // offset lies past the Nyquist edge, so the channel would play (and
    // meter) an alias of some other signal. It stays silent, and its meter
    // says "outside" instead of a level, until the capture has it again;
    // then its meter snaps once (it held its value from before) rather
    // than sliding from it. The same test as isVfoInCapture, worked out
    // once per block (the decimated rate is the capture).
    const half = this.effectiveRate() / 2;
    const outside = this.outsideVfos;
    const soloAny = this.vfos.some(v => v.solo);
    const stems = [];
    const activeVfo = this.getActiveVfo();
    // The decoder runs: nothing of the host is called while none runs.
    const decoders = this.decoderHost.active ? this.decoderHost : null;
    // The active VFO's WFM composite of THIS block (a channel left out
    // below would still hold an older block's).
    let activeComposite = null;
    for (const vfo of this.vfos) {
      // A hopping sweep: no VFO is demodulated or heard. Each hop
      // window holds some of them for a dwell, and they played (and an
      // audio capture recorded them) in bursts at the hop rate; the meters
      // are frozen meanwhile and RDS is not fed. The no-stem branch below
      // keeps an audio capture's clock.
      if (hopping) continue;
      if (Math.abs(vfo.freqHz - this.captureCenterHz) > half) {
        outside.add(vfo.id);
        if (decoders?.wantsVfo(vfo.id)) decoders.vfoOutside(vfo.id);
        continue;
      }
      const back = outside.delete(vfo.id);
      const channel = this.channels.get(vfo.id);
      if (!channel) continue;
      if (back) channel.snapSignalLevel();
      // The fm tap costs the channel nothing unless a run wants it.
      const wantFm = decoders !== null && decoders.wantsFm(vfo.id);
      if ((channel.discWanted ?? false) !== wantFm) channel.wantDiscriminator(wantFm);
      const wantClean = decoders !== null && decoders.wantsCleanAudio(vfo.id);
      if ((channel.cleanWanted ?? false) !== wantClean) channel.wantCleanAudio(wantClean);
      const audio = channel.process(inputI, inputQ);
      if (vfo === activeVfo) activeComposite = channel.getComposite();
      // The VFO's audio and composite taps: muted VFOs feed too.
      if (decoders?.wantsVfo(vfo.id)) {
        decoders.feedAudio(vfo.id, audio);
        if (wantClean) decoders.feedCleanAudio(vfo.id, channel.getCleanAudio());
        decoders.feedComposite(vfo.id, channel.getComposite());
        if (wantFm) decoders.feedFm(vfo.id, channel.getDiscriminator());
      }
      const audible = soloAny ? vfo.solo && !vfo.muted : !vfo.muted;
      if (!audible || vfo.id === silentId) continue;
      stems.push({ left: audio, right: channel.isStereoOut() ? channel.getStereoRight() : null });
    }
    if (activeVfo && !hopping) this.trackRds(activeVfo, activeComposite, !outside.has(activeVfo.id));
    // The hidden IQ channels read the same block; nothing during a hopping sweep.
    if (decoders) {
      if (!hopping) {
        decoders.feedIq(inputI, inputQ, this.effectiveRate(), this.captureCenterHz);
        // The capture tap (ADS-B) is called only while a capture run wants it.
        if (decoders.wantsCapture()) decoders.feedCapture(inputI, inputQ, this.effectiveRate(), this.captureCenterHz);
        // The complex capture, likewise only while a run reads it.
        if (decoders.wantsCaptureIq()) decoders.feedCaptureIq(inputI, inputQ, this.effectiveRate(), this.captureCenterHz);
      }
      this.decoderLastBlockAt = Date.now();
      decoders.endBlock(this.decoderLastBlockAt);
      // A decoder whose Listen is on is the only stem (the
      // VFOs still demodulate for meters and decoders), its share taken on
      // the stream's clock with the fraction carried.
      this.decoderAudioCarry += (inputI.length * VFO_AUDIO_RATE) / this.effectiveRate();
      const frames = Math.floor(this.decoderAudioCarry);
      this.decoderAudioCarry -= frames;
      const heard = decoders.takeAudio(frames);
      if (heard) {
        stems.length = 0;
        stems.push(heard);
      }
    }
    // The mix is for the speakers and for an audio capture: with neither
    // (no audio graph yet, nothing recording) it is skipped. A capture
    // whose audio graph never started (ensureAudio failed or was not
    // reached) still records what the speakers would have played, so its
    // clock keeps the stream's time.
    if (stems.length > 0 && (this.workletNode || this.recordingEngine.active)) {
      // Every channel demodulates the same input length to ~the same audio
      // length (input × 48 kHz / device rate, whatever its mode's ideal
      // rate); mix to the shortest and drop the at-most-a-few-samples tail.
      let mixLen = stems[0].left.length;
      for (const stem of stems) {
        if (stem.left.length < mixLen) mixLen = stem.left.length;
        if (stem.right && stem.right.length < mixLen) mixLen = stem.right.length;
      }
      if (this.mixL.length < mixLen) {
        this.mixL = new Float32Array(mixLen);
        this.mixR = new Float32Array(mixLen);
      } else {
        this.mixL.fill(0, 0, mixLen);
        this.mixR.fill(0, 0, mixLen);
      }
      let stereo = false;
      for (const stem of stems) {
        if (stem.right) {
          stereo = true;
          for (let i = 0; i < mixLen; i++) {
            this.mixL[i] += stem.left[i];
            this.mixR[i] += stem.right[i];
          }
        } else {
          for (let i = 0; i < mixLen; i++) {
            this.mixL[i] += stem.left[i];
            this.mixR[i] += stem.left[i];
          }
        }
      }
      const outL = this.mixL.subarray(0, mixLen);
      const outR = this.mixR.subarray(0, mixLen);
      // Every block: the filters and shelves (when set), then the soft limiter.
      this.master.processStereo(outL, outR);
      if (this.workletNode) {
        // The mix buffers are reused every block: post copies, never the live ones.
        this.workletNode.port.postMessage(stereo
          ? { type: 'samples', samples: outL.slice(), right: outR.slice() }
          : { type: 'samples', samples: outL.slice() });
        this.tapSpectrum(outL, stereo ? outR : null);
      }
      // Audio captures tap the post-master mix (what the speakers get).
      if (this.recordingEngine.active) this.recordingEngine.feedAudio(outL, stereo ? outR : null);
    } else if (stems.length === 0 && this.recordingEngine.active) {
      // Nothing audible (every VFO muted, or the only one heard is out of
      // view): an audio capture records the silence the speakers play, so
      // its clock keeps the stream's time, and a squelch-gated one asks the
      // gate (shut out of view) and shows paused. The length a channel
      // would have produced, input × 48 kHz / capture rate, with the
      // fraction carried so the file's time does not drift.
      this.silenceCarry += (inputI.length * VFO_AUDIO_RATE) / this.effectiveRate();
      const frames = Math.floor(this.silenceCarry);
      this.silenceCarry -= frames;
      if (frames > 0) {
        if (this.silence.length < frames) this.silence = new Float32Array(frames);
        // Zeros, never written to: the writers encode what they are given at once.
        this.recordingEngine.feedAudio(this.silence.subarray(0, frames), null);
      }
    }
    const now = performance.now();
    if (now - this.lastLevelsAt >= LEVELS_INTERVAL_MS && hopping) {
      this.lastLevelsAt = now;
      eventBus.emit('sdrLevels', this.frozenScanLevels());
    } else if (now - this.lastLevelsAt >= LEVELS_INTERVAL_MS) {
      this.lastLevelsAt = now;
      const levels = {};
      for (const vfo of this.vfos) {
        if (outside.has(vfo.id)) {
          levels[vfo.id] = OUTSIDE_LEVEL;
          continue;
        }
        const channel = this.channels.get(vfo.id);
        levels[vfo.id] = {
          dbfs: channel?.getSignalLevel() ?? -120,
          open: channel?.isSquelchOpen() ?? false,
          // The squelch Auto hint ("Noise −84 dBFS") and the WFM Stereo
          // badge read these; both tick along at the 10 Hz meter rate.
          floor: channel?.getNoiseFloor() ?? -100,
          stereo: channel?.isPilotLocked() ?? false,
          outside: false,
        };
      }
      this.lastLevels = levels;
      eventBus.emit('sdrLevels', levels);
    }
  }

  /**
   * The meters while a hopping scan sweeps. Every VFO's entry stands
   * still at its last reading before the sweep, with `sweeping: true`, and
   * `outside` judged against the centre the display shows
   * (displayCentreHz), not the window the hop is on: live, the hops
   * flipped every VFO in and out of the capture at
   * their own rate, and the VFO bar's outside line and "Re-centre here"
   * blinked (WCAG 2.2.2) and took focus with them. The same entries for the
   * whole sweep (rebuilt for a VFO added meanwhile, and when the centre
   * shown changes); live again at a hold, a pause and a stop.
   */
  frozenScanLevels() {
    const run = this.scanRun;
    // Judged against the centre the display shows, so they agree
    // with isVfoInCapture; built again when that centre changes (a sweep
    // resumed from a hold shows the hold's).
    const centre = this.displayCentreHz();
    if (run.frozenAtHz !== centre) {
      run.frozenLevels = null;
      run.frozenAtHz = centre;
    }
    const frozen = { ...run.frozenLevels };
    const half = this.effectiveRate() / 2;
    let changed = !run.frozenLevels;
    for (const vfo of this.vfos) {
      if (frozen[vfo.id]) continue;
      // The readings from before the run: a hold's live ones never
      // become the frozen ones. The scan VFO reads shut: it is silent.
      const last = run.preSweepLevels?.[vfo.id] ?? OUTSIDE_LEVEL;
      frozen[vfo.id] = Object.freeze({
        ...last,
        ...(vfo.id === run.vfoId ? { open: false } : {}),
        outside: Math.abs(vfo.freqHz - centre) > half,
        sweeping: true,
      });
      changed = true;
    }
    if (changed) run.frozenLevels = Object.freeze(frozen);
    return run.frozenLevels;
  }

  /**
   * Feed the post-master mix into the mini-spectrum history and, at ~20
   * fps, emit 24 log-spaced bars (60 Hz–16 kHz, peak-normalised with a slow
   * release so the canvas stays lively from a whisper to full scale).
   */
  tapSpectrum(left, right) {
    const hist = this.specHist;
    const take = Math.min(left.length, hist.length);
    if (take <= 0) return;
    hist.copyWithin(0, take);
    const at = hist.length - take;
    if (right) {
      for (let i = 0; i < take; i++) hist[at + i] = (left[i] + right[i]) / 2;
    } else {
      hist.set(left.subarray(0, take), at);
    }
    const now = performance.now();
    if (now - this.lastSpectrumAt < 50) return;
    this.lastSpectrumAt = now;
    const n = AUDIO_SPECTRUM_FFT;
    for (let i = 0; i < n; i++) {
      this.specReal[i] = hist[i] * this.specWindow[i];
      this.specImag[i] = 0;
    }
    this.specFft.transform(this.specReal, this.specImag, this.specReal, this.specImag);
    // Log-spaced bars between 60 Hz and 16 kHz at 48 kHz (bin = 93.75 Hz).
    const bars = new Float32Array(AUDIO_SPECTRUM_BINS);
    const loLog = Math.log10(60);
    const hiLog = Math.log10(16000);
    let peak = 0;
    for (let b = 0; b < AUDIO_SPECTRUM_BINS; b++) {
      const f0 = 10 ** (loLog + ((hiLog - loLog) * b) / AUDIO_SPECTRUM_BINS);
      const f1 = 10 ** (loLog + ((hiLog - loLog) * (b + 1)) / AUDIO_SPECTRUM_BINS);
      const k0 = Math.max(1, Math.floor((f0 * n) / VFO_AUDIO_RATE));
      const k1 = Math.max(k0, Math.floor((f1 * n) / VFO_AUDIO_RATE));
      let mag = 0;
      for (let k = k0; k <= k1; k++) {
        const re = this.specReal[k];
        const im = this.specImag[k];
        const m = Math.sqrt(re * re + im * im);
        if (m > mag) mag = m;
      }
      bars[b] = mag;
      if (mag > peak) peak = mag;
    }
    // Peak-normalise: instant attack, ~2 s release back toward the floor.
    this.specPeak = Math.max(peak, this.specPeak * 0.975, 1e-6);
    for (let b = 0; b < bars.length; b++) bars[b] = Math.min(1, bars[b] / this.specPeak);
    eventBus.emit('sdrAudioSpectrum', bars);
  }

  async ensureAudio() {
    if (this.audioCtx) {
      if (this.audioCtx.state === 'suspended') {
        try {
          await this.audioCtx.resume();
        } catch {
          // A closing context cannot resume; the next connect rebuilds it.
        }
      }
      this.workletNode?.port.postMessage({ type: 'reset' });
      return;
    }
    // Fixed 48 kHz: the demodulators emit VFO_AUDIO_RATE, so no resampling
    // stage sits between the mix and the speakers.
    this.audioCtx = new AudioContext({ sampleRate: VFO_AUDIO_RATE });
    await this.audioCtx.audioWorklet.addModule(getSdrAudioWorkletUrl());
    this.workletNode = new AudioWorkletNode(this.audioCtx, SDR_AUDIO_WORKLET_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      // Stereo out (mono posts play dual-mono in the worklet; a GainNode
      // passes both channels through untouched).
      outputChannelCount: [2],
    });
    this.masterGain = this.audioCtx.createGain();
    this.masterGain.gain.value = this.settings.volume / 100;
    this.workletNode.connect(this.masterGain);
    this.masterGain.connect(this.audioCtx.destination);
    this.applyOutputDevice();
  }

  // --- status + snapshots -------------------------------------------------------

  setStatus(status, error) {
    this.status = status;
    this.error = error;
    // A picker rejection is said on the next status only, the IDLE
    // connectOnce sets after it (every status takes it, so it never reaches
    // a later one): `facts.picker` is its browser error class, a fixed word
    // (NotFoundError: dismissed; anything else: the picker failed).
    const picker = takePickerRejection();
    const facts = picker && status === SDR_STATUS.IDLE ? { ...this.attemptFacts, picker } : this.attemptFacts;
    eventBus.emit('sdrStatus', { status, error, deviceInfo: this.deviceInfo, facts });
    this.updateMediaPlaying();
    this.updateWakeLock();
  }

  snapshotStatus() {
    return { status: this.status, error: this.error, deviceInfo: this.deviceInfo };
  }

  /**
   * A failure, as the not-connected card and the lost banner show it:
   * `{ code, detail }` (sources/sourceErrors.js connectErrorFor). duringConnect:
   * the device never started (open, claim, init), when the advice for this
   * driver's transport on this platform applies (WinUSB on Windows, a
   * kernel driver holding the stick on Linux: documented heuristics, so the
   * copy names the likely cause and offers "Try again"); once start
   * resolved, a loss is a stream that died, the plain transfer error.
   */
  connectError(e, { duringConnect = false } = {}) {
    return connectErrorFor(e, {
      duringConnect,
      platform: platformFamily(),
      transport: this.driver.transport,
      driverId: this.driver.id,
    });
  }

  /** The running engine, or null (the device-info dialog and the USB test ask whether one is there). */
  getRadio() {
    return this.radio;
  }

  /** The running source (an IqSource), or null: `radio` under the name new code uses. */
  get source() {
    return this.radio;
  }

  /** The source's transfer stats, or null with no stream (pollHealth reads them twice a second). */
  getStats() {
    return this.radio ? sourceStats(this.radio) : null;
  }

  /**
   * The device-info USB throughput sweep (six rates, five seconds each). Pauses the sample flow for exclusive bulk-endpoint access —
   * audio and meters freeze until it finishes — reports each finished
   * rate through onRate, and always restores the rate, flushes the FIFO
   * and resumes. Sweeps serialize (a second caller waits; aborted() lets
   * a gone caller leave the queue); cancelUsbTest() stops the sweep
   * after the current rate. Resolves null with no live radio, else the
   * (possibly partial) results.
   */
  async runUsbTest({ onRate, aborted } = {}) {
    if (this.status !== SDR_STATUS.RUNNING || !this.radio) return null;
    // Not while "Measure tuner filter" owns the stick (no waiting: the
    // dialog says it is busy).
    if (this.exclusive) return null;
    while (this.usbTestRunning) {
      if (typeof aborted === 'function' && aborted()) return [];
      await new Promise(resolve => setTimeout(resolve, 100));
      if (this.status !== SDR_STATUS.RUNNING || !this.radio) return null;
      // A measurement that started while this sweep waited owns the stick.
      if (this.exclusive) return null;
    }
    // Claimed now: a measurement asked while this waits for the scan
    // below is refused, not run beside the sweep.
    this.usbTestRunning = true;
    this.usbTestCancel = false;
    let pause = null;
    let paused = false;
    // The sweep reads the stream at fixed settings: no IF loop step.
    const held = this.radio;
    holdSourceGainLoop(held, 'usbTest', true);
    try {
      // The sweep takes the stick over, once the capture is home.
      if (this.stopScanFor('busy')) await this.scanSettled();
      if (this.status !== SDR_STATUS.RUNNING || !this.radio || this.exclusive) return null;
      // The sweep owns the endpoint exclusively (and pauses the
      // stream): an active capture ends first, with what it caught. One
      // session, one stop and one toast, however many files it writes
      // (audio + IQ is two entries of one capture).
      if (this.recordingEngine.activeEntryIds().length > 0) {
        try { await this.stopActiveRecording(); } catch { /* teardown */ }
        eventBus.emit('sdrRecordingAutoStopped', 'interrupted');
      }
      pause = this.radio.pauseStreaming();
      paused = true;
      const sweep = sourceTool(this.radio, 'usbTest');
      if (!sweep) return null;
      return await sweep.run({
        onRate,
        cancelled: () => this.usbTestCancel,
      });
    } finally {
      if (paused) {
        try {
          await sourceTool(this.radio, 'usbTest')?.flush();
        } catch {
          // A lost stick has nothing to flush; the error path owns it.
        }
        this.radio?.resumeStreaming(pause);
      }
      this.usbTestRunning = false;
      holdSourceGainLoop(held, 'usbTest', false);
      // The sweep ran at its own rates and paused the stream: start over.
      this.resetHealth();
    }
  }

  cancelUsbTest() {
    this.usbTestCancel = true;
  }

  /** The stick's config-EEPROM bytes (read-only; throws with no radio). */
  async readEepromDump() {
    const eeprom = sourceTool(this.radio, 'eeprom');
    if (!eeprom) throw new Error('no-radio');
    if (this.exclusive) throw new Error('busy');
    return eeprom.read();
  }

  // --- the tuner's IF filter ("Measure tuner filter") ---------

  /** False while nothing should program the stick: no radio, not running, or a filter measurement owns it. */
  hardwareReady() {
    return Boolean(this.radio) && this.status === SDR_STATUS.RUNNING
      && (!this.exclusive || this.exclusive.reapplying === true);
  }

  /** 'filter-measure' while the measurement owns the stick, else null. */
  exclusiveKind() {
    return this.exclusive?.kind ?? null;
  }

  /**
   * The first 16 hex characters of SHA-256 over the stick's EEPROM bytes
   * (the source's eeprom tool): what tells two sticks with one serial
   * number apart (when their EEPROMs differ). Null when the EEPROM cannot
   * be read.
   */
  async hashEeprom() {
    const eeprom = sourceTool(this.radio, 'eeprom');
    return eeprom ? eeprom.hash() : null;
  }

  /**
   * Hand the stored table to the tuner (connect, after start): it judges
   * it against its calibration code, tuner type and this EEPROM. A table
   * it does not accept leaves a manual width nothing to stand on: back to
   * Auto (the hint names the reason).
   */
  async applyStoredFilterTable(radio) {
    const table = this.settings.tunerFilterCal;
    this.tunerFilterInfo = null;
    if (!table || !takesFilterTable(radio)) return;
    let info = null;
    try {
      const eepromHash = await this.hashEeprom();
      info = await applySourceSetting(radio, 'filterTable', { table, context: { eepromHash } });
    } catch {
      // A stick that fails here fails the stream next; the connect path reports that.
      return;
    }
    if (!info || info.reason === 'notRunning') return;
    this.tunerFilterInfo = { accepted: info.accepted === true, reason: info.reason ?? null };
    // Only a verdict on the table itself takes the manual width away: a
    // stick that takes no table at all ('unsupported', basic mode) keeps the
    // user's choice for when it does.
    if (!this.tunerFilterInfo.accepted && TABLE_VERDICTS.includes(this.tunerFilterInfo.reason)
      && this.settings.tunerBandwidth > 0) {
      this.settings.tunerBandwidth = 0;
      try {
        await applySourceSetting(radio, 'bandwidth', 0);
      } catch {
        // As above.
      }
      this.persistSettings();
    }
  }

  // The stored table, readable by this app (null otherwise).
  readableFilterTable() {
    const table = this.settings.tunerFilterCal;
    if (!table || table.v !== FILTER_TABLE_VERSION || table.algo !== FILTER_ALGO_VERSION) return null;
    return sanitizeFilterTable(table);
  }

  /**
   * The snapshot's summary of the stored table: measured, accepted (a
   * connect's verdict; until one, a readable table counts as accepted),
   * the reason, the date, how many widths and the range they span.
   */
  tunerFilterSummary() {
    const table = this.settings.tunerFilterCal;
    const cache = this.filterSummaryCache;
    if (cache && cache.table === table && cache.info === this.tunerFilterInfo) return cache.value;
    const clean = this.readableFilterTable();
    let accepted = false;
    let reason = 'none';
    if (table) {
      if (this.tunerFilterInfo) ({ accepted, reason } = this.tunerFilterInfo);
      else if (table.v !== FILTER_TABLE_VERSION || table.algo !== FILTER_ALGO_VERSION) reason = 'version';
      else if (!clean) reason = 'invalid';
      else {
        accepted = true;
        reason = null;
      }
    }
    const widths = clean ? clean.configs.map(widthOf) : [];
    const value = Object.freeze({
      measured: Boolean(table),
      accepted,
      reason,
      measuredAt: clean?.measuredAt ?? null,
      count: widths.length,
      narrowestHz: widths.length ? Math.min(...widths) : null,
      widestHz: widths.length ? Math.max(...widths) : null,
    });
    this.filterSummaryCache = { table, info: this.tunerFilterInfo, value };
    return value;
  }

  // The Source panel's bandwidth options at the current rate (r8xx-filter.js
  // describeBandwidthOptions), cached on what they depend on.
  tunerBandwidthOptions(summary) {
    const table = this.settings.tunerFilterCal;
    const sampleRate = this.radio?.getSampleRate?.() ?? this.settings.sampleRate;
    const selectedHz = this.settings.tunerBandwidth;
    const cache = this.filterOptionsCache;
    if (cache && cache.table === table && cache.accepted === summary.accepted
      && cache.sampleRate === sampleRate && cache.selectedHz === selectedHz) {
      return cache.value;
    }
    const clean = this.readableFilterTable();
    const value = Object.freeze(describeBandwidthOptions(clean, {
      accepted: summary.accepted && Boolean(clean),
      sampleRate,
      selectedHz,
      optionsHz: this.capabilities.bandwidth?.optionsHz ?? [0],
    }).map(Object.freeze));
    this.filterOptionsCache = { table, accepted: summary.accepted, sampleRate, selectedHz, value };
    return value;
  }

  /** The stored table's widths for the dialog: [{ lowHz, highHz, widthHz }], narrowest first. */
  getTunerFilterConfigs() {
    return (this.readableFilterTable()?.configs ?? []).map(c => ({ lowHz: c.lowHz, highHz: c.highHz, widthHz: widthOf(c) }));
  }

  /**
   * "Measure tuner filter": the preflight (nothing is stopped
   * when it refuses), then exclusive mode: recordings, playback and the
   * schedule stop, the stream parks, the device measures and restores
   * itself; settings and tunes made meanwhile are stored and applied
   * after it; then the stream resumes and the schedule re-arms. A table
   * that comes back is stored for this stick and handed to the tuner.
   * Resolves { status: 'done', table } | { status: 'cancelled' } |
   * { status: 'failed', code } (no-radio, unsupported-tuner,
   * direct-sampling, bias-t, busy, schedule, and the run's own codes).
   * aborted() (the dialog went away) cancels like
   * cancelTunerFilterMeasurement().
   */
  async runTunerFilterMeasurement({ onProgress = null, aborted = null } = {}) {
    const refuse = code => ({ status: 'failed', code });
    if (this.status !== SDR_STATUS.RUNNING || !this.radio) return refuse('no-radio');
    const radio = this.radio;
    // The device's own refusals (rtlsdrTools.js): no tuner it can measure,
    // direct sampling (the tuner is bypassed), the bias-T on.
    const filter = sourceTool(radio, 'tunerFilter');
    if (!filter || this.basicMode) return refuse('unsupported-tuner');
    const blocked = filter.blockedBy();
    if (blocked) return refuse(blocked);
    if (this.usbTestRunning || this.exclusive) return refuse('busy');
    const now = this.recordingEngine.wallNow();
    const soon = this.settings.schedule.some(e => {
      const start = Date.parse(e.startUtc);
      return start - now < SCHEDULE_CLEARANCE_MS && start + e.minutes * 60_000 > now;
    });
    if (soon) return refuse('schedule');

    // The measurement takes the stick over. The capture goes home at
    // its exit, not now: the centre it reprograms afterwards is the
    // one the scan found.
    const scan = this.stopScanFor('busy', { returnCapture: false });
    let resolveDone;
    const done = new Promise(resolve => { resolveDone = resolve; });
    const run = { kind: 'filter-measure', cancel: false, done, reapplying: false, detached: false };
    this.exclusive = run;
    // The measurement sets its own gains: no IF loop step until the
    // restore is done.
    holdSourceGainLoop(radio, 'tunerFilter', true);
    this.pendingRecenterHz = scan && (scan.hops || scan.recentre) ? scan.startCentreHz : null;
    eventBus.emit('sdrSettings', this.snapshotSettings());

    let token = null;
    let result;
    try {
      // One session, one stop and one toast (audio + IQ is one capture).
      if (this.recordingEngine.activeEntryIds().length > 0) {
        try { await this.stopActiveRecording(); } catch { /* the measurement goes on */ }
        eventBus.emit('sdrRecordingAutoStopped', 'measuring');
      }
      this.recordingEngine.stopPlayback();
      this.recordingEngine.disarmSchedule();
      token = radio.pauseStreaming();
      const parked = await radio.whenParked({ timeoutMs: PARK_TIMEOUT_MS });
      if (!parked) {
        result = { status: 'failed', code: 'usb', detail: 'stream did not park' };
      } else {
        const eepromHash = await this.hashEeprom();
        // Every width the Source panel offers at every rate the stick does.
        result = await filter.measure({
          onProgress,
          cancelled: () => run.cancel === true || (typeof aborted === 'function' && aborted()),
          eepromHash,
        });
        if (result?.status === 'done' && result.table && !run.detached) {
          this.settings.tunerFilterCal = result.table;
          this.persistSettings();
          try {
            const info = await applySourceSetting(radio, 'filterTable', { table: result.table, context: { eepromHash } });
            this.tunerFilterInfo = info && info.reason !== 'notRunning'
              ? { accepted: info.accepted === true, reason: info.reason ?? null }
              : null;
          } catch {
            this.tunerFilterInfo = null;
          }
        }
      }
    } catch (e) {
      result = { status: 'failed', code: 'internal', detail: e?.message ?? String(e) };
    } finally {
      // Exit, every outcome: what changed meanwhile goes to the stick (it
      // also repairs a partial restore), then the stream and the schedule.
      run.reapplying = true;
      if (this.radio === radio && this.exclusive === run) {
        try {
          await this.reapplyRadioSettings();
        } catch {
          // A stick that stopped answering: the resumed stream reports it.
        }
      }
      radio.resumeStreaming(token);
      holdSourceGainLoop(radio, 'tunerFilter', false);
      if (this.exclusive === run) this.exclusive = null;
      if (!run.detached) this.rearmSchedule();
      resolveDone();
      eventBus.emit('sdrSettings', this.snapshotSettings());
    }
    if (result?.status === 'done') featureUsed('filter_measurement');
    return result;
  }

  /** Ask a running measurement to stop (it ends within a step, restored). */
  cancelTunerFilterMeasurement() {
    if (this.exclusive) this.exclusive.cancel = true;
  }

  /** Drop this stick's table: back to Auto, the tuner on its default filter. Refused while a run is on. */
  forgetTunerFilterMeasurement() {
    if (this.exclusive) return false;
    this.settings.tunerFilterCal = null;
    this.settings.tunerBandwidth = 0;
    this.tunerFilterInfo = null;
    this.persistSettings();
    if (this.hardwareReady()) {
      const radio = this.radio;
      (async () => {
        try {
          await applySourceSetting(radio, 'filterTable', { table: null, context: {} });
          await applySourceSetting(radio, 'bandwidth', 0);
        } catch {
          // A stick that fails here fails the stream next.
        }
        eventBus.emit('sdrSettings', this.snapshotSettings());
      })();
    }
    eventBus.emit('sdrSettings', this.snapshotSettings());
    return true;
  }

  /**
   * The receiver settings this profile gives the stick, both callers'
   * one entry: on connect, before start, the source stores them and its
   * start applies them before the rate and the first tune (the rate and
   * the composite gain go in through its constructor); after a filter
   * measurement (reapply) the rate goes first (when it differs from the
   * stick's, through setSampleRate and its rules), then the source
   * programs the rest, each step on its own: one that fails does not stop
   * the next. The order is the driver's (RtlSdrSource#applySettings: ppm,
   * RTL AGC, on reapply the gain mode, gain and stage gains, the HF path
   * with its direct-sampling branch, the tuner bandwidth). centreHz and v4
   * matter only to a bare RTL shell, which gets that order from here
   * (the branch is centreHz's).
   */
  async applyReceiverSettings(radio, { centreHz, v4 = this.isV4Stick(), reapply = false } = {}) {
    const s = this.settings;
    const step = reapply
      ? async fn => {
        try {
          await fn();
        } catch {
          // The stream's own error path reports a stick that is gone.
        }
      }
      : fn => fn();
    if (reapply) {
      const deviceRate = radio.getSampleRate();
      if (deviceRate !== s.sampleRate) await step(() => this.setSampleRate(s.sampleRate));
    }
    if (isSource(radio)) {
      await radio.applySettings(s, { reapply });
      return;
    }
    if ((radio.getFrequencyCorrection?.() ?? 0) !== s.ppm) await step(() => radio.setFrequencyCorrection(s.ppm));
    if ((radio.isAgcModeEnabled?.() ?? false) !== s.rtlAgc) await step(() => radio.setAgcMode(s.rtlAgc));
    if (reapply) {
      const manual = s.gainMode === 'manual';
      await step(() => radio.setGain(manual ? s.gain : null));
      if (manual) {
        await step(() => radio.setLNAGain(s.stageGain.lna));
        await step(() => radio.setMixerGain(s.stageGain.mixer));
        await step(() => radio.setVGAGain(s.stageGain.vga));
      }
    }
    await step(() => radio.setHfUpconverter(hfRuleSettings(s, this.isV4LiteStick()).hfMode === 'auto'));
    await step(() => radio.setDirectSamplingMethod(SHELL_BRANCH[this.directMethodFor(centreHz, v4)]));
    if (reapply || s.tunerBandwidth > 0) await step(() => radio.setTunerBandwidth(s.tunerBandwidth));
  }

  /**
   * After a filter measurement: what the user changed meanwhile goes to
   * the stick (applyReceiverSettings, as connect applies it), then the
   * capture centre a tune asked for (or the old one) and the VFO offsets.
   * A centre the HF path cannot reach now (HF switched off meanwhile,
   * below the tuner floor) moves to the lowest one it reaches, as
   * setHfMode does, and the workspace is told.
   */
  async reapplyRadioSettings() {
    const radio = this.radio;
    if (!radio || !this.hardwareReady()) return;
    let centre = this.pendingRecenterHz ?? this.captureCenterHz;
    this.pendingRecenterHz = null;
    let recentredHz = null;
    if (!this.canCentreOn(centre)) {
      centre = this.lowestCentreHz();
      recentredHz = centre;
    }
    await this.applyReceiverSettings(radio, { centreHz: centre, reapply: true });
    try {
      await this.recenter(centre);
    } catch {
      // As above.
    }
    if (recentredHz !== null) eventBus.emit('sdrHfRecentred', { centerHz: recentredHz });
  }

  /**
   * The paired-list entry of the device that just opened, newest first (at
   * most 8). Exactly the six fields the privacy policy names: the driver
   * is derived from vid:pid whenever the list is read, never stored.
   * The tuner is the open source's chip (its capabilities), the label
   * fallback the driver's.
   */
  recordPaired(usbDevice) {
    const caps = this.capabilities;
    const entry = {
      vendorId: usbDevice.vendorId,
      productId: usbDevice.productId,
      serialNumber: usbDevice.serialNumber ?? null,
      label: usbDevice.productName || this.driver.staticCapabilities.label,
      tuner: caps.chip ?? null,
      lastUsed: new Date().toISOString().slice(0, 10),
    };
    const stored = loadJson(config.sdr.pairedStorageKey, { sticks: [] });
    const sticks = (stored.sticks ?? []).filter(s => pairedKey(s) !== pairedKey(entry));
    sticks.unshift(entry);
    saveJson(config.sdr.pairedStorageKey, { sticks: sticks.slice(0, 8) });
  }
}

export function isSdrSupported() {
  return typeof navigator !== 'undefined' && 'usb' in navigator;
}

function pairedKey({ vendorId, productId, serialNumber }) {
  return `${vendorId}:${productId}:${serialNumber ?? ''}`;
}

// The stick a lost session had, among the granted ones (reconnectLost):
// same vendor, product and serial number. A stick without a serial cannot
// be told from another of its kind, so it is found only when exactly one
// such stick is granted; with two, neither is opened on a guess. Sticks that
// share a serial share a profile too (pairedKey), so the first one does.
function findLostStick(granted, lost) {
  const key = pairedKey(lost);
  const same = granted.filter(entry => pairedKey(entry) === key);
  if (!lost.serialNumber) return same.length === 1 ? same[0] : null;
  return same[0] ?? null;
}

// The hard-wired bias-T rule moved to the RTL identity; the service
// re-exports it for the callers and pins that imported it from here.
export { detectBiasTForced } from './sources/rtlsdr/rtlsdrIdentity.js';

// The OS family, for the platform-keyed connect failures
// and the driver-help tab default.
// The 30 MHz auto-switch: a tune down through it turns
// on the HF path and makes an FM VFO AM; back up, what it changed returns
// (SdrService#hfAutoCrossing). 'down', 'up' or null for a tune that stays
// on one side.
export const HF_AUTO_SWITCH_HZ = 30_000_000;
const HF_AUTO_FROM_MODES = new Set(['nfm', 'wfm']);

export function hfCrossingOf(fromHz, toHz) {
  if (fromHz >= HF_AUTO_SWITCH_HZ && toHz < HF_AUTO_SWITCH_HZ) return 'down';
  if (fromHz < HF_AUTO_SWITCH_HZ && toHz >= HF_AUTO_SWITCH_HZ) return 'up';
  return null;
}

// userAgentData first (it survives UA freezing); navigator.platform as the
// fallback. Exported for the connect card; the service keeps using it too.
export function platformFamily() {
  if (typeof navigator === 'undefined') return 'other';
  const platform = (navigator.userAgentData?.platform ?? navigator.platform ?? '').toLowerCase();
  if (platform.includes('win')) return 'windows';
  if (platform.includes('android')) return 'android';
  if (platform.startsWith('linux')) return 'linux';
  if (platform.includes('mac')) return 'mac';
  return 'other';
}

// --- the source surface -------------------------------------------------
//
// The service asks the stick for everything by the IqSource names: setStageGain, applySetting,
// readStageGains, getStats, tool, and a setFrequency that brings the HF
// branch its path needs (start, stop, setSampleRate, setGain and the pause
// tokens keep Radio's names). The source connect builds through the driver
// catalog, an RtlSdrSource, has all of them, and the rules behind them are
// the driver's.
//
// A radio without them is a bare RTL session shell: the engine's Radio, or
// one of the RTL-shaped doubles about twenty test files assign to
// `service.radio`. The
// functions below drive it by the names it has,
// so those tests keep pinning what reaches the stick; its device tools
// are rtlsdrTools.js over the radio, the code a source's tool(id) runs. They
// go when the tests move to the fake source; a running app
// never reaches them.

// The RTL driver: what a service that never connected stands on (its static
// capabilities sanitise a profile, its picker is the one USB picker), and
// what a device no driver claims opens with.
const DEFAULT_DRIVER = driverById(RTLSDR_DRIVER_ID);

/** An IqSource: it describes itself and takes the generic settings. */
function isSource(radio) {
  return Boolean(radio) && 'capabilities' in radio && typeof radio.applySetting === 'function';
}

const SHELL_STAGE_SETTERS = Object.freeze({ lna: 'setLNAGain', mixer: 'setMixerGain', vga: 'setVGAGain' });
// usb/constants.js DirectSampling (Off 0, I 1, Q 2: the values
// tests/unit/sdrConnectCallLog.test.js pins), by rtlsdrPaths' branch names,
// for a bare shell's branch: the service imports nothing of the driver.
const SHELL_BRANCH = Object.freeze({ off: 0, i: 1, q: 2 });

/** applySetting(key, value): the radio's own, else a bare shell's RTL setter for that key. */
function applySourceSetting(radio, key, value) {
  if (typeof radio.applySetting === 'function') return radio.applySetting(key, value);
  switch (key) {
    case 'hfPath': return radio.setHfUpconverter(value === 'auto');
    case 'biasT': return radio.enableBiasTee(value === true);
    case 'ppm': return radio.setFrequencyCorrection(value);
    case 'digitalAgc': return radio.setAgcMode(value);
    case 'bandwidth': return radio.setTunerBandwidth(value);
    case 'filterTable': return radio.setTunerFilterTable(value?.table ?? null, value?.context ?? {});
    default: return Promise.reject(new Error(`No setting ${String(key)} on this radio`));
  }
}

/** setStageGain(id, value): the radio's own, else a bare shell's stage setter. */
function setSourceStageGain(radio, id, value) {
  if (typeof radio.setStageGain === 'function') return radio.setStageGain(id, value);
  return radio[SHELL_STAGE_SETTERS[id]](value);
}

/** What the device reports for each stage ({ lna, mixer, vga } on an RTL stick), or null. */
function readSourceStageGains(radio) {
  if (typeof radio.readStageGains === 'function') return radio.readStageGains();
  const tuner = radio.getDevice()?.getTuner();
  try {
    const lna = tuner?.getLNAGain?.();
    const mixer = tuner?.getMixerGain?.();
    const vga = tuner?.getVGAGain?.();
    if (Number.isInteger(lna) && Number.isInteger(mixer) && Number.isInteger(vga)) return { lna, mixer, vga };
  } catch {
    // A tuner that fails to self-report.
  }
  return null;
}

/**
 * readSetting(key): what the device reports for a setting ('bandwidth': the
 * tuner's last filter state), the radio's own, else a bare shell's RTL
 * device read; null when it reports nothing.
 */
function readSourceSetting(radio, key) {
  if (typeof radio.readSetting === 'function') return radio.readSetting(key) ?? null;
  if (key !== 'bandwidth') return null;
  try {
    return radio.getDevice?.()?.getTunerBandwidthState?.() ?? null;
  } catch {
    return null;
  }
}

/** A source's ADC overload share (0…1) from its stats, or null when it reports none. */
function clippedFractionOf(stats) {
  const value = stats?.clippedFraction;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

/** The transfer stats ({ totalTransfers, droppedTransfers, totalBytes, controlEpoch, … }), or null. */
function sourceStats(radio) {
  if (typeof radio.getStats === 'function') return radio.getStats();
  const device = radio.getDevice();
  if (!device) return null;
  try {
    return device.getDetailedTransferStats();
  } catch {
    return null;
  }
}

/** Hold or release a source's software gain loop (IqSource#holdGainLoop); a radio without one is left alone. */
function holdSourceGainLoop(radio, reason, held) {
  if (typeof radio?.holdGainLoop !== 'function') return false;
  try {
    return radio.holdGainLoop(reason, held);
  } catch {
    return false;
  }
}

// A bare shell's device tools, one set per radio.
const shellTools = new WeakMap();

/** The source's tool by id ('usbTest', 'eeprom', 'tunerFilter'), or null (no radio, no such tool). */
function sourceTool(radio, id) {
  if (!radio) return null;
  if (typeof radio.tool === 'function') return radio.tool(id);
  let tools = shellTools.get(radio);
  if (!tools) {
    tools = createRtlsdrTools(radio);
    shellTools.set(radio, tools);
  }
  return tools[id] ?? null;
}

/** Whether the radio takes a measured filter table: a source with the filter tool, a shell with the setter. */
function takesFilterTable(radio) {
  if (isSource(radio)) return Boolean(radio.capabilities.tools?.tunerFilter);
  return typeof radio?.setTunerFilterTable === 'function';
}

const sdrService = new SdrService();

// The layout's store learns of the engine the moment this module runs,
// whichever lazy chunk carried it, so useSdr() is `ready` from then on.
registerService(sdrService);

export default sdrService;
