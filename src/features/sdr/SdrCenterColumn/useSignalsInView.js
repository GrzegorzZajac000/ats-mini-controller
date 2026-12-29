'use client';

import { useEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { binToFreq, estimateNoiseFloor, findSignals, freqToBin, mergePeaks, occupiedWidthHz } from '@/sdr/spectrumView';

// A row keeps its identity while its peak moves by a bin or two: the
// frequency bucketed at four bins (at least 1 kHz), so React keeps the DOM
// row, and the focus on it, between refreshes.
const MIN_KEY_STEP_HZ = 1000;

function keyed(rows, rbwHz) {
  const step = Math.max(MIN_KEY_STEP_HZ, rbwHz * 4);
  const used = new Map();
  return rows.map(row => {
    const base = Math.round(row.freqHz / step);
    // Two peaks in one bucket (a very fine zoom): the second gets a suffix.
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return { ...row, key: n === 0 ? String(base) : `${base}.${n}` };
  });
}

/**
 * The rows for one spectrum frame: the finder over the view, merged by the
 * active VFO's mode (read live, so a mode change shows at the next tick),
 * keyed. Only the bins on screen count and the floor is measured there:
 * zooming in on a quiet stretch must not inherit the capture's peaks. One
 * transmitter is one row: the lines of a modulated carrier fold into one row
 * at their power-weighted centre, the row's width covering them all.
 */
function computeSignals(frame) {
  const { db, fftSize, sampleRate, centerHz } = frame;
  const rbwHz = frame.rbwHz ?? sampleRate / fftSize;
  const view = sdrService.view;
  const loBin = Math.max(0, freqToBin(view.centerHz - view.widthHz / 2, fftSize, sampleRate, centerHz));
  const hiBin = Math.min(db.length - 1, freqToBin(view.centerHz + view.widthHz / 2, fftSize, sampleRate, centerHz));
  const { floorDb, spreadDb } = estimateNoiseFloor(db, loBin, hiBin);
  const peaks = mergePeaks(db, findSignals(db, { loBin, hiBin, floorDb, spreadDb }), { rbwHz, mode: sdrService.getActiveVfo?.()?.mode });
  return keyed(peaks.map(peak => ({
    freqHz: Math.round(binToFreq(peak.centreBin, fftSize, sampleRate, centerHz)),
    db: peak.db,
    widthHz: Math.max(occupiedWidthHz(db, peak.bin, { floorDb, spreadDb, rbwHz }), peak.spanHz),
  })), rbwHz);
}

// ONE computation of the rows, shared by the grid and the tab count: a
// single 500 ms ticker (alive while any hook is mounted) takes the latest
// frame, computes once and publishes the rows. The grid reads each publish;
// the count reads the last list once a minute.
const TICK_MS = 500;
// The tab NAME carries the count, and a name that ticks is read out again and
// again: one read once the first rows exist, then at most once a minute.
const COUNT_FIRST_MS = 1500;
const COUNT_MS = 60000;
// No frame for this long = the stream is gone (a stop, a lost stick, a
// hopping scan): nothing is "in view" any more.
const STALE_MS = 3000;

const store = {
  rows: [],
  frame: null,
  frameAt: 0,
  paused: false,
  users: 0,
  gen: 0,
  timer: null,
  listeners: new Set(),
  staleListeners: new Set(),
};

const sameRows = (a, b) => (
  a.length === b.length
  && a.every((p, i) => p.freqHz === b[i].freqHz && p.db === b[i].db && p.widthHz === b[i].widthHz && p.key === b[i].key)
);

function onFrame(frame) {
  if (frame?.hopping) return;
  store.frame = frame;
  store.frameAt = Date.now();
}

function tick() {
  // The grid's pause (focus in it, or "Pause updates") also freezes the
  // tab's count: a number that moves under a paused list says the pause is
  // a lie.
  if (store.paused) return;
  // A hopping sweep stands the display still (no frames): the list keeps the
  // last frame's rows, as its note says, instead of aging out.
  if (sdrService.scan?.hops && sdrService.scan?.state === 'sweeping') return;
  const fresh = store.frame && Date.now() - store.frameAt <= STALE_MS;
  const next = fresh ? computeSignals(store.frame) : [];
  const wentStale = !fresh && store.rows.length > 0;
  store.rows = sameRows(store.rows, next) ? store.rows : next;
  // Frames stopped (a loss, a stop): an event, so the tab count follows now
  // instead of staying on a number over an empty list.
  if (wentStale) store.staleListeners.forEach(listener => listener());
  // Every tick, changed or not: a listener that sat out a pause of its own
  // (the grid's prop) catches up on the next one. Listeners de-duplicate.
  store.listeners.forEach(listener => listener(store.rows));
}

function resetSignalsStore() {
  // The last release also drops the pause: a grid that unmounted while
  // paused must not freeze the next one (or the tab count) for good.
  Object.assign(store, { timer: null, rows: [], frame: null, frameAt: 0, paused: false });
}

/** Test-only: back to the state of a fresh module (afterEach). */
export function resetSignalsStoreForTests() {
  if (store.timer) clearInterval(store.timer);
  eventBus.off('sdrSpectrum', onFrame);
  store.listeners.clear();
  store.staleListeners.clear();
  store.users = 0;
  store.gen += 1; // a release from before the reset must not count
  resetSignalsStore();
}

function acquire(listener) {
  const gen = store.gen;
  store.listeners.add(listener);
  store.users += 1;
  if (store.users === 1) {
    eventBus.on('sdrSpectrum', onFrame);
    store.timer = setInterval(tick, TICK_MS);
  }
  return () => {
    if (gen !== store.gen) return;
    store.listeners.delete(listener);
    store.users -= 1;
    if (store.users === 0) {
      eventBus.off('sdrSpectrum', onFrame);
      clearInterval(store.timer);
      resetSignalsStore();
    }
  };
}

/** The grid's pause, shared with the tab count. */
export function setSignalsPaused(value) {
  store.paused = value;
}

/**
 * Only the NUMBER of signals in view, for the Output tab's name: read from
 * the shared list once a minute (and once, 1.5 s in), a re-render only when
 * the count changes, frozen while the grid is paused. Events read it at once,
 * because they are not ticks: the frames stopping (a loss, a stop) and a
 * stream status change (a reconnect: read again when the rows are back). (The full hook re-rendered the whole
 * Output bar twice a second.)
 */
export function useSignalsCount() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const release = acquire(() => {});
    let interval = null;
    let later = null;
    const read = () => {
      if (store.paused) return;
      const next = store.rows.length;
      setCount(prev => (prev === next ? prev : next));
    };
    const first = setTimeout(() => {
      read();
      interval = setInterval(read, COUNT_MS);
    }, COUNT_FIRST_MS);
    const onStale = () => read();
    store.staleListeners.add(onStale);
    // A stream status change (connect, lost, reconnect): read now, and once
    // more when the first rows of the new stream exist.
    const onStatus = () => {
      read();
      clearTimeout(later);
      later = setTimeout(read, COUNT_FIRST_MS);
    };
    eventBus.on('sdrStatus', onStatus);
    const timer = {
      clear: () => {
        clearTimeout(first);
        clearTimeout(later);
        clearInterval(interval);
        store.staleListeners.delete(onStale);
        eventBus.off('sdrStatus', onStatus);
      },
    };
    return () => {
      timer.clear();
      release();
    };
  }, []);
  return count;
}

/**
 * The finder's peaks from the latest spectrum frame (2 Hz refresh), for the
 * signals grid. Rows are `{ freqHz, db, widthHz, key }`.
 *
 * `paused` (the grid, while focus is inside it or "Pause updates" is on)
 * stops this instance's rows from changing; the next publish after it ends
 * catches up. A frame from a hopping scan is not a picture of the view and
 * is ignored.
 */
export function useSignalsInView({ paused = false } = {}) {
  const pausedRef = useRef(paused);
  const [signals, setSignals] = useState([]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => acquire(rows => {
    if (!pausedRef.current) setSignals(prev => (sameRows(prev, rows) ? prev : rows));
  }), []);

  return signals;
}
