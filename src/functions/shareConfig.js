import config from '@/const/config';
import { formatFrequencyForMode } from '@/const/bands';
import { cwPitchHz, isSsbMode } from '@/const/modes';
import { t } from '@/i18n/t';

// Shareable-config URL schema (?f=7355&mode=AM&bw=4.0k&step=5k&agc=0&vol=40).
//
// Only reception knobs that (a) are reflected in the device status frame and
// (b) can be restored to an absolute target are shareable. That means:
//   f    frequency in kHz (fractional for SSB, 1 Hz resolution via the BFO)
//   mode FM | AM | LSB | USB
//   bw   bandwidth (the firmware desc string, e.g. "2.5k" / "Auto")
//   step tuning step label, e.g. "10k" / "100"
//   agc  AGC/attenuator index (integer)
//   vol  volume 0..volumeMax
// Band is intentionally NOT carried: it follows from frequency + mode (same as
// memory-slot and EiBi recall). Backlight has no status field, and calibration
// is a per-unit hardware trim — sharing either would be unreliable or corrupt
// another operator's device, so both are excluded.

const MODES = config.device.modes;

// Sanity ceiling for the URL `agc` index. Real AGC/attenuator indices sit well
// under this; it rejects absurd values (e.g. ?agc=999999) at the door. The
// apply engine is self-limiting too, so this is defence-in-depth, not the only
// guard.
const AGC_MAX = 63;

/**
 * Build a share query string from a device status frame.
 * @param {Object|null} status - Parsed status frame (see parseSerialLog).
 * @returns {string} Query string WITHOUT the leading '?', or '' when no status.
 */
export function buildConfigQuery(status) {
  if (!status) return '';
  const params = new URLSearchParams();

  // Few radios have CW, so a CW reception is shared as the USB frequency that
  // gives the same tone on all of them.
  const cw = status.mode === 'CW';
  const mode = cw ? 'USB' : status.mode;
  const kHz = (status.frequencyHz - (cw ? cwPitchHz(status.bandwidthIdx) : 0)) / 1000;
  const isSSB = isSsbMode(mode);
  // SSB keeps sub-kHz precision (1 Hz via BFO); FM/AM land on integer kHz grids.
  const fValue = isSSB
    ? kHz.toFixed(3).replace(/\.?0+$/, '')
    : String(Math.round(kHz));
  params.set('f', fValue);

  if (mode) params.set('mode', mode);
  if (status.bandwidthIdx) params.set('bw', status.bandwidthIdx);
  if (status.stepIdx) params.set('step', status.stepIdx);
  if (Number.isFinite(status.agcIdx)) params.set('agc', String(status.agcIdx));
  if (Number.isFinite(status.volume)) params.set('vol', String(status.volume));

  return params.toString();
}

/**
 * Parse a share query string into a config object. Frequency is required;
 * every other field is optional and dropped when absent or malformed. The
 * bandwidth/step strings are validated later (at apply time) against the
 * per-mode tables, once the tuned mode is known.
 * @param {string} search - window.location.search (may include leading '?').
 * @returns {Object|null} { freqHz, mode, bw?, step?, agc?, vol? } or null.
 */
export function parseConfigQuery(search) {
  const params = new URLSearchParams(search || '');

  const fRaw = params.get('f');
  if (fRaw == null) return null;
  const kHz = parseFloat(fRaw);
  if (!Number.isFinite(kHz) || kHz <= 0) return null;

  const cfg = { freqHz: Math.round(kHz * 1000), mode: null };

  const modeRaw = (params.get('mode') || '').toUpperCase();
  if (MODES.includes(modeRaw)) cfg.mode = modeRaw;

  const bw = params.get('bw');
  if (bw) cfg.bw = bw;

  const step = params.get('step');
  if (step) cfg.step = step;

  const agc = params.get('agc');
  if (agc != null && /^\d+$/.test(agc)) {
    const a = parseInt(agc, 10);
    if (a >= 0 && a <= AGC_MAX) cfg.agc = a;
  }

  const vol = params.get('vol');
  if (vol != null && /^\d+$/.test(vol)) {
    const v = parseInt(vol, 10);
    if (v >= 0 && v <= config.device.volumeMax) cfg.vol = v;
  }

  return cfg;
}

/**
 * Human-readable one-line summary of a parsed config, for the pending banner.
 * @param {Object|null} cfg - Output of parseConfigQuery.
 * @returns {string}
 */
export function describeConfig(cfg) {
  if (!cfg) return '';
  const parts = [formatFrequencyForMode(cfg.freqHz, cfg.mode || 'AM')];
  if (cfg.mode) parts.push(cfg.mode);
  if (cfg.bw) parts.push(t('shareConfig.summary.bandwidth', { bw: cfg.bw }));
  if (cfg.step) parts.push(t('shareConfig.summary.step', { step: cfg.step }));
  if (Number.isFinite(cfg.agc)) parts.push(t('shareConfig.summary.agc', { agc: cfg.agc }));
  if (Number.isFinite(cfg.vol)) parts.push(t('shareConfig.summary.volume', { vol: cfg.vol }));
  return parts.join(' · ');
}
