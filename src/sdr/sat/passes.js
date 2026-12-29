// App code (not a port).
// A pass search over SGP4 look angles (Montenbruck and Gill, "Satellite
// Orbits", horizon crossings): scan
// the elevation in fixed steps, find each horizon crossing by bisection
// and the culmination by a golden-section search. Pure; Worker only.
import { propagate } from './sgp4.js';
import { gmstAt, lookAngles } from './frames.js';

/** The scan step: shorter than any pass that can reach 10° in low earth orbit. */
const STEP_MS = 30_000;
/** How far before `fromMs` / after `toMs` a pass already (still) up is followed. */
const EDGE_MS = 2 * 3_600_000;
/** Bisection ends below this, well inside the ±2 s the pass times are held to. */
const EDGE_RES_MS = 50;
const GOLDEN = (Math.sqrt(5) - 1) / 2;

/**
 * Passes over the observer between `fromMs` and `toMs` (epoch ms) whose
 * highest elevation is at least `minElDeg`. AOS and LOS are the horizon
 * (0°) crossings; a pass up at `fromMs` keeps its real AOS, one still up
 * at `toMs` its real LOS. A time the orbit cannot be propagated counts as
 * below the horizon.
 * @param {object} satrec from parseTle
 * @param {{ latDeg: number, lonDeg: number, hKm?: number }} observer
 * @returns {Array<{ aosMs: number, tcaMs: number, losMs: number, maxElDeg: number, aosAzDeg: number, losAzDeg: number }>}
 */
export function findPasses(satrec, observer, fromMs, toMs, { minElDeg = 10 } = {}) {
  const epochMs = (satrec.jdsatepoch - 2440587.5) * 86_400_000;
  const look = atMs => {
    const pv = propagate(satrec, atMs - epochMs);
    return pv.error ? null : lookAngles(pv.r, gmstAt(atMs), observer);
  };
  const el = atMs => look(atMs)?.elDeg ?? -90;
  /** The crossing in (lo, hi], `up` = rising. */
  const cross = (lo, hi, up) => {
    while (hi - lo > EDGE_RES_MS) {
      const mid = (lo + hi) / 2;
      if (el(mid) > 0 === up) hi = mid;
      else lo = mid;
    }
    return (lo + hi) / 2;
  };
  const culminate = (aos, los, sampled) => {
    let a = Math.max(aos, sampled - STEP_MS);
    let b = Math.min(los, sampled + STEP_MS);
    let x1 = b - GOLDEN * (b - a);
    let x2 = a + GOLDEN * (b - a);
    let e1 = el(x1);
    let e2 = el(x2);
    while (b - a > EDGE_RES_MS) {
      if (e1 > e2) {
        b = x2;
        x2 = x1;
        e2 = e1;
        x1 = b - GOLDEN * (b - a);
        e1 = el(x1);
      } else {
        a = x1;
        x1 = x2;
        e1 = e2;
        x2 = a + GOLDEN * (b - a);
        e2 = el(x2);
      }
    }
    return (a + b) / 2;
  };

  const passes = [];
  if (!(toMs > fromMs)) return passes;
  let t = fromMs;
  let prev = el(t);
  let aos = null;
  let best = -Infinity;
  let bestAt = t;
  if (prev > 0) {
    let back = t;
    while (back > fromMs - EDGE_MS && el(back - STEP_MS) > 0) back -= STEP_MS;
    aos = cross(back - STEP_MS, back, true);
    best = prev;
    bestAt = t;
  }
  const end = toMs + EDGE_MS;
  while (t < end) {
    const next = Math.min(t + STEP_MS, end);
    const e = el(next);
    if (prev <= 0 && e > 0) {
      if (next > toMs) break;
      aos = cross(t, next, true);
      best = -Infinity;
    }
    if (aos !== null && e > best) {
      best = e;
      bestAt = next;
    }
    if (prev > 0 && e <= 0 && aos !== null) {
      const los = cross(t, next, false);
      const tca = culminate(aos, los, bestAt);
      const top = look(tca);
      if (top && top.elDeg >= minElDeg) {
        passes.push({ aosMs: aos, tcaMs: tca, losMs: los, maxElDeg: top.elDeg, aosAzDeg: look(aos)?.azDeg ?? NaN, losAzDeg: look(los)?.azDeg ?? NaN });
      }
      aos = null;
      if (next > toMs) break;
    }
    if (aos === null && next >= toMs) break;
    prev = e;
    t = next;
  }
  return passes;
}
