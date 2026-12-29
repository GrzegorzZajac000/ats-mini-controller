'use client';

// App code (not a port). The scanner as the SDR UI reads it: the
// Scanner tab and its holding card, the spectrum's scan overlays
// and the tune card's badges. A scan publishes several times a second
// (progress, level, countdown: at most 4 a second of stream), so it travels
// on its own channels, 'sdrScan', 'sdrScanHits' and 'sdrActivity', never on
// 'sdrSettings' (through the settings it would re-render every
// SDR panel at that rate). Only what calls a hook wakes for it.
//
// Read from the service itself, like useRds: SdrService replaces `scan`,
// `scanStatus`, `scanHits` and `activity` with new frozen objects on every
// publish and never edits them, so each is its own snapshot. Read them,
// never write them; the actions are the service's methods (startScan,
// pauseScan, resumeScan, skipScan, stopScan, lockOutScan, …).

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';

// What a hook shows before the engine's chunk has loaded, and on the server:
// no scan. The same shape as SdrService's SCAN_IDLE (pinned by
// tests/unit/sdrScanService.test.js); a copy here so the hooks never pull
// the engine into a chunk of their own.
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
const STATUS_IDLE = Object.freeze({
  state: 'idle', vfoId: null, holdFreqHz: null, hops: false, fromHz: null, toHz: null, stepHz: null, thresholdNote: null,
});
const NO_HITS = Object.freeze([]);
const NO_ACTIVITY = Object.freeze({ since: null, elapsedMs: 0, rows: Object.freeze([]) });

const channel = name => onChange => {
  eventBus.on(name, onChange);
  return () => eventBus.off(name, onChange);
};
const subscribeScan = channel('sdrScan');
const subscribeHits = channel('sdrScanHits');
const subscribeActivity = channel('sdrActivity');

const getScan = () => getService()?.scan ?? SCAN_IDLE;
const getStatus = () => getService()?.scanStatus ?? STATUS_IDLE;
const getHits = () => getService()?.scanHits ?? NO_HITS;
const getActivity = () => getService()?.activity ?? NO_ACTIVITY;

/**
 * The scan as it runs: the engine's snapshot (state 'idle' | 'sweeping' |
 * 'holding' | 'paused', `reason` it last stopped for, channels, windows,
 * hops, recentre, window, sweep, sweepMs, progress 0–1, and `hold`:
 * { key, freqHz, dbfs, resumeInMs } or null) plus the scan VFO (`vfoId`),
 * the plan's span (`fromHz`, `toHz`, `stepHz`, null off a range) and
 * `thresholdNote` (see useScanStatus).
 * Ticks up to 4 times a second while a scan runs: for the holding card and
 * the progress, never a live region (values that tick are not announced).
 */
export function useScan() {
  return useSyncExternalStore(subscribeScan, getScan, () => SCAN_IDLE);
}

/**
 * Only what changes on a transition: { state, vfoId, holdFreqHz, hops,
 * fromHz, toHz, stepHz (the plan's span, for the range shading and the view
 * info), thresholdNote ('squelchOff' | 'squelchSnr' | null: a squelch
 * threshold that fell back to Auto, and why) }. The same object across
 * progress ticks, so a component that shows the state alone (a badge, an
 * overlay's "Sweeping" or "Holding · 145.625") renders on a start, a hold, a
 * release, a pause or a stop, never per tick.
 */
export function useScanStatus() {
  return useSyncExternalStore(subscribeScan, getStatus, () => STATUS_IDLE);
}

/** The session's hits, oldest first, at most 500: { id, at, key, freqHz, dbfs, label, bookmarkId }. */
export function useScanHits() {
  return useSyncExternalStore(subscribeHits, getHits, () => NO_HITS);
}

/**
 * The activity statistics: { since (ISO UTC), elapsedMs (stream time
 * since), rows: { key, freqHz, label, openMs, watchedMs, transmissions,
 * live }[] by time above the scanner's threshold, at most 50 }. Published at
 * most once a second of stream, only when something changed.
 */
export function useActivity() {
  return useSyncExternalStore(subscribeActivity, getActivity, () => NO_ACTIVITY);
}
