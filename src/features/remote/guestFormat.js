// Formatting for the guest page. Frequencies use the controller's helpers
// ("the same helpers as the controller's readouts").
import { formatFrequencyForMode } from '@/const/bands';

// The host's `tune` validator range (src/bridge/messages.js): anything else
// would be dropped as invalid, and 20 invalid messages disconnect a guest.
export const MIN_TUNE_HZ = 1000;
export const MAX_TUNE_HZ = 300_000_000;
export const NO_VALUE = '—';

/** "9580" kHz → 9580000; null unless it is a frequency from 1 kHz to 300 MHz. */
export function parseFrequency(value, unit) {
  const text = String(value ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const hz = Math.round(Number(text) * (unit === 'MHz' ? 1e6 : 1e3));
  return hz >= MIN_TUNE_HZ && hz <= MAX_TUNE_HZ ? hz : null;
}

export const frequencyLabel = (hz, mode) => (Number.isFinite(hz) && hz > 0 ? formatFrequencyForMode(hz, mode) : NO_VALUE);

export const valueText = value => (value === null || value === undefined || value === '' ? NO_VALUE : String(value));

/** Whole seconds left until `until`, never negative. */
export const secondsLeft = (until, now) => Math.max(0, Math.ceil((until - now) / 1000));

/** "1:42" for the host-away countdown. */
export function clockText(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export const slotLabel = slotNumber => String(slotNumber).padStart(2, '0');
