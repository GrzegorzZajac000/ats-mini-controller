'use client';

// App code (not a port). The aviation labels: the frequencies of the
// airports of the Aviation body's last result, while its "Show on the
// spectrum" switch is on. The spectrum draws them like the band-plan labels
// and the band-plan list shows them in a second group (both read this
// store; the Aviation body writes it).
//
// The labels do NOT depend on the Aviation body being shown.
// The store keeps the last result and the switch for the session, so a
// closed drawer or phone sheet, another Stations source or another side tab
// leaves them up (the band plan's airport rows stay reachable). They go
// when the switch is turned off, when a new result lists no airports, and
// when the family leaves RTL-SDR (resetAviationLabels, from the workspace's
// leave clean-up). The store holds data only: nothing here ticks, polls or
// fetches, so a hidden body costs nothing.
//
// Session state only, never stored. The list changes on its own event,
// 'sdrAviationLabels' (no payload: read the store), never through
// 'sdrSettings'. Each change publishes a new frozen array of frozen entries,
// sorted by frequency; an equal list publishes nothing, so a re-render of the
// Aviation body never wakes the spectrum.

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';

/** The store's own event (no payload). */
export const AVIATION_LABELS_EVENT = 'sdrAviationLabels';

/**
 * @typedef {object} AviationLabel
 * @property {number} freqHz   the carrier in whole Hz (channels.js)
 * @property {string} text     e.g. 'EPWA TWR'
 * @property {8.33 | 25 | null} spacing
 */

const NO_LABELS = Object.freeze([]);
// What the spectrum reads: the result while the switch is on, else none.
let labels = NO_LABELS;
// The last result (frozen, sorted) and the switch, both for the session.
let result = NO_LABELS;
let shown = true;

function clean(entries) {
  if (!Array.isArray(entries)) return [];
  const out = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const freqHz = Math.round(Number(entry.freqHz));
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    if (!Number.isFinite(freqHz) || freqHz <= 0 || !text) continue;
    const spacing = entry.spacing === 8.33 || entry.spacing === 25 ? entry.spacing : null;
    out.push(Object.freeze({ freqHz, text, spacing }));
  }
  out.sort((a, b) => a.freqHz - b.freqHz || a.text.localeCompare(b.text));
  return out;
}

function same(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].freqHz !== b[i].freqHz || a[i].text !== b[i].text || a[i].spacing !== b[i].spacing) {
      return false;
    }
  }
  return true;
}

function update() {
  const next = shown ? result : NO_LABELS;
  if (next === labels) return;
  labels = next;
  eventBus.emit(AVIATION_LABELS_EVENT);
}

/** The Aviation body's last result (an empty list clears the labels). */
export function setAviationLabels(entries) {
  const next = clean(entries);
  if (same(next, result)) return;
  result = next.length ? Object.freeze(next) : NO_LABELS;
  update();
}

/** Forget the last result. */
export function clearAviationLabels() {
  if (result.length === 0) return;
  result = NO_LABELS;
  update();
}

/** "Show on the spectrum": hide or show the last result, keeping it. */
export function setAviationLabelsShown(on) {
  if (shown === Boolean(on)) return;
  shown = Boolean(on);
  update();
}

/** @returns {boolean} the switch, for the session (on by default). */
export function getAviationLabelsShown() {
  return shown;
}

/** The family left RTL-SDR (and tests): no result, the switch back on. */
export function resetAviationLabels() {
  shown = true;
  result = NO_LABELS;
  update();
}

/** @returns {readonly AviationLabel[]} the current labels (outside React). */
export function getAviationLabels() {
  return labels;
}

const subscribe = listener => {
  eventBus.on(AVIATION_LABELS_EVENT, listener);
  return () => eventBus.off(AVIATION_LABELS_EVENT, listener);
};
const readServer = () => NO_LABELS;

/** @returns {readonly AviationLabel[]} */
export function useAviationLabels() {
  return useSyncExternalStore(subscribe, getAviationLabels, readServer);
}
