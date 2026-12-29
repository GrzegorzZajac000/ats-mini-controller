'use client';

import { useEffect, useSyncExternalStore } from 'react';

// What the search palette can find beyond the static index, contributed by
// whatever page is on screen: the controller registers its memory slots, its
// tool actions and a tune handler. A plain module store, like the More sheet's
// panels, so the site chrome needs no controller providers.
//
// A source: { group, order, items: [{ id, title, subtitle?, keywords?, lang?,
// icon?, replaces?, onSelect }] }. `group` names an AppShell.search.groups
// key (actions, memory, bookmarks). `replaces` names a palette action of the
// site's own that the item stands in for on this page (the RTL-SDR
// workspace's "Keyboard shortcuts" replaces the site's, which lists the ATS
// keys).

const sources = new Map();
const listeners = new Set();
let snapshot = [];
// { handler, options }: the registration itself, so a clean-up removes only
// its own (a later one may have registered the same function).
let tuner = null;

const EMPTY = [];
const emit = () => {
  snapshot = [...sources.values()].sort((a, b) => a.order - b.order);
  listeners.forEach(listener => listener());
};

export function registerSearchSource(id, source) {
  sources.set(id, source);
  emit();
  return () => {
    if (sources.get(id) === source) {
      sources.delete(id);
      emit();
    }
  };
}

export function subscribeSearchSources(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getSearchSources = () => snapshot;

export function useSearchSources() {
  return useSyncExternalStore(subscribeSearchSources, getSearchSources, () => EMPTY);
}

/** Registers `source` while mounted; pass a memoized object. */
export function useRegisterSearchSource(id, source) {
  useEffect(() => (source ? registerSearchSource(id, source) : undefined), [id, source]);
}

/**
 * How a frequency result (or a station) is tuned. The page's tuner sets one
 * while it is on screen (the ATS controller, the RTL-SDR workspace);
 * without one, the palette opens the controller with the frequency as a
 * shareable config (?f=…) for the visitor to apply, or, with RTL-SDR
 * selected, the controller page alone (the ?f= link is an ATS config).
 *
 * `handler(hz, mode, entry)`. Options, both optional (the ATS controller
 * passes none): `parse(query)` turns the query into an entry
 * `{ freqHz, mode?, … }` or null and replaces the palette's own ATS parser,
 * `describe(entry)` is that row's title. A frequency row from `parse` calls
 * `handler(entry.freqHz, entry.mode ?? null, entry)`; one from the palette's
 * parser and a station call `handler(hz, mode)` (a station's mode is the
 * schedule's: AM, USB…). The parser, the titles and the tuning come with the
 * registration, so the palette's chunk carries none of the page's code.
 */
export function setSearchTuneHandler(handler, { parse, describe } = {}) {
  const registration = { handler, options: parse || describe ? { parse, describe } : null };
  tuner = registration;
  emitTuner();
  return () => {
    if (tuner === registration) {
      tuner = null;
      emitTuner();
    }
  };
}

// The listeners of the sources hear it too: a palette that is open when a
// tuner arrives (the RTL-SDR workspace loads after the page) shows its row.
function emitTuner() {
  listeners.forEach(listener => listener());
}

export const getSearchTuneHandler = () => tuner?.handler ?? null;

/** The registered tuner's `{ parse, describe }`, or null (none, or the ATS one without options). */
export const getSearchTuneOptions = () => tuner?.options ?? null;

const getTuner = () => tuner;

/** The current registration (`{ handler, options }` or null), reactive. */
export function useSearchTuner() {
  return useSyncExternalStore(subscribeSearchSources, getTuner, () => null);
}
