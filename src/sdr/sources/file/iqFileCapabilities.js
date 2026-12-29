// App code, written for ATS Mini Controller (2026).
//
// The IQ file driver's light half: its
// id, its pre-open descriptor and the live one of an opened file, plus the
// limits every layer shares (the service checks a typed rate against them,
// the open dialog names them). The catalog imports this file statically, so
// it stays data and arithmetic: it imports only ../capabilities.js
// (tests/unit/sdrDriverBoundary.test.js). The parsers and the source arrive
// through the catalog's load(), the one way into ./load.js.
//
// A recording is not a receiver: one centre (the one it was captured at),
// one rate (the file's), nothing to tune, no gain, no HF path, no tools. Its
// band is the capture itself, so `ranges` is [centre − rate/2, centre +
// rate/2] and a VFO tunes inside it.

import { NO_CAPABILITIES, SAMPLE_FORMATS, freezeCapabilities } from '../capabilities.js';

export const IQFILE_DRIVER_ID = 'iqfile';

// The live chain's measured ceiling and the VFO audio rate (a slower
// file cannot feed a 48 kHz demodulator). Inclusive.
export const IQFILE_MIN_RATE = 48_000;
export const IQFILE_MAX_RATE = 3_200_000;

// The transport's speeds, filtered to rate × speed ≤ IQFILE_MAX_RATE.
export const PLAYBACK_SPEEDS = Object.freeze([0.5, 1, 2, 4]);

// What the file input offers (extensions and the WAV media types).
export const IQFILE_ACCEPT = '.wav,.rf64,.sigmf-meta,.sigmf-data,.cu8,.cs8,.cs16,.cf32,.bin,.raw,.iq,audio/wav,audio/x-wav';

/**
 * The pre-open descriptor (the catalog's staticCapabilities): nothing to
 * show yet, but it is the file driver's, with a transport that has a
 * playback row.
 * @type {import('../capabilities.js').SourceCapabilities}
 */
export const IQFILE_STATIC_CAPABILITIES = freezeCapabilities({
  ...NO_CAPABILITIES,
  driverId: IQFILE_DRIVER_ID,
  transport: 'file',
  label: 'IQ file',
  playback: { seek: true, loop: true, speeds: [1] },
});

/**
 * The speeds a file of this rate offers: PLAYBACK_SPEEDS with rate × s ≤
 * IQFILE_MAX_RATE (frozen). 1 is always there for a rate the driver opens.
 * @param {number} sampleRate
 * @returns {ReadonlyArray<number>}
 */
export function playbackSpeedsFor(sampleRate) {
  const fit = PLAYBACK_SPEEDS.filter(s => s === 1 || sampleRate * s <= IQFILE_MAX_RATE);
  const key = fit.join(',');
  let speeds = SPEED_LISTS.get(key);
  if (!speeds) {
    speeds = Object.freeze(fit);
    SPEED_LISTS.set(key, speeds);
  }
  return speeds;
}

// One frozen list per distinct answer, so equal descriptors share it.
const SPEED_LISTS = new Map();

// The memo: a few files a session at most, so a small map by value.
const MEMO = new Map();
const MEMO_MAX = 16;

const isRate = v => Number.isFinite(v) && v > 0;

/**
 * The descriptor of an opened file, from the service's deviceInfo
 * (`{ driverId: 'iqfile', label, file: { sampleFormat, sampleRate, centreHz, … } }`).
 * Frozen and the same object for equal inputs (a memo by value: label,
 * format, rate, centre), so the settings snapshot keeps one reference.
 * IQFILE_STATIC_CAPABILITIES without a usable file.
 * @param {Object|null} deviceInfo
 * @returns {import('../capabilities.js').SourceCapabilities}
 */
export function iqFileCapabilities(deviceInfo) {
  const file = deviceInfo?.file;
  const sampleRate = file?.sampleRate;
  const centreHz = file?.centreHz;
  const sampleFormat = file?.sampleFormat;
  if (!isRate(sampleRate) || !Number.isFinite(centreHz) || centreHz < 0 || !SAMPLE_FORMATS.includes(sampleFormat)) {
    return IQFILE_STATIC_CAPABILITIES;
  }
  const label = typeof deviceInfo.label === 'string' && deviceInfo.label !== '' ? deviceInfo.label : IQFILE_STATIC_CAPABILITIES.label;
  const key = `${label}\u0000${sampleFormat}\u0000${sampleRate}\u0000${centreHz}`;
  const hit = MEMO.get(key);
  if (hit) return hit;
  const toHz = Math.round(centreHz + sampleRate / 2);
  const caps = freezeCapabilities({
    ...NO_CAPABILITIES,
    driverId: IQFILE_DRIVER_ID,
    transport: 'file',
    label,
    ranges: [{ fromHz: Math.max(0, Math.round(centreHz - sampleRate / 2)), toHz }],
    maxTuneHz: toHz,
    sampleRates: [sampleRate],
    defaultSampleRate: sampleRate,
    sampleFormat,
    // An RTL capture (cu8) keeps the stick's DC spike in the file.
    dcSpike: sampleFormat === 'cu8',
    playback: { seek: true, loop: true, speeds: playbackSpeedsFor(sampleRate) },
  });
  if (MEMO.size >= MEMO_MAX) MEMO.delete(MEMO.keys().next().value);
  MEMO.set(key, caps);
  return caps;
}
