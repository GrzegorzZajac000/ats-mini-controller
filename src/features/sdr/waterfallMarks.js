'use client';

// App code (not a port). The waterfall's marks: what appeared on
// the band this session, drawn on the waterfall's history and listed in the
// Output bar's Events tab (its text twin). Three sources:
// - bursts: a narrow strong signal that appeared in the display frames
//   (src/sdr/display/burstDetector.js, fed here from 'sdrSpectrum');
// - scanner hits ('sdrScanHits', the list useScanHits reads);
// - squelch openings of an audible VFO (closed → open on 'sdrLevels'; an
//   opening within SQUELCH_REARM_MS of that VFO's last close continues its
//   mark, so a VFO gets at most one new mark per 3 s).
//
// Session state only, never stored: a ring of MAX_MARKS, newest
// first, kept through a lost stick and its Reconnect, forgotten by the
// Events tab's Clear and when another stick's profile loads. The list
// changes on its own event, 'sdrMarks' (no payload: read the store), never
// on 'sdrSettings': only the marks readers wake for a mark (the
// Events list, the tab count on its own clock, the waterfall's marks pass).
// Each change publishes a new array of new or unchanged mark objects, so a
// snapshot is never edited under a reader.
//
// The feed (the listeners) runs while the spectrum is mounted
// (`useMarksFeed`, SdrSpectrum.js), which is whenever the workspace grid is.
//
// A recording as the source runs the marks on the file's clock:
// each 'sdrSpectrum' frame carries `fileMs` (the recording's start, or 0
// when it names none, plus the frame's place in the file), which the burst
// detector takes as its time; a squelch opening or a scanner hit takes the
// newest frame's. A mark then also carries `fileMs` / `fileEndMs` and
// `fileStartMs` (the recording's start, or null), which the Events tab
// shows as the place in the file and, when known, the UTC time; its
// `startMs` / `endMs` stay wall times (the waterfall draws its rows on the
// wall clock). A seek or a loop wrap (a new `seekEpoch` on 'sdrPlayback')
// starts the feed over: what was open ends where the file left off.

import { useEffect, useState, useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { createBurstDetector } from '@/sdr/display/burstDetector';
import { getService } from '@/sdr/sdrStore';
import { SDR_STATUS } from '@/sdr/status';

/** The ring's size: the oldest mark goes past it. */
export const MAX_MARKS = 200;
/** A VFO's squelch opening this soon after its last close continues that mark. */
export const SQUELCH_REARM_MS = 3000;
// Frames that stop for this long (a hopping sweep's still display, a stop)
// start the detector's baseline over: what comes next is not "new".
const FRAME_GAP_RESET_MS = 1000;
// The Events tab's count, on the Signals tab's rhythm (useSignalsInView.js):
// a name that ticks is read out again and again.
const COUNT_FIRST_MS = 1500;
const COUNT_MS = 60_000;
// Scanner hits already turned into marks, by id and time (bounded).
const MAX_SEEN_HITS = 2000;

const NO_MARKS = Object.freeze([]);

const store = {
  marks: NO_MARKS,
  // The stick whose session these marks are (SdrService.lastProfileKey).
  profileKey: null,
  seq: 0,
  // The Events grid holds still (focus inside): the tab count holds too.
  paused: false,
};

const feed = {
  users: 0,
  // Bumped by the test reset: a detach from before it must not count.
  gen: 0,
  detector: null,
  cfg: null,
  frozen: false,
  sweeping: false,
  lastFrameAt: -Infinity,
  // Detector event id → { markId } (the detector's ids restart with it).
  // Pruned when its mark leaves the ring, so it never outgrows MAX_MARKS.
  // Not on a timer after the close: the detector re-opens an event without
  // saying so (BURST_REARM_MS), and its next close must still find the mark.
  bursts: new Map(),
  // VFO id → the squelch state last seen (true open, false closed).
  levels: new Map(),
  // VFO id → { markId, closedAt } of its latest squelch mark.
  squelch: new Map(),
  seenHits: new Set(),
  // The file clock: the newest frame's `fileMs` and the wall time
  // it arrived at (null on a live source), and the transport's seekEpoch.
  lastFileMs: null,
  lastWallMs: 0,
  seekEpoch: null,
};

function publish(marks) {
  store.marks = marks;
  eventBus.emit('sdrMarks');
}

function checkProfile() {
  const key = getService()?.lastProfileKey ?? null;
  if (key === null) return;
  if (store.profileKey !== null && store.profileKey !== key) {
    // Another stick: another antenna, another session (as the scanner's
    // hits and activity).
    feed.bursts.clear();
    feed.squelch.clear();
    if (store.marks.length > 0) publish(NO_MARKS);
  }
  store.profileKey = key;
}

/**
 * Adds marks `{ source: 'burst'|'hit'|'squelch', vfoId?, freqHz, widthHz,
 * peakDb, startMs, endMs }` (an id each), newest first by `startMs`, at
 * most MAX_MARKS kept; one 'sdrMarks' for the lot. Returns them with their
 * ids. The feed's own entry; also the tests'.
 */
export function addWaterfallMarks(list) {
  if (!list || list.length === 0) return [];
  checkProfile();
  const added = list.map(mark => Object.freeze({
    id: `m${++store.seq}`,
    source: mark.source,
    vfoId: mark.vfoId ?? null,
    freqHz: mark.freqHz,
    widthHz: mark.widthHz ?? null,
    peakDb: mark.peakDb ?? null,
    startMs: mark.startMs,
    endMs: mark.endMs ?? null,
    fileMs: Number.isFinite(mark.fileMs) ? mark.fileMs : null,
    fileEndMs: Number.isFinite(mark.fileEndMs) ? mark.fileEndMs : null,
    fileStartMs: Number.isFinite(mark.fileStartMs) ? mark.fileStartMs : null,
  }));
  // The list comes oldest first (as the scanner's hits do): reversed, so a
  // tie in time still puts the later one first (the sort is stable).
  const merged = [...added.slice().reverse(), ...store.marks];
  merged.sort((a, b) => b.startMs - a.startMs);
  const kept = merged.length > MAX_MARKS ? merged.slice(0, MAX_MARKS) : merged;
  if (kept !== merged) forgetMarks(new Set(merged.slice(MAX_MARKS).map(mark => mark.id)));
  publish(kept);
  return added;
}

// Marks that left the ring: the feed's handles on them go too.
function forgetMarks(ids) {
  for (const [key, entry] of feed.bursts) if (ids.has(entry.markId)) feed.bursts.delete(key);
  for (const [key, entry] of feed.squelch) if (ids.has(entry.markId)) feed.squelch.delete(key);
}

// Several marks' fields changed at once (an end time filled in): one event.
function patchMarks(patches) {
  if (patches.size === 0) return;
  let changed = false;
  const next = store.marks.map(mark => {
    const patch = patches.get(mark.id);
    if (!patch) return mark;
    changed = true;
    return Object.freeze({ ...mark, ...patch });
  });
  if (changed) publish(next);
}

/** The marks now (newest first; a frozen snapshot, replaced on change). */
export function getWaterfallMarks() {
  return store.marks;
}

/** The Events tab's Clear: every mark goes (the session goes on). */
export function clearWaterfallMarks() {
  feed.bursts.clear();
  feed.squelch.clear();
  if (store.marks.length > 0) publish(NO_MARKS);
}

/** The Events grid's pause (focus in it), shared with the tab count. */
export function setMarksPaused(paused) {
  store.paused = paused === true;
}

// --- The feed --------------------------------------------------------------

// The recording's start in ms, or null (a live source, or a file that names none).
function recordingStartMs() {
  const iso = getService()?.deviceInfo?.file?.startedAt;
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

// The wall time a file time was on screen at: the newest frame's arrival,
// back by the file time since, at the playing speed.
function wallOf(fileMs) {
  if (feed.lastFileMs === null || !Number.isFinite(fileMs)) return Date.now();
  const speed = getService()?.getPlaybackState?.()?.speed;
  return feed.lastWallMs - (feed.lastFileMs - fileMs) / (Number.isFinite(speed) && speed > 0 ? speed : 1);
}

// The file-clock fields of a mark that starts now (none on a live source).
function fileFields() {
  return feed.lastFileMs === null ? {} : { fileMs: feed.lastFileMs, fileStartMs: recordingStartMs() };
}

// The detector's events into marks: new ones added, ends filled in.
function applyBursts({ opened, closed }) {
  // On a file the detector's times are the file's.
  const file = feed.lastFileMs !== null;
  const start = file ? recordingStartMs() : null;
  if (opened.length > 0) {
    const added = addWaterfallMarks(opened.map(event => ({
      source: 'burst',
      freqHz: event.freqHz,
      widthHz: event.widthHz,
      peakDb: event.peakDb,
      startMs: file ? wallOf(event.startMs) : event.startMs,
      endMs: null,
      ...(file ? { fileMs: event.startMs, fileStartMs: start } : {}),
    })));
    added.forEach((mark, i) => feed.bursts.set(opened[i].id, { markId: mark.id }));
  }
  if (closed.length > 0) {
    const patches = new Map();
    for (const event of closed) {
      const entry = feed.bursts.get(event.id);
      if (entry) patches.set(entry.markId, file ? { endMs: wallOf(event.endMs), fileEndMs: event.endMs } : { endMs: event.endMs });
    }
    patchMarks(patches);
  }
}


function restartDetector() {
  if (!feed.detector) return;
  const closed = feed.detector.reset();
  if (closed.length > 0) applyBursts({ opened: [], closed });
}

function onSpectrum(frame) {
  // A hopping scan's frame is not a picture of the view (useSignalsInView).
  if (feed.frozen || !frame?.db || frame.hopping) return;
  const at = Date.now();
  // A file's frame says where in the file it is: the detector's time.
  const fileMs = Number.isFinite(frame.fileMs) ? frame.fileMs : null;
  const cfg = { fftSize: frame.fftSize ?? frame.db.length, sampleRate: frame.sampleRate, centerHz: frame.centerHz };
  if (!feed.detector) {
    feed.detector = createBurstDetector(cfg);
    feed.bursts.clear();
  } else if (cfg.fftSize !== feed.cfg.fftSize || cfg.sampleRate !== feed.cfg.sampleRate || cfg.centerHz !== feed.cfg.centerHz) {
    // A retune of the centre, a rate or size change: the baseline is of
    // another picture.
    const closed = feed.detector.reset(cfg);
    if (closed.length > 0) applyBursts({ opened: [], closed });
  } else if (at - feed.lastFrameAt > FRAME_GAP_RESET_MS) {
    restartDetector();
  }
  feed.cfg = cfg;
  feed.lastFrameAt = at;
  feed.lastFileMs = fileMs;
  feed.lastWallMs = at;
  const out = feed.detector.push(frame.db, fileMs ?? at);
  if (out.opened.length > 0 || out.closed.length > 0) applyBursts(out);
}

// The VFOs a listener hears: squelch on, not muted, not silenced by a solo.
function audibleVfo(service, id) {
  const vfos = service?.vfos ?? [];
  const vfo = vfos.find(v => v.id === id);
  if (!vfo || !vfo.squelchEnabled || vfo.muted) return null;
  if (vfos.some(v => v.solo) && !vfo.solo) return null;
  return vfo;
}

function onLevels(levels) {
  if (!levels) return;
  const service = getService();
  const now = Date.now();
  const opened = [];
  const patches = new Map();
  for (const [id, level] of Object.entries(levels)) {
    // A sweep's frozen meters and a VFO outside the capture say nothing new.
    const vfo = level && !level.sweeping && !level.outside ? audibleVfo(service, id) : null;
    if (!vfo) {
      feed.levels.delete(id);
      continue;
    }
    const was = feed.levels.get(id);
    const open = level.open === true;
    feed.levels.set(id, open);
    if (was === undefined || was === open) continue;
    const last = feed.squelch.get(id);
    const lastMark = last ? store.marks.find(mark => mark.id === last.markId) : null;
    if (open) {
      if (lastMark && last.closedAt !== null && now - last.closedAt < SQUELCH_REARM_MS) {
        // Back within 3 s: the same opening goes on.
        patches.set(lastMark.id, { endMs: null, fileEndMs: null });
        last.closedAt = null;
      } else {
        opened.push({ vfo, peakDb: level.dbfs, at: now });
      }
    } else if (lastMark && last.closedAt === null) {
      patches.set(lastMark.id, { endMs: now, ...endOnFile() });
      last.closedAt = now;
    }
  }
  // A VFO muted, silenced by a solo, removed or its squelch switched off
  // while its squelch was open: that opening ends now.
  for (const [id, last] of feed.squelch) {
    if (last.closedAt !== null || audibleVfo(service, id)) continue;
    patches.set(last.markId, { endMs: now, ...endOnFile() });
    last.closedAt = now;
    feed.levels.delete(id);
  }
  patchMarks(patches);
  if (opened.length > 0) {
    const added = addWaterfallMarks(opened.map(({ vfo, peakDb, at }) => ({
      source: 'squelch',
      vfoId: vfo.id,
      freqHz: vfo.freqHz,
      widthHz: vfo.bandwidth,
      peakDb: Number.isFinite(peakDb) ? peakDb : null,
      startMs: at,
      endMs: null,
      ...fileFields(),
    })));
    added.forEach((mark, i) => feed.squelch.set(opened[i].vfo.id, { markId: mark.id, closedAt: null }));
  }
}

function onHits() {
  const service = getService();
  const hits = service?.scanHits ?? [];
  if (hits.length === 0) return;
  if (feed.seenHits.size > MAX_SEEN_HITS) {
    feed.seenHits.clear();
    for (const hit of hits) feed.seenHits.add(`${hit.id}|${hit.at}`);
    return;
  }
  const scanVfo = service?.vfos?.find(v => v.id === service?.scanStatus?.vfoId) ?? null;
  const fresh = [];
  for (const hit of hits) {
    const key = `${hit.id}|${hit.at}`;
    if (feed.seenHits.has(key)) continue;
    feed.seenHits.add(key);
    const startMs = Date.parse(hit.at);
    fresh.push({
      source: 'hit',
      vfoId: scanVfo?.id ?? null,
      freqHz: hit.freqHz,
      widthHz: scanVfo?.bandwidth ?? null,
      peakDb: Number.isFinite(hit.dbfs) ? hit.dbfs : null,
      startMs: Number.isFinite(startMs) ? startMs : Date.now(),
      endMs: null,
      ...fileFields(),
    });
  }
  addWaterfallMarks(fresh);
}

// The file-clock end of a mark that ends now (none on a live source).
function endOnFile() {
  return feed.lastFileMs === null ? {} : { fileEndMs: feed.lastFileMs };
}

// Every open squelch mark ends now (a stop, a seek).
function endOpenSquelch() {
  const now = Date.now();
  const patches = new Map();
  for (const last of feed.squelch.values()) {
    if (last.closedAt !== null) continue;
    patches.set(last.markId, { endMs: now, ...endOnFile() });
    last.closedAt = now;
  }
  patchMarks(patches);
  feed.levels.clear();
}

// The transport: a new seekEpoch (a seek, a loop wrap, Play after
// the end) is a jump in the file's time: what was open ends where the file
// left off, and the detector's baseline starts over. A pause, the speed or
// the loop switch are not.
function onPlayback(state) {
  if (!state) {
    feed.seekEpoch = null;
    return;
  }
  if (feed.seekEpoch !== null && state.seekEpoch !== feed.seekEpoch) {
    restartDetector();
    endOpenSquelch();
    feed.lastFileMs = null;
  }
  feed.seekEpoch = state.seekEpoch;
}

function onStatus() {
  checkProfile();
  const service = getService();
  if (service?.status === SDR_STATUS.RUNNING) return;
  // No stream (a stop, a lost stick): what was open ends now; the marks stay.
  restartDetector();
  endOpenSquelch();
}

function onScan() {
  const status = getService()?.scanStatus;
  const sweeping = Boolean(status?.hops) && status?.state === 'sweeping';
  // A hopping sweep stands the display still: the baseline starts
  // over when it begins (and again when the frames come back).
  if (sweeping && !feed.sweeping) restartDetector();
  feed.sweeping = sweeping;
}

// The VFO list changed (mute, solo, removal): an open squelch mark of a VFO
// no longer heard ends now, whatever the meters say next.
function onVfos() {
  onLevels({});
}

const LISTENERS = [
  ['sdrSpectrum', onSpectrum],
  ['sdrVfos', onVfos],
  ['sdrLevels', onLevels],
  ['sdrScanHits', onHits],
  ['sdrStatus', onStatus],
  ['sdrScan', onScan],
  ['sdrPlayback', onPlayback],
];

function stopFeed() {
  for (const [name, fn] of LISTENERS) eventBus.off(name, fn);
  restartDetector();
  feed.detector = null;
  feed.cfg = null;
  feed.lastFrameAt = -Infinity;
  feed.lastFileMs = null;
  feed.seekEpoch = null;
  feed.levels.clear();
}

/**
 * Starts the feed (reference counted); returns its detach. The first
 * attach also takes the session's scanner hits that are not marks yet.
 */
export function attachMarksFeed() {
  const gen = feed.gen;
  feed.users += 1;
  if (feed.users === 1) {
    for (const [name, fn] of LISTENERS) eventBus.on(name, fn);
    checkProfile();
    feed.seekEpoch = getService()?.getPlaybackState?.()?.seekEpoch ?? null;
    onHits();
  }
  let attached = true;
  return () => {
    if (!attached || gen !== feed.gen) return;
    attached = false;
    feed.users -= 1;
    if (feed.users === 0) stopFeed();
  };
}

/** The spectrum froze (Z): the detector is not fed, and starts over after. */
export function setMarksFeedFrozen(frozen) {
  const next = frozen === true;
  if (next === feed.frozen) return;
  feed.frozen = next;
  restartDetector();
}

/** SdrSpectrum's hook: the feed runs while it is mounted; `frozen` is its Freeze. */
export function useMarksFeed(frozen) {
  useEffect(() => attachMarksFeed(), []);
  useEffect(() => {
    setMarksFeedFrozen(frozen);
    return () => setMarksFeedFrozen(false);
  }, [frozen]);
}

/** Test-only: how many marks the feed holds handles on. */
export function marksFeedSizesForTests() {
  return { bursts: feed.bursts.size, squelch: feed.squelch.size };
}

/** Test-only: back to a fresh module (no feed, no marks). */
export function resetWaterfallMarksForTests() {
  if (feed.users > 0) {
    feed.users = 0;
    stopFeed();
  }
  feed.gen += 1;
  Object.assign(feed, { frozen: false, sweeping: false, lastFileMs: null, lastWallMs: 0, seekEpoch: null });
  feed.bursts.clear();
  feed.squelch.clear();
  feed.seenHits.clear();
  Object.assign(store, { marks: NO_MARKS, profileKey: null, seq: 0, paused: false });
}

// --- Readers ---------------------------------------------------------------

function subscribe(onChange) {
  eventBus.on('sdrMarks', onChange);
  return () => eventBus.off('sdrMarks', onChange);
}

const getMarks = () => store.marks;
const getServerMarks = () => NO_MARKS;

/** The marks, newest first; re-renders on 'sdrMarks' only. */
export function useWaterfallMarks() {
  return useSyncExternalStore(subscribe, getMarks, getServerMarks);
}

/**
 * The number of marks, for the Events tab's name, on the Signals tab's
 * rhythm: read 1.5 s after the first mark, then once a minute, held while
 * the Events grid holds (focus inside). A Clear is not a tick: it reads at
 * once.
 */
export function useMarksCount() {
  const [count, setCount] = useState(() => store.marks.length);
  useEffect(() => {
    let first = null;
    let interval = null;
    const read = () => {
      if (store.paused) return;
      const next = store.marks.length;
      setCount(prev => (prev === next ? prev : next));
    };
    const onMarks = () => {
      if (store.marks.length === 0) {
        clearTimeout(first);
        clearInterval(interval);
        first = null;
        interval = null;
        setCount(0);
        return;
      }
      if (first !== null || interval !== null) return;
      first = setTimeout(() => {
        first = null;
        read();
        interval = setInterval(read, COUNT_MS);
      }, COUNT_FIRST_MS);
    };
    eventBus.on('sdrMarks', onMarks);
    if (store.marks.length > 0) onMarks();
    return () => {
      eventBus.off('sdrMarks', onMarks);
      clearTimeout(first);
      clearInterval(interval);
    };
  }, []);
  return count;
}
