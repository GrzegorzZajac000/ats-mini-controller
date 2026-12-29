// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The DMR PHY above the 4FSK
// front end: SYNC acquisition on the symbol stream, a slot flywheel (144
// symbols, two slots), per-slot burst classification (voice superframe
// A…F, data, standalone RC), CACH TACT and slot numbering, colour code and
// Data Type, polarity, and the blanking of every burst before it
// leaves this module.
//
// Deviations from the spec's receiver text:
// the SYNC search slices each 24-symbol window against ITS OWN mean and mean
// absolute deviation (the pattern is balanced), not against a
// global centre: a carrier offset of 1.5 kHz is 0.77 of the outer deviation
// and a global slicer cannot find a SYNC before its first one. The flywheel
// is local to this file (a few lines) because tdma/ had not landed.
import {
  BURST_BITS as BURST_BITS_C, BURST_SYMBOLS as BURST_SYMBOLS_C, BLANKED_DATA_TYPES, CACH_SYMBOLS as CACH_SYMBOLS_C, INVERTED_NAME,
  SLOT_SYMBOLS as SLOT_SYMBOLS_C, SYNC_AT_SYMBOL as SYNC_AT_SYMBOL_C, SYNC_NAMES, SYNC_SYMBOLS as SYNC_SYMBOLS_C,
  blankDataInfo, blankVoice, syncSymbols,
} from './codes.js';
import { decodeCach, tactClean } from './cach.js';
import { decodeEmb, decodeSlotType } from './slotType.js';
import { createFsk4Front } from './fsk4.js';

// Local copies: an imported binding read in a hot loop is a property read on the module object
// under Vite's SSR transform (the unit tests), about 2.4 times slower for this code.
const BURST_BITS = BURST_BITS_C;
const BURST_SYMBOLS = BURST_SYMBOLS_C;
const CACH_SYMBOLS = CACH_SYMBOLS_C;
const SLOT_SYMBOLS = SLOT_SYMBOLS_C;
const SYNC_AT_SYMBOL = SYNC_AT_SYMBOL_C;
const SYNC_SYMBOLS = SYNC_SYMBOLS_C;

export const ACQ_MAX_ERRORS = 2;
export const TRACK_MAX_ERRORS = 6;
export const LOCK_MAX_SLOTS = 12;
export const HOLD_MISSES = 8;
export const POLARITY_SCORE = 3;
export const LEVEL_WEIGHT = 0.25;
const PROBE_GIVE_UP = 40;

const SYM_RING = 4096;
const SYM_MASK = SYM_RING - 1;
const PATTERNS = SYNC_NAMES.map(name => ({ name, sym: syncSymbols(name), mask: 0 }));
for (const p of PATTERNS) for (let i = 0; i < SYNC_SYMBOLS; i++) if (p.sym[i] > 0) p.mask |= 1 << (SYNC_SYMBOLS - 1 - i);
const ALL = (1 << SYNC_SYMBOLS) - 1;
const BS = new Set(['bsVoice', 'bsData']);
const VOICE = new Set(['bsVoice', 'msVoice', 'ts1Voice', 'ts2Voice']);
const DATA = new Set(['bsData', 'msData', 'ts1Data', 'ts2Data']);
const SUPER = ['A', 'B', 'C', 'D', 'E', 'F'];

function popcount(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function sourceOf(name) {
  if (name.startsWith('bs')) return 'bs';
  if (name.startsWith('ms')) return 'ms';
  return 'ts';
}

/**
 * @param {{ rateHz: number, onBurst: (burst: object) => void, polarity?: 'auto'|'normal'|'inverted' }} options
 * onBurst receives { atMs, slot, sync, kind, superframe, cc, dataType, emb, cach, bits, errors, direct, syncLost }.
 */
export function createDmrPhy({ rateHz, onBurst, polarity = 'auto' }) {
  const symPos = new Float64Array(SYM_RING);
  const win = new Float64Array(SYNC_SYMBOLS);
  const front = createFsk4Front({ rateHz, onSymbol });
  const sps = front.sps;
  const delay = front.delay;
  const fs = rateHz;

  let inverted = polarity === 'inverted';
  let q = 0;
  let blockMs = 0;
  let blockN = 0;
  let locked = false;
  let cand = [];
  let nextPos = 0;
  let symP = sps;
  let lastHitPos = null;
  let lastHitSerial = 0;
  let serial = 0;
  let misses = 0;
  let centre = 0;
  let spread = 0;
  let haveLevel = false;
  let msBase = null;
  let known = polarity !== 'auto';
  let probeSlots = 0;
  let lockStartPos = 0;
  let rewound = false;
  let lastCachSource = 'bs';
  let lastSource = null;
  const parityMap = [1, 2];
  let ctx = newCtx();
  const stats = {
    syncs: 0, locks: 0, drops: 0, bursts: 0, voice: 0, data: 0, rc: 0, slotTypeBad: 0, emb: 0, reserved: 0,
    polarityFlips: 0, blankedVoice: 0, blankedData: 0, resets: 0, bySync: {},
  };

  function newCtx() {
    return [null, { sf: null, cc: null, syncLost: 0, embFail: 0 }, { sf: null, cc: null, syncLost: 0, embFail: 0 }];
  }

  const tOf = pos => blockMs + ((pos - delay - blockN) / fs) * 1000;

  // ---- sync search on the symbol stream (acquisition) -------------------
  // The last 24 symbols and their running power sums (the SYNC pre-filter below).
  const symVal = new Float32Array(SYM_RING);
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  let fresh = 0;
  const KURTOSIS_MAX = 1.5;
  // Acquisition watchdog: the symbol-timing loop can sit at a wrong
  // stable point after a long noise gap (a direct-mode QSO pause), and the
  // grid-dependent pre-filter then never reports a hit while the
  // grid-independent guided search waits for a candidate. Initial
  // convergence is fast, so restarting the front end after 2 880 unlocked
  // symbols (10 frames) without a hit only ever hurries a stuck loop: it
  // emits nothing and cannot create a lock by itself (the test budgets hold).
  const WATCH_SYMBOLS = 2880;
  let unlockedSym = 0;
  let lastHitU = 0;
  function resetAcquisition() {
    front.reset();
    symVal.fill(0);
    s1 = 0; s2 = 0; s3 = 0; s4 = 0; fresh = 0;
    cand = [];
    unlockedSym = 0;
    lastHitU = 0;
    stats.resets++;
  }
  function sums(k) {
    s1 = 0; s2 = 0; s3 = 0; s4 = 0;
    for (let i = 0; i < SYNC_SYMBOLS; i++) {
      const v = symVal[(k - i) & SYM_MASK];
      s1 += v; s2 += v * v; s3 += v * v * v; s4 += v * v * v * v;
    }
  }
  function onSymbol(k, pos, value) {
    symPos[k & SYM_MASK] = pos;
    const old = symVal[(k - SYNC_SYMBOLS) & SYM_MASK];
    symVal[k & SYM_MASK] = value;
    s1 += value - old;
    s2 += value * value - old * old;
    s3 += value * value * value - old * old * old;
    s4 += value * value * value * value - old * old * old * old;
    if ((k & 4095) === 0) sums(k);
    if (locked) return;
    unlockedSym++;
    if (++fresh < SYNC_SYMBOLS) return;
    if (unlockedSym - lastHitU > WATCH_SYMBOLS) {
      resetAcquisition();
      return;
    }
    // A SYNC window holds only the outer levels: its kurtosis is near 1 (random 4-level data 1.64, noise 3).
    const mean = s1 / SYNC_SYMBOLS;
    const m2 = s2 / SYNC_SYMBOLS - mean * mean;
    const m4 = s4 / SYNC_SYMBOLS - 4 * mean * (s3 / SYNC_SYMBOLS) + 6 * mean * mean * (s2 / SYNC_SYMBOLS) - 3 * mean * mean * mean * mean;
    if (!(m2 > 1) || m4 > KURTOSIS_MAX * m2 * m2) return;
    let dev = 0;
    for (let i = 0; i < SYNC_SYMBOLS; i++) {
      const u = symVal[(k - SYNC_SYMBOLS + 1 + i) & SYM_MASK] - mean;
      dev += u < 0 ? -u : u;
    }
    const g = dev / SYNC_SYMBOLS;
    if (g < 1) return;
    const hi = (2 / 3) * g;
    let posMask = 0;
    let negMask = 0;
    for (let i = 0; i < SYNC_SYMBOLS; i++) {
      const u = symVal[(k - SYNC_SYMBOLS + 1 + i) & SYM_MASK] - mean;
      if (u >= hi) posMask |= 1 << (SYNC_SYMBOLS - 1 - i);
      else if (u <= -hi) negMask |= 1 << (SYNC_SYMBOLS - 1 - i);
    }
    for (let pi = 0; pi < PATTERNS.length; pi++) {
      const p = PATTERNS[pi];
      const errors = SYNC_SYMBOLS - popcount(posMask & p.mask) - popcount(negMask & (~p.mask & ALL));
      if (errors <= ACQ_MAX_ERRORS) {
        acquisitionHit(p, symPos[(k - SYNC_SYMBOLS + 1) & SYM_MASK]);
        break;
      }
    }
  }

  const ALL_IDX = Int8Array.from(PATTERNS, (_, i) => i);
  const FAMILY_IDX = {
    bs: Int8Array.from(PATTERNS.flatMap((p, i) => (sourceOf(p.name) === 'bs' ? [i] : []))),
    ms: Int8Array.from(PATTERNS.flatMap((p, i) => (sourceOf(p.name) === 'ms' ? [i] : []))),
    ts: Int8Array.from(PATTERNS.flatMap((p, i) => (sourceOf(p.name) === 'ts' ? [i] : []))),
  };
  const symOf = PATTERNS.map(p => p.sym);
  /**
   * The best offset (symbols) around pos within ±span in steps of `step`
   * over the patterns listed in `list` (indices): the 24 symbols are read
   * once per offset and scored against each pattern. The pick is the
   * largest raw alignment (a normalised score saturates at 1 wherever the
   * signs agree). The result object is reused (read it before the next call).
   */
  const found = { pos: 0, mean: 0, g: 0, corr: -1, raw: -Infinity, errors: SYNC_SYMBOLS, pattern: PATTERNS[0] };
  function refine(pos, list, span, step) {
    found.raw = -Infinity;
    found.corr = -1;
    found.errors = SYNC_SYMBOLS;
    found.pos = pos;
    found.pattern = PATTERNS[list[0]];
    for (let d = -span; d <= span + 1e-9; d += step) {
      const p0 = pos + d * symP;
      let sum = 0;
      for (let i = 0; i < SYNC_SYMBOLS; i++) {
        const v = front.valueLin(p0 + i * symP);
        win[i] = v;
        sum += v;
      }
      const mean = sum / SYNC_SYMBOLS;
      let dev = 0;
      for (let i = 0; i < SYNC_SYMBOLS; i++) {
        const u = win[i] - mean;
        win[i] = u;
        dev += u < 0 ? -u : u;
      }
      const g = dev / SYNC_SYMBOLS;
      if (!(g > 0)) continue;
      for (let li = 0; li < list.length; li++) {
        const pi = list[li];
        const sym = symOf[pi];
        let raw = 0;
        for (let i = 0; i < SYNC_SYMBOLS; i++) raw += sym[i] * win[i];
        if (raw <= found.raw) continue;
        const hi = (2 / 3) * g;
        let errors = 0;
        for (let i = 0; i < SYNC_SYMBOLS; i++) {
          const u = win[i];
          if ((u >= hi ? 1 : u <= -hi ? -1 : 0) !== sym[i]) errors++;
        }
        found.raw = raw;
        found.corr = raw / (g * SYNC_SYMBOLS);
        found.errors = errors;
        found.pos = p0;
        found.mean = mean;
        found.g = g;
        found.pattern = PATTERNS[pi];
      }
    }
    return found;
  }
  /** Coarse over the candidate patterns, then fine for the winner alone. */
  function search(pos, span, list) {
    const coarse = refine(pos, list, span, span > 0.4 ? 0.25 : 0.3);
    if (coarse.raw === -Infinity) return coarse;
    return refine(coarse.pos, [PATTERNS.indexOf(coarse.pattern)], 0.1, 0.05);
  }

  function acquisitionHit(pattern, pos) {
    lastHitU = unlockedSym;
    const fine = refine(pos, [PATTERNS.indexOf(pattern)], 0.6, 0.1);
    if (fine.errors > ACQ_MAX_ERRORS + 1) return;
    stats.syncs++;
    const last = cand[cand.length - 1];
    if (last && Math.abs(fine.pos - last.pos) < 2 * symP) return; // the same SYNC seen twice
    for (const c of cand) {
      const slots = (fine.pos - c.pos) / (SLOT_SYMBOLS * symP);
      const m = Math.round(slots);
      if (m >= 1 && m <= LOCK_MAX_SLOTS && Math.abs(slots - m) * SLOT_SYMBOLS <= 1.5) {
        lockOn(c.pos);
        return;
      }
    }
    cand.push({ pos: fine.pos, tried: 0 });
    while (cand.length > 8 || (cand.length && fine.pos - cand[0].pos > (LOCK_MAX_SLOTS + 1) * SLOT_SYMBOLS * symP)) cand.shift();
  }

  function lockOn(anchor) {
    locked = true;
    front.acquiring = false;
    unlockedSym = 0;
    lastHitU = 0;
    stats.locks++;
    nextPos = anchor;
    lockStartPos = anchor;
    serial = 0;
    misses = 0;
    lastHitPos = anchor;
    lastHitSerial = 0;
    cand = [];
    msBase = null;
    ctx = newCtx();
  }

  /**
   * Second hit by prediction. The symbol clock is blind (square-law line) and may sit a fraction of a symbol
   * off at a burst's SYNC, which the kurtosis pre-filter of the symbol-by-symbol search cannot tolerate; a
   * direct-mode voice call (Voice LC header, SYNC A twelve slots on) was missed that way. With one SYNC known,
   * the next one can only be at m slots on (1 <= m <= LOCK_MAX_SLOTS), so each such position is searched with
   * the tracking search (all patterns, +-1.6 symbols) as soon as the stream has reached it. Cheap: it runs
   * only while a candidate exists, and a candidate itself needs a pre-filter hit.
   */
  function guidedSearch() {
    const last = front.index - 1;
    const reach = (SYNC_SYMBOLS + 4) * symP;
    for (let ci = 0; ci < cand.length && !locked; ci++) {
      const c = cand[ci];
      while (c.tried < LOCK_MAX_SLOTS) {
        const target = c.pos + (c.tried + 1) * SLOT_SYMBOLS * symP;
        if (target + reach > last) break;
        c.tried++;
        const hit = search(target, 1.6, ALL_IDX);
        if (hit.raw === -Infinity || hit.errors > ACQ_MAX_ERRORS + 1 || hit.corr < 0.5) continue;
        const slots = (hit.pos - c.pos) / (SLOT_SYMBOLS * symP);
        if (Math.abs(slots - c.tried) * SLOT_SYMBOLS > 1.5) continue;
        stats.syncs++;
        lockOn(c.pos);
        return;
      }
    }
  }

  // ---- burst extraction ---------------------------------------------------
  const sliceBuf = new Float64Array(BURST_SYMBOLS);

  function sliceBits(values, from, count, c, g, flip, bits, bitFrom) {
    const sign = flip ? -1 : 1;
    for (let i = 0; i < count; i++) {
      const u = (sign * (values[from + i] - c)) / g;
      let b1;
      let b0;
      if (u >= 2 / 3) { b1 = 0; b0 = 1; } else if (u >= 0) { b1 = 0; b0 = 0; } else if (u >= -2 / 3) { b1 = 1; b0 = 0; } else { b1 = 1; b0 = 1; }
      bits[bitFrom + 2 * i] = b1;
      bits[bitFrom + 2 * i + 1] = b0;
    }
  }

  function burstBits(y0, c, g, flip) {
    for (let i = 0; i < BURST_SYMBOLS; i++) sliceBuf[i] = front.valueAt(y0 + (i - SYNC_AT_SYMBOL) * symP);
    const bits = new Uint8Array(BURST_BITS);
    sliceBits(sliceBuf, 0, BURST_SYMBOLS, c, g, flip, bits, 0);
    return bits;
  }

  function cachBits(y0, c, g, flip) {
    const vals = new Float64Array(CACH_SYMBOLS);
    for (let i = 0; i < CACH_SYMBOLS; i++) vals[i] = front.valueAt(y0 + (i - SYNC_AT_SYMBOL - CACH_SYMBOLS) * symP);
    const bits = new Uint8Array(2 * CACH_SYMBOLS);
    sliceBits(vals, 0, CACH_SYMBOLS, c, g, flip, bits, 0);
    return bits;
  }

  /**
   * The 12-symbol window before an MS burst: Tier I continuous transmission
   * carries a CACH there; Tier II direct mode and repeater
   * inbound have guard instead. The caller slices it against the burst's
   * own deviation (a Null-message CACH is all inner symbols, so the
   * window's own deviation would mis-slice it) and decodes it tentatively:
   * layer 2 trusts it only inside a CRC-valid Short LC.
   */
  function msCachWindow(y0) {
    const vals = new Float64Array(CACH_SYMBOLS);
    for (let i = 0; i < CACH_SYMBOLS; i++) vals[i] = front.valueAt(y0 + (i - SYNC_AT_SYMBOL - CACH_SYMBOLS) * symP);
    let mean = 0;
    for (let i = 0; i < CACH_SYMBOLS; i++) mean += vals[i];
    mean /= CACH_SYMBOLS;
    return { vals, mean };
  }

  function updateLevel(c, g) {
    if (!haveLevel) {
      centre = c;
      spread = g;
      haveLevel = true;
    } else {
      centre += LEVEL_WEIGHT * (c - centre);
      spread += LEVEL_WEIGHT * (g - spread);
    }
  }

  function emit(burst) {
    if (!known) return; // held back until the polarity is settled; the slots are replayed then
    stats.bursts++;
    stats.bySync[burst.sync ?? 'none'] = (stats.bySync[burst.sync ?? 'none'] ?? 0) + 1;
    onBurst(burst);
  }

  /** Learn which slot number each parity of the slot serial carries. */
  function learnSlot(slot) {
    parityMap[serial & 1] = slot;
    parityMap[(serial + 1) & 1] = 3 - slot;
  }

  // ---- one predicted slot -------------------------------------------------
  function processSlot(predicted) {
    // 1. a SYNC near the prediction
    // After a clean run only the source family last seen is searched (BS: 2 patterns, MS: 3, TS: 4).
    const list = misses === 0 && lastSource !== null ? FAMILY_IDX[lastSource] : ALL_IDX;
    let hit = search(predicted, misses === 0 ? 0.3 : 1.75, list);
    // Inside a running voice superframe the next burst of this slot has no SYNC: a hit there must be near-exact.
    const running = ctx[parityMap[serial & 1]].sf;
    const limit = running !== null && running !== 'F' ? 4 : TRACK_MAX_ERRORS;
    if (hit.errors > limit || hit.corr < 0.35) hit = null;
    else hit = { pos: hit.pos, mean: hit.mean, g: hit.g, errors: hit.errors, pattern: hit.pattern };
    let alive = false;

    if (hit) {
      alive = true;
      const seen = hit.pattern.name;
      const src = sourceOf(seen);
      // Polarity (see the header): a BS burst's CACH settles it. Inversion complements
      // the TACT, and the all-ones word is a Hamming(7,4) codeword, so both views are clean codewords;
      // what differs is LCSS: 00 is never sent in a CACH, so a view that reads LCSS 00 is the wrong one.
      // The evidence is the CACH only (never payload), so it cannot depend on voice bits.
      let flip = inverted;
      let cachN = null;
      let msCach = null;
      let tc = null;
      if (src === 'bs') {
        const nBits = cachBits(hit.pos, hit.mean, hit.g, false);
        const iBits = cachBits(hit.pos, hit.mean, hit.g, true);
        if (polarity === 'auto') {
          const dN = decodeCach(nBits);
          const dI = decodeCach(iBits);
          const vote = dN.lcss === 0 && dI.lcss !== 0 ? 1 : dI.lcss === 0 && dN.lcss !== 0 ? -1 : 0;
          if (vote !== 0) {
            flip = vote > 0;
            q = Math.max(-POLARITY_SCORE, Math.min(POLARITY_SCORE, q + vote));
            if (Math.abs(q) >= POLARITY_SCORE) settle(q > 0);
          } else if (!known && ++probeSlots >= PROBE_GIVE_UP) settle(inverted);
        }
        cachN = flip ? iBits : nBits;
      } else if (src === 'ms') {
        // Tier I continuous transmission puts a CACH on the MS bursts;
        // Tier II direct mode and repeater inbound have
        // guard there. The window is read tentatively either way: `cach`
        // stays null for MS bursts exactly as before (a noisy guard's
        // slicer output is never evidence on its own), and layer 2 latches
        // Tier I only off a CRC-valid Short LC assembled from these reads.
        // Slicing uses the burst's own deviation: a Null-message CACH is all
        // inner symbols, so the window's own deviation would mis-slice it.
        const w = msCachWindow(hit.pos);
        const nBits = new Uint8Array(2 * CACH_SYMBOLS);
        const iBits = new Uint8Array(2 * CACH_SYMBOLS);
        sliceBits(w.vals, 0, CACH_SYMBOLS, w.mean, hit.g, false, nBits, 0);
        sliceBits(w.vals, 0, CACH_SYMBOLS, w.mean, hit.g, true, iBits, 0);
        const d = decodeCach(flip ? iBits : nBits);
        msCach = { at: d.at, tc: d.tc, lcss: d.lcss, payload17: d.payload17, errors: d.errors, ok: d.ok };
        if (d.ok) tc = d.tc;
        if (!known) known = true; // MS bursts carry no polarity vote: the starting polarity stands
      } else if (!known) {
        known = true; // no CACH, no evidence: the starting polarity stands
      }
      const name = flip ? INVERTED_NAME[seen] : seen;
      updateLevel(hit.mean, hit.g);
      classifySynced(name, src, hit, flip, cachN, msCach, tc);
      if (rewound) { rewound = false; return; }
      // Re-anchor the flywheel on the measured position.
      const slots = serial - lastHitSerial;
      if (slots >= 1 && lastHitPos !== null) {
        const measured = (hit.pos - lastHitPos) / (slots * SLOT_SYMBOLS);
        if (Math.abs(measured / sps - 1) < 3e-4) symP = symP + 0.3 * (measured - symP);
      }
      lastHitPos = hit.pos;
      lastHitSerial = serial;
      predicted = hit.pos;
    } else {
      alive = classifyUnsynced(predicted);
    }
    misses = alive ? 0 : misses + 1;
    serial++;
    nextPos = predicted + SLOT_SYMBOLS * symP;
    if (misses >= HOLD_MISSES) drop();
  }

  /** A polarity decision: flips the state if it differs, and replays the slots held back while it was unknown. */
  function settle(isInverted) {
    q = 0;
    if (isInverted !== inverted) {
      inverted = isInverted;
      stats.polarityFlips++;
    }
    if (!known) {
      known = true;
      for (const key of ['bursts', 'voice', 'data', 'rc', 'slotTypeBad', 'emb', 'reserved', 'blankedVoice', 'blankedData']) stats[key] = 0;
      stats.bySync = {};
      serial = 0;
      misses = 0;
      ctx = newCtx();
      msBase = null;
      parityMap[0] = 1;
      parityMap[1] = 2;
      nextPos = lockStartPos;
      lastHitPos = lockStartPos;
      lastHitSerial = 0;
      rewound = true;
    }
  }

  function drop() {
    locked = false;
    front.acquiring = true;
    symVal.fill(0);
    s1 = 0; s2 = 0; s3 = 0; s4 = 0;
    fresh = 0;
    stats.drops++;
    cand = [];
    ctx = newCtx();
    misses = 0;
    lastSource = null;
    unlockedSym = 0;
    lastHitU = 0;
  }

  function slotFor(name, src, cach) {
    if (name.startsWith('ts1')) return 1;
    if (name.startsWith('ts2')) return 2;
    if (src === 'ms') {
      if (msBase === null) msBase = serial & 1;
      return ((serial & 1) === msBase) ? 1 : 2;
    }
    // BS: the TC of the CACH just before the burst; the learned alternation backs a damaged TACT.
    if (cach && cach.errors === 0) return cach.tc === 0 ? 1 : 2;
    return parityMap[serial & 1];
  }

  function classifySynced(name, src, hit, flip, cachBitsN, msCach = null, tc = null) {
    const family = VOICE.has(name) ? 'voice' : DATA.has(name) ? 'data' : name === 'msRc' ? 'rc' : 'reserved';
    const direct = src !== 'bs';
    const cach = cachBitsN ? decodeCach(cachBitsN) : null;
    if (family === 'reserved') { stats.reserved++; return; }
    lastCachSource = src === 'bs' ? 'bs' : 'none';
    lastSource = src;
    const slot = slotFor(name, src, cach);
    learnSlot(slot);
    const bits = burstBits(hit.pos, hit.mean, hit.g, flip);
    const c = ctx[slot];
    const base = {
      atMs: tOf(hit.pos), slot, sync: name, kind: family, superframe: null, cc: null, dataType: null, emb: null,
      cach: cach && { at: cach.at, tc: cach.tc, lcss: cach.lcss, payload17: cach.payload17 },
      bits, direct, syncLost: false, msCach, tc,
      errors: { sync: hit.errors, slotType: null, emb: null, tact: cach ? cach.errors : null },
    };
    if (family === 'voice') {
      c.sf = 'A';
      c.vsync = name;
      c.syncLost = 0;
      blankVoice(bits, 'A');
      stats.voice++;
      stats.blankedVoice++;
      emit({ ...base, superframe: 'A' });
      return;
    }
    if (family === 'rc') {
      stats.rc++;
      emit({ ...base, kind: 'rc' });
      return;
    }
    // data
    c.sf = null;
    const st = decodeSlotType(bits);
    if (!st.ok) {
      stats.slotTypeBad++;
      return;
    }
    c.cc = st.cc;
    if (BLANKED_DATA_TYPES.includes(st.dt)) { blankDataInfo(bits); stats.blankedData++; }
    stats.data++;
    emit({ ...base, cc: st.cc, dataType: st.dt, errors: { ...base.errors, slotType: st.errors } });
  }

  /** A slot without a SYNC: voice B…F of a running superframe, or a data burst carrying RC. Returns whether it was alive. */
  function classifyUnsynced(predicted) {
    const cachPresent = lastCachSource === 'bs';
    const c0 = haveLevel ? centre : 0;
    const g0 = haveLevel ? spread : 1;
    if (!haveLevel) return false;
    const flip = inverted;
    let cach = null;
    if (cachPresent) cach = decodeCach(cachBits(predicted, c0, g0, flip));
    // Tier I voice B…F: the MS CACH is still on air between the bursts.
    // It is read tentatively like the synced path;
    // `cach` still stays null for MS bursts (see classifySynced).
    let msCach = null;
    let tc = null;
    if (!cachPresent && lastSource === 'ms' && haveLevel) {
      const w = msCachWindow(predicted);
      const nBits = new Uint8Array(2 * CACH_SYMBOLS);
      const iBits = new Uint8Array(2 * CACH_SYMBOLS);
      sliceBits(w.vals, 0, CACH_SYMBOLS, w.mean, spread, false, nBits, 0);
      sliceBits(w.vals, 0, CACH_SYMBOLS, w.mean, spread, true, iBits, 0);
      const d = decodeCach(flip ? iBits : nBits);
      msCach = { at: d.at, tc: d.tc, lcss: d.lcss, payload17: d.payload17, errors: d.errors, ok: d.ok };
      if (d.ok) tc = d.tc;
    }
    const slot = cachPresent && cach.errors === 0 ? (cach.tc === 0 ? 1 : 2) : parityMap[serial & 1];
    const c = ctx[slot];
    // Direct mode (no CACH): the burst belongs to the voice family whose SYNC A opened the superframe, so it
    // carries that name; behind a repeater the unsynced burst B..F stays null (the CACH says who it is).
    const vsync = cachPresent ? null : c.vsync ?? null;
    const bits = burstBits(predicted, c0, g0, flip);
    const base = {
      atMs: tOf(predicted), slot, sync: null, kind: 'voice', superframe: null, cc: null, dataType: null, emb: null,
      cach: cach && { at: cach.at, tc: cach.tc, lcss: cach.lcss, payload17: cach.payload17 },
      bits, direct: !cachPresent, syncLost: false, msCach, tc,
      errors: { sync: null, slotType: null, emb: null, tact: cach ? cach.errors : null },
    };
    const emb = decodeEmb(bits);
    if (c.sf !== null) {
      const idx = SUPER.indexOf(c.sf);
      const ok = emb.ok && ((c.cc !== null && emb.cc === c.cc && emb.errors <= 2) || emb.errors <= 1);
      if (idx < 5) {
        const sf = SUPER[idx + 1];
        c.sf = sf;
        learnSlot(slot);
        blankVoice(bits, sf);
        stats.voice++;
        stats.blankedVoice++;
        if (ok) {
          c.cc = emb.cc;
          c.embFail = 0;
          stats.emb++;
          emit({ ...base, sync: vsync, superframe: sf, cc: emb.cc, emb: { pi: emb.pi, lcss: emb.lcss }, errors: { ...base.errors, emb: emb.errors } });
          return true;
        }
        // The superframe is certain once its A was seen: a burst whose EMB is unreadable is still a voice burst,
        // reported without EMB fields. Two in a row end it (it was not real).
        c.embFail = (c.embFail ?? 0) + 1;
        if (c.embFail >= 2) {
          c.sf = null;
          c.embFail = 0;
          stats.voice--;
          stats.blankedVoice--;
          return false;
        }
        emit({ ...base, sync: vsync, superframe: sf });
        return false;
      }
      if (idx === 5 && !ok) {
        // The A after F is missing: once, then the voice item ends.
        c.syncLost += 1;
        c.sf = c.syncLost >= 2 ? null : 'A';
        if (c.syncLost >= 2) return false;
        blankVoice(bits, 'A');
        stats.voice++;
        stats.blankedVoice++;
        emit({ ...base, sync: vsync, superframe: 'A', syncLost: true });
        return false;
      }
      c.sf = null;
      return false;
    }
    // data burst with RC signalling
    const st = decodeSlotType(bits);
    if (st.ok && st.errors <= 2 && emb.ok && emb.errors <= 1 && emb.cc === st.cc) {
      learnSlot(slot);
      c.cc = st.cc;
      if (BLANKED_DATA_TYPES.includes(st.dt)) { blankDataInfo(bits); stats.blankedData++; }
      stats.data++;
      stats.emb++;
      emit({ ...base, kind: 'data', cc: st.cc, dataType: st.dt, emb: { pi: emb.pi, lcss: emb.lcss }, errors: { ...base.errors, slotType: st.errors, emb: emb.errors } });
      return true;
    }
    return false;
  }
  // ---- driving ------------------------------------------------------------
  function drain() {
    if (!locked) return;
    const last = front.index - 1;
    const need = (SYNC_AT_SYMBOL + 26) * symP + 4; // burst end + the search margin
    for (let guard = 0; locked && guard < 64; guard++) {
      if (nextPos + need > last) return;
      if (nextPos - (SYNC_AT_SYMBOL + CACH_SYMBOLS + 2) * symP < front.oldest) {
        nextPos += SLOT_SYMBOLS * symP; // the ring no longer holds it
        serial++;
        continue;
      }
      processSlot(nextPos);
    }
  }

  return {
    process(I, Q, atMs) {
      blockMs = atMs;
      blockN = front.index;
      front.process(I, Q);
      if (!locked && cand.length) guidedSearch();
      drain();
    },
    stats: () => ({ ...stats, bySync: { ...stats.bySync }, locked, inverted, line: front.lineStrength }),
    reset() {
      front.reset();
      symVal.fill(0); s1 = 0; s2 = 0; s3 = 0; s4 = 0; fresh = 0;
      locked = false; cand = []; ctx = newCtx(); misses = 0; q = 0; serial = 0; inverted = polarity === 'inverted'; haveLevel = false;
      unlockedSym = 0; lastHitU = 0;
      msBase = null; symP = sps; known = polarity !== 'auto'; probeSlots = 0; rewound = false;
      // The decoder's reset() promises clean counters too.
      for (const k of Object.keys(stats)) stats[k] = k === 'bySync' ? {} : 0;
    },
    /** Test seam: the polarity currently assumed. */
    get inverted() { return inverted; },
    get locked() { return locked; },
  };
}
