// Recording file names: template rendering + container extensions. App
// code (not a port). The template's {freq}, {mode}, {utc} come from the design's
// "{freq}_{mode}_{utc}" default and its "145500000_NFM_20260928T124307Z.wav"
// example; {date} is the same clock dateless.

import { NAME_TEMPLATE_DEFAULT, NAME_TEMPLATE_MAX } from '../tuning.js';

/** Scrub a template to one safe line (no path separators or controls). */
export function sanitizeTemplate(template) {
  if (typeof template !== 'string') return NAME_TEMPLATE_DEFAULT;
  const scrubbed = template.replace(/[/\\:*?"<>|\p{Cc}]/gu, '').trim().replace(/^\.+/, '').slice(0, NAME_TEMPLATE_MAX);
  return scrubbed === '' ? NAME_TEMPLATE_DEFAULT : scrubbed;
}

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

/** A Date in UTC compact form: 20260928T124307Z. */
export function formatUtcCompact(date) {
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

/** renderFileName('{freq}_{mode}_{utc}', { freqHz: 145500000, mode: 'nfm', at }) */
export function renderFileName(template, { freqHz, mode, at = new Date() } = {}) {
  const safe = sanitizeTemplate(template);
  const freq = Number.isFinite(freqHz) ? String(Math.round(freqHz)) : 'unknown';
  const modeUp = typeof mode === 'string' && mode !== '' ? mode.toUpperCase() : 'UNKNOWN';
  const stamp = formatUtcCompact(at);
  return safe
    .replaceAll('{freq}', freq)
    .replaceAll('{mode}', modeUp)
    .replaceAll('{utc}', stamp)
    .replaceAll('{date}', stamp.slice(0, 8));
}

// --- Which files a capture writes ---------------------------------------
// The recording engine creates its files from these and the Recording
// section's preview names them from the same helpers, so the two cannot
// disagree again (the preview once showed .rf64 for a .wav file).

// "name.ext", then "name (2).ext" … "name (99).ext": past that the
// engine's start fails rather than probing a folder forever.
export const MAX_NAME_TRIES = 99;

/** The n-th candidate base for a template name (1 = the name itself). */
export function suffixedBase(fileBase, n) {
  return n === 1 ? fileBase : `${fileBase} (${n})`;
}

/**
 * The extensions one capture stream occupies, its data file first (no
 * dot). Audio is WAV. IQ is WAV for wav-u8, wav-s16 and rf64 alike: an
 * RF64 file keeps .wav, where players that read RF64 look for it. A
 * SigMF capture is a .sigmf-data + .sigmf-meta pair.
 */
export function captureExtensions(kind, iqFormat) {
  if (kind === 'iq' && iqFormat === 'sigmf') return ['sigmf-data', 'sigmf-meta'];
  return ['wav'];
}

/** The streams a record mode writes, in the order the engine opens them. */
export function captureKinds(recordMode) {
  if (recordMode === 'both') return ['audio', 'iq'];
  return [recordMode === 'iq' ? 'iq' : 'audio'];
}

/**
 * Every file name a capture writes into a folder that holds none of
 * them, in the engine's creation order. Same rule as the engine: each
 * stream takes the first suffixed base whose names an earlier stream
 * has not taken (audio and WAV IQ in 'both' mode share an extension, so
 * the IQ file is "(2)"). A folder that already holds a name moves the
 * engine further up the suffixes, which no preview can know.
 */
export function planFileNames(fileBase, { recordMode, iqFormat }) {
  const taken = new Set();
  const out = [];
  for (const kind of captureKinds(recordMode)) {
    const extensions = captureExtensions(kind, iqFormat);
    for (let n = 1; n <= MAX_NAME_TRIES; n++) {
      const names = extensions.map(ext => `${suffixedBase(fileBase, n)}.${ext}`);
      if (names.some(name => taken.has(name))) continue;
      for (const name of names) {
        taken.add(name);
        out.push(name);
      }
      break;
    }
  }
  return out;
}

/** The first file's extension for a record mode + format pair (no dot). */
export function extensionFor(recordMode, audioFormat, iqFormat) {
  return captureExtensions(recordMode === 'iq' ? 'iq' : 'audio', iqFormat)[0];
}
