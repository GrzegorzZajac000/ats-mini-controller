// When the "Share in recently heard" button is live, and which reception it
// sends. Pure: no clock, no React.
import { meetsSignalThreshold } from '../const/signalThresholds.js';

// Local stations of the FM broadcast band are left out of the invitation
// (2026-12-27): they would fill the feed. By frequency, not by mode.
const FM_BROADCAST = { min: 64_000_000, max: 108_000_000 };
export const isBroadcastFm = freqHz => freqHz >= FM_BROADCAST.min && freqHz <= FM_BROADCAST.max;

// How long the signal must hold, or be gone, before the button changes.
export const SIGNAL_HOLD_MS = 3000;
// The same station again within this time adds nothing to the feed.
export const REPEAT_MS = 60 * 60 * 1000;

/**
 * The gate after one status frame. `sample` is the last frame that reached the
 * feed's threshold: a press during a short fade sends that one, not a reading
 * the server would refuse. `immediate` skips the wait for a radio that sends
 * no steady stream of frames.
 */
export function nextGate(gate, status, now, { immediate = false } = {}) {
  const key = `${status.frequencyHz}|${status.mode}`;
  const strong = meetsSignalThreshold(status.mode, status.rssi, status.snr);
  const last = gate?.key === key ? gate : { key, on: false, since: null, sample: null };
  const sample = strong ? { status, utc: now } : last.sample;
  if (strong === last.on) return { ...last, since: null, sample };
  const since = last.since ?? now;
  if (now - since < SIGNAL_HOLD_MS && !(strong && immediate)) return { ...last, since, sample };
  return { key, on: strong, since: null, sample };
}

/** Whether this browser published the same frequency and mode within the hour. */
export function recentlyShared(entries, { freqHz, mode, utc }) {
  return entries.some(e => e.shared && e.freqHz === freqHz && e.mode === mode && Math.abs(utc - e.utc) < REPEAT_MS);
}
