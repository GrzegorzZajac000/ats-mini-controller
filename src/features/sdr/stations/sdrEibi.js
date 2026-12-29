'use client';

// App code (not a port). The EiBi schedule as the RTL-SDR side sees it: the
// Stations tab's list and the station name under the tuned frequency.
//
// Never a download without a press. This store reads only what
// this browser already holds, eibiService.peek() and peekMeta() (memory,
// else IndexedDB, else nothing). The ATS reader (the useEibi hook and the
// service's own start-up) refreshes by itself when the cache is missing or a
// week old: a 1 MB fetch nobody asked for, so nothing under src/features/sdr
// calls either (pinned by tests/unit/sdrEibi.test.js). The one way to fetch
// is downloadEibi(), from the Stations tab's Download / Update buttons.
//
// One small module store, so the tab and the tune card share one read and a
// remount (the panel collapsed and reopened, the language switch) renders the
// list at once. It follows the service's events while someone subscribes:
// `eibi:loaded` and `eibi:refreshDone` re-read the cache (a schedule that
// lands from the ATS side shows here too), and a download started elsewhere
// shows as downloading from its `eibi:refreshStart` to its end (its failure
// is not shown here: nobody asked for it on this side). On the next first
// subscriber it takes the service's in-memory list if that moved on
// meanwhile. refresh() is single flight in the service, so a press while
// another download runs joins it.

import { useMemo, useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import isOnAirNow from '@/functions/isOnAirNow';

// EibiService through ONE cached import(), never a static import:
// the SDR dock's lazy group reaches this file, and a static import made
// Turbopack re-split /en's controller-page chunks (+976 B gzip; pinned by
// tests/unit/sdrInitialChunkImports.test.js). On /en the import resolves from
// the module the ATS side already loaded. `svc` is the service once it has.
let svc = null;
let svcLoad = null;
const service = () => (svcLoad ??= import('@/services/EibiService').then(
  module => (svc = module.default),
  // A chunk that failed (a deploy mid-session) is tried again next time.
  error => { svcLoad = null; throw error; },
));

const EMPTY = Object.freeze([]);
// `loaded`: the number of entries a press of ours just brought, for one
// announcement; null otherwise.
const INITIAL = Object.freeze({ status: 'loading', stations: EMPTY, meta: null, refreshing: false, error: null, loaded: null });

let state = INITIAL;
let loading = null;
let readSeq = 0;
let downloading = null;
// A download someone else started (the ATS side), seen through its events.
let elsewhere = false;
// Inside our own refresh() call: the service emits `eibi:refreshStart`
// synchronously there, before `downloading` holds the promise.
let pressing = false;
const listeners = new Set();

function patch(next) {
  state = { ...state, ...next };
  for (const listener of [...listeners]) listener();
}

// Only the newest read lands: a refresh's read must not be overwritten by an
// older one still on its way out of IndexedDB. The two reads share one
// IndexedDB connection (EibiService._openDb). A read that finds a schedule
// ends a failure shown before it: a failed press next to a list that landed
// from elsewhere would offer "Try again" for nothing.
function read() {
  const seq = ++readSeq;
  return Promise.all([
    service().then(eibiService => eibiService.peek()).catch(() => EMPTY),
    service().then(eibiService => eibiService.peekMeta()).catch(() => null),
  ]).then(([list, meta]) => {
    if (seq !== readSeq) return;
    const stations = list?.length ? list : EMPTY;
    patch({
      stations,
      meta: meta ?? null,
      status: stations.length ? 'ready' : 'empty',
      ...(stations.length ? { error: null } : null),
    });
  });
}

/** The first read of the cache (peek + peekMeta); later calls return the same read. */
export function loadEibi() {
  if (!loading) loading = read();
  return loading;
}

/**
 * Fetch the schedule (about 1 MB through /api/eibi), then read the cache
 * again. Only ever from a press. Resolves true or false, never rejects; a
 * failure leaves `error` for the tab's retry line.
 */
export function downloadEibi() {
  if (downloading) return downloading;
  patch({ refreshing: true, error: null, loaded: null });
  // `pressing` around the call itself: the service emits its refreshStart
  // synchronously inside refresh(), and that one is ours.
  const request = service().then(eibiService => {
    pressing = true;
    try {
      return eibiService.refresh({ reason: 'manual' });
    } finally {
      pressing = false;
    }
  });
  downloading = request
    .then(() => read())
    .then(
      () => { patch({ refreshing: false, loaded: state.stations.length }); return true; },
      error => { patch({ refreshing: false, error: error?.message || String(error) }); return false; },
    )
    .finally(() => { downloading = null; });
  return downloading;
}

const reread = () => { read(); };

// A download of ours is followed through its own promise; these only track
// one started elsewhere.
const onRefreshStart = () => {
  if (downloading || pressing) return;
  elsewhere = true;
  patch({ refreshing: true, error: null, loaded: null });
};
const onRefreshDone = () => {
  const theirs = elsewhere && !downloading;
  elsewhere = false;
  read().then(() => { if (theirs && !downloading) patch({ refreshing: false }); });
};
const onRefreshError = () => {
  if (!elsewhere || downloading) return;
  elsewhere = false;
  patch({ refreshing: false });
};

const EVENTS = {
  'eibi:loaded': reread,
  'eibi:refreshStart': onRefreshStart,
  'eibi:refreshDone': onRefreshDone,
  'eibi:refreshError': onRefreshError,
};

function subscribe(listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    for (const [name, handler] of Object.entries(EVENTS)) eventBus.on(name, handler);
    if (!loading) loadEibi();
    else {
      // Nobody listened for a while: a schedule that landed meanwhile is in
      // the service's memory (refresh and its start-up both put it there).
      const held = svc?.getAll() ?? EMPTY;
      if (held.length && held !== state.stations) read();
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      for (const [name, handler] of Object.entries(EVENTS)) eventBus.off(name, handler);
      // Its end would go unheard: do not stay "downloading" for good.
      if (elsewhere) {
        elsewhere = false;
        state = { ...state, refreshing: false };
      }
    }
  };
}

const getSnapshot = () => state;
const getServerSnapshot = () => INITIAL;

/**
 * @returns {{ status: 'loading'|'empty'|'ready', stations: object[], meta: object|null,
 *   refreshing: boolean, error: string|null, loaded: number|null, download: () => Promise<boolean> }}
 */
export function useSdrEibi() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return useMemo(() => ({ ...snapshot, download: downloadEibi }), [snapshot]);
}

// --- The name under the tuned frequency --------------------------------------

/** EiBi lists broadcasts up to the top of HF; a VHF frequency has no entry. */
export const EIBI_MAX_HZ = 30_000_000;
/** How far from a listed frequency a VFO still counts as on it. */
export const EIBI_MATCH_HZ = 500;
const ON_AIR_TICK_MS = 30_000;

// stations array -> Map<kHz rounded, records>, built once per list.
const indexes = new WeakMap();
function indexOf(stations) {
  let index = indexes.get(stations);
  if (!index) {
    index = new Map();
    for (const record of stations) {
      const key = Math.round(record.freqHz / 1000);
      let bucket = index.get(key);
      if (!bucket) index.set(key, (bucket = []));
      bucket.push(record);
    }
    indexes.set(stations, index);
  }
  return index;
}

/**
 * The stations on the air at `minute` (minutes since the epoch, UTC) within
 * EIBI_MATCH_HZ of `freqHz`, nearest first, each name once.
 */
export function stationNamesAt(stations, freqHz, minute) {
  if (!stations.length || !Number.isFinite(freqHz) || freqHz > EIBI_MAX_HZ) return [];
  const index = indexOf(stations);
  const date = new Date(minute * 60_000);
  const utcMin = date.getUTCHours() * 60 + date.getUTCMinutes();
  const utcDay = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  const near = [];
  const centre = Math.round(freqHz / 1000);
  for (let key = centre - 1; key <= centre + 1; key++) {
    for (const record of index.get(key) ?? EMPTY) {
      const distance = Math.abs(record.freqHz - freqHz);
      if (distance <= EIBI_MATCH_HZ && isOnAirNow(record, utcMin, utcDay)) near.push({ record, distance });
    }
  }
  near.sort((a, b) => a.distance - b.distance);
  return [...new Set(near.map(n => n.record.station))];
}

// One shared minute clock for every useEibiAt (the on-air flags change on a
// minute at most): checked every 30 s, the useEibiList cadence, published
// only when the minute moved.
const clockListeners = new Set();
let clockTimer = null;
let clockMinute = null;
const currentMinute = () => Math.floor(Date.now() / 60_000);

function subscribeClock(listener) {
  clockListeners.add(listener);
  if (!clockTimer) {
    clockMinute = currentMinute();
    clockTimer = setInterval(() => {
      const minute = currentMinute();
      if (minute === clockMinute) return;
      clockMinute = minute;
      for (const each of [...clockListeners]) each();
    }, ON_AIR_TICK_MS);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

const getMinute = () => (clockTimer ? clockMinute : currentMinute());
const getServerMinute = () => 0;

/** Minutes since the epoch, re-read every 30 s and changing once a minute (for "on the air now", "updated 2 days ago"). */
export function useMinuteClock() {
  return useSyncExternalStore(subscribeClock, getMinute, getServerMinute);
}

/**
 * The EiBi stations on the air now on `freqHz` (within 500 Hz, up to
 * 30 MHz): `{ names }`, or null when there are none (or no schedule in this
 * browser). The answer keeps its identity while the names stay the same.
 */
export function useEibiAt(freqHz) {
  const { stations } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const minute = useMinuteClock();
  const names = useMemo(() => stationNamesAt(stations, freqHz, minute), [stations, freqHz, minute]);
  const key = names.join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the names, not the array
  return useMemo(() => (names.length ? { names } : null), [key]);
}

/** Tests only: forget every read, download and answer. */
export function resetSdrEibi() {
  state = INITIAL;
  loading = null;
  downloading = null;
  elsewhere = false;
  readSeq++;
  for (const listener of [...listeners]) listener();
}
