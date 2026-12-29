// App code (not a port).
//
// The burst detector: finds a narrow strong signal that APPEARS
// in the display frames the waterfall already receives ('sdrSpectrum': the
// whole capture in dB, fftshifted), so the waterfall can mark it and the
// Output bar's Events tab can list it. A steady carrier is not news: a slow
// per-bin baseline absorbs it. Broadcast FM is not a burst: anything wider
// than an NFM channel never qualifies. Pure (no DOM, no clock of its own:
// the caller hands each frame its wall time) and cheap: it costs at most
// 2 % of the display analyser it rides on (tests/unit/sdrBurstCost.test.js).
//
// How, per frame it looks at (10 a second; the rest are skipped):
// - The bins are folded into cells of at least CELL_HZ (the strongest bin
//   of each), so a 2.4 MS/s capture at 8192 points is 1024 cells, not 8192.
// - Each cell has a baseline, an exponential average in dB with a time
//   constant of BASELINE_TAU_S (a plain running mean while it is younger
//   than that, so it starts from what it saw). Cells under an open event
//   keep their baseline: a 30 s transmission is one event, not one that the
//   baseline swallows half way.
// - A cell is "over" when it is BURST_MARGIN_DB over its baseline AND
//   BURST_FLOOR_MARGIN_DB over the frame's noise floor (the median of the
//   frame's bins, estimateNoiseFloor's statistic, read once a second from a
//   histogram so nothing is sorted or allocated per frame).
// - Neighbouring over cells (gaps up to BURST_GAP_BINS) are one candidate;
//   a candidate no wider than BURST_MAX_WIDTH_HZ seen on
//   BURST_CONFIRM_FRAMES frames in a row opens an event, which closes after
//   BURST_ABSENT_FRAMES frames without it. Where one closed within the
//   last BURST_REARM_MS, the same event opens again instead (a repeater
//   conversation is one mark, a channel keyed every 4 s is several).
// - Nothing opens for BURST_WARMUP_S after a start or reset(): the baseline
//   is starting over (the caller resets on a retune of the centre, a rate
//   change, a freeze and a hopping sweep).
// - What did not appear is not news either: a candidate in
//   a wide signal's shadow (BURST_SHADOW_HZ round a wide candidate or a
//   wide steady signal in the baseline) is that signal's edge, and when the
//   noise floor steps by BURST_FLOOR_STEP_DB or a quarter of the band rises
//   at once (BURST_GLOBAL_SHARE: gain, AGC) the baseline starts over.
//
// The constants are first guesses; a test with the real
// stick may tune them.

import { binToFreq } from '../spectrumView.js';

/** The baseline's time constant: a steady carrier is absorbed over about this long. */
export const BASELINE_TAU_S = 20;
/** A cell this far over its baseline is over (the "appeared" test). */
export const BURST_MARGIN_DB = 12;
/** …and this far over the frame's noise floor (the "strong" test). */
export const BURST_FLOOR_MARGIN_DB = 15;
/** No wider than an NFM channel and its skirts: broadcast FM never qualifies. */
export const BURST_MAX_WIDTH_HZ = 30_000;
/** Over cells this many bins apart still make one candidate. */
export const BURST_GAP_BINS = 2;
/** Frames a candidate must be seen on, in a row, to open (200 ms). */
export const BURST_CONFIRM_FRAMES = 2;
/** Frames an open event may go unseen before it closes (200 ms). */
export const BURST_ABSENT_FRAMES = 2;
/** A candidate where an event closed this recently re-opens that event. */
export const BURST_REARM_MS = 3000;
/** After a start or a reset nothing opens for this long. */
export const BURST_WARMUP_S = 5;
/** The detector looks at 10 frames a second, whatever the display's rate. */
export const BURST_FRAME_MS = 100;
/**
 * An event open this long is a new steady carrier, not a burst: it closes,
 * and the baseline under it takes the carrier at once (absorbed, as a
 * carrier that was there from the start would have been).
 */
export const BURST_MAX_OPEN_MS = 120_000;
/**
 * Round a wide signal (a broadcast station, steady in the baseline or a
 * wide candidate this frame) no candidate counts this far either side, for
 * BURST_REARM_MS after it was last seen: the edges of an FM station's
 * deviation come and go with its programme, and each coming is no burst
 * (a test measured 5 to 7 marks at a station's ±150 kHz edges).
 */
export const BURST_SHADOW_HZ = 100_000;
/**
 * The frame's noise floor moving this far between two reads (once a
 * second) is the receiver's gain or AGC, not the band: the baseline starts
 * over (a 15 dB gain step on steady carriers made marks of them).
 */
export const BURST_FLOOR_STEP_DB = 6;
/**
 * More than this share of all cells over their baseline at once is the
 * same thing, faster than the floor's once-a-second read: the whole
 * picture moved, and the baseline starts over.
 */
export const BURST_GLOBAL_SHARE = 0.25;

// At least this wide a cell (a power of two of bins; 2.3 kHz at 2.4 MS/s
// and 8192 points): coarse enough to keep the per-frame pass within the
// budget. Where an event starts, ends and centres is read from the bins
// when it opens, so the coarse cells cost no precision.
const CELL_HZ = 2000;
// A frame due 100 ms after the last one may arrive a few ms early.
const FRAME_SLACK_MS = 5;
// The noise floor is read once a second (every 10th frame looked at).
const FLOOR_EVERY = 10;
// The floor's histogram: half-dB bins from −200 to +50 dB.
const HIST_LO_DB = -200;
const HIST_PER_DB = 2;
const HIST_BINS = 500;
// At most this many candidates in one frame, and events tracked at once.
const MAX_RUNS = 64;
const MAX_TRACKS = 48;

const FREE = 0;
const PENDING = 1;
const OPEN = 2;
const CLOSED = 3;
// Seen, but too wide for a burst: ignored while it stays.
const WIDE = 4;

const NONE = Object.freeze([]);
const EMPTY = Object.freeze({ opened: NONE, closed: NONE });

function cellsFor(fftSize, sampleRate) {
  const binHz = sampleRate / fftSize;
  let group = 1;
  while (group * binHz < CELL_HZ && group < fftSize) group *= 2;
  return { binHz, group, count: Math.ceil(fftSize / group) };
}

/**
 * A detector for frames of `fftSize` bins of a capture `sampleRate` wide
 * round `centerHz`. `push(db, atMs)` feeds one display frame (its wall time
 * in ms; `now()` when omitted) and returns `{ opened, closed }`: events
 * `{ id, freqHz, widthHz, peakDb, startMs, endMs }` (endMs null while
 * open). An event closed and opened again (BURST_REARM_MS) comes back in
 * `closed` with the same id and its new end. Frames it skips and frames
 * with nothing new return the same frozen empty result (no allocation).
 * `reset(config?)` starts the baseline over (with a new
 * `{ fftSize, sampleRate, centerHz }` if given) and returns the events it
 * closed (endMs = the last frame each was seen on).
 */
export function createBurstDetector({ fftSize, sampleRate, centerHz, now = Date.now }) {
  const cfg = { fftSize, sampleRate, centerHz };
  let layout = cellsFor(fftSize, sampleRate);
  let cells = new Float32Array(layout.count);
  let base = new Float32Array(layout.count);
  let frozen = new Uint8Array(layout.count);
  // Until when (wall ms) each cell lies in a wide signal's shadow.
  let shadeUntil = new Float64Array(layout.count);
  const hist = new Int32Array(HIST_BINS);
  const runLo = new Int32Array(MAX_RUNS);
  const runHi = new Int32Array(MAX_RUNS);
  const tracks = Array.from({ length: MAX_TRACKS }, () => ({
    state: FREE, lo: 0, hi: 0, count: 0, absent: 0, seen: false,
    id: 0, freqHz: 0, widthHz: 0, peakDb: -Infinity, startMs: 0, lastMs: 0, closedAt: 0, loHz: 0, hiHz: 0,
  }));
  let nextId = 0;
  let looked = 0;
  let lastAt = -Infinity;
  let warmUntil = null;
  let floorDb = -Infinity;
  let floorIn = 0;
  // The floor at the last read, for BURST_FLOOR_STEP_DB.
  let lastFloor = -Infinity;

  const gapCells = () => Math.max(1, Math.ceil(BURST_GAP_BINS / layout.group));

  // The median of the frame's bins (estimateNoiseFloor's floorDb), from a
  // histogram: one pass, nothing sorted, nothing allocated.
  function medianOf(db) {
    hist.fill(0);
    let n = 0;
    for (let i = 0; i < db.length; i++) {
      const v = db[i];
      if (v !== v) continue; // NaN: a failed row
      let b = ((v - HIST_LO_DB) * HIST_PER_DB) | 0;
      if (b < 0) b = 0;
      else if (b >= HIST_BINS) b = HIST_BINS - 1;
      hist[b] += 1;
      n += 1;
    }
    if (n === 0) return -Infinity;
    const half = n >> 1;
    let seen = 0;
    for (let b = 0; b < HIST_BINS; b++) {
      seen += hist[b];
      if (seen > half) return HIST_LO_DB + (b + 0.5) / HIST_PER_DB;
    }
    return HIST_LO_DB + HIST_BINS / HIST_PER_DB;
  }

  // The strongest bin of each cell. The usual groups get a loop of their
  // own (a variable inner loop cost several times the whole pass).
  function fold(db, group, count) {
    if (group === 1) {
      for (let c = 0; c < count; c++) cells[c] = db[c];
    } else if (group === 2) {
      for (let c = 0, i = 0; c < count; c++, i += 2) cells[c] = Math.max(db[i], db[i + 1]);
    } else if (group === 4) {
      for (let c = 0, i = 0; c < count; c++, i += 4) {
        cells[c] = Math.max(Math.max(db[i], db[i + 1]), Math.max(db[i + 2], db[i + 3]));
      }
    } else if (group === 8) {
      for (let c = 0, i = 0; c < count; c++, i += 8) {
        cells[c] = Math.max(
          Math.max(Math.max(db[i], db[i + 1]), Math.max(db[i + 2], db[i + 3])),
          Math.max(Math.max(db[i + 4], db[i + 5]), Math.max(db[i + 6], db[i + 7])),
        );
      }
    } else {
      for (let c = 0, i = 0; c < count; c++, i += group) {
        let m = db[i];
        for (let j = 1; j < group; j++) {
          const v = db[i + j];
          if (v > m) m = v;
        }
        cells[c] = m;
      }
    }
  }

  function event(t, open) {
    return { id: t.id, freqHz: t.freqHz, widthHz: t.widthHz, peakDb: t.peakDb, startMs: t.startMs, endMs: open ? null : t.lastMs };
  }

  // The bins of a confirmed candidate: where it really starts and ends
  // (the cells are coarse), and its power-weighted centre. False when, bin
  // by bin, it is wider than a burst.
  function refine(t, db, lim) {
    const { group, binHz } = layout;
    const from = t.lo * group;
    const to = Math.min(cfg.fftSize, (t.hi + 1) * group);
    let first = -1;
    let last = -1;
    let sum = 0;
    let moment = 0;
    for (let i = from; i < to; i++) {
      const v = db[i];
      const threshold = Math.max(base[(i / group) | 0] + BURST_MARGIN_DB, lim);
      if (!(v >= threshold)) continue;
      if (first < 0) first = i;
      last = i;
      const p = 10 ** (v / 10);
      sum += p;
      moment += p * i;
    }
    if (first < 0) return false;
    const widthHz = (last - first + 1) * binHz;
    if (widthHz > BURST_MAX_WIDTH_HZ) return false;
    t.widthHz = Math.round(widthHz);
    t.freqHz = Math.round(binToFreq(moment / sum, cfg.fftSize, cfg.sampleRate, cfg.centerHz));
    t.loHz = binToFreq(first - 0.5, cfg.fftSize, cfg.sampleRate, cfg.centerHz);
    t.hiHz = binToFreq(last + 0.5, cfg.fftSize, cfg.sampleRate, cfg.centerHz);
    return true;
  }

  // Cells under an open event keep their baseline (and a cell either side).
  function refreeze() {
    frozen.fill(0);
    const last = frozen.length - 1;
    for (const t of tracks) {
      if (t.state !== OPEN) continue;
      for (let c = Math.max(0, t.lo - 1); c <= Math.min(last, t.hi + 1); c++) frozen[c] = 1;
    }
  }

  function free(t) {
    t.state = FREE;
    t.seen = false;
  }

  // Cells [lo, hi] and BURST_SHADOW_HZ either side shaded until `until`.
  function shade(lo, hi, until) {
    const reach = Math.ceil(BURST_SHADOW_HZ / (layout.group * layout.binHz));
    const last = shadeUntil.length - 1;
    for (let c = Math.max(0, lo - reach); c <= Math.min(last, hi + reach); c++) if (shadeUntil[c] < until) shadeUntil[c] = until;
  }

  function shaded(lo, hi, atMs) {
    for (let c = lo; c <= hi; c++) if (shadeUntil[c] > atMs) return true;
    return false;
  }

  // Wide steady signals in the baseline (a broadcast station absorbed long
  // ago): shaded until the next floor read plus the re-arm time.
  function shadeSteady(atMs) {
    const lim = floorDb + BURST_FLOOR_MARGIN_DB;
    const { group, binHz, count } = layout;
    const gap = gapCells();
    const until = atMs + FLOOR_EVERY * BURST_FRAME_MS + BURST_REARM_MS;
    let lo = -1;
    let hi = -1;
    const flush = () => {
      if (lo >= 0 && (hi - lo + 1) * group * binHz > BURST_MAX_WIDTH_HZ) shade(lo, hi, until);
      lo = -1;
    };
    for (let c = 0; c < count; c++) {
      if (!(base[c] >= lim)) continue;
      if (lo >= 0 && c - hi - 1 > gap) flush();
      if (lo < 0) lo = c;
      hi = c;
    }
    flush();
  }

  // The baseline starts over from the next frame, with a fresh warm-up
  // (the whole picture moved: gain, AGC). Open events end at their last
  // frame; they come back from the caller's push as closed.
  function restart(atMs) {
    let closed = null;
    for (const t of tracks) {
      if (t.state === OPEN) (closed ??= []).push(event(t, false));
      free(t);
    }
    frozen.fill(0);
    shadeUntil.fill(0);
    looked = 0;
    warmUntil = atMs + BURST_WARMUP_S * 1000;
    return closed ? { opened: NONE, closed } : EMPTY;
  }

  function push(db, atMs = now()) {
    if (!db || db.length !== cfg.fftSize) return EMPTY;
    if (atMs - lastAt < BURST_FRAME_MS - FRAME_SLACK_MS) return EMPTY;
    const dt = Number.isFinite(lastAt) ? atMs - lastAt : BURST_FRAME_MS;
    lastAt = atMs;
    if (warmUntil === null) warmUntil = atMs + BURST_WARMUP_S * 1000;
    let floorRead = false;
    if (floorIn <= 0) {
      floorDb = medianOf(db);
      floorIn = FLOOR_EVERY;
      floorRead = true;
      const stepped = Number.isFinite(lastFloor) && Math.abs(floorDb - lastFloor) >= BURST_FLOOR_STEP_DB;
      lastFloor = floorDb;
      if (stepped) {
        floorIn -= 1;
        return restart(atMs);
      }
    }
    floorIn -= 1;
    // A plain mean while the baseline is young (it starts from what it
    // saw), the 20 s average after.
    const alpha = Math.max(Math.min(1, dt / (BASELINE_TAU_S * 1000)), 1 / (looked + 1));
    looked += 1;
    const warming = atMs < warmUntil;
    const lim = floorDb + BURST_FLOOR_MARGIN_DB;
    const { group, count } = layout;
    const gap = gapCells();

    // Fold the bins into cells (the strongest bin of each), then one pass
    // over the cells: judge each against the baseline it had, move the
    // baseline, collect the runs of over cells.
    fold(db, group, count);
    let runs = 0;
    let risen = 0;
    for (let c = 0; c < count; c++) {
      const m = cells[c];
      const b = base[c];
      if (m >= b + BURST_MARGIN_DB) risen += 1;
      if (!warming && m >= b + BURST_MARGIN_DB && m >= lim) {
        if (runs > 0 && c - runHi[runs - 1] - 1 <= gap) runHi[runs - 1] = c;
        else if (runs < MAX_RUNS) {
          runLo[runs] = c;
          runHi[runs] = c;
          runs += 1;
        }
      }
      if (frozen[c] === 0) base[c] = b + alpha * (m - b);
    }
    // A quarter of the band up at once: the receiver moved, not the band.
    if (looked > 1 && risen > count * BURST_GLOBAL_SHARE) return restart(atMs);
    if (floorRead) shadeSteady(atMs);

    for (const t of tracks) t.seen = false;
    const tooWide = BURST_MAX_WIDTH_HZ + 2 * group * layout.binHz;
    for (let r = 0; r < runs; r++) {
      const lo = runLo[r];
      const hi = runHi[r];
      let peak = -Infinity;
      for (let c = lo; c <= hi; c++) if (cells[c] > peak) peak = cells[c];
      const wide = (hi - lo + 1) * group * layout.binHz > tooWide;
      let owner = null;
      for (const t of tracks) {
        if ((t.state === PENDING || t.state === OPEN || t.state === WIDE) && lo <= t.hi + gap && hi >= t.lo - gap) {
          owner = t;
          break;
        }
      }
      if (owner) {
        owner.seen = true;
        if (owner.peakDb < peak) owner.peakDb = peak;
        if (owner.state === PENDING) {
          owner.count += 1;
          if (lo < owner.lo) owner.lo = lo;
          if (hi > owner.hi) owner.hi = hi;
          if (wide) owner.state = WIDE;
        } else if (owner.state === OPEN) {
          owner.absent = 0;
          owner.lastMs = atMs;
        }
        continue;
      }
      // A new candidate in a wide signal's shadow is that signal's edge.
      if (!wide && shaded(lo, hi, atMs)) continue;
      const t = tracks.find(each => each.state === FREE);
      if (!t) continue;
      Object.assign(t, { state: wide ? WIDE : PENDING, lo, hi, count: 1, absent: 0, seen: true, peakDb: peak, startMs: atMs, lastMs: atMs });
    }

    let opened = null;
    let closed = null;
    let changed = false;
    // A wide candidate seen now shades its surroundings (BURST_SHADOW_HZ).
    for (const t of tracks) if (t.state === WIDE && t.seen) shade(t.lo, t.hi, atMs + BURST_REARM_MS);
    for (const t of tracks) {
      if (t.state === PENDING) {
        if (!t.seen || shaded(t.lo, t.hi, atMs)) free(t);
        else if (t.count >= BURST_CONFIRM_FRAMES) {
          if (!refine(t, db, lim)) {
            t.state = WIDE;
            continue;
          }
          // Where an event closed a moment ago, that event goes on.
          const again = tracks.find(o => o.state === CLOSED && atMs - o.closedAt < BURST_REARM_MS && t.loHz <= o.hiHz && t.hiHz >= o.loHz);
          if (again) {
            Object.assign(again, {
              state: OPEN,
              absent: 0,
              lastMs: atMs,
              lo: Math.min(again.lo, t.lo),
              hi: Math.max(again.hi, t.hi),
              peakDb: Math.max(again.peakDb, t.peakDb),
            });
            free(t);
          } else {
            nextId += 1;
            Object.assign(t, { state: OPEN, id: nextId, absent: 0, lastMs: atMs });
            (opened ??= []).push(event(t, true));
          }
          changed = true;
        }
      } else if (t.state === OPEN) {
        if (t.seen && atMs - t.startMs >= BURST_MAX_OPEN_MS) {
          // A new steady carrier: absorbed now, as one that was always there.
          for (let c = Math.max(0, t.lo - 1); c <= Math.min(count - 1, t.hi + 1); c++) base[c] = cells[c];
          t.lastMs = atMs;
          t.state = CLOSED;
          t.closedAt = atMs;
          (closed ??= []).push(event(t, false));
          changed = true;
        } else if (!t.seen && ++t.absent >= BURST_ABSENT_FRAMES) {
          t.state = CLOSED;
          t.closedAt = atMs;
          (closed ??= []).push(event(t, false));
          changed = true;
        }
      } else if (t.state === CLOSED) {
        if (atMs - t.closedAt >= BURST_REARM_MS) free(t);
      } else if (t.state === WIDE && !t.seen) {
        free(t);
      }
    }
    if (changed) refreeze();
    return opened || closed ? { opened: opened ?? NONE, closed: closed ?? NONE } : EMPTY;
  }

  function reset(next = null) {
    let closed = null;
    for (const t of tracks) {
      if (t.state === OPEN) (closed ??= []).push(event(t, false));
      free(t);
    }
    if (next) {
      Object.assign(cfg, next);
      const fresh = cellsFor(cfg.fftSize, cfg.sampleRate);
      // New arrays only when the cell count changes (an FFT size or a rate
      // that regroups the bins).
      if (fresh.count !== layout.count) {
        cells = new Float32Array(fresh.count);
        base = new Float32Array(fresh.count);
        frozen = new Uint8Array(fresh.count);
        shadeUntil = new Float64Array(fresh.count);
      }
      layout = fresh;
    }
    frozen.fill(0);
    shadeUntil.fill(0);
    looked = 0;
    lastAt = -Infinity;
    warmUntil = null;
    floorDb = -Infinity;
    lastFloor = -Infinity;
    floorIn = 0;
    return closed ?? NONE;
  }

  return { push, reset };
}
