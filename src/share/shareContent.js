import { formatFrequencyForMode } from '@/const/bands';
import { SITE_URL } from '@/const/site';
import { buildConfigQuery } from '@/functions/shareConfig';

// What a shared reception says, as text: the lines drawn on the picture, the
// link and the file name. Built from named fields only, so a location, a note
// or the volume can never slip in from a logbook entry or a status frame.

const ATS_MODES = new Set(['FM', 'AM', 'LSB', 'USB', 'CW']);
const pad = n => String(n).padStart(2, '0');

/** "2026-12-22 14:32 UTC" */
export function utcText(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** "9420 kHz · AM", or '' when the frequency is not known. */
export function tuningText({ freqHz, mode }) {
  if (!Number.isFinite(freqHz) || freqHz <= 0) return '';
  return [formatFrequencyForMode(freqHz, mode || 'AM'), mode].filter(Boolean).join(' · ');
}

// An RTL-SDR log entry can be anywhere up to 1.7 GHz and in modes the ATS Mini
// lacks; a ?f= link is for the ATS Mini, so those get the site's address.
const onAtsMini = hz => (hz >= 150e3 && hz <= 30e6) || (hz >= 64e6 && hz <= 108e6);

/** The link that opens the app on this frequency: nothing but frequency and mode. */
export function shareLink({ freqHz, mode }) {
  if (!Number.isFinite(freqHz) || !onAtsMini(freqHz)) return `${SITE_URL}/`;
  const own = mode === 'WFM' ? 'FM' : mode;
  return `${SITE_URL}/?${buildConfigQuery({ frequencyHz: freqHz, mode: ATS_MODES.has(own) ? own : undefined })}`;
}

/** "ats-mini-9420kHz-AM-20261222-1432Z.png" */
export function shareFileName({ freqHz, mode, utc }) {
  const d = new Date(utc);
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`;
  const tuning = Number.isFinite(freqHz) ? [`${Math.round(freqHz / 1000)}kHz`, String(mode ?? '').replace(/[^\w]/g, '')].filter(Boolean) : [];
  return `${['ats-mini', ...tuning, stamp].join('-')}.png`;
}
