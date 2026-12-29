// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// Burst layouts (the NDB/SB bit tables), the training sequences
// with the centre channel flag, the BSCH slot arithmetic, and the PHY above
// the π/4-DQPSK front end: sync search on the differential stream, the
// TDMA slot clock (tdma/createSlotClock with 255/4/18/60), burst
// classification and the blanking of every burst before it leaves this
// module. Only phase differences between consecutive symbols are read, so
// the unknown per-burst S(0) never matters.
import { createSlotClock } from '../tdma/slotClock.js';
import {
  ACQ_BINS,
  OFFSET_WEIGHT,
  SLOT_SYMBOLS,
  SYMBOL_RATE,
  createIqFilter,
  dibitPhase,
  estimateOffset,
  patternErrors,
  sliceDibit,
  srrcTaps,
  wrapPi,
} from './dqpsk.js';

const TWO_PI = 2 * Math.PI;

// ---- Training sequences (first bit first) --------------------
export const TRAIN_N = '1101000011101001111000';
export const TRAIN_P = '011110100100001101111110';
export const TRAIN_Q = '101101110000011010111101';
export const TRAIN_Y = '11000001100111001110100111000001100111';
export const TRAIN_TAIL = '1100';
/** 8 ones, 64 zeros, 8 ones. */
export const TRAIN_F = `${'1'.repeat(8)}${'0'.repeat(64)}${'1'.repeat(8)}`;

function bitsOf(str) {
  return Uint8Array.from(str, c => (c === '1' ? 1 : 0));
}

/** Bit string → ideal differential transitions (one per dibit). */
export function idealsOf(bits) {
  const out = new Float64Array(bits.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = dibitPhase(bits[2 * i], bits[2 * i + 1]);
  return out;
}

export const IDEALS_Y = idealsOf(bitsOf(TRAIN_Y));
export const IDEALS_N = idealsOf(bitsOf(TRAIN_N));
export const IDEALS_P = idealsOf(bitsOf(TRAIN_P));
export const IDEALS_Q = idealsOf(bitsOf(TRAIN_Q));

// ---- Burst layouts (0-based bit ranges) ---------------------
export const NDB = Object.freeze({ trainA: [0, 12], ha: [12, 14], bkn1: [14, 230], bbA: [230, 244], centre: [244, 266], bbB: [266, 282], bkn2: [282, 498], hb: [498, 500], trainB: [500, 510] });
export const SB = Object.freeze({ trainA: [0, 12], hc: [12, 14], freq: [14, 94], sb: [94, 214], sync: [214, 252], bb: [252, 282], bkn2: [282, 498], hd: [498, 500], trainB: [500, 510] });
/** Symbol index (in-slot) of the first y / centre-training symbol. */
export const SYNC_AT_SYMBOL = 107;
export const CENTRE_AT_SYMBOL = 122;
/** One multiframe in symbols (18 frames × 4 slots × 255). */
export const MULTIFRAME_SYMBOLS = 18 * 4 * SLOT_SYMBOLS;

/**
 * The FN18 slot carrying the SB: TN = 4 − (MN + 1) mod 4, 0 reads as 4
 * (table 9.27 note; MN 1-based). MN = 1 → TN 2, MN = 3 → TN 4.
 */
export function bschTn(mn) {
  const tn = 4 - ((mn + 1) % 4);
  return tn === 0 ? 4 : tn;
}

/**
 * Acquisition reads the y word on hard decisions: a
 * symbol counts as matching when it falls in its ideal's decision region,
 * ±π/4 (ACQ_SYMBOL_TOL), and a position qualifies with at most 2 errors.
 * A first ±π/8 with 4 errors missed ~1 SB in 12 at 12 dB in 25 kHz (an SB with
 * 7 errors at ±π/8 read 0 hard-decision errors), and every miss cost the
 * lock. Measured on the test plans at 12 dB (offsets ±2, +1.5, −0.5 kHz,
 * 3 plan × 6 noise seeds): ±π/8/4 locked on the first SB pair in 59/72,
 * ±π/4/2 in 72/72. False alarms: a random symbol lands in a given region
 * with probability 1/4, so ≤ 2 errors in 19 has probability ≈ 6e-9 per
 * position and bin (≈ 5e-4 hits/s over the five bins); measured 0 sync
 * hits on 60 s of noise, and a lock still needs a second hit on the slot
 * grid a whole multiframe count later.
 */
export const ACQ_MAX_ERRORS = 2;
export const ACQ_SYMBOL_TOL = Math.PI / 4;
/**
 * Tracking and classification count errors the same way (decision regions,
 * ACQ_SYMBOL_TOL): at ±π/8 the locking SB itself read > 5 errors at 12 dB
 * and was reported missed, so its SYNC never seeded the counters.
 * The clock only takes a tracking hit within ±2
 * symbols of a predicted tick, which bounds false hits.
 */
export const TRACK_MAX_ERRORS = 5;
/** The slot clock holds through 8 missed syncs: 8 multiframes of slot ticks. */
export const HOLD_TICKS = 8 * 4 * 18;
/**
 * SB pairs up to 4 multiframes apart lock (one or more missed SBs between
 * them): 4 × 72 slots plus the ±3-slot TN stepping.
 * The clock's window must cover the whole pairing rule below; at 74 slots
 * it refused every pair across a missed SB, so one miss at 12 dB cost the
 * lock (a ~15 % failure in tests).
 */
export const LOCK_WINDOW_SLOTS = 4 * 72 + 3;
/** Ticks are judged once the whole slot (255 symbols) plus margin has passed. */
const SETTLE_SYMBOLS = 262;
/**
 * Retained history. Nothing upstream of the newest slots is ever
 * read again: the lock rule keeps SB positions and offsets (candidates),
 * not samples, and every classify/tryTau/resample reads the slot the clock
 * just settled (≤ SETTLE_SYMBOLS + one slot back). Eight slots cover that
 * with room; the trim runs once SLACK symbols past it (amortised).
 */
export const KEEP_SYMBOLS = 8 * SLOT_SYMBOLS;
const TRIM_SLACK_SYMBOLS = 8192;
/** Filter samples kept before the oldest kept symbol (tau rescue ±2, tryTau ±0.5, the pair's previous symbol). */
const FILT_MARGIN = 16;

const hzToRad = hz => (TWO_PI * hz) / SYMBOL_RATE;

// The four ideal transitions in a fixed order (index q = k mod 4 for the
// phase π/4 + k·π/2): +π/4, +3π/4, −3π/4, −π/4 (dibits 00, 01, 11, 10,
// table 5.1).
const IDEAL_Q = Object.freeze([0.25 * Math.PI, 0.75 * Math.PI, -0.75 * Math.PI, -0.25 * Math.PI]);
const qOf = phase => IDEAL_Q.indexOf(phase);
const ACQ_ROT_LIST = ACQ_BINS.map(hzToRad);
/** Every (rot, ideal) bit set: a NaN symbol matches anything, as in patternErrors. */
const MASK_ALL = (1 << (4 * ACQ_ROT_LIST.length)) - 1;
// For each acquisition rotation r, the y word's symbols as mask bits:
// symbol i of y matches at rot r iff (mask & Y_BITS[r][i]) !== 0.
const Y_BITS = ACQ_ROT_LIST.map((_, r) => Uint32Array.from(IDEALS_Y, ph => 1 << (4 * r + qOf(ph))));

const QUARTER_PI = Math.PI / 4;
const HALF_PI = Math.PI / 2;

/**
 * One differential symbol as a 4·|ACQ_BINS|-bit mask: bit 4r + q is set when
 * the symbol, derotated by acquisition bin r, lies within ACQ_SYMBOL_TOL
 * (π/4, the decision region) of ideal q — computed once per symbol
 * instead of once per (position, bin, pattern symbol) (CPU).
 */
export function symbolMask(d) {
  if (Number.isNaN(d)) return MASK_ALL;
  let m = 0;
  for (let r = 0; r < ACQ_ROT_LIST.length; r++) {
    // The ideals sit at π/4 + k·π/2 and the tolerance is π/8 < π/4, so at
    // most one ideal is within reach: the nearest, k = round(u / (π/2)).
    const u = d - ACQ_ROT_LIST[r] - QUARTER_PI;
    const k = Math.round(u / HALF_PI);
    if (Math.abs(u - k * HALF_PI) <= ACQ_SYMBOL_TOL) m |= 1 << (4 * r + (((k % 4) + 4) % 4));
  }
  return m;
}

/**
 * The best y match over masks `m` (index = symbol − base) for positions
 * [fromSym, toSym − 19], counting only matches with ≤ maxErr errors: the
 * lowest error count, earliest position and lowest bin on ties (the order
 * the plain patternErrors scan used). null when none qualifies. Each
 * candidate aborts as soon as it cannot beat the best so far.
 */
export function searchMasks(m, base, fromSym, toSym, maxErr) {
  let best = null;
  let limit = maxErr;
  const n = IDEALS_Y.length;
  for (let i = Math.max(fromSym, base); i + n <= toSym; i++) {
    const at = i - base;
    for (let r = 0; r < Y_BITS.length; r++) {
      const yb = Y_BITS[r];
      let errors = 0;
      for (let k = 0; k < n; k++) {
        if ((m[at + k] & yb[k]) === 0 && ++errors > limit) break;
      }
      if (errors <= limit) {
        best = { pos: i, errors, rot: ACQ_ROT_LIST[r] };
        if (errors === 0) return best;
        limit = errors - 1;
      }
    }
  }
  return best;
}

function zero(n) {
  return new Uint8Array(n);
}

/**
 * @param {{ rateHz: number, onBurst: (burst: object) => void,
 *   aachVerdict?: (bb30: Uint8Array, at: { tn: number, fn: number }) => 'traffic'|'unallocated'|'control'|null }} options
 * `aachVerdict` reads a frames-1–17 NDB's ACCESS-ASSIGN
 * (tables 21.82/21.83): 'traffic' (field 1 a UMt) and 'unallocated' (UMx)
 * blank the slot whatever its position; null (no scrambling code yet, or
 * the RM word failed) leaves the position rule alone.
 * onBurst receives this shape: { atMs, burst: 'NDB'|'SB'|null, tn, fn,
 * mn (null before the first SYNC seeds the numbering), training: 1|2|null,
 * bb, bkn1, bkn2, sb (null unless an SB), soft: { bkn1, bkn2, sb }, errors:
 * { sync, centre }, missed, slot }. bkn1/bkn2/sb are zeroed wherever the
 * specification says blanked; only the AACH (bb) needs no counters.
 */
export function createTetraPhy({ rateHz, onBurst, aachVerdict = null }) {
  const fs = rateHz;
  const period = fs / SYMBOL_RATE;
  const filter = createIqFilter(srrcTaps(Math.max(1, Math.round(period))));
  const delayMs = (filter.delay / fs) * 1000;
  let clock = createSlotClock({
    slotSymbols: SLOT_SYMBOLS, slotsPerFrame: 4, framesPerMultiframe: 18, multiframesPerHyperframe: 60,
    tolerance: 2, lockWindowSlots: LOCK_WINDOW_SLOTS, maxMissed: HOLD_TICKS, settle: SETTLE_SYMBOLS,
  });

  let t0ms = null;
  let filtI = [];
  let filtQ = [];
  let filtBase = 0;
  let symI = [];
  let symQ = [];
  let symD = [];
  let symM = [];
  let symBase = 0;
  let nextSym = 0;
  let tau = 0;
  let advanced = 0;
  let scanPtr = 0;
  let candidates = [];
  let offset = 0;
  let seeded = false;
  // Nothing is reported before lock; catch-up ticks older than the
  // locking SB are skipped in drain().
  let lockSym = 0;
  // The locking SB is classified from the buffered stream once its 255
  // symbols have all arrived (classifying it at the y hit would read the
  // not-yet-sampled second half as zeros).
  let backfill = null;
  const stats = { syncs: 0, locks: 0, drops: 0, bursts: 0, ndbs: 0, sbs: 0, missed: 0 };

  const symCount = () => symBase + symI.length;
  const atMsOf = sym => t0ms + (sym / SYMBOL_RATE) * 1000;

  // The interpolated filter output at fractional sample `pos`, in fRe/fIm
  // (no tuple allocation on the hot path). Outside the buffer reads 0.
  let fRe = 0;
  let fIm = 0;
  function filtInto(pos) {
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = i0 - filtBase;
    const n = filtI.length;
    const iI0 = a >= 0 && a < n ? filtI[a] : 0;
    const iQ0 = a >= 0 && a < n ? filtQ[a] : 0;
    const iI1 = a + 1 >= 0 && a + 1 < n ? filtI[a + 1] : 0;
    const iQ1 = a + 1 >= 0 && a + 1 < n ? filtQ[a + 1] : 0;
    fRe = iI0 + (iI1 - iI0) * frac;
    fIm = iQ0 + (iQ1 - iQ0) * frac;
  }
  function filtAt(pos) {
    filtInto(pos);
    return [fRe, fIm];
  }

  // Differential angles for symbol indices [k0, k1) at a given fractional
  // grid phase, without touching the live buffers (the
  // stream join point sets the phase, so acquisition tries ±1..2 samples).
  function sampleAngles(tauVal, k0, k1) {
    const out = [];
    let pr = null;
    let pi = null;
    for (let k = k0; k < k1; k++) {
      filtInto(filter.delay + tauVal + k * period);
      const re = fRe;
      const im = fIm;
      if (k === 0) {
        out.push(NaN);
      } else {
        if (pr === null) {
          filtInto(filter.delay + tauVal + (k - 1) * period);
          pr = fRe;
          pi = fIm;
        }
        out.push(Math.atan2(im * pr - re * pi, re * pr + im * pi));
      }
      pr = re;
      pi = im;
    }
    return out;
  }

  function sampleUpTo() {
    for (;;) {
      // The matched filter's peak for symbol k sits `delay` samples past
      // its centre: sample there, not at the causal index.
      const pos = filter.delay + tau + nextSym * period;
      const avail = filtBase + filtI.length - pos;
      if (avail < 2) break;
      filtInto(pos);
      const re = fRe;
      const im = fIm;
      const k = nextSym;
      symI.push(re);
      symQ.push(im);
      let d;
      if (k === 0 && symBase === 0 && symI.length === 1) d = NaN;
      else {
        const n = symI.length;
        const pr = symI[n - 2];
        const pi = symQ[n - 2];
        // arg(s[k] · conj(s[k−1])): Im = im·pr − re·pi.
        d = Math.atan2(im * pr - re * pi, re * pr + im * pi);
      }
      symD.push(d);
      symM.push(symbolMask(d));
      nextSym++;
    }
  }

  function dAt(sym) {
    return symD[sym - symBase];
  }

  // Acquisition: the five bins over the precomputed masks.
  function searchAcq(fromSym, toSym) {
    return searchMasks(symM, symBase, fromSym, toSym, ACQ_MAX_ERRORS);
  }

  // Tracking: one rotation (the tracked offset), aborting each position at
  // maxErr + 1 errors. Same verdicts as the full patternErrors count at
  // ACQ_SYMBOL_TOL.
  function searchTrack(fromSym, toSym, rot, maxErr) {
    let best = null;
    let limit = maxErr;
    const n = IDEALS_Y.length;
    for (let i = Math.max(fromSym, symBase); i + n <= toSym; i++) {
      const at = i - symBase;
      let errors = 0;
      for (let k = 0; k < n; k++) {
        if (Math.abs(wrapPi(symD[at + k] - rot - IDEALS_Y[k])) > ACQ_SYMBOL_TOL && ++errors > limit) break;
      }
      if (errors <= limit) {
        best = { pos: i, errors, rot };
        if (errors === 0) return best;
        limit = errors - 1;
      }
    }
    return best;
  }

  // Fractional grid phases to try when the stream join lands a sync word
  // between samples (±1..2 samples at the working rate).
  const TAU_RESCUE = [-2, -1, 1, 2];

  // Re-sample the trailing window at neighbouring fractional phases and
  // adopt the one that reveals a sync word. Returns the hit, if any.
  // Only the symbols the plain search just judged (fromSym on) are
  // re-sampled; the adopted grid then rebuilds the retained history, which
  // the trim keeps to KEEP_SYMBOLS + slack.
  function rescueTau(fromSym, toSym) {
    const start = Math.max(symBase, fromSym);
    if (toSym - start < IDEALS_Y.length) return null;
    let best = null;
    for (const dt of TAU_RESCUE) {
      const d = sampleAngles(tau + dt, start, toSym);
      const m = d.map(symbolMask);
      const hit = searchMasks(m, start, start, toSym, best === null ? ACQ_MAX_ERRORS : best.errors - 1);
      if (hit) {
        best = { ...hit, tau: tau + dt };
        if (hit.errors === 0) break;
      }
    }
    if (!best) return null;
    tau = best.tau;
    // Rebuild the live history on the adopted grid so the positions the
    // search just judged keep their meaning downstream. (Symbol 0 keeps its
    // NaN; anywhere else the pair comes from the filter, exactly like the
    // streaming path.)
    const n = symCount();
    for (let k = symBase; k < n; k++) {
      filtInto(filter.delay + tau + k * period);
      symI[k - symBase] = fRe;
      symQ[k - symBase] = fIm;
    }
    symD = sampleAngles(tau, symBase, n);
    symM = symD.map(symbolMask);
    return best;
  }

  function tryTau(slotStart) {
    let bestTau = tau;
    let bestErr = Infinity;
    // Centre first: ties keep the current grid (a clean signal stays put).
    for (const dt of [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3, 0.4, -0.4, 0.5, -0.5]) {
      const d = [];
      for (let i = 0; i < IDEALS_Y.length; i++) {
        const [re, im] = filtAt(filter.delay + tau + dt + (slotStart + SYNC_AT_SYMBOL + i) * period);
        const [pr, pi] = filtAt(filter.delay + tau + dt + (slotStart + SYNC_AT_SYMBOL + i - 1) * period);
        d.push(Math.atan2(im * pr - re * pi, re * pr + im * pi));
      }
      let err = 0;
      for (let i = 0; i < d.length; i++) if (Math.abs(wrapPi(d[i] - offset - IDEALS_Y[i])) > Math.PI / 8) err++;
      if (err < bestErr) {
        bestErr = err;
        bestTau = tau + dt;
      }
    }
    tau = bestTau;
  }

  function resampleSlot(slotStart) {
    // Re-sample one slot at the current tau (after tryTau); returns symbols.
    const re = new Float64Array(SLOT_SYMBOLS + 1);
    const im = new Float64Array(SLOT_SYMBOLS + 1);
    for (let j = -1; j < SLOT_SYMBOLS; j++) {
      const [a, b] = filtAt(filter.delay + tau + (slotStart + j) * period);
      re[j + 1] = a;
      im[j + 1] = b;
    }
    return { re, im };
  }

  function sliceSlot(slotStart, resampled) {
    const bits = new Uint8Array(2 * SLOT_SYMBOLS);
    const soft = new Int8Array(2 * SLOT_SYMBOLS);
    const get = j => {
      if (resampled) {
        const a = resampled.re[j + 1];
        const b = resampled.im[j + 1];
        const pa = resampled.re[j];
        const pb = resampled.im[j];
        return Math.atan2(b * pa - a * pb, a * pa + b * pb);
      }
      return dAt(slotStart + j);
    };
    for (let j = 0; j < SLOT_SYMBOLS; j++) {
      const u = wrapPi(get(j) - offset);
      const { b1, b0, err } = sliceDibit(u);
      const mag = Math.max(0, 1 - Math.abs(err) / (Math.PI / 4));
      const q = 1 + Math.round(mag * 99);
      bits[2 * j] = b1;
      bits[2 * j + 1] = b0;
      soft[2 * j] = b1 === 1 ? q : -q;
      soft[2 * j + 1] = b0 === 1 ? q : -q;
    }
    return { bits, soft };
  }

  function trackOffset(slotStart, ySlot, training) {
    let est;
    if (ySlot) est = estimateOffset(symD, slotStart + SYNC_AT_SYMBOL - symBase, IDEALS_Y);
    else est = estimateOffset(symD, slotStart + CENTRE_AT_SYMBOL - symBase, training === 1 ? IDEALS_N : IDEALS_P);
    offset += OFFSET_WEIGHT * wrapPi(est - offset);
  }

  function classify(event) {
    const slotStart = Math.round(event.pos);
    const tn = seeded ? event.slot + 1 : null;
    const fn = seeded ? event.frame + 1 : null;
    const mn = seeded ? event.multiframe + 1 : null;
    const base = { tn, fn, mn, slot: slotStart, missed: false };
    // Refine over ±1 symbol; the SB and centre patterns decide the kind.
    let pick = null;
    // Centre first: ties keep the predicted grid.
    for (const o of [0, -1, 1]) {
      const yErr = patternErrors(symD, slotStart + o + SYNC_AT_SYMBOL - symBase, IDEALS_Y, offset, ACQ_SYMBOL_TOL);
      const c = {
        n: patternErrors(symD, slotStart + o + CENTRE_AT_SYMBOL - symBase, IDEALS_N, offset, ACQ_SYMBOL_TOL),
        p: patternErrors(symD, slotStart + o + CENTRE_AT_SYMBOL - symBase, IDEALS_P, offset, ACQ_SYMBOL_TOL),
      };
      const cErr = Math.min(c.n, c.p);
      const cTr = c.n <= c.p ? 1 : 2;
      const score = Math.min(yErr, cErr);
      if (pick === null || score < pick.score) pick = { o, yErr, cErr, cTr, score };
    }
    const isSB = pick.yErr <= TRACK_MAX_ERRORS && pick.yErr <= pick.cErr;
    const isNDB = !isSB && pick.cErr <= TRACK_MAX_ERRORS;
    if (!isSB && !isNDB) {
      stats.missed++;
      onBurst({ atMs: atMsOf(slotStart), burst: null, tn, fn, mn, training: null, bb: zero(30), bkn1: zero(216), bkn2: zero(216), sb: null, soft: null, errors: null, missed: true, slot: slotStart });
      return;
    }
    if (isSB) tryTau(slotStart + pick.o);
    const use = slotStart + pick.o;
    const resampled = isSB ? resampleSlot(use) : null;
    const { bits, soft } = sliceSlot(use, resampled);
    const sub = (from, to) => bits.slice(from, to);
    const subS = (from, to) => soft.slice(from, to);
    let out;
    if (isSB) {
      out = {
        bb: sub(252, 282),
        bkn1: sub(94, 214),
        bkn2: sub(282, 498),
        sb: sub(94, 214),
        soft: { bkn1: subS(94, 214), bkn2: subS(282, 498), sb: subS(94, 214) },
      };
    } else {
      const bb = new Uint8Array(30);
      bb.set(sub(230, 244), 0);
      bb.set(sub(266, 282), 14);
      const bbS = new Int8Array(30);
      bbS.set(subS(230, 244), 0);
      bbS.set(subS(266, 282), 14);
      out = { bb, bkn1: sub(14, 230), bkn2: sub(282, 498), sb: null, soft: { bkn1: subS(14, 230), bkn2: subS(282, 498), sb: null } };
    }
    // Blanking by position: an SB is self-identifying
    // (its BSCH verifies by FCS), so it always stays live — the locking SB
    // is the SYNC the seed comes from. NDB blocks need counters: before the
    // seed only the AACH survives; after it, FN18 and the MCCH stay live.
    // On the MCCH position the AACH has the last word — a slot it
    // marks as traffic or unallocated is blanked exactly like a traffic
    // position (a secondary carrier's TN1, a traffic-assigned slot).
    const mcchPos = tn === 1 && fn >= 1 && fn <= 17;
    const verdict = seeded && mcchPos && aachVerdict ? aachVerdict(out.bb, { tn, fn }) : null;
    const live = isSB || (seeded && (fn === 18 || (mcchPos && verdict !== 'traffic' && verdict !== 'unallocated')));
    if (!live) {
      out.bkn1 = zero(216);
      out.bkn2 = zero(216);
      out.sb = null;
      out.soft = { bkn1: new Int8Array(216), bkn2: new Int8Array(216), sb: null };
    }
    trackOffset(use, isSB, pick.cTr);
    stats.bursts++;
    if (isSB) stats.sbs++;
    else stats.ndbs++;
    onBurst({
      atMs: atMsOf(use),
      burst: isSB ? 'SB' : 'NDB',
      tn,
      fn,
      mn,
      training: isSB ? null : pick.cTr,
      bb: out.bb,
      bkn1: out.bkn1,
      bkn2: out.bkn2,
      sb: out.sb,
      soft: out.soft,
      errors: { sync: isSB ? pick.yErr : null, centre: isSB ? null : pick.cErr },
      missed: false,
      slot: use,
    });
  }

  function acquisitionHit(hitPos) {
    const slotStart = hitPos - SYNC_AT_SYMBOL;
    stats.syncs++;
    const est = estimateOffset(symD, hitPos - symBase, IDEALS_Y);
    // Consecutive SBs are 71–75 slots apart, not exactly a multiframe: the
    // SB visits TN 2,1,4,3 as MN runs, so the stream spacing
    // is 72m + (tnB − tnA) slots. The ±3-slot window is the TN stepping.
    // Newest candidate first: the closest pair (fewest missed SBs) wins.
    for (let ci = candidates.length - 1; ci >= 0; ci--) {
      const c = candidates[ci];
      const delta = slotStart - c.slotStart;
      const m = Math.round(delta / MULTIFRAME_SYMBOLS);
      if (m >= 1 && m <= 4 && Math.abs(delta - m * MULTIFRAME_SYMBOLS) <= 3 * SLOT_SYMBOLS) {
        offset = c.offset;
        clock.onSync({ pos: c.slotStart });
        const r = clock.onSync({ pos: slotStart });
        if (r.locked) {
          stats.locks++;
          lockSym = slotStart;
          tryTau(slotStart);
          offset = estimateOffset(symD, hitPos - symBase, IDEALS_Y);
          // The locking SB carries the SYNC the seed comes from; drain()
          // classifies it once its symbols are buffered (counters null).
          backfill = slotStart;
          drain();
          candidates = [];
          return;
        }
        // Not on the clock's slot grid (off by more than its tolerance):
        // try older candidates, then keep this hit as one.
      }
    }
    candidates.push({ slotStart, offset: est });
    candidates = candidates.filter(c => slotStart - c.slotStart <= 4 * MULTIFRAME_SYMBOLS).slice(-8);
  }

  function drain() {
    if (backfill !== null && symCount() >= backfill + SLOT_SYMBOLS + 2) {
      const s = backfill;
      backfill = null;
      classify({ pos: s, slot: 0, frame: 0, multiframe: 0 });
    }
    const events = clock.advance(symCount() - advanced);
    advanced = symCount();
    for (const ev of events) {
      if (ev.dropped) {
        stats.drops++;
        continue;
      }
      if (ev.pos < lockSym) continue;
      if (ev.pos - symBase < 1 || ev.pos - symBase + SLOT_SYMBOLS + 2 > symI.length) continue;
      classify(ev);
    }
  }

  // Bounded history on every process(): keep the
  // newest KEEP_SYMBOLS (and a pending backfill slot), drop the rest once
  // TRIM_SLACK_SYMBOLS have piled up past it.
  function trim() {
    let from = symCount() - KEEP_SYMBOLS;
    if (backfill !== null) from = Math.min(from, backfill - 2);
    const drop = from - symBase;
    if (drop > TRIM_SLACK_SYMBOLS) {
      symI.splice(0, drop);
      symQ.splice(0, drop);
      symD.splice(0, drop);
      symM.splice(0, drop);
      symBase += drop;
      if (scanPtr < symBase) scanPtr = symBase;
    }
    const fromSample = Math.floor(filter.delay + tau + (symBase - 1) * period) - FILT_MARGIN;
    const fdrop = Math.min(fromSample - filtBase, filtI.length);
    if (fdrop > TRIM_SLACK_SYMBOLS * period) {
      filtI.splice(0, fdrop);
      filtQ.splice(0, fdrop);
      filtBase += fdrop;
    }
  }

  return {
    process(I, Q, atMs) {
      if (t0ms === null) t0ms = atMs - delayMs;
      const { I: fI, Q: fQ } = filter.process(I, Q);
      for (let i = 0; i < fI.length; i++) {
        filtI.push(fI[i]);
        filtQ.push(fQ[i]);
      }
      sampleUpTo();
      const have = symCount();
      // Positions whose 19-symbol word ends past `have` are judged on the
      // next block: a sync word straddling two blocks is never skipped.
      const nextScan = () => Math.max(scanPtr, have - IDEALS_Y.length + 1);
      if (!clock.state().locked) {
        const from0 = Math.max(scanPtr, 1);
        let found = false;
        for (;;) {
          const hit = searchAcq(Math.max(scanPtr, 1), have);
          if (!hit) break;
          found = true;
          scanPtr = hit.pos + 1;
          acquisitionHit(hit.pos);
          if (clock.state().locked) break;
        }
        if (!found && !clock.state().locked) {
          // A mid-burst join lands the sync word between samples; then no
          // grid position ever matches and the loop above keeps missing.
          // Re-sample the symbols this block just searched at ±1..2
          // samples and adopt the phase that reveals a sync
          // (only when the plain search found nothing, only new symbols).
          const rescue = rescueTau(from0, have);
          if (rescue) {
            for (;;) {
              const hit = searchAcq(Math.max(scanPtr, 1), have);
              if (!hit) break;
              scanPtr = hit.pos + 1;
              acquisitionHit(hit.pos);
              if (clock.state().locked) break;
            }
          }
        }
        if (clock.state().locked) scanPtr = Math.max(scanPtr, have - IDEALS_Y.length + 1);
        else scanPtr = nextScan();
      } else {
        // Tracking: the SB at the current offset only; the grid is the clock's.
        const from = Math.max(scanPtr, 1);
        const hit = searchTrack(from, have, offset, TRACK_MAX_ERRORS);
        if (hit) {
          const r = clock.onSync({ pos: hit.pos - SYNC_AT_SYMBOL });
          if (r.accepted) {
            stats.syncs++;
            offset += OFFSET_WEIGHT * wrapPi(estimateOffset(symD, hit.pos - symBase, IDEALS_Y) - offset);
          }
          scanPtr = Math.max(hit.pos + 1, nextScan());
        } else scanPtr = nextScan();
        drain();
      }
      trim();
    },
    /** Seed the TN/FN/MN numbering from a decoded SYNC on the SB at `slotStart`. */
    seedNumbering(slotStart, { tn, fn, mn }) {
      const r = clock.onSync({ pos: slotStart }, { slot: tn - 1, frame: fn - 1, multiframe: mn - 1 });
      if (r.accepted) seeded = true;
      return r;
    },
    state() {
      const s = clock.state();
      return { ...s, seeded, offsetHz: (offset * SYMBOL_RATE) / TWO_PI, tau };
    },
    stats() {
      return { ...stats };
    },
    /** Test seam: the retained sample/symbol history (bounded). */
    buffers() {
      return { filt: filtI.length, sym: symI.length, symD: symD.length };
    },
    reset() {
      filter.reset();
      clock = createSlotClock({
        slotSymbols: SLOT_SYMBOLS, slotsPerFrame: 4, framesPerMultiframe: 18, multiframesPerHyperframe: 60,
        tolerance: 2, lockWindowSlots: LOCK_WINDOW_SLOTS, maxMissed: HOLD_TICKS, settle: SETTLE_SYMBOLS,
      });
      t0ms = null;
      filtI = [];
      filtQ = [];
      filtBase = 0;
      symI = [];
      symQ = [];
      symD = [];
      symM = [];
      symBase = 0;
      nextSym = 0;
      tau = 0;
      advanced = 0;
      scanPtr = 0;
      candidates = [];
      offset = 0;
      seeded = false;
      lockSym = 0;
      backfill = null;
      for (const k of Object.keys(stats)) stats[k] = 0;
    },
  };
}
